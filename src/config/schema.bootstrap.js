/**
 * Idempotent schema bootstrap for the admin-console upgrade.
 *
 * Adds (only when missing):
 *   - admins.last_login_at / last_login_ip / last_login_device / login_count
 *   - site_settings table (+ updated_by column)
 *   - default website-control settings
 *
 * Never drops or rewrites existing data. Runs once at server start, so no
 * manual migration is needed (migrations/011_*.sql documents the same change).
 */
const db = require("./db");

async function columnExists(conn, table, column) {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS c FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
        [table, column]
    );
    return Number(rows[0].c) > 0;
}

async function addColumnIfMissing(conn, table, column, ddl) {
    if (!(await columnExists(conn, table, column))) {
        await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
    }
}

const DEFAULT_SETTINGS = {
    // Website control
    site_name: "Livinkey",
    site_tagline: "Premium PG accommodation, managed with care.",
    contact_phone: "",
    contact_whatsapp: "919878383497",
    contact_email: "livinkey@gmail.com",
    contact_address: "",
    social_instagram: "https://www.instagram.com/livinkey",
    social_facebook: "https://www.facebook.com/livin.key.9/",
    announcement_enabled: "0",
    announcement_text: "",
    announcement_link: "",
    announcement_type: "info",
    maintenance_mode: "0",
    maintenance_message: "We're performing scheduled maintenance. Please check back shortly.",
    show_chatbot: "1",
    show_reviews: "1",
    show_stats: "1"
};

async function ensureSchema() {
    const conn = await db.getConnection();
    try {
        await addColumnIfMissing(conn, "admins", "last_login_at", "last_login_at DATETIME NULL");
        await addColumnIfMissing(conn, "admins", "last_login_ip", "last_login_ip VARCHAR(64) NULL");
        await addColumnIfMissing(conn, "admins", "last_login_device", "last_login_device VARCHAR(255) NULL");
        await addColumnIfMissing(conn, "admins", "login_count", "login_count INT NOT NULL DEFAULT 0");

        await conn.query(`
            CREATE TABLE IF NOT EXISTS site_settings (
                setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
                setting_value TEXT NULL,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            )
        `);
        await addColumnIfMissing(conn, "site_settings", "updated_by", "updated_by VARCHAR(150) NULL");

        for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
            await conn.query(
                `INSERT INTO site_settings (setting_key, setting_value) VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE setting_key = setting_key`,
                [key, value]
            );
        }

        // ------------------------------------------------------------
        // v2 upgrade: offers, expenses, electricity formulas, document review
        // ------------------------------------------------------------
        await conn.query(`
            CREATE TABLE IF NOT EXISTS pg_offers (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                pg_id INT NOT NULL,
                title VARCHAR(150) NOT NULL,
                description TEXT NULL,
                offer_type ENUM('percent','flat','free','custom') NOT NULL DEFAULT 'custom',
                offer_value DECIMAL(10,2) NULL,
                badge_text VARCHAR(40) NULL,
                coupon_code VARCHAR(40) NULL,
                terms TEXT NULL,
                valid_from DATE NULL,
                valid_until DATE NULL,
                is_active TINYINT(1) NOT NULL DEFAULT 1,
                sort_order INT NOT NULL DEFAULT 0,
                created_by INT NULL,
                updated_by INT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_pg_offers_pg (pg_id),
                KEY idx_pg_offers_live (is_active, valid_until),
                CONSTRAINT fk_pg_offers_pg FOREIGN KEY (pg_id) REFERENCES pgs (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);

        await conn.query(`
            CREATE TABLE IF NOT EXISTS expenses (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                pg_id INT NULL,
                category VARCHAR(50) NOT NULL,
                title VARCHAR(200) NOT NULL,
                amount DECIMAL(12,2) NOT NULL,
                expense_date DATE NOT NULL,
                payment_method VARCHAR(30) NOT NULL DEFAULT 'cash',
                paid_to VARCHAR(150) NULL,
                reference_no VARCHAR(100) NULL,
                notes TEXT NULL,
                receipt_url VARCHAR(500) NULL,
                receipt_public_id VARCHAR(255) NULL,
                receipt_resource_type VARCHAR(20) NULL,
                created_by INT NULL,
                updated_by INT NULL,
                deleted_at DATETIME NULL,
                deleted_by INT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_expenses_pg (pg_id),
                KEY idx_expenses_date (expense_date),
                KEY idx_expenses_category (category),
                KEY idx_expenses_deleted (deleted_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);

        await conn.query(`
            CREATE TABLE IF NOT EXISTS pg_electricity_settings (
                pg_id INT NOT NULL PRIMARY KEY,
                billing_mode ENUM('flat','slab') NOT NULL DEFAULT 'flat',
                rate_per_unit DECIMAL(8,3) NOT NULL DEFAULT 0,
                slabs JSON NULL,
                fixed_charge DECIMAL(10,2) NOT NULL DEFAULT 0,
                min_charge DECIMAL(10,2) NOT NULL DEFAULT 0,
                multiplier DECIMAL(8,3) NOT NULL DEFAULT 1,
                tax_percent DECIMAL(6,2) NOT NULL DEFAULT 0,
                round_to_rupee TINYINT(1) NOT NULL DEFAULT 1,
                is_active TINYINT(1) NOT NULL DEFAULT 1,
                updated_by INT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                CONSTRAINT fk_pg_elec_pg FOREIGN KEY (pg_id) REFERENCES pgs (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);

        // ---- v3: offer end-time (countdown), manual room counts, dual-meter electricity ----
        await addColumnIfMissing(conn, "pg_offers", "valid_until_time", "valid_until_time TIME NULL");
        await addColumnIfMissing(conn, "pgs", "manual_rooms_enabled", "manual_rooms_enabled TINYINT(1) NOT NULL DEFAULT 0");
        await addColumnIfMissing(conn, "pgs", "manual_total_rooms", "manual_total_rooms INT NULL");
        await addColumnIfMissing(conn, "pgs", "manual_vacant_rooms", "manual_vacant_rooms INT NULL");
        await addColumnIfMissing(conn, "pg_electricity_settings", "meter_mode", "meter_mode ENUM('single','dual') NOT NULL DEFAULT 'single'");
        await addColumnIfMissing(conn, "bills", "meter_mode", "meter_mode ENUM('single','dual') NULL");
        await addColumnIfMissing(conn, "bills", "inverter_previous_reading", "inverter_previous_reading DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "inverter_current_reading", "inverter_current_reading DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "inverter_units", "inverter_units DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "main_units", "main_units DECIMAL(12,2) NULL");

        await addColumnIfMissing(conn, "bills", "previous_reading", "previous_reading DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "current_reading", "current_reading DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "units_consumed", "units_consumed DECIMAL(12,2) NULL");
        await addColumnIfMissing(conn, "bills", "electricity_rate", "electricity_rate DECIMAL(8,3) NULL");
        await addColumnIfMissing(conn, "bills", "electricity_breakdown", "electricity_breakdown TEXT NULL");

        // Document review workflow. Documents that already existed before this
        // upgrade are treated as approved so admins are not flooded.
        const reviewColumnIsNew = !(await columnExists(conn, "tenant_documents", "review_status"));
        await addColumnIfMissing(conn, "tenant_documents", "review_status",
            "review_status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending'");
        await addColumnIfMissing(conn, "tenant_documents", "reviewed_by", "reviewed_by INT NULL");
        await addColumnIfMissing(conn, "tenant_documents", "reviewed_at", "reviewed_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenant_documents", "review_note", "review_note TEXT NULL");
        await addColumnIfMissing(conn, "tenant_documents", "uploaded_by_type",
            "uploaded_by_type ENUM('tenant','admin') NOT NULL DEFAULT 'tenant'");
        await addColumnIfMissing(conn, "tenant_documents", "admin_seen_at", "admin_seen_at DATETIME NULL");
        if (reviewColumnIsNew) {
            await conn.query(`UPDATE tenant_documents SET review_status='approved', admin_seen_at=NOW() WHERE deleted_at IS NULL`);
        }

        // Document cropping: the tenant's upload is kept next to the cropped copy
        for (const [col, type] of [
            ["original_url", "VARCHAR(500)"], ["original_public_id", "VARCHAR(255)"], ["original_resource_type", "VARCHAR(20)"],
            ["original_file_name", "VARCHAR(255)"], ["original_file_size", "INT"], ["crop_source", "VARCHAR(10)"],
            ["cropped_by", "INT"], ["cropped_at", "DATETIME"], ["crop_meta", "TEXT"]
        ]) await addColumnIfMissing(conn, "tenant_documents", col, `${col} ${type} NULL`);

        // e-FRRO validity read automatically from the approved document
        await addColumnIfMissing(conn, "tenant_documents", "efrro_scan_status", "efrro_scan_status VARCHAR(20) NULL");
        await addColumnIfMissing(conn, "tenant_documents", "efrro_detected_from", "efrro_detected_from DATE NULL");
        await addColumnIfMissing(conn, "tenant_documents", "efrro_detected_till", "efrro_detected_till DATE NULL");
        await addColumnIfMissing(conn, "tenant_documents", "efrro_scan_note", "efrro_scan_note VARCHAR(500) NULL");
        await addColumnIfMissing(conn, "tenant_documents", "efrro_scanned_at", "efrro_scanned_at DATETIME NULL");


        // Widen the tenant notification type list (new document + payment-proof events)
        await conn.query(`ALTER TABLE tenant_notifications MODIFY COLUMN type ENUM('admin_message','bill','bill_created','bill_fine_adjusted','bill_fine_applied','bill_overdue','bill_paid','bill_partially_paid','document','document_approved','document_rejected','document_reminder','efrro_expiry','feedback','feedback_submitted','maintenance','maintenance_completed','maintenance_created','maintenance_started','payment','payment_proof_rejected','payment_proof_verified','payment_reminder','stay_expiry') NOT NULL`)
            .catch(e => console.error("tenant_notifications enum:", e.message));

        // 'expenses' permission row for every existing admin (off by default).
        await conn.query(`
            INSERT INTO admin_permissions (admin_id, module_name, can_view, can_add, can_edit, can_delete, can_message, can_export)
            SELECT a.id, 'expenses', 0, 0, 0, 0, 0, 0 FROM admins a
            WHERE a.role <> 'super_admin'
              AND NOT EXISTS (SELECT 1 FROM admin_permissions ap WHERE ap.admin_id = a.id AND ap.module_name = 'expenses')
        `).catch(e => console.error("expenses permission seed:", e.message));

        // ---------- Messaging (WhatsApp -> SMS -> e-mail delivery chain) ----------
        // messages.channel gains 'sms'
        await conn.query(`ALTER TABLE messages MODIFY COLUMN channel ENUM('whatsapp','sms','email','system') NOT NULL DEFAULT 'whatsapp'`)
            .catch(e => console.error("messages.channel enum:", e.message));
        await conn.query(`ALTER TABLE conversations MODIFY COLUMN phone VARCHAR(32) NULL`)
            .catch(e => console.error("conversations.phone width:", e.message));

        // One row per logical outbound message: which channel it is on now and what is left to try.
        await conn.query(`
            CREATE TABLE IF NOT EXISTS message_deliveries (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                message_id INT NULL,
                forward_id INT NULL,
                channel VARCHAR(12) NOT NULL,
                status VARCHAR(12) NOT NULL DEFAULT 'queued',
                external_id VARCHAR(64) NULL,
                pending_chain MEDIUMTEXT NULL,
                attempts LONGTEXT NULL,
                error_code VARCHAR(20) NULL,
                error_message VARCHAR(500) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_md_external (external_id),
                KEY idx_md_message (message_id),
                KEY idx_md_forward (forward_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `).catch(e => console.error("message_deliveries:", e.message));

        // Maintenance details forwarded by an admin to any phone number.
        await conn.query(`
            CREATE TABLE IF NOT EXISTS maintenance_forwards (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                request_id INT NOT NULL,
                admin_id INT NULL,
                to_phone VARCHAR(20) NOT NULL,
                to_name VARCHAR(120) NULL,
                note VARCHAR(500) NULL,
                channel VARCHAR(12) NULL,
                status VARCHAR(12) NOT NULL DEFAULT 'queued',
                error_message VARCHAR(500) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                KEY idx_mf_request (request_id),
                KEY idx_mf_phone (to_phone)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `).catch(e => console.error("maintenance_forwards:", e.message));

        // ---- v4: tenant blocking, accurate app install tracking, meter-reading history ----
        await addColumnIfMissing(conn, "tenants", "is_blocked", "is_blocked TINYINT(1) NOT NULL DEFAULT 0");
        await addColumnIfMissing(conn, "tenants", "block_reason", "block_reason VARCHAR(500) NULL");
        await addColumnIfMissing(conn, "tenants", "blocked_at", "blocked_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenants", "blocked_by", "blocked_by INT NULL");

        await addColumnIfMissing(conn, "tenant_devices", "last_seen_at", "last_seen_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenant_devices", "last_opened_at", "last_opened_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenant_devices", "app_version", "app_version VARCHAR(40) NULL");
        await addColumnIfMissing(conn, "tenant_devices", "logged_out_at", "logged_out_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenant_devices", "uninstalled_at", "uninstalled_at DATETIME NULL");
        await addColumnIfMissing(conn, "tenant_devices", "last_probe_at", "last_probe_at DATETIME NULL");
        // App seen through signed-in requests (works even when push registration failed)
        await conn.query(`
            CREATE TABLE IF NOT EXISTS tenant_app_seen (
                tenant_id INT NOT NULL PRIMARY KEY,
                first_seen_at DATETIME NOT NULL,
                last_seen_at DATETIME NOT NULL,
                logged_out_at DATETIME NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("tenant_app_seen:", e.message));
        // One row per installed copy of the app (newer builds send an install id with every request)
        await addColumnIfMissing(conn, "tenant_devices", "install_id", "install_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL");
        await conn.query(`
            CREATE TABLE IF NOT EXISTS tenant_app_installs (
                tenant_id INT NOT NULL,
                install_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                platform VARCHAR(10) NULL,
                app_version VARCHAR(40) NULL,
                first_seen_at DATETIME NOT NULL,
                last_seen_at DATETIME NOT NULL,
                logged_out_at DATETIME NULL,
                PRIMARY KEY (tenant_id, install_id),
                KEY idx_tai_install (install_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("tenant_app_installs:", e.message));
        // Fill it from the app activity already on record, so existing users show up straight away.
        await conn.query(`
            INSERT IGNORE INTO tenant_app_seen (tenant_id, first_seen_at, last_seen_at)
            SELECT t.id, MIN(al.created_at), MAX(al.created_at)
              FROM activity_logs al
             INNER JOIN tenants t ON t.id = COALESCE(al.tenant_id, al.guest_id)
             WHERE al.actor_type IN ('tenant','guest') AND al.user_agent LIKE 'Dart/%'
             GROUP BY t.id
        `).catch(e => console.error("tenant_app_seen backfill:", e.message));

        // Existing rows: use their last update as the best-known "last seen"
        await conn.query(`UPDATE tenant_devices SET last_seen_at = updated_at WHERE last_seen_at IS NULL AND is_active = 1`)
            .catch(e => console.error("tenant_devices backfill:", e.message));

        await conn.query(`
            CREATE TABLE IF NOT EXISTS electricity_meter_readings (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                bill_id INT NOT NULL,
                tenant_id INT NULL,
                pg_id INT NULL,
                room_id INT NULL,
                billing_month VARCHAR(7) NULL,
                meter_mode ENUM('single','dual') NOT NULL DEFAULT 'single',
                previous_reading DECIMAL(12,2) NULL,
                current_reading DECIMAL(12,2) NULL,
                units DECIMAL(12,2) NULL,
                inverter_previous_reading DECIMAL(12,2) NULL,
                inverter_current_reading DECIMAL(12,2) NULL,
                inverter_units DECIMAL(12,2) NULL,
                amount DECIMAL(10,2) NULL,
                recorded_by INT NULL,
                recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted_at DATETIME NULL,
                deleted_by INT NULL,
                UNIQUE KEY uq_emr_bill (bill_id),
                KEY idx_emr_tenant (tenant_id),
                KEY idx_emr_pg (pg_id),
                KEY idx_emr_room (room_id),
                KEY idx_emr_deleted (deleted_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("electricity_meter_readings:", e.message));

        // Backfill history from bills that already carry readings (one row per bill, never duplicated)
        await conn.query(`
            INSERT IGNORE INTO electricity_meter_readings
              (bill_id, tenant_id, pg_id, room_id, billing_month, meter_mode, previous_reading, current_reading, units,
               inverter_previous_reading, inverter_current_reading, inverter_units, amount, recorded_by, recorded_at)
            SELECT b.id, b.tenant_id, COALESCE(ff.pg_id, td.pg_id), b.room_id, b.billing_month, COALESCE(b.meter_mode,'single'),
                   b.previous_reading, b.current_reading, b.units_consumed,
                   b.inverter_previous_reading, b.inverter_current_reading, b.inverter_units,
                   b.electricity_amount, b.created_by, b.created_at
            FROM bills b
            LEFT JOIN tenant_details td ON td.tenant_id = b.tenant_id
            LEFT JOIN rooms rr ON rr.id = b.room_id
            LEFT JOIN floors ff ON ff.id = rr.floor_id
            WHERE b.deleted_at IS NULL AND b.current_reading IS NOT NULL
        `).catch(e => console.error("meter readings backfill:", e.message));


        // ---- messaging: cross-instance duplicate guard + smart links (WhatsApp / e-mail -> app screen) ----
        await conn.query(`
            CREATE TABLE IF NOT EXISTS notification_throttle (
                user_type VARCHAR(20) NOT NULL,
                user_id INT NOT NULL,
                kind VARCHAR(60) NOT NULL,
                last_sent_at DATETIME NOT NULL,
                PRIMARY KEY (user_type, user_id, kind)
            )
        `).catch(e => console.error("notification_throttle:", e.message));
        await conn.query(`
            CREATE TABLE IF NOT EXISTS message_dedup (
                dedup_hash CHAR(64) NOT NULL PRIMARY KEY,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_message_dedup_created (created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("message_dedup:", e.message));

        // what we have learned about each phone number (is it really on WhatsApp?) -> whatsapp.routing.js
        await conn.query(`
            CREATE TABLE IF NOT EXISTS whatsapp_numbers (
                e164 VARCHAR(20) NOT NULL PRIMARY KEY,
                last_inbound_at DATETIME NULL,
                last_verified_at DATETIME NULL,
                bad_at DATETIME NULL,
                bad_reason VARCHAR(200) NULL,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("whatsapp_numbers:", e.message));
        await conn.query(`ALTER TABLE message_deliveries ADD KEY idx_md_verify (channel, status, updated_at)`).catch(() => {});

        await conn.query(`
            CREATE TABLE IF NOT EXISTS short_links (
                code VARCHAR(16) NOT NULL PRIMARY KEY,
                user_id INT NULL,
                user_type VARCHAR(10) NULL,
                target VARCHAR(40) NOT NULL,
                params TEXT NULL,
                redirect_url VARCHAR(1000) NULL,
                allow_login TINYINT(1) NOT NULL DEFAULT 0,
                max_uses INT NOT NULL DEFAULT 20,
                uses INT NOT NULL DEFAULT 0,
                expires_at DATETIME NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                KEY idx_short_links_expires (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("short_links:", e.message));

        await addColumnIfMissing(conn, "messages", "expires_at", "expires_at DATETIME NULL").catch(() => {});
        // Set when a super admin resets someone's password: older sessions (tokens issued before it) stop working.
        await addColumnIfMissing(conn, "tenants", "password_changed_at", "password_changed_at DATETIME NULL").catch(() => {});
        await addColumnIfMissing(conn, "admins", "password_changed_at", "password_changed_at DATETIME NULL").catch(() => {});
        await addColumnIfMissing(conn, "maintenance_requests", "completion_reminder_at", "completion_reminder_at DATETIME NULL").catch(() => {});

        // Per-admin switches for WhatsApp/SMS/e-mail alerts (Settings -> Operations). Missing row = ON.
        await conn.query(`
            CREATE TABLE IF NOT EXISTS admin_notification_prefs (
                admin_id INT NOT NULL,
                notif_type VARCHAR(50) NOT NULL,
                enabled TINYINT(1) NOT NULL DEFAULT 1,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (admin_id, notif_type)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `).catch(e => console.error("admin_notification_prefs:", e.message));


        // Persistent broadcast campaigns + per-recipient delivery status.
        // Prevents identical resends without a time window, and records partial outcomes.
        await conn.query(`
            CREATE TABLE IF NOT EXISTS admin_notification_campaigns (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                fingerprint CHAR(64) NOT NULL,
                admin_id INT NOT NULL,
                recipient_type VARCHAR(20) NOT NULL,
                title VARCHAR(255) NOT NULL,
                message TEXT NOT NULL,
                send_push TINYINT(1) NOT NULL DEFAULT 1,
                send_email TINYINT(1) NOT NULL DEFAULT 0,
                link VARCHAR(500) NULL,
                recipient_count INT NOT NULL DEFAULT 0,
                status VARCHAR(20) NOT NULL DEFAULT 'running',
                force_new TINYINT(1) NOT NULL DEFAULT 0,
                parent_campaign_id BIGINT UNSIGNED NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at DATETIME NULL,
                UNIQUE KEY uq_anc_fingerprint (fingerprint),
                KEY idx_anc_admin_created (admin_id, created_at),
                KEY idx_anc_status (status)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `).catch(e => console.error("admin_notification_campaigns:", e.message));

        await conn.query(`
            CREATE TABLE IF NOT EXISTS admin_notification_campaign_recipients (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                campaign_id BIGINT UNSIGNED NOT NULL,
                tenant_id INT NOT NULL,
                in_app_status VARCHAR(20) NOT NULL DEFAULT 'pending',
                messaging_status VARCHAR(20) NOT NULL DEFAULT 'pending',
                messaging_channel VARCHAR(20) NULL,
                messaging_sid VARCHAR(64) NULL,
                error_message VARCHAR(500) NULL,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uq_ancr_campaign_tenant (campaign_id, tenant_id),
                KEY idx_ancr_tenant (tenant_id),
                KEY idx_ancr_msg_status (messaging_status)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `).catch(e => console.error("admin_notification_campaign_recipients:", e.message));

        await addColumnIfMissing(conn, "admin_notification_logs", "campaign_id", "campaign_id BIGINT UNSIGNED NULL").catch(() => {});
        try {
            await conn.query(`CREATE INDEX idx_anl_campaign ON admin_notification_logs (campaign_id)`);
        } catch (_) { /* index may already exist */ }


        console.log("✅ Admin console schema ready");
    } catch (error) {
        console.error("❌ Admin console schema setup failed:", error.message);
    } finally {
        conn.release();
    }
}

module.exports = ensureSchema;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
