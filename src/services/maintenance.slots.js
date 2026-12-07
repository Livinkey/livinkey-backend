/**
 * Maintenance slot rules.
 *
 *   ONLY the "Cleaning" service is limited: on one service date at most <cleaning limit> Cleaning requests
 *   (default 3, editable by the Super Admin in Settings -> Operations) are accepted. The next tenant has to pick
 *   another date. Every other service type (Electrician, Plumber, Carpenter, RO, AC ...) has NO limit.
 *
 *   MAINTENANCE_SLOT_SCOPE   "global" (default: all PGs share the same cleaning crew)
 *                            "pg"     (every PG has its own limit)
 *
 * Two tenants pressing "Submit" in the same second must not both win the last slot, so the final check runs
 * under a MySQL named lock (one lock per type + date [+ PG]) right before the INSERT.
 */
const crypto = require("crypto");
const db = require("../config/db");
const AppSettings = require("./app.settings.service");

const TZ = process.env.APP_TIMEZONE || "Asia/Kolkata";

/** Only these service types are capped per day. */
const LIMITED_TYPES = ["cleaning"];
const isLimitedType = (issueType) => LIMITED_TYPES.includes(String(issueType || "").trim().toLowerCase());

/** Daily limit for a service type: a number for Cleaning, null (= unlimited) for everything else. */
const limitFor = async (issueType) => (isLimitedType(issueType) ? AppSettings.getCleaningLimit() : null);
const slotScope = () => (String(process.env.MAINTENANCE_SLOT_SCOPE || "global").toLowerCase() === "pg" ? "pg" : "global");

/** Today's date (YYYY-MM-DD) in the business time zone. */
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

const addDays = (iso, n) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

/** "2026-12-06" or "2026-12-06T00:00:00.000Z" -> "2026-12-06"; anything else -> null */
const normDate = (v) => {
    if (!v) return null;
    if (v instanceof Date && !Number.isNaN(v.getTime())) {
        return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(v);
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v).trim());
    if (!m) return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? null : iso;
};

const prettyDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const scopeJoin = (pgId) => (slotScope() === "pg" && pgId ? { join: "INNER JOIN tenant_details td ON td.tenant_id = mr.tenant_id AND td.pg_id = ?", params: [pgId] } : { join: "", params: [] });

/** How many requests of this type already exist on this date. `conn` is optional (use the transaction's connection). */
const countBooked = async ({ issueType, date, pgId = null, conn = null }) => {
    const s = scopeJoin(pgId);
    const [rows] = await (conn || db).execute(
        `SELECT COUNT(*) AS c FROM maintenance_requests mr ${s.join}
          WHERE mr.issue_type = ? AND mr.service_date = ?`,
        [...s.params, issueType, date]
    );
    return Number(rows[0].c) || 0;
};

/** { "2026-12-06": 3, ... } for every date in [from, to] that has at least one request of this type. */
const bookedByDate = async ({ issueType, from, to, pgId = null }) => {
    const s = scopeJoin(pgId);
    const [rows] = await db.execute(
        `SELECT DATE_FORMAT(mr.service_date, '%Y-%m-%d') AS d, COUNT(*) AS c
           FROM maintenance_requests mr ${s.join}
          WHERE mr.issue_type = ? AND mr.service_date BETWEEN ? AND ?
          GROUP BY mr.service_date`,
        [...s.params, issueType, from, to]
    );
    const out = {};
    rows.forEach((r) => { out[r.d] = Number(r.c) || 0; });
    return out;
};

/**
 * What the app needs to draw its date picker.
 * @returns {{issue_type, limit, scope, from, to, dates: {[iso]: {booked, remaining, full}}, full_dates: string[]}}
 */
const getAvailability = async ({ issueType, from = null, days = 90, pgId = null }) => {
    const start = normDate(from) && normDate(from) >= todayIso() ? normDate(from) : todayIso();
    const span = Math.min(Math.max(parseInt(days, 10) || 90, 1), 180);
    const end = addDays(start, span);
    const limit = await limitFor(issueType);
    if (limit === null) {
        // Unlimited service type: no date is ever full.
        return { issue_type: issueType, limit: null, unlimited: true, scope: slotScope(), from: start, to: end, dates: {}, full_dates: [] };
    }
    const booked = await bookedByDate({ issueType, from: start, to: end, pgId });
    const dates = {};
    const full = [];
    Object.keys(booked).sort().forEach((d) => {
        const remaining = Math.max(limit - booked[d], 0);
        dates[d] = { booked: booked[d], remaining, full: remaining === 0 };
        if (remaining === 0) full.push(d);
    });
    return { issue_type: issueType, limit, unlimited: false, scope: slotScope(), from: start, to: end, dates, full_dates: full };
};

/** The next few dates (after `after`) that still have room - offered when the chosen date is full. */
const suggestDates = async ({ issueType, after, pgId = null, count = 3 }) => {
    const start = addDays(after, 1);
    const limit = await limitFor(issueType);
    if (limit === null) return [];
    const booked = await bookedByDate({ issueType, from: start, to: addDays(start, 30), pgId });
    const out = [];
    for (let i = 0; i <= 30 && out.length < count; i++) {
        const d = addDays(start, i);
        if ((booked[d] || 0) < limit) out.push(d);
    }
    return out;
};

const slotError = async ({ issueType, date, pgId }) => {
    const limit = await limitFor(issueType);
    const suggestions = await suggestDates({ issueType, after: date, pgId }).catch(() => []);
    const err = new Error(`All ${limit} ${issueType} slots on ${prettyDate(date)} are booked. Please choose another date.`);
    err.status = 409;
    err.code = "SLOT_FULL";
    err.details = { issue_type: issueType, date, limit, suggested_dates: suggestions };
    return err;
};

/** Cheap, lock-free check used before the image upload so a full date fails fast. */
const assertBookable = async ({ tenantId, issueType, date, pgId = null }) => {
    const iso = normDate(date);
    if (!iso) { const e = new Error("Please choose a valid service date."); e.status = 400; e.code = "BAD_DATE"; throw e; }
    if (iso < todayIso()) { const e = new Error("The service date cannot be in the past."); e.status = 400; e.code = "PAST_DATE"; throw e; }

    const [dup] = await db.execute(
        `SELECT id FROM maintenance_requests
          WHERE tenant_id = ? AND issue_type = ? AND service_date = ? AND status <> 'completed' LIMIT 1`,
        [tenantId, issueType, iso]
    );
    if (dup.length) {
        const e = new Error(`You already have an open ${issueType} request for ${prettyDate(iso)}.`);
        e.status = 409; e.code = "DUPLICATE_REQUEST"; throw e;
    }
    const limit = await limitFor(issueType);
    if (limit !== null && (await countBooked({ issueType, date: iso, pgId })) >= limit) throw await slotError({ issueType, date: iso, pgId });
    return iso;
};

const lockName = (issueType, date, pgId) =>
    "lk_ms_" + crypto.createHash("md5").update(`${issueType}|${date}|${slotScope() === "pg" ? pgId || 0 : "all"}`).digest("hex").slice(0, 32);

/**
 * Take the per-(type,date) lock on the transaction's connection and re-count. Throws SLOT_FULL when the date filled
 * up in the meantime. ALWAYS call the returned release() (finally block) - the lock belongs to the connection.
 */
const lockAndVerify = async (conn, { issueType, date, pgId = null }) => {
    const limit = await limitFor(issueType);
    if (limit === null) return async () => {}; // unlimited service type: nothing to lock
    const name = lockName(issueType, date, pgId);
    const [[lock]] = await conn.query("SELECT GET_LOCK(?, 8) AS ok", [name]);
    if (Number(lock.ok) !== 1) {
        const e = new Error("Many requests are being booked right now. Please try again in a moment.");
        e.status = 503; e.code = "SLOT_BUSY"; throw e;
    }
    const release = async () => { try { await conn.query("SELECT RELEASE_LOCK(?)", [name]); } catch (_) { /* connection gone: lock is dropped with it */ } };
    try {
        if ((await countBooked({ issueType, date, pgId, conn })) >= limit) throw await slotError({ issueType, date, pgId });
    } catch (e) { await release(); throw e; }
    return release;
};

module.exports = { limitFor, isLimitedType, slotScope, todayIso, normDate, prettyDate, countBooked, getAvailability, assertBookable, lockAndVerify, suggestDates };
