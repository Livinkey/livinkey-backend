/**
 * The security fee belongs to the ROOM: one amount, paid once, returned once.
 *
 *   room_deposits.amount    the room's security fee that was paid
 *   room_deposits.settled   how much of it has been handed back (returned + deducted)
 *
 * Everyone living in the room together points at the same row (tenant_details.deposit_id), and so does
 * their checkout record. Returning it for one of them returns it for all of them.
 *
 * tenant_details.security_deposit mirrors what is still held (0 once returned) and security_fee the amount,
 * so screens and the mobile app that read those columns stay correct.
 */
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
const balanceOf = (d) => Math.max(0, money(Number(d.amount) - Number(d.settled)));

const lock = async (conn, id) => {
    if (!id) return null;
    const [rows] = await conn.query(`SELECT * FROM room_deposits WHERE id = ? FOR UPDATE`, [id]);
    return rows[0] || null;
};

const mirror = (conn, id) => conn.query(
    `UPDATE tenant_details td INNER JOIN room_deposits d ON d.id = td.deposit_id
        SET td.security_fee = d.amount, td.security_deposit = GREATEST(d.amount - d.settled, 0)
      WHERE d.id = ?`, [id]);

/** Removes a deposit nobody refers to any more (e.g. the only occupant moved to another room). */
const dropIfUnused = async (conn, id) => {
    await conn.query(
        `DELETE FROM room_deposits WHERE id = ? AND settled = 0
            AND NOT EXISTS (SELECT 1 FROM tenant_details WHERE deposit_id = ?)
            AND NOT EXISTS (SELECT 1 FROM checkout_requests WHERE deposit_id = ?)`, [id, id, id]);
};

/**
 * Called after a tenant is registered or edited, with the security fee typed in the form.
 * Joins the deposit the room's current occupants hold, or opens a new one.
 */
const attach = async (conn, tenantId, roomId, fee) => {
    if (!roomId) return;
    // Serialises two admins registering into the same room at once.
    await conn.query(`SELECT id FROM rooms WHERE id = ? FOR UPDATE`, [roomId]);

    const [[me]] = await conn.query(
        `SELECT td.deposit_id, t.is_active FROM tenant_details td INNER JOIN tenants t ON t.id = td.tenant_id
          WHERE td.tenant_id = ?`, [tenantId]);
    if (!me || !me.is_active) return;

    const amount = fee === undefined || fee === null || fee === "" || !(Number(fee) >= 0) ? null : money(fee);
    const current = await lock(conn, me.deposit_id);
    let target = current && Number(current.room_id) === Number(roomId) ? current : null;

    if (!target) {
        const [rows] = await conn.query(
            `SELECT d.* FROM room_deposits d
              WHERE d.room_id = ? AND d.settled = 0
                AND EXISTS (SELECT 1 FROM tenant_details x INNER JOIN tenants xt ON xt.id = x.tenant_id
                             WHERE x.deposit_id = d.id AND x.room_id = d.room_id AND x.tenant_id <> ?
                               AND xt.role = 'tenant' AND xt.is_active = 1)
              ORDER BY d.id DESC LIMIT 1 FOR UPDATE`, [roomId, tenantId]);
        target = rows[0] || null;
    }

    let id = target?.id;
    if (!target) {
        const [r] = await conn.query(`INSERT INTO room_deposits (room_id, amount) VALUES (?, ?)`, [roomId, amount ?? 0]);
        id = r.insertId;
    } else if (amount !== null && Number(target.settled) === 0) {
        // A correction by the admin. Once money has been returned the amount is history and stays.
        await conn.query(`UPDATE room_deposits SET amount = ? WHERE id = ?`, [amount, id]);
    }

    await conn.query(`UPDATE tenant_details SET deposit_id = ? WHERE tenant_id = ?`, [id, tenantId]);
    await mirror(conn, id);
    if (current && current.id !== id) await dropIfUnused(conn, current.id);
};

module.exports = { money, balanceOf, lock, mirror, attach };
