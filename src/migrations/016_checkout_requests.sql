-- Checkout module: one ledger row per tenant departure.
-- Applied automatically at server start (src/config/checkout.schema.js) and by `npm run migrate`;
-- this file documents the change for manual runs. Safe to run more than once.

CREATE TABLE IF NOT EXISTS checkout_requests (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    tenant_id INT NOT NULL,
    tenant_name VARCHAR(150) NULL,
    tenant_email VARCHAR(255) NULL,
    tenant_phone VARCHAR(40) NULL,
    pg_id INT NULL,
    pg_name VARCHAR(150) NULL,
    room_id INT NULL,
    room_number VARCHAR(50) NULL,
    arrival_date DATE NULL,
    security_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
    source ENUM('tenant','admin') NOT NULL DEFAULT 'tenant',
    requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    requested_leaving_date DATE NOT NULL,
    tenant_reason VARCHAR(500) NULL,
    status ENUM('pending','approved','rejected','cancelled','completed') NOT NULL DEFAULT 'pending',
    approved_leaving_date DATE NULL,
    decided_by INT NULL,
    decided_by_name VARCHAR(150) NULL,
    decided_at DATETIME NULL,
    decision_note VARCHAR(500) NULL,
    cancelled_at DATETIME NULL,
    completed_at DATETIME NULL,
    actual_leaving_date DATE NULL,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 'checkouts' permission row for every non-super admin (off by default).
INSERT INTO admin_permissions (admin_id, module_name, can_view, can_add, can_edit, can_delete, can_message, can_export)
SELECT a.id, 'checkouts', 0, 0, 0, 0, 0, 0 FROM admins a
WHERE a.role <> 'super_admin'
  AND NOT EXISTS (SELECT 1 FROM admin_permissions ap WHERE ap.admin_id = a.id AND ap.module_name = 'checkouts');

-- New tenant notification types (checkout_approved, checkout_rejected) are added by checkout.schema.js.
