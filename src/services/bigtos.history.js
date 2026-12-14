/**
 * Reads Bigtos' History API (GET {BASE}/history/{Key}) and tells us what happened to a message we sent.
 *
 * The Bigtos docs do not describe the reply format, so this reader is deliberately tolerant:
 *  - the rows may sit in the body itself or under data / history / messages / result / logs;
 *  - number, text, status, id and time may be called a number of different things.
 * It answers one of:
 *   "ok"       – Bigtos reports the message as sent / delivered / read
 *   "failed"   – Bigtos reports a failure (notOnWhatsApp tells when the reason is a missing WhatsApp account)
 *   "pending"  – still queued / sending
 *   "unknown"  – the message could not be found, or the reply could not be understood
 * "unknown" is never treated as proof of failure.
 *
 * The first reply after every start is logged (trimmed) so the format can be confirmed from the server log.
 */
const client = require("./bigtos.client");
const { digitsOnly } = require("../utils/phone");

const CACHE_MS = 10 * 1000;
let cache = { at: 0, rows: null };
let sampleLogged = false;

const first = (o, keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k]; return undefined; };

const rowsOf = (body) => {
    if (Array.isArray(body)) return body;
    if (!body || typeof body !== "object") return [];
    for (const k of ["data", "history", "messages", "result", "results", "logs", "rows", "items"]) {
        if (Array.isArray(body[k])) return body[k];
        if (body[k] && typeof body[k] === "object") { const inner = rowsOf(body[k]); if (inner.length) return inner; }
    }
    return [];
};

/** A time string without a zone is read in the business time zone (default IST, +330 min). */
const parseTime = (v) => {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v === "number" || /^\d{9,13}$/.test(String(v))) { const n = Number(v); return n < 1e12 ? n * 1000 : n; }
    const str = String(v).trim();
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(str)) { const t = Date.parse(str); return Number.isNaN(t) ? null : t; }
    const t = Date.parse(str.replace(" ", "T") + "Z");
    if (Number.isNaN(t)) return null;
    return t - (Number(process.env.BIGTOS_HISTORY_TZ_OFFSET_MIN ?? 330)) * 60 * 1000;
};

const FAIL = /\b(fail(ed|ure)?|error|invalid|reject(ed)?|undeliver(ed|able)?|not\s+(?:a\s+)?(?:on\s+)?whats\s?app|no\s+whats\s?app|not\s+registered|blocked|cancel(l)?ed)\b/i;
const PENDING = /\b(pending|queue(d)?|process(ing)?|schedul(ed)?|sending|waiting|in\s*progress)\b/i;
const OK = /\b(sent|deliver(ed)?|read|seen|success(ful)?|ok|complete(d)?|accepted)\b/i;

const classify = (row) => {
    const status = first(row, ["status", "message_status", "msg_status", "delivery_status", "state", "ack", "result"]);
    const reason = String(first(row, ["error", "error_message", "reason", "remark", "remarks", "response"]) ?? "");
    const blob = `${status ?? ""} ${reason}`;
    // Bigtos shows the reason ("The number does not exist on whatsapp") in a column whose name the docs do not give,
    // so every column except the message text itself is searched.
    const TEXT_KEYS = new Set(["msg", "message", "text", "body", "content"]);
    const others = Object.entries(row || {}).filter(([k]) => !TEXT_KEYS.has(k)).map(([, v]) => (v && typeof v === "object" ? JSON.stringify(v) : String(v ?? ""))).join(" ");
    const notOnWhatsApp = client.NOT_ON_WHATSAPP.test(blob) || client.NOT_ON_WHATSAPP.test(others);
    if (notOnWhatsApp) return { state: "failed", notOnWhatsApp: true };
    if (typeof status === "number" || /^-?\d$/.test(String(status ?? ""))) {
        const n = Number(status);
        if (n < 0) return { state: "failed", notOnWhatsApp };
        return { state: n === 0 ? "pending" : "ok", notOnWhatsApp: false };
    }
    if (status === true) return { state: "ok", notOnWhatsApp: false };
    if (status === false) return { state: "failed", notOnWhatsApp };
    if (FAIL.test(blob)) return { state: "failed", notOnWhatsApp };
    if (/^(error|fail)/i.test(reason.trim())) return { state: "failed", notOnWhatsApp };
    if (PENDING.test(String(status ?? ""))) return { state: "pending", notOnWhatsApp: false };
    if (OK.test(String(status ?? ""))) return { state: "ok", notOnWhatsApp: false };
    return { state: "unknown", notOnWhatsApp: false };
};

const normText = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Pure function (unit-tested): find the history row for one message and classify it. */
const statusFromRows = (rows, { to, text, id, sentAt }) => {
    const tail = digitsOnly(to).slice(-8);
    if (!tail) return { state: "unknown" };
    const wantText = normText(text).slice(0, 40);
    const sent = sentAt ? new Date(sentAt).getTime() : null;

    const cands = rows
        .map((r) => ({
            r,
            num: digitsOnly(first(r, ["mobileno", "mobile_no", "mobile", "number", "phone", "to", "receiver", "recipient", "contact"]) ?? "").slice(-8),
            txt: normText(first(r, ["msg", "message", "text", "body", "content"])).slice(0, 40),
            id: String(first(r, ["id", "message_id", "messageId", "msgid", "msg_id"]) ?? ""),
            t: parseTime(first(r, ["created_at", "createdAt", "sent_at", "date", "datetime", "time", "timestamp", "t"])),
        }))
        .filter((c) => c.num === tail);

    // 1) exact id, 2) same text, 3) newest row for that number that is not older than our send
    let hit = id ? cands.find((c) => c.id && c.id === String(id)) : null;
    if (!hit && wantText) {
        const same = cands.filter((c) => c.txt && c.txt === wantText && (sent === null || c.t === null || c.t >= sent - 10 * 60 * 1000));
        hit = same.sort((a, b) => (b.t ?? 0) - (a.t ?? 0))[0] || null;
        if (!hit) {
            // Bigtos may show its times in another zone than the one assumed (BIGTOS_HISTORY_TZ_OFFSET_MIN): the same text
            // to the same number within 15 h of our send is still our message – take the closest one.
            const near = cands.filter((c) => c.txt && c.txt === wantText && (sent === null || c.t === null || Math.abs(c.t - sent) <= 15 * 3600 * 1000));
            hit = near.sort((a, b) => (sent === null || a.t === null || b.t === null ? 0 : Math.abs(a.t - sent) - Math.abs(b.t - sent)))[0] || null;
        }
    }
    if (!hit && sent !== null) {
        const fresh = cands.filter((c) => c.t !== null && c.t >= sent - 2 * 60 * 1000);
        hit = fresh.sort((a, b) => b.t - a.t)[0] || null;
    }
    if (!hit) return { state: "unknown" };
    return { ...classify(hit.r), matched: true };
};

const loadRows = async () => {
    if (cache.rows && Date.now() - cache.at < CACHE_MS) return cache.rows;
    const body = await client.getWithKey("history");
    if (!sampleLogged) {
        sampleLogged = true;
        console.log("[bigtos-history] first reply (use this to confirm the format):", JSON.stringify(body).slice(0, 700));
    }
    cache = { at: Date.now(), rows: rowsOf(body) };
    return cache.rows;
};

const check = async (msg) => {
    try { const rows = await loadRows(); return { ...statusFromRows(rows, msg), rowCount: rows.length }; }
    catch (e) { console.error("[bigtos-history] could not read history:", e.message); return { state: "unknown", error: e.message }; }
};

module.exports = { check, statusFromRows, classify, rowsOf, parseTime, _resetCache: () => { cache = { at: 0, rows: null }; sampleLogged = false; } };
