/**
 * Number routing – decides WHICH single number a message goes to.
 *
 * A tenant (typically an international one) can have two numbers: the main one and `international_phone`.
 * Instead of messaging both, the router remembers what it learns about each number in `whatsapp_numbers`:
 *   - the number wrote to us on WhatsApp                  -> proven to be on WhatsApp  (last_inbound_at)
 *   - History API confirmed a delivery                    -> proven                    (last_verified_at)
 *   - Bigtos said "not on WhatsApp"                       -> skipped for a while       (bad_at)
 * Order used: proven numbers (newest proof first) -> unknown numbers (main before other) -> known-bad numbers.
 * Every call fails open: if the table cannot be read, the original order is used.
 */
const db = require("../config/db");

const BAD_TTL_DAYS = () => Number(process.env.WA_BAD_NUMBER_TTL_DAYS) || 7;
const ts = (v) => (v ? new Date(v).getTime() : 0);

const loadMap = async (list) => {
    if (!list.length) return new Map();
    try {
        const [rows] = await db.execute(
            `SELECT e164, last_inbound_at, last_verified_at, bad_at FROM whatsapp_numbers WHERE e164 IN (${list.map(() => "?").join(",")})`, list);
        return new Map(rows.map((r) => [r.e164, r]));
    } catch (e) {
        console.error("[routing] could not read whatsapp_numbers:", e.message);
        return new Map();
    }
};

/** Pure ranking (unit-tested). numbers = [{e164, role}] */
const rankWith = (numbers, map, now = Date.now()) => {
    const ttl = BAD_TTL_DAYS() * 86400000;
    const info = numbers.map((n, i) => {
        const r = map.get(n.e164) || {};
        const proof = Math.max(ts(r.last_inbound_at), ts(r.last_verified_at));
        const bad = ts(r.bad_at) > proof && now - ts(r.bad_at) < ttl;
        return { n, i, proof, bad };
    });
    info.sort((a, b) => (a.bad - b.bad) || ((b.proof > 0) - (a.proof > 0)) || (b.proof - a.proof) || (a.i - b.i));
    return { ordered: info.map((x) => x.n), bad: info.filter((x) => x.bad).map((x) => x.n.e164) };
};

const rank = async (numbers) => {
    if (!numbers.length) return { ordered: [], bad: [] };
    return rankWith(numbers, await loadMap(numbers.map((n) => n.e164)));
};

const upsert = async (e164, sql, params = []) => {
    if (!e164) return;
    try { await db.execute(sql, [e164, ...params]); }
    catch (e) { console.error("[routing] could not update whatsapp_numbers:", e.message); }
};

const markInbound = (e164) => upsert(e164,
    `INSERT INTO whatsapp_numbers (e164, last_inbound_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE last_inbound_at = NOW(), bad_at = NULL, bad_reason = NULL`);
const markVerified = (e164) => upsert(e164,
    `INSERT INTO whatsapp_numbers (e164, last_verified_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE last_verified_at = NOW(), bad_at = NULL, bad_reason = NULL`);
const markBad = (e164, reason = "not on WhatsApp") => upsert(e164,
    `INSERT INTO whatsapp_numbers (e164, bad_at, bad_reason) VALUES (?, NOW(), ?) ON DUPLICATE KEY UPDATE bad_at = NOW(), bad_reason = VALUES(bad_reason)`, [String(reason).slice(0, 200)]);

module.exports = { rank, rankWith, markInbound, markVerified, markBad };
