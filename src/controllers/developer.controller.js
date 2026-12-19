/**
 * Developer console API (/api/developer/*). Every route is behind authMiddleware + developerOnly.
 * Every change is written to developer_audit.
 */
const db = require("../config/db");
const envStore = require("../services/env.store");
const maintenance = require("../services/maintenance.mode.service");
const status = require("../services/system.status.service");
const logBuffer = require("../services/log.buffer");

const ok = (res, data = {}, message) => res.json({ success: true, ...(message ? { message } : {}), data });
const bad = (res, message, code = 400) => res.status(code).json({ success: false, message });
const fail = (res, e, label) => { console.error(`developer.${label}:`, e.message); return res.status(500).json({ success: false, message: e.message || "Something went wrong." }); };

const clientIp = (req) => String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim().slice(0, 64);

const audit = async (req, action, target = null, detail = null) => {
    try {
        await db.query(
            `INSERT INTO developer_audit (admin_id, admin_name, action, target, detail, ip_address) VALUES (?,?,?,?,?,?)`,
            [req.admin.id, req.admin.name || null, action, target ? String(target).slice(0, 190) : null, detail ? String(detail).slice(0, 4000) : null, clientIp(req)]);
    } catch (e) { console.warn("developer audit failed:", e.message); }
};

// ============================================================ status
exports.overview = async (req, res) => { try { ok(res, await status.overview()); } catch (e) { fail(res, e, "overview"); } };
exports.deepChecks = async (req, res) => { try { const d = await status.deepChecks(); await audit(req, "health_check"); ok(res, d); } catch (e) { fail(res, e, "deepChecks"); } };

// ============================================================ environment
exports.envList = async (req, res) => { try { ok(res, await envStore.list()); } catch (e) { fail(res, e, "envList"); } };

exports.envSet = async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        const r = await envStore.set(key, req.body.value, req.admin, { secret: req.body.secret === true });
        if (!r.ok) return bad(res, r.error, r.status || 400);
        const secret = req.body.secret === true || /SECRET|PASS|TOKEN|KEY|SALT|JSON/.test(key);
        await audit(req, "env_set", key, secret ? "value changed (hidden)" : `value: ${String(req.body.value).slice(0, 200)}`);
        ok(res, { apply: r.apply, restart_required: r.apply === "restart" },
            r.apply === "restart" ? "Saved. It takes effect after the next server restart." : "Saved and active now.");
    } catch (e) { fail(res, e, "envSet"); }
};

exports.envRevert = async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        const r = await envStore.revert(key);
        if (!r.ok) return bad(res, r.error, r.status || 400);
        await audit(req, "env_revert", key);
        ok(res, { apply: r.apply, restart_required: r.apply === "restart", restored: r.restored },
            r.restored ? "Reverted to the value from the server's .env." : "Removed. The setting is now unset.");
    } catch (e) { fail(res, e, "envRevert"); }
};

exports.restart = async (req, res) => {
    if (String(req.body.confirm || "") !== "RESTART") return bad(res, 'Type RESTART to confirm.');
    await audit(req, "restart", null, "server restart requested");
    ok(res, {}, "Restarting… the server will be back in about a minute.");
    console.warn(`🔁 Restart requested by developer ${req.admin.name || req.admin.id}`);
    setTimeout(() => process.exit(1), 1200); // the host (Render / PM2 / Docker) starts it again
};

// ============================================================ maintenance
exports.maintenanceList = async (req, res) => {
    try {
        const state = await maintenance.getState();
        ok(res, { history: await maintenance.history(), active: state.active, upcoming: state.upcoming, server_time: Date.now() });
    } catch (e) { fail(res, e, "maintenanceList"); }
};
exports.maintenanceCreate = async (req, res) => {
    try {
        const r = await maintenance.create(req.body, req.admin);
        if (!r.ok) return bad(res, r.error);
        await audit(req, "maintenance_create", `#${r.id}`, JSON.stringify({ title: req.body.title, targets: req.body.targets, mode: req.body.mode, starts_at: req.body.starts_at, ends_at: req.body.ends_at }));
        ok(res, { id: r.id }, "Maintenance announcement saved.");
    } catch (e) { fail(res, e, "maintenanceCreate"); }
};
exports.maintenanceUpdate = async (req, res) => {
    try { const r = await maintenance.update(Number(req.params.id), req.body); if (!r.ok) return bad(res, r.error, 404); await audit(req, "maintenance_update", `#${req.params.id}`); ok(res, {}, "Updated."); } catch (e) { fail(res, e, "maintenanceUpdate"); }
};
const action = (name, fn, msg) => async (req, res) => {
    try {
        const r = await fn(Number(req.params.id), req.body && req.body.minutes);
        if (!r.ok) return bad(res, r.error, 404);
        await audit(req, `maintenance_${name}`, `#${req.params.id}`, req.body && req.body.minutes ? `+${req.body.minutes} min` : null);
        ok(res, {}, msg);
    } catch (e) { fail(res, e, `maintenance_${name}`); }
};
exports.maintenanceStart = action("start", maintenance.startNow, "Maintenance started – the targeted users now see the maintenance screen.");
exports.maintenanceEnd = action("end", maintenance.endNow, "Maintenance ended – everything is open again.");
exports.maintenanceCancel = action("cancel", maintenance.cancel, "Announcement cancelled.");
exports.maintenanceExtend = action("extend", maintenance.extend, "End time extended.");

// ============================================================ logs
exports.logs = (req, res) => {
    const lines = logBuffer.query({ since: Number(req.query.since) || 0, level: req.query.level || "", q: req.query.q || "", limit: Math.min(Number(req.query.limit) || 300, 1000) });
    ok(res, { lines, last_id: logBuffer.lastId() });
};
exports.logsClear = async (req, res) => { logBuffer.clear(); await audit(req, "logs_clear"); ok(res, {}, "Log view cleared."); };

// ============================================================ database (read-only)
exports.dbTables = async (req, res) => {
    try {
        const [rows] = await db.query(`SELECT TABLE_NAME AS name, TABLE_ROWS AS approx_rows, ROUND((DATA_LENGTH + INDEX_LENGTH)/1024, 0) AS size_kb
                                        FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC`);
        ok(res, { tables: rows });
    } catch (e) { fail(res, e, "dbTables"); }
};

const SQL_START = /^(select|show|describe|desc|explain|with)\b/i;
const SQL_DENY = /\binto\s+(outfile|dumpfile)\b|\bload_file\s*\(|\bsleep\s*\(|\bbenchmark\s*\(|\bget_lock\s*\(/i;
const HIDDEN_COLS = /^(password|otp|reset_token|token|secret|api_key|auth_token)$/i;

exports.dbQuery = async (req, res) => {
    let sql = String(req.body.sql || "").trim().replace(/;+\s*$/, "");
    if (!sql) return bad(res, "Type a query.");
    if (sql.includes(";")) return bad(res, "Only one statement at a time.");
    if (!SQL_START.test(sql)) return bad(res, "Read-only: only SELECT, SHOW, DESCRIBE and EXPLAIN are allowed.");
    if (SQL_DENY.test(sql)) return bad(res, "That function is not allowed.");
    let conn;
    try {
        conn = await db.getConnection();
        try { await conn.query("SET SESSION TRANSACTION READ ONLY"); } catch (_) { /* older servers */ }
        try { await conn.query("SET SESSION MAX_EXECUTION_TIME = 10000"); } catch (_) { try { await conn.query("SET SESSION max_statement_time = 10"); } catch (__) { /* ignore */ } }
        await conn.query("START TRANSACTION READ ONLY");
        const t0 = Date.now();
        const [rows, fields] = await conn.query({ sql, timeout: 12000 });
        await conn.query("ROLLBACK");
        const list = Array.isArray(rows) ? rows : [];
        const cap = list.slice(0, 500).map((r) => {
            const o = {};
            for (const [k, v] of Object.entries(r)) {
                if (HIDDEN_COLS.test(k)) o[k] = v == null ? null : "[hidden]";
                else if (Buffer.isBuffer(v)) o[k] = `[binary ${v.length} bytes]`;
                else if (v instanceof Date) o[k] = v.toISOString();
                else o[k] = v;
            }
            return o;
        });
        await audit(req, "db_query", null, sql.slice(0, 500));
        ok(res, { columns: (fields || []).map((f) => f.name), rows: cap, row_count: list.length, truncated: list.length > 500, ms: Date.now() - t0 });
    } catch (e) {
        if (conn) { try { await conn.query("ROLLBACK"); } catch (_) {} }
        return bad(res, e.sqlMessage || e.message);
    } finally {
        if (conn) { try { await conn.query("SET SESSION TRANSACTION READ WRITE"); } catch (_) {} conn.release(); }
    }
};

// ============================================================ test tools
exports.testWhatsapp = async (req, res) => {
    try {
        const phone = require("../utils/phone");
        const number = phone.normalizePhone(req.body.phone);
        if (!number) return bad(res, "Enter the number with country code, e.g. +91 98xxxxxxxx.");
        const text = String(req.body.message || "").trim() || `Livinkey test message ${new Date().toISOString().slice(11, 19)} – sent from the Developer console.`;
        const sentAt = Date.now();
        const r = await require("../services/whatsapp.service").sendWhatsApp(number, { text });
        await audit(req, "test_whatsapp", number);
        ok(res, { accepted: true, to: r.to, id: r.sid, reply: r.providerReply, text, sent_at: sentAt },
            "Bigtos ACCEPTED the message. Accepted is not delivered – press \"Check delivery\" in ~30 seconds.");
    } catch (e) { return bad(res, e.message || "Send failed.", 502); }
};

exports.checkWhatsapp = async (req, res) => {
    try {
        const r = await require("../services/bigtos.history").check({ to: req.body.to, text: req.body.text, id: req.body.id, sentAt: req.body.sent_at });
        ok(res, r);
    } catch (e) { fail(res, e, "checkWhatsapp"); }
};

exports.testEmail = async (req, res) => {
    try {
        const to = String(req.body.to || "").trim();
        if (!/^\S+@\S+\.\S+$/.test(to)) return bad(res, "Enter a valid e-mail address.");
        await require("../config/mail").sendMail({
            from: `"Livinkey" <${process.env.EMAIL_USER}>`, to,
            subject: "Livinkey test e-mail", text: "This is a test e-mail sent from the Livinkey Developer console. If you can read it, e-mail sending works."
        });
        await audit(req, "test_email", to);
        ok(res, {}, `Test e-mail sent to ${to}.`);
    } catch (e) { return bad(res, e.message || "E-mail failed.", 502); }
};

exports.clearCaches = async (req, res) => {
    try {
        let cleared = [];
        try { const rc = require("../utils/response.cache"); if (rc.clear) { rc.clear(); cleared.push("API response cache"); } else if (rc.invalidateAll) { rc.invalidateAll(); cleared.push("API response cache"); } } catch (_) {}
        try { maintenance.invalidate(); cleared.push("maintenance state"); } catch (_) {}
        await audit(req, "clear_caches", null, cleared.join(", "));
        ok(res, { cleared }, cleared.length ? `Cleared: ${cleared.join(", ")}.` : "Nothing to clear.");
    } catch (e) { fail(res, e, "clearCaches"); }
};

// ============================================================ website theme
// Normal / Winter / Christmas look of the public website. Developer-only (route is behind developerOnly).
exports.themeGet = async (req, res) => {
    try {
        const SiteSettings = require("../models/site.settings.model");
        ok(res, { ...(await SiteSettings.getTheme()), themes: SiteSettings.THEMES, theme_list: require("../config/festival.themes").consoleList(), snow_levels: SiteSettings.SNOW_LEVELS });
    } catch (e) { fail(res, e, "themeGet"); }
};

exports.themeSet = async (req, res) => {
    try {
        const SiteSettings = require("../models/site.settings.model");
        const { theme, snow } = req.body || {};
        if (typeof theme === "undefined" && typeof snow === "undefined") return res.status(400).json({ success: false, message: "Provide a theme and/or snow level." });
        const who = req.admin?.name || req.admin?.email || `Admin #${req.admin?.id}`;
        const data = await SiteSettings.setTheme({ theme, snow }, who);
        try { const rc = require("../utils/response.cache"); if (rc.clear) rc.clear(); else if (rc.invalidateAll) rc.invalidateAll(); } catch (_) {}
        await audit(req, "website_theme", null, `theme=${data.theme}, snow=${data.snow}`);
        ok(res, data, `Website theme set to ${data.theme}.`);
    } catch (e) {
        if (e && e.status === 400) return res.status(400).json({ success: false, message: e.message });
        fail(res, e, "themeSet");
    }
};

// ============================================================ mobile app theme + icon
exports.appThemeGet = async (req, res) => {
    try {
        const S = require("../models/site.settings.model");
        ok(res, { ...(await S.getAppTheme()), themes: S.THEMES, theme_list: require("../config/festival.themes").consoleList(), snow_levels: S.SNOW_LEVELS, icons: S.APP_ICONS, modes: S.APP_MODES, website: await S.getTheme() });
    } catch (e) { fail(res, e, "appThemeGet"); }
};

exports.appThemeSet = async (req, res) => {
    try {
        const S = require("../models/site.settings.model");
        const { mode, theme, snow, icon, message } = req.body || {};
        if ([mode, theme, snow, icon, message].every((v) => typeof v === "undefined")) return res.status(400).json({ success: false, message: "Nothing to change." });
        const who = req.admin?.name || req.admin?.email || `Admin #${req.admin?.id}`;
        const data = await S.setAppTheme({ mode, theme, snow, icon, message }, who);
        try { const rc = require("../utils/response.cache"); if (rc.clear) rc.clear(); else if (rc.invalidateAll) rc.invalidateAll(); } catch (_) {}
        await audit(req, "app_theme", null, `mode=${data.mode}, theme=${data.theme}, snow=${data.snow}, icon=${data.icon}${data.message ? ", greeting set" : ""}`);
        ok(res, data, "App theme saved. The app picks it up the next time it opens or returns to the foreground.");
    } catch (e) {
        if (e && e.status === 400) return res.status(400).json({ success: false, message: e.message });
        fail(res, e, "appThemeSet");
    }
};

// ============================================================ accounts
exports.accounts = async (req, res) => {
    try {
        const [rows] = await db.query(`SELECT id, name, email, phone, role, is_active, last_login_at, last_login_ip, login_count, created_at
                                        FROM admins ORDER BY FIELD(role,'developer','super_admin','admin'), name`);
        ok(res, { accounts: rows, me: req.admin.id });
    } catch (e) { fail(res, e, "accounts"); }
};

exports.setRole = async (req, res) => {
    try {
        const id = Number(req.params.id);
        const role = String(req.body.role || "");
        if (!["admin", "super_admin", "developer"].includes(role)) return bad(res, "Invalid role.");
        const [[t]] = await db.query("SELECT id, name, role FROM admins WHERE id = ?", [id]);
        if (!t) return bad(res, "Account not found.", 404);
        if (t.role === role) return ok(res, {}, "No change.");
        // A developer can only be changed by himself, and the last developer can never step down.
        if (t.role === "developer") {
            if (Number(t.id) !== Number(req.admin.id)) return bad(res, "A developer account can only be changed by that developer.", 403);
            const [[c]] = await db.query("SELECT COUNT(*) AS c FROM admins WHERE role = 'developer' AND is_active = 1");
            if (Number(c.c) <= 1) return bad(res, "You are the only developer – make someone else a developer first.", 400);
        }
        if (t.role === "admin" || role === "admin") {
            // permissions only exist for plain admins; a promoted admin no longer needs them
        }
        await db.query("UPDATE admins SET role = ? WHERE id = ?", [role, id]);
        try { require("../utils/auth.core").invalidateAccount(id, true); } catch (_) {}
        await audit(req, "set_role", `${t.name} (#${id})`, `${t.role} -> ${role}`);
        ok(res, {}, `${t.name} is now ${role.replace("_", " ")}.`);
    } catch (e) { fail(res, e, "setRole"); }
};

// ============================================================ audit
exports.auditLog = async (req, res) => {
    try {
        const [rows] = await db.query("SELECT id, admin_name, action, target, detail, ip_address, created_at FROM developer_audit ORDER BY id DESC LIMIT ?", [Math.min(Number(req.query.limit) || 200, 500)]);
        ok(res, { entries: rows });
    } catch (e) { fail(res, e, "auditLog"); }
};
