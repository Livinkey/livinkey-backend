/**
 * Idempotent schema bootstrap for the Checkout module.
 *
 *   - checkout_requests  : the single ledger for every tenant departure
 *                          (request -> decision -> checkout -> deposit refund)
 *   - 'checkouts' permission row for every non-super admin (off by default)
 *   - tenant_notifications.type enum widened for the new checkout events
 *   - one-time back-fill of tenants that were checked out before this module existed
 *
 * Safe to run on every start / from scripts/migrate.js. Never drops or rewrites business data.
 */
const db = require("./db");

const TENANT_NOTIFICATION_ENUM = [
    "admin_message", "bill", "bill_created", "bill_fine_adjusted", "bill_fine_applied", "bill_overdue",
    "bill_paid", "bill_partially_paid", "checkout_approved", "checkout_rejected",
    "document", "document_approved", "document_rejected", "document_reminder", "efrro_expiry", "feedback",
    "feedback_submitted", "maintenance", "maintenance_completed", "maintenance_created", "maintenance_started",
    "payment", "payment_proof_rejected", "payment_proof_verified", "payment_reminder", "stay_expiry"
];

async function createCheckoutSchema() {
    const conn = await db.getConnection();
    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS checkout_requests (
                id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                tenant_id INT NOT NULL,

                -- Snapshot so the ledger survives a later permanent delete of the tenant
                tenant_name VARCHAR(150) NULL,
                tenant_email VARCHAR(255) NULL,
                tenant_phone VARCHAR(40) NULL,
                pg_id INT NULL,
                pg_name VARCHAR(150) NULL,
                room_id INT NULL,
                room_number VARCHAR(50) NULL,
                arrival_date DATE NULL,
                security_fee DECIMAL(10,2) NOT NULL DEFAULT 0,

                -- Request
                source ENUM('tenant','admin') NOT NULL DEFAULT 'tenant',
                requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                requested_leaving_date DATE NOT NULL,
                tenant_reason VARCHAR(500) NULL,

                -- Decision
                status ENUM('pending','approved','rejected','cancelled','completed') NOT NULL DEFAULT 'pending',
                approved_leaving_date DATE NULL,
                decided_by INT NULL,
                decided_by_name VARCHAR(150) NULL,
                decided_at DATETIME NULL,
                decision_note VARCHAR(500) NULL,
                cancelled_at DATETIME NULL,

                -- Checkout (performed by the tenant; admin override is recorded as source='admin')
                completed_at DATETIME NULL,
                actual_leaving_date DATE NULL,

                -- Security deposit (returned by the property team, any payment method)
                refund_status ENUM('not_due','pending','refunded') NOT NULL DEFAULT 'not_due',
                deduction_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
                deduction_note VARCHAR(255) NULL,
                refund_amount DECIMAL(10,2) NULL,
                refunded_at DATETIME NULL,
                refunded_by INT NULL,
                refunded_by_name VARCHAR(150) NULL,

                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

                KEY idx_cr_tenant (tenant_id, status),
                KEY idx_cr_status (status, requested_at),
                KEY idx_cr_leaving (approved_leaving_date),
                KEY idx_cr_pg (pg_id),
                KEY idx_cr_refund (refund_status)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);

        // Departures whose record an admin permanently deleted (so the back-fill below leaves them deleted).
        await conn.query(`
            CREATE TABLE IF NOT EXISTS checkout_deleted (
                tenant_id INT NOT NULL PRIMARY KEY,
                deleted_at DATETIME NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);

        // Admin permission row: off by default for every non-super admin.
        await conn.query(`
            INSERT INTO admin_permissions (admin_id, module_name, can_view, can_add, can_edit, can_delete, can_message, can_export)
            SELECT a.id, 'checkouts', 0, 0, 0, 0, 0, 0 FROM admins a
            WHERE a.role <> 'super_admin'
              AND NOT EXISTS (SELECT 1 FROM admin_permissions ap WHERE ap.admin_id = a.id AND ap.module_name = 'checkouts')
        `).catch(e => console.error("checkouts permission seed:", e.message));

        // Tenant notification types used by the checkout flow.
        const enumSql = TENANT_NOTIFICATION_ENUM.map(v => `'${v}'`).join(",");
        await conn.query(`ALTER TABLE tenant_notifications MODIFY COLUMN type ENUM(${enumSql}) NOT NULL`)
            .catch(e => console.error("tenant_notifications enum (checkout):", e.message));

        // One-time back-fill: tenants checked out before this module existed get a ledger row, so the
        // Checkouts module shows the complete history. Deposit status is unknown for them -> 'not_due'.
        await conn.query(`
            INSERT INTO checkout_requests
                (tenant_id, tenant_name, tenant_email, tenant_phone, pg_id, pg_name, room_id, room_number, arrival_date,
                 security_fee, source, requested_at, requested_leaving_date, tenant_reason, status,
                 approved_leaving_date, completed_at, actual_leaving_date, refund_status)
            SELECT t.id, t.full_name, COALESCE(t.original_email, t.email),
                   TRIM(CONCAT(COALESCE(t.country_code,''), ' ', COALESCE(t.original_phone, t.phone))),
                   td.pg_id, p.name, td.room_id, r.room_number, td.arrival_date,
                   COALESCE(td.security_fee, 0),
                   CASE WHEN t.archived_by IS NULL THEN 'tenant' ELSE 'admin' END,
                   COALESCE(t.archived_at, t.checkout_date, t.updated_at),
                   COALESCE(t.checkout_date, DATE(t.archived_at), DATE(t.updated_at)),
                   t.archive_reason, 'completed',
                   COALESCE(t.checkout_date, DATE(t.archived_at), DATE(t.updated_at)),
                   COALESCE(t.archived_at, t.checkout_date, t.updated_at),
                   COALESCE(t.checkout_date, DATE(t.archived_at), DATE(t.updated_at)),
                   'not_due'
            FROM tenants t
            LEFT JOIN tenant_details td ON td.tenant_id = t.id
            LEFT JOIN pgs p ON p.id = td.pg_id
            LEFT JOIN rooms r ON r.id = td.room_id
            WHERE t.status = 'checked_out' AND t.role = 'tenant'
              AND NOT EXISTS (SELECT 1 FROM checkout_requests c WHERE c.tenant_id = t.id)
              AND NOT EXISTS (SELECT 1 FROM checkout_deleted x WHERE x.tenant_id = t.id
                              AND x.deleted_at >= COALESCE(t.archived_at, t.checkout_date, '1970-01-02'))
        `).catch(e => console.error("checkout back-fill:", e.message));
    } finally {
        conn.release();
    }
}

// Run once per process, even when several callers ask at start-up (the back-fill must not run twice at once).
let ready = null;
module.exports = () => {
    if (!ready) ready = createCheckoutSchema().catch((e) => { ready = null; throw e; });
    return ready;
};
