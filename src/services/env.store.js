/**
 * Settings saved from the Developer console.
 *
 * - Values are stored ENCRYPTED (AES-256-GCM) in table system_env_overrides.
 * - applyAtBoot() runs in server.js BEFORE any other module is loaded, so every module sees the saved
 *   values exactly as if they were in the .env file. A saved value WINS over the .env file / hosting
 *   dashboard; "Revert" deletes it and the original .env value applies again.
 * - The encryption key is derived from the database login (never from an overridable variable), so
 *   the data is useless without the server's own configuration.
 * - Secrets are never sent back to the browser: the UI only sees "set / not set" and the last 4 characters.
 */
const crypto = require("crypto");
const { CATALOG, FORBIDDEN, byKey } = require("./env.catalog");

const TABLE_DDL = `CREATE TABLE IF NOT EXISTS system_env_overrides (
    env_key VARCHAR(80) NOT NULL PRIMARY KEY,
    value_enc MEDIUMTEXT NOT NULL,
    is_secret TINYINT(1) NOT NULL DEFAULT 0,
    updated_by INT NULL,
    updated_by_name VARCHAR(120) NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_LEN = 20000;

const original = new Map();          // key -> value in process.env BEFORE overrides were applied (undefined = not set)
const pendingRestart = new Set();    // keys saved since boot that only apply after a restart
const listeners = [];                // [{ keys:Set|null, fn }]
let bootApplied = 0;
let bootError = null;

// ---------------------------------------------------------------- crypto
const cryptoKey = () => crypto.createHash("sha256")
    .update(`${process.env.ENV_STORE_KEY || ""}|${process.env.DB_HOST}|${process.env.DB_NAME}|${process.env.DB_USER}|${process.env.DB_PASSWORD}|livinkey-env-store-v1`)
    .digest();

const seal = (plain) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", cryptoKey(), iv);
    const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
    return `v1:${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${ct.toString("base64")}`;
};
const unseal = (blob) => {
    const [ver, rest] = String(blob).split(":");
    if (ver !== "v1" || !rest) throw new Error("bad format");
    const [iv, tag, ct] = rest.split(".").map((p) => Buffer.from(p, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", cryptoKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
};

// ---------------------------------------------------------------- rules
const isBootstrap = (key) => { const c = byKey.get(key); return !!c && c.apply === "bootstrap"; };
const isAllowedKey = (key) => KEY_RE.test(key) && !FORBIDDEN.has(key) && !/^DB_/.test(key) && !isBootstrap(key);

const validate = (key, raw) => {
    const value = String(raw ?? "");
    if (value.length > MAX_LEN) return { ok: false, error: "Value is too long." };
    if (value.includes("\0")) return { ok: false, error: "Invalid character in value." };
    const c = byKey.get(key);
    if (!c || value === "") return { ok: true, value };
    const v = value.trim();
    switch (c.type) {
        case "number": return /^-?\d+(\.\d+)?$/.test(v) ? { ok: true, value: v } : { ok: false, error: "Must be a number." };
        case "bool": return /^(true|false)$/i.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false, error: "Must be true or false." };
        case "select": return (c.options || []).includes(v) ? { ok: true, value: v } : { ok: false, error: `Must be one of: ${(c.options || []).join(", ")}.` };
        case "url": return /^https?:\/\/\S+$/i.test(v) ? { ok: true, value: v } : { ok: false, error: "Must start with http:// or https://." };
        case "json": try { JSON.parse(v); return { ok: true, value: v }; } catch (_) { return { ok: false, error: "Must be valid JSON." }; }
        default: return { ok: true, value: c.secret ? v : value };
    }
};

const mask = (value) => {
    const s = String(value || "");
    if (!s) return "";
    return s.length <= 6 ? "••••" : `••••••${s.slice(-4)}`;
};

// ---------------------------------------------------------------- boot
const snapshot = (key) => { if (!original.has(key)) original.set(key, process.env[key]); };

/** Called once by server.js before the app is required. Uses its own short connection (the pool does not exist yet). */
const applyAtBoot = async () => {
    CATALOG.forEach((c) => snapshot(c.key));
    let conn;
    try {
        const mysql = require("mysql2/promise");
        conn = await mysql.createConnection({
            host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER,
            password: process.env.DB_PASSWORD, database: process.env.DB_NAME, connectTimeout: 8000
        });
        await conn.query(TABLE_DDL);
        const [rows] = await conn.query("SELECT env_key, value_enc FROM system_env_overrides");
        for (const r of rows) {
            if (!isAllowedKey(r.env_key)) continue;
            try {
                snapshot(r.env_key);
                process.env[r.env_key] = unseal(r.value_enc);
                bootApplied++;
            } catch (e) { console.warn(`⚠️  env override ${r.env_key} could not be decrypted (ignored)`); }
        }
        if (bootApplied) console.log(`⚙️  ${bootApplied} setting(s) loaded from the Developer console`);
    } catch (e) {
        bootError = e.message;
        console.warn(`⚠️  Developer-console settings not loaded (${e.message}). Using .env values only.`);
    } finally {
        if (conn) { try { await conn.end(); } catch (_) {} }
    }
};

// ---------------------------------------------------------------- runtime
const onChange = (keys, fn) => { listeners.push({ keys: keys ? new Set(keys) : null, fn }); };
const notify = (key) => { for (const l of listeners) { if (!l.keys || l.keys.has(key)) { try { l.fn(key); } catch (e) { console.warn("env onChange handler failed:", e.message); } } } };

const getDb = () => require("../config/db");

const readRows = async () => {
    const [rows] = await getDb().query("SELECT env_key, is_secret, updated_by_name, updated_at FROM system_env_overrides");
    return new Map(rows.map((r) => [r.env_key, r]));
};

const describe = (entry, row) => {
    const cur = process.env[entry.key];
    const isSet = cur !== undefined && cur !== "";
    const out = {
        key: entry.key, group: entry.group, label: entry.label, description: entry.desc, type: entry.type,
        secret: !!entry.secret, apply: entry.apply, options: entry.options || null, example: entry.example || null,
        danger: !!entry.danger, source: row ? "override" : (isSet ? "env" : "unset"), is_set: isSet,
        updated_by: row ? row.updated_by_name : null, updated_at: row ? row.updated_at : null,
        pending_restart: pendingRestart.has(entry.key), custom: false
    };
    if (entry.secret) { out.value = null; out.masked = isSet ? mask(cur) : ""; out.length = isSet ? String(cur).length : 0; }
    else { out.value = isSet ? String(cur) : ""; }
    return out;
};

const list = async () => {
    const rows = await readRows();
    const items = CATALOG.map((c) => describe(c, rows.get(c.key)));
    for (const [key, row] of rows) {
        if (byKey.has(key)) continue;
        items.push({
            key, group: "Custom variables", label: key, description: "Custom variable added from the Developer console.", type: "text",
            secret: !!row.is_secret, apply: "restart", options: null, example: null, danger: false, source: "override", is_set: true,
            updated_by: row.updated_by_name, updated_at: row.updated_at, pending_restart: pendingRestart.has(key), custom: true,
            value: row.is_secret ? null : String(process.env[key] ?? ""), masked: row.is_secret ? mask(process.env[key]) : ""
        });
    }
    return { items, pending_restart: [...pendingRestart], boot_applied: bootApplied, boot_error: bootError };
};

const set = async (key, rawValue, admin, { secret } = {}) => {
    if (!isAllowedKey(key)) return { ok: false, status: 400, error: isBootstrap(key) || /^DB_/.test(key) ? "This setting is needed before the database connects, so it can only be changed in the server's .env / hosting dashboard." : "This variable name is not allowed." };
    const v = validate(key, rawValue);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    const entry = byKey.get(key);
    const isSecret = entry ? !!entry.secret : !!secret;
    snapshot(key);
    await getDb().query(
        `INSERT INTO system_env_overrides (env_key, value_enc, is_secret, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE value_enc = VALUES(value_enc), is_secret = VALUES(is_secret), updated_by = VALUES(updated_by), updated_by_name = VALUES(updated_by_name)`,
        [key, seal(v.value), isSecret ? 1 : 0, admin?.id || null, admin?.name || null]);
    process.env[key] = v.value;
    const apply = entry ? entry.apply : "restart";
    if (apply === "restart") pendingRestart.add(key); else notify(key);
    return { ok: true, apply };
};

const revert = async (key) => {
    if (!isAllowedKey(key)) return { ok: false, status: 400, error: "This variable cannot be changed here." };
    await getDb().query("DELETE FROM system_env_overrides WHERE env_key = ?", [key]);
    const orig = original.get(key);
    if (orig === undefined) delete process.env[key]; else process.env[key] = orig;
    const entry = byKey.get(key);
    if (!entry || entry.apply === "restart") pendingRestart.add(key); else notify(key);
    return { ok: true, apply: entry ? entry.apply : "restart", restored: orig !== undefined };
};

module.exports = { applyAtBoot, list, set, revert, onChange, validate, mask, isAllowedKey, pendingKeys: () => [...pendingRestart] };
