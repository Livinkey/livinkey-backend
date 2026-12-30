/**
 * Room-based rent & security (idempotent, runs automatically).
 *
 *   rooms.rent / rooms.security_fee      -> the terms of the ROOM (single source of truth for billing)
 *   tenant_details.rent / security_fee   -> a copy of the room's terms, shown on the tenant
 *   room_deposits                        -> the security fee paid for the room, returned once
 *                                           (tenant_details.security_deposit mirrors what is still held)
 *   bills.split_group_id                 -> links the roommates' bills created by one "Split bill"
 *   payment_proofs.payment_scope 'room'  -> one roommate paying all of those bills at once
 *
 * The data step runs once. Old per-tenant rent/security values are copied to
 * tenant_terms_backup before anything is changed.
 */
const crypto = require("crypto");
const db = require("./db");

const MIGRATION = "room_terms_v1";

async function columnExists(conn, table, column) {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS c FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
        [table, column]
    );
    return Number(rows[0].c) > 0;
}

async function addColumn(conn, table, column, ddl) {
    if (await columnExists(conn, table, column)) return;
    try {
        await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
    } catch (e) {
        if (e.code !== "ER_DUP_FIELDNAME") throw e; // another instance added it first
    }
}

/** Link unpaid split bills created before this upgrade (same room, month and admin, within 5 minutes). */
async function linkOldSplitBills(conn) {
    const [rows] = await conn.query(
        `SELECT id, tenant_id, room_id, billing_month, created_by, UNIX_TIMESTAMP(created_at) AS at
           FROM bills
          WHERE deleted_at IS NULL AND bill_group_id IS NULL AND split_group_id IS NULL
            AND room_id IS NOT NULL AND billing_month IS NOT NULL AND status <> 'paid'
          ORDER BY room_id, billing_month, created_by, created_at, id`
    );
    let batch = [];
    const flush = async () => {
        const tenants = new Set(batch.map((b) => b.tenant_id));
        if (batch.length > 1 && tenants.size === batch.length) {
            await conn.query(`UPDATE bills SET split_group_id = ?, updated_at = updated_at WHERE id IN (?)`,
                [crypto.randomUUID(), batch.map((b) => b.id)]);
        }
        batch = [];
    };
    for (const b of rows) {
        const first = batch[0];
        const same = first && first.room_id === b.room_id && first.billing_month === b.billing_month &&
            first.created_by === b.created_by && Number(b.at) - Number(first.at) <= 300;
        if (first && !same) await flush();
        batch.push(b);
    }
    await flush();
}

async function migrateData(conn) {
    await conn.query(`CREATE TABLE IF NOT EXISTS app_data_migrations (
        name VARCHAR(64) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    await conn.query(`CREATE TABLE IF NOT EXISTS tenant_terms_backup (
        tenant_id INT NOT NULL PRIMARY KEY, room_id INT NULL, rent DECIMAL(10,2) NULL,
        security_fee DECIMAL(10,2) NULL, saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

    await conn.beginTransaction();
    try {
        const [done] = await conn.query(`SELECT name FROM app_data_migrations WHERE name = ? FOR UPDATE`, [MIGRATION]);
        if (done.length) { await conn.rollback(); return; }

        await conn.query(`INSERT IGNORE INTO tenant_terms_backup (tenant_id, room_id, rent, security_fee)
                          SELECT tenant_id, room_id, rent, security_fee FROM tenant_details`);

        // What each tenant has already deposited stays exactly as recorded.
        await conn.query(`UPDATE tenant_details SET security_deposit = security_fee, updated_at = updated_at
                           WHERE security_deposit IS NULL`);

        // Occupied rooms keep the rent people are actually billed today (the highest recorded in the room,
        // as a full bill already did), never a PG list price. If the occupants had recorded shares that
        // add up to the room's rent, the room's rent stays. Empty rooms are not changed.
        await conn.query(`
            UPDATE rooms r
            INNER JOIN floors f ON f.id = r.floor_id
            INNER JOIN pgs p ON p.id = f.pg_id
            LEFT JOIN (SELECT td.room_id, COUNT(*) AS n, SUM(td.rent) AS total, MAX(td.rent) AS rent, MAX(td.security_fee) AS sec
                         FROM tenant_details td INNER JOIN tenants t ON t.id = td.tenant_id
                        WHERE t.role = 'tenant' AND t.is_active = 1 GROUP BY td.room_id) o ON o.room_id = r.id
            SET r.rent = CASE WHEN o.n > 1 AND ABS(o.total - r.rent) <= 1 THEN r.rent
                              ELSE COALESCE(NULLIF(o.rent, 0), NULLIF(r.rent, 0), p.rent) END,
                r.security_fee = COALESCE(r.security_fee, NULLIF(o.sec, 0), p.security_fee)`);

        await conn.query(`
            UPDATE tenant_details td
            INNER JOIN tenants t ON t.id = td.tenant_id
            INNER JOIN rooms r ON r.id = td.room_id
            SET td.rent = COALESCE(NULLIF(r.rent, 0), td.rent),
                td.security_fee = COALESCE(r.security_fee, td.security_fee)
            WHERE t.role = 'tenant' AND t.is_active = 1`);

        await linkOldSplitBills(conn);

        await conn.query(`INSERT INTO app_data_migrations (name) VALUES (?)`, [MIGRATION]);
        await conn.commit();
        console.log("✅ Room-based rent/security data upgrade applied (old values kept in tenant_terms_backup)");
    } catch (e) {
        await conn.rollback();
        throw e;
    }
}

let ready = null;

const ensureRoomBillingSchema = () => {
    if (!ready) {
        ready = (async () => {
            const conn = await db.getConnection();
            try {
                await addColumn(conn, "rooms", "security_fee", "security_fee DECIMAL(10,2) NULL");
                await addColumn(conn, "tenant_details", "security_deposit", "security_deposit DECIMAL(10,2) NULL");
                await addColumn(conn, "bills", "split_group_id", "split_group_id VARCHAR(36) NULL");
                await conn.query(`ALTER TABLE bills ADD KEY idx_bills_split_group (split_group_id)`)
                    .catch((e) => { if (e.code !== "ER_DUP_KEYNAME") throw e; });
                const [[col]] = await conn.query(
                    `SELECT COLUMN_TYPE AS t FROM information_schema.columns
                      WHERE table_schema = DATABASE() AND table_name = 'payment_proofs' AND column_name = 'payment_scope'`);
                if (!col) {
                    await addColumn(conn, "payment_proofs", "payment_scope",
                        "payment_scope ENUM('bill','outstanding','room') NOT NULL DEFAULT 'bill'");
                } else if (!String(col.t).includes("'room'")) {
                    await conn.query(`ALTER TABLE payment_proofs MODIFY COLUMN payment_scope
                                      ENUM('bill','outstanding','room') NOT NULL DEFAULT 'bill'`);
                }
                // Bills with or without rent (rent_note explains to the tenant why rent is left out)
                await addColumn(conn, "bills", "rent_included", "rent_included TINYINT(1) NOT NULL DEFAULT 1");
                await addColumn(conn, "bills", "rent_note", "rent_note VARCHAR(255) NULL");
                await addColumn(conn, "bill_group_members", "rent_included", "rent_included TINYINT(1) NOT NULL DEFAULT 1");
                await migrateData(conn);
                await require("./room.deposit.schema")(conn, addColumn);
            } finally {
                conn.release();
            }
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
};

module.exports = ensureRoomBillingSchema;
