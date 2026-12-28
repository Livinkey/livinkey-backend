/**
 * One security fee per room (idempotent; run by room.billing.schema.js).
 * The data step runs once. Old per-tenant amounts are copied to deposit_backup first.
 */
const { money, mirror } = require("../services/room.deposit.service");

const MIGRATION = "room_deposit_v1";
const day = (d) => (d ? new Date(d).getTime() : null);

/** Groups past stays that lived together: each newcomer must arrive before anyone in the group left. */
const groupByStay = (records) => {
    const groups = [];
    let open = null;
    for (const r of [...records].sort((a, b) => (day(a.arrival) ?? 0) - (day(b.arrival) ?? 0))) {
        if (open && day(r.arrival) !== null && day(r.left) !== null && day(r.arrival) < open.firstLeft) {
            open.records.push(r);
            open.firstLeft = Math.min(open.firstLeft, day(r.left));
            continue;
        }
        const g = { records: [r], firstLeft: day(r.left) ?? 0 };
        groups.push(g);
        open = day(r.arrival) === null ? null : g;
    }
    return groups.map((g) => g.records);
};

async function createDeposit(conn, roomId, active, records) {
    const fees = (active.length ? active : records).map((x) => Number(x.fee) || 0);
    const amount = money(Math.max(0, ...fees));
    const paid = records.filter((r) => r.refund_status === "refunded");
    const settled = money(Math.min(amount, paid.reduce((s, r) => s + Number(r.refund_amount || 0) + Number(r.deduction_amount || 0), 0)));
    const last = paid[paid.length - 1];
    const [res] = await conn.query(
        `INSERT INTO room_deposits (room_id, amount, settled, returned_at, returned_to, returned_by_name) VALUES (?, ?, ?, ?, ?, ?)`,
        [roomId, amount, settled, last?.refunded_at || null, last?.tenant_name || null, last?.refunded_by_name || null]);
    const id = res.insertId;
    if (active.length) await conn.query(`UPDATE tenant_details SET deposit_id = ? WHERE tenant_id IN (?)`, [id, active.map((a) => a.tenant_id)]);
    if (records.length) {
        await conn.query(`UPDATE tenant_details SET deposit_id = ? WHERE tenant_id IN (?) AND deposit_id IS NULL`, [id, records.map((r) => r.tenant_id)]);
        await conn.query(`UPDATE checkout_requests SET deposit_id = ? WHERE id IN (?)`, [id, records.map((r) => r.id)]);
    }
    // Already fully returned to one of them: nobody else in the group is owed it again.
    if (amount > 0 && settled >= amount) {
        await conn.query(
            `UPDATE checkout_requests SET refund_status = 'refunded', refund_amount = 0, refunded_at = ?, refunded_by_name = ?
              WHERE deposit_id = ? AND status = 'completed' AND refund_status = 'pending'`,
            [last?.refunded_at || null, last?.refunded_by_name || null, id]);
    }
    await mirror(conn, id);
}

async function migrateDeposits(conn) {
    await conn.query(`CREATE TABLE IF NOT EXISTS deposit_backup (
        tenant_id INT NOT NULL PRIMARY KEY, security_fee DECIMAL(10,2) NULL, security_deposit DECIMAL(10,2) NULL)`);

    await conn.beginTransaction();
    try {
        const [done] = await conn.query(`SELECT name FROM app_data_migrations WHERE name = ? FOR UPDATE`, [MIGRATION]);
        if (done.length) { await conn.rollback(); return; }

        await conn.query(`INSERT IGNORE INTO deposit_backup (tenant_id, security_fee, security_deposit)
                          SELECT tenant_id, security_fee, security_deposit FROM tenant_details`);

        const [active] = await conn.query(
            `SELECT td.tenant_id, td.room_id, COALESCE(td.security_fee, td.security_deposit) AS fee, td.arrival_date AS arrival
               FROM tenant_details td INNER JOIN tenants t ON t.id = td.tenant_id
              WHERE t.role = 'tenant' AND t.is_active = 1 AND td.room_id IS NOT NULL`);
        const [records] = await conn.query(
            `SELECT c.id, c.tenant_id, c.room_id, c.tenant_name, c.arrival_date AS arrival, c.actual_leaving_date AS \`left\`,
                    COALESCE(td.security_fee, c.security_fee) AS fee, c.refund_status, c.refund_amount, c.deduction_amount,
                    c.refunded_at, c.refunded_by_name
               FROM checkout_requests c LEFT JOIN tenant_details td ON td.tenant_id = c.tenant_id
              WHERE c.status = 'completed' AND c.refund_status IN ('pending','refunded') AND c.security_fee > 0
                AND c.room_id IS NOT NULL
              ORDER BY c.refunded_at, c.id`);

        const rooms = new Set([...active, ...records].map((x) => x.room_id));
        for (const roomId of rooms) {
            const living = active.filter((a) => a.room_id === roomId);
            const past = records.filter((r) => r.room_id === roomId);
            const roommates = past.filter((r) => living.some((a) => day(a.arrival) !== null && day(r.left) > day(a.arrival)));
            if (living.length) await createDeposit(conn, roomId, living, roommates);
            for (const group of groupByStay(past.filter((r) => !roommates.includes(r)))) {
                await createDeposit(conn, roomId, [], group);
            }
        }

        await conn.query(
            `UPDATE checkout_requests c INNER JOIN tenant_details td ON td.tenant_id = c.tenant_id
                SET c.deposit_id = td.deposit_id WHERE c.status IN ('pending','approved')`);

        await conn.query(`INSERT INTO app_data_migrations (name) VALUES (?)`, [MIGRATION]);
        await conn.commit();
        console.log("✅ One-security-fee-per-room upgrade applied (old values kept in deposit_backup)");
    } catch (e) {
        await conn.rollback();
        throw e;
    }
}

async function ensureRoomDeposits(conn, addColumn) {
    await require("./checkout.schema")();
    await conn.query(`CREATE TABLE IF NOT EXISTS room_deposits (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, room_id INT NULL,
        amount DECIMAL(10,2) NOT NULL DEFAULT 0, settled DECIMAL(10,2) NOT NULL DEFAULT 0,
        returned_at DATETIME NULL, returned_to VARCHAR(150) NULL, returned_by_name VARCHAR(150) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_rd_room (room_id))`);
    await addColumn(conn, "tenant_details", "deposit_id", "deposit_id INT NULL");
    await addColumn(conn, "checkout_requests", "deposit_id", "deposit_id INT NULL");
    await migrateDeposits(conn);
}

module.exports = ensureRoomDeposits;
