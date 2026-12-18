/**
 * Idempotent schema for the Receipts and Stories features. Runs in the background at server start
 * (app.runBackgroundSetup); never drops or rewrites existing data.
 */
const db = require("./db");

async function ensureReceiptsAndStoriesSchema() {
    // An older version of the app already had a `receipts` table with a different layout (receipt_number,
    // amount, breakdown_json ...). CREATE TABLE IF NOT EXISTS would skip it, leaving the new Receipts module
    // without its columns ("Unknown column 'total'"). If that legacy layout is found, rename it (data kept
    // as `receipts_legacy`) so the correct table is created below. Nothing is dropped.
    try {
        const [cols] = await db.query(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts'"
        );
        if (cols.length) {
            const names = cols.map((c) => String(c.COLUMN_NAME).toLowerCase());
            if (!names.includes("total") || !names.includes("receipt_no")) {
                const [ex] = await db.query(
                    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts_legacy'"
                );
                const target = ex.length ? `receipts_legacy_${Date.now()}` : "receipts_legacy";
                await db.query(`RENAME TABLE receipts TO ${target}`);
                console.warn(`Receipts: old-layout table renamed to ${target}; creating the new receipts table.`);
            }
        }
    } catch (e) {
        console.error("Receipts legacy table check failed:", e.message);
    }

    await db.query(`
        CREATE TABLE IF NOT EXISTS receipts (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            receipt_no VARCHAR(40) NOT NULL,
            receipt_date DATE NOT NULL,
            source ENUM('manual','tenant','bill','payment') NOT NULL DEFAULT 'manual',
            tenant_id INT NULL,
            bill_id INT NULL,
            payment_ref VARCHAR(80) NULL,
            title VARCHAR(80) NOT NULL DEFAULT 'Rent Receipt',
            address VARCHAR(255) NULL,
            name VARCHAR(150) NOT NULL,
            pg_name VARCHAR(150) NULL,
            room_no VARCHAR(50) NULL,
            mobile VARCHAR(40) NULL,
            email VARCHAR(190) NULL,
            booking_from DATE NULL,
            booking_upto DATE NULL,
            items LONGTEXT NOT NULL,
            booking_received_earlier TINYINT(1) NOT NULL DEFAULT 0,
            received DECIMAL(12,2) NOT NULL DEFAULT 0,
            total DECIMAL(12,2) NOT NULL DEFAULT 0,
            received_total DECIMAL(12,2) NOT NULL DEFAULT 0,
            balance DECIMAL(12,2) NOT NULL DEFAULT 0,
            terms TEXT NULL,
            payment_mode VARCHAR(40) NULL,
            notes TEXT NULL,
            send_count INT NOT NULL DEFAULT 0,
            last_sent_at DATETIME NULL,
            created_by INT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            deleted_at DATETIME NULL,
            UNIQUE KEY uq_receipt_no (receipt_no),
            KEY idx_receipts_tenant (tenant_id),
            KEY idx_receipts_date (receipt_date),
            KEY idx_receipts_deleted (deleted_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

    await db.query(`
        CREATE TABLE IF NOT EXISTS receipt_settings (
            id TINYINT NOT NULL PRIMARY KEY,
            address VARCHAR(255) NULL,
            contact_line VARCHAR(255) NULL,
            terms TEXT NULL,
            signatory_label VARCHAR(80) NULL,
            signature_b64 MEDIUMTEXT NULL,
            next_number INT NULL,
            updated_by INT NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await db.query(`INSERT IGNORE INTO receipt_settings (id) VALUES (1)`);

    // Receipt header: logo on the left, company details (name, GSTIN, PAN, address) on the right.
    // Only an empty or the OLD default one-line address is replaced; a custom address is never touched.
    try {
        const { DEFAULTS } = require("../services/receipt.pdf");
        await db.query(
            "UPDATE receipt_settings SET address = ? WHERE id = 1 AND (address IS NULL OR TRIM(address) = '' OR address IN (?))",
            [DEFAULTS.address, DEFAULTS.legacy_addresses]
        );
    } catch (e) { console.error("Receipts address migration:", e.message); }

    // Booking amount is never part of the Total any more. Receipts saved under the old "booking is a normal line"
    // rule (booking_received_earlier = 0) are recomputed once; the flag then becomes 1, so this never runs twice.
    try {
        const { normalizeReceipt } = require("../services/receipt.pdf");
        const [old] = await db.query("SELECT id, items, received FROM receipts WHERE booking_received_earlier = 0 AND deleted_at IS NULL");
        for (const r of old) {
            let items = []; try { items = JSON.parse(r.items); } catch (_) { items = []; }
            const c = normalizeReceipt({ items, received: Number(r.received) || 0 });
            await db.query("UPDATE receipts SET total = ?, received_total = ?, balance = ?, booking_received_earlier = 1 WHERE id = ?", [c.total, c.received, c.balance, r.id]);
        }
        if (old.length) console.log(`Receipts: ${old.length} older receipt(s) recalculated (booking amount no longer in Total).`);
    } catch (e) { console.error("Receipts booking migration:", e.message); }


    await db.query(`
        CREATE TABLE IF NOT EXISTS receipt_sends (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            receipt_id INT NOT NULL,
            to_phone VARCHAR(40) NULL,
            to_email VARCHAR(190) NULL,
            channel VARCHAR(20) NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'sent',
            error VARCHAR(300) NULL,
            sent_by INT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY idx_rs_receipt (receipt_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    // One default signature of the owner / manager per PG. Printed on that PG's tenant agreement (and payment receipt) PDFs.
    // Kept in its own table (not a pgs column) so PG lists stay light and the image can never leak through a public PG query.
    await db.query(`
        CREATE TABLE IF NOT EXISTS pg_signatures (
            pg_id INT NOT NULL PRIMARY KEY,
            signature_b64 MEDIUMTEXT NOT NULL,
            updated_by INT NULL,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await db.query(`
        CREATE TABLE IF NOT EXISTS stories (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            admin_id INT NULL,
            admin_name VARCHAR(120) NULL,
            type ENUM('text','image','video') NOT NULL,
            text_content TEXT NULL,
            font_key VARCHAR(30) NULL,
            bg_style VARCHAR(120) NULL,
            text_color VARCHAR(16) NULL,
            text_align VARCHAR(10) NULL,
            media_url VARCHAR(600) NULL,
            media_public_id VARCHAR(255) NULL,
            media_resource_type VARCHAR(20) NULL,
            thumb_url VARCHAR(600) NULL,
            caption VARCHAR(500) NULL,
            duration_sec INT NOT NULL DEFAULT 6,
            audience_type ENUM('all','pg') NOT NULL DEFAULT 'all',
            pg_ids VARCHAR(500) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at DATETIME NOT NULL,
            deleted_at DATETIME NULL,
            KEY idx_stories_expires (expires_at),
            KEY idx_stories_deleted (deleted_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);

    await db.query(`
        CREATE TABLE IF NOT EXISTS story_views (
            story_id INT NOT NULL,
            tenant_id INT NOT NULL,
            viewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            view_count INT NOT NULL DEFAULT 1,
            PRIMARY KEY (story_id, tenant_id),
            KEY idx_sv_tenant (tenant_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

module.exports = ensureReceiptsAndStoriesSchema;
