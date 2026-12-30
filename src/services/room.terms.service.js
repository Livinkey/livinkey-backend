/** Rent and security belong to the ROOM. Small shared helpers for that rule. */
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Split an amount into `count` parts that always add back exactly (last part takes the paise). */
const splitEvenly = (value, count) => {
    const n = Math.max(1, Number(count) || 1);
    const base = Math.floor((money(value) * 100) / n) / 100;
    const parts = Array.from({ length: n }, () => base);
    parts[n - 1] = money(money(value) - base * (n - 1));
    return parts;
};

const occupantCount = async (conn, roomId) => {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS c FROM tenant_details td INNER JOIN tenants t ON t.id = td.tenant_id
          WHERE td.room_id = ? AND t.role = 'tenant' AND t.is_active = 1`, [roomId]);
    return Number(rows[0].c) || 0;
};

/** One tenant's equal share of the room rent / security. */
const shareOf = (amount, count) => splitEvenly(amount, count)[0];

/** Copy the room's current terms onto everyone living in it (display / agreement fields). */
const syncRoomTenants = async (conn, roomId) => {
    await conn.query(
        `UPDATE tenant_details td
         INNER JOIN tenants t ON t.id = td.tenant_id
         INNER JOIN rooms r ON r.id = td.room_id
         LEFT JOIN room_deposits d ON d.id = td.deposit_id
         SET td.rent = COALESCE(r.rent, td.rent),
             td.security_fee = COALESCE(d.amount, r.security_fee, td.security_fee)
         WHERE td.room_id = ? AND t.role = 'tenant' AND t.is_active = 1`, [roomId]);
};

/** Save new room terms (entered in the tenant form) and apply them to all occupants. */
const saveRoomTerms = async (conn, roomId, { rent, security }) => {
    const toNumber = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
    const r = toNumber(rent);
    const s = toNumber(security);
    await conn.query(
        `UPDATE rooms SET rent = COALESCE(?, rent), security_fee = COALESCE(?, security_fee) WHERE id = ?`,
        [Number.isFinite(r) && r >= 0 ? money(r) : null, Number.isFinite(s) && s >= 0 ? money(s) : null, roomId]);
    await syncRoomTenants(conn, roomId);
};

module.exports = { money, splitEvenly, occupantCount, shareOf, syncRoomTenants, saveRoomTerms };
