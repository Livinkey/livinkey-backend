#!/usr/bin/env node
/**
 * Make an existing admin account the Developer (or change it back).
 *
 *   node scripts/make-developer.js you@example.com            -> becomes developer
 *   node scripts/make-developer.js you@example.com super_admin -> back to super admin
 *
 * Run it on the server (or locally with the live DB_* values in .env). The account must already exist.
 * Alternative without a script: set DEVELOPER_BOOTSTRAP_EMAIL=you@example.com in the server's environment and
 * restart once – it only works while NO developer exists.
 */
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const mysql = require("mysql2/promise");

(async () => {
    const email = String(process.argv[2] || "").trim().toLowerCase();
    const role = String(process.argv[3] || "developer");
    if (!email || !["developer", "super_admin", "admin"].includes(role)) {
        console.error("Usage: node scripts/make-developer.js <email> [developer|super_admin|admin]");
        process.exit(1);
    }
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_NAME
    });
    try {
        await conn.query(`ALTER TABLE admins MODIFY COLUMN role ENUM('developer','super_admin','admin') CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL`);
        const [rows] = await conn.query("SELECT id, name, role FROM admins WHERE LOWER(email) = ? LIMIT 1", [email]);
        if (!rows.length) { console.error(`No admin account with e-mail ${email}`); process.exit(2); }
        await conn.query("UPDATE admins SET role = ? WHERE id = ?", [role, rows[0].id]);
        console.log(`✅ ${rows[0].name} (${email}): ${rows[0].role} -> ${role}. Sign out and in again.`);
    } finally { await conn.end(); }
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });
