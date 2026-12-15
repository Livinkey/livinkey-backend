/**
 * Developer role + developer console tables. Safe to run on every start (idempotent).
 *
 *  - admins.role  gets the value 'developer'
 *  - maintenance_windows   announcements / maintenance mode (times are epoch milliseconds, so no time-zone surprises)
 *  - developer_audit       who changed what in the developer console
 *  - system_env_overrides  settings saved from the UI (encrypted); created earlier at boot by env.store.js too
 *  - Optional: DEVELOPER_BOOTSTRAP_EMAIL promotes that admin account to developer when NO developer exists yet.
 */
const db = require("./db");

const q = async (sql, params = []) => { const [rows] = await db.query(sql, params); return rows; };

const ensureRoleEnum = async () => {
    const rows = await q(
        `SELECT COLUMN_TYPE AS t, IS_NULLABLE AS n FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins' AND COLUMN_NAME = 'role'`);
    if (!rows.length) return;
    const type = String(rows[0].t || "");
    if (/'developer'/.test(type)) return;
    if (/^enum/i.test(type)) {
        await q(`ALTER TABLE admins MODIFY COLUMN role ENUM('developer','super_admin','admin') CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL`);
        console.log("🛠️  admins.role now accepts 'developer'");
    }
};

const ensureTables = async () => {
    await q(`CREATE TABLE IF NOT EXISTS maintenance_windows (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(160) NOT NULL,
        message TEXT NULL,
        starts_at_ms BIGINT NOT NULL,
        ends_at_ms BIGINT NULL,
        announce_from_ms BIGINT NULL,
        targets VARCHAR(100) NOT NULL DEFAULT 'admin,tenant,guest,website',
        mode ENUM('block','banner') NOT NULL DEFAULT 'block',
        status ENUM('scheduled','ended','cancelled') NOT NULL DEFAULT 'scheduled',
        ended_at_ms BIGINT NULL,
        created_by INT NULL,
        created_by_name VARCHAR(120) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_mw_status (status, starts_at_ms)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await q(`CREATE TABLE IF NOT EXISTS developer_audit (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        admin_id INT NULL,
        admin_name VARCHAR(120) NULL,
        action VARCHAR(60) NOT NULL,
        target VARCHAR(190) NULL,
        detail TEXT NULL,
        ip_address VARCHAR(64) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_da_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

    await q(`CREATE TABLE IF NOT EXISTS system_env_overrides (
        env_key VARCHAR(80) NOT NULL PRIMARY KEY,
        value_enc MEDIUMTEXT NOT NULL,
        is_secret TINYINT(1) NOT NULL DEFAULT 0,
        updated_by INT NULL,
        updated_by_name VARCHAR(120) NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
};

const bootstrapDeveloper = async () => {
    const email = String(process.env.DEVELOPER_BOOTSTRAP_EMAIL || "").trim().toLowerCase();
    if (!email) return;
    const existing = await q(`SELECT COUNT(*) AS c FROM admins WHERE role = 'developer'`);
    if (Number(existing[0].c) > 0) return; // a developer already exists: the variable is ignored
    const rows = await q(`SELECT id, name FROM admins WHERE LOWER(email) = ? LIMIT 1`, [email]);
    if (!rows.length) { console.warn(`⚠️  DEVELOPER_BOOTSTRAP_EMAIL: no admin account with e-mail ${email}`); return; }
    await q(`UPDATE admins SET role = 'developer' WHERE id = ?`, [rows[0].id]);
    console.log(`👨‍💻 ${rows[0].name} (${email}) is now the Developer. You can remove DEVELOPER_BOOTSTRAP_EMAIL.`);
};

module.exports = async () => {
    await ensureRoleEnum();
    await ensureTables();
    await bootstrapDeveloper();
};
