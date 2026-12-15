/**
 * Maintenance announcements / maintenance mode (set by the developer).
 *
 * A window has: title, message, starts_at, ends_at (optional = "until we say so"), announce_from
 * (when the banner starts showing before the start), targets (admin, tenant, guest, website) and a mode:
 *   block  – the targeted clients can do NOTHING; they only see the banner with the countdown.
 *   banner – only the banner is shown, everything keeps working.
 * Developers are never blocked. All times are epoch milliseconds.
 *
 * State is cached for a few seconds, so the gate that runs on every request costs ~nothing.
 */
const db = require("../config/db");

const AUDIENCES = ["admin", "tenant", "guest", "website"];
const CACHE_MS = 5000;
let cache = { at: 0, state: { active: null, upcoming: null } };
let loading = null;

const parseTargets = (v) => String(v || "").split(",").map((s) => s.trim()).filter((s) => AUDIENCES.includes(s));

const shape = (r) => r && ({
    id: r.id, title: r.title, message: r.message || "",
    starts_at: Number(r.starts_at_ms), ends_at: r.ends_at_ms == null ? null : Number(r.ends_at_ms),
    announce_from: r.announce_from_ms == null ? null : Number(r.announce_from_ms),
    targets: parseTargets(r.targets), mode: r.mode, status: r.status,
    ended_at: r.ended_at_ms == null ? null : Number(r.ended_at_ms),
    created_by_name: r.created_by_name || null, created_at: r.created_at
});

/** 'active' | 'upcoming' | 'announced' | 'finished' | 'cancelled' for one window at time `now`. */
const phaseOf = (w, now = Date.now()) => {
    if (w.status === "cancelled") return "cancelled";
    if (w.status === "ended") return "finished";
    if (w.ends_at != null && now >= w.ends_at) return "finished";
    if (now >= w.starts_at) return "active";
    if (w.announce_from == null || now >= w.announce_from) return "announced";
    return "upcoming";
};

const load = async () => {
    const [rows] = await db.query(
        `SELECT * FROM maintenance_windows WHERE status = 'scheduled' ORDER BY starts_at_ms ASC LIMIT 50`);
    const now = Date.now();
    let active = null, upcoming = null;
    for (const r of rows) {
        const w = shape(r);
        const ph = phaseOf(w, now);
        if (ph === "active") { if (!active || w.mode === "block") active = w; }
        else if (ph === "announced") { if (!upcoming) upcoming = w; }
    }
    return { active, upcoming };
};

const getState = async () => {
    if (Date.now() - cache.at < CACHE_MS) return cache.state;
    if (!loading) {
        loading = load()
            .then((s) => { cache = { at: Date.now(), state: s }; })
            .catch(() => { cache.at = Date.now(); })       // DB trouble: keep the last known state, never block because of it
            .finally(() => { loading = null; });
    }
    await loading;
    return cache.state;
};
const invalidate = () => { cache.at = 0; };

/** What a client (app / website / admin panel) may see. `audience` filters to the windows that concern it. */
const publicView = (state, audience) => {
    const concerns = (w) => {
        if (!w) return false;
        if (!audience) return true;
        if (audience === "app") return w.targets.includes("tenant") || w.targets.includes("guest");
        return w.targets.includes(audience);
    };
    const out = (w) => w && ({
        id: w.id, title: w.title, message: w.message, starts_at: w.starts_at, ends_at: w.ends_at,
        mode: w.mode, blocking: w.mode === "block", targets: w.targets
    });
    return {
        server_time: Date.now(),
        active: concerns(state.active) ? out(state.active) : null,
        upcoming: concerns(state.upcoming) ? out(state.upcoming) : null
    };
};

// ------------------------------------------------------------------ admin (developer console)
const clean = (b) => {
    const title = String(b.title || "").trim().slice(0, 160);
    const message = String(b.message || "").trim().slice(0, 2000);
    const starts = Number(b.starts_at);
    const ends = b.ends_at == null || b.ends_at === "" ? null : Number(b.ends_at);
    const ann = b.announce_from == null || b.announce_from === "" ? null : Number(b.announce_from);
    const targets = [...new Set(parseTargets(Array.isArray(b.targets) ? b.targets.join(",") : b.targets))];
    const mode = b.mode === "banner" ? "banner" : "block";
    if (!title) return { error: "Give the announcement a title." };
    if (!Number.isFinite(starts)) return { error: "Choose a start time." };
    if (ends !== null && (!Number.isFinite(ends) || ends <= starts)) return { error: "The end time must be after the start time." };
    if (ann !== null && !Number.isFinite(ann)) return { error: "Invalid announce time." };
    if (!targets.length) return { error: "Choose who it applies to." };
    return { v: { title, message, starts, ends, ann, targets: targets.join(","), mode } };
};

const create = async (body, admin) => {
    const c = clean(body); if (c.error) return { ok: false, error: c.error };
    const v = c.v;
    const [r] = await db.query(
        `INSERT INTO maintenance_windows (title, message, starts_at_ms, ends_at_ms, announce_from_ms, targets, mode, created_by, created_by_name)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [v.title, v.message, v.starts, v.ends, v.ann, v.targets, v.mode, admin?.id || null, admin?.name || null]);
    invalidate();
    return { ok: true, id: r.insertId };
};

const update = async (id, body) => {
    const c = clean(body); if (c.error) return { ok: false, error: c.error };
    const v = c.v;
    const [r] = await db.query(
        `UPDATE maintenance_windows SET title=?, message=?, starts_at_ms=?, ends_at_ms=?, announce_from_ms=?, targets=?, mode=?
          WHERE id=? AND status='scheduled'`,
        [v.title, v.message, v.starts, v.ends, v.ann, v.targets, v.mode, id]);
    invalidate();
    return r.affectedRows ? { ok: true } : { ok: false, error: "Announcement not found or already finished." };
};

const startNow = async (id) => {
    const [r] = await db.query(`UPDATE maintenance_windows SET starts_at_ms=?, announce_from_ms=NULL WHERE id=? AND status='scheduled'`, [Date.now(), id]);
    invalidate(); return r.affectedRows ? { ok: true } : { ok: false, error: "Announcement not found." };
};
const endNow = async (id) => {
    const [r] = await db.query(`UPDATE maintenance_windows SET status='ended', ended_at_ms=? WHERE id=? AND status='scheduled'`, [Date.now(), id]);
    invalidate(); return r.affectedRows ? { ok: true } : { ok: false, error: "Announcement not found." };
};
const cancel = async (id) => {
    const [r] = await db.query(`UPDATE maintenance_windows SET status='cancelled', ended_at_ms=? WHERE id=? AND status='scheduled'`, [Date.now(), id]);
    invalidate(); return r.affectedRows ? { ok: true } : { ok: false, error: "Announcement not found." };
};
const extend = async (id, minutes) => {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m <= 0 || m > 7 * 24 * 60) return { ok: false, error: "Choose between 1 minute and 7 days." };
    const [rows] = await db.query(`SELECT starts_at_ms, ends_at_ms FROM maintenance_windows WHERE id=? AND status='scheduled'`, [id]);
    if (!rows.length) return { ok: false, error: "Announcement not found." };
    const base = rows[0].ends_at_ms == null ? Math.max(Date.now(), Number(rows[0].starts_at_ms)) : Number(rows[0].ends_at_ms);
    await db.query(`UPDATE maintenance_windows SET ends_at_ms=? WHERE id=?`, [Math.max(base, Date.now()) + m * 60000, id]);
    invalidate(); return { ok: true };
};

const history = async (limit = 40) => {
    const [rows] = await db.query(`SELECT * FROM maintenance_windows ORDER BY id DESC LIMIT ?`, [limit]);
    const now = Date.now();
    return rows.map((r) => { const w = shape(r); return { ...w, phase: phaseOf(w, now) }; });
};

module.exports = { AUDIENCES, getState, invalidate, publicView, phaseOf, create, update, startNow, endNow, cancel, extend, history };
