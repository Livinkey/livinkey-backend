/**
 * Idempotent performance indexes. Adds an index only when the table + columns exist
 * and no index already starts with those columns. Never drops or alters data.
 */
const db = require("./db");

const INDEXES = [
    // public site / guest app: PG list & details
    ["pg_images", "idx_pg_images_pg_order", ["pg_id", "display_order"]],
    ["rooms", "idx_rooms_floor_active", ["floor_id", "is_active"]],
    ["floors", "idx_floors_pg_deleted", ["pg_id", "deleted_at"]],
    ["pgs", "idx_pgs_active", ["is_active"]],
    ["pg_amenities", "idx_pg_amenities_pg_name", ["pg_id", "amenity_name"]],
    // notifications badge/list (polled constantly by the apps)
    ["tenant_notifications", "idx_tn_tenant_read_created", ["tenant_id", "is_read", "created_at"]],
    ["guest_notifications", "idx_gn_guest_read_created", ["guest_id", "is_read", "created_at"]],
    ["admin_notifications", "idx_an_admin_read_created", ["admin_id", "is_read", "created_at"]],
    // dashboards / lists
    ["tenants", "idx_tenants_role_active", ["role", "is_active"]],
    ["tenant_devices", "idx_td_tenant_active", ["tenant_id", "is_active"]],
    ["maintenance_requests", "idx_mr_tenant_status", ["tenant_id", "status"]],
    ["payment_proofs", "idx_pp_tenant_status", ["tenant_id", "status"]],
    ["tenant_documents", "idx_tdoc_tenant_deleted", ["tenant_id", "deleted_at"]],
    ["activity_logs", "idx_activity_actor_created", ["actor_type", "created_at"]]
];

async function ensureIndexes() {
    for (const [table, name, cols] of INDEXES) {
        try {
            const [colRows] = await db.query(
                `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [table]);
            const have = new Set(colRows.map(r => r.COLUMN_NAME));
            if (!have.size || !cols.every(c => have.has(c))) continue;

            const [idxRows] = await db.query(
                `SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [table]);
            const byName = {};
            for (const r of idxRows) (byName[r.INDEX_NAME] = byName[r.INDEX_NAME] || []).push(r.COLUMN_NAME);
            const covered = Object.values(byName).some(list => cols.every((c, i) => list[i] === c));
            if (covered) continue;

            await db.query(`ALTER TABLE \`${table}\` ADD INDEX \`${name}\` (${cols.map(c => `\`${c}\``).join(", ")})`);
            console.log(`⚡ Added index ${name} on ${table}(${cols.join(", ")})`);
        } catch (e) {
            console.warn(`Index ${name} skipped: ${e.message}`);
        }
    }
}

module.exports = ensureIndexes;
