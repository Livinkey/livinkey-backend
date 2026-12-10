/**
 * Tenant self-service endpoints used by the mobile app:
 *   GET  /api/tenants/roommates   - who shares my room (only when I really have roommates)
 *   GET  /api/tenants/checkout/eligibility   (legacy, read-only - the checkout flow lives in checkout.controller.js)
 */
const db = require("../config/db");
const checkoutService = require("../services/checkout.service");

const loadMe = async (tenantId) => {
    const [rows] = await db.execute(
        `SELECT t.id, t.full_name, t.status, t.is_active, td.pg_id, td.room_id, r.room_number, p.name AS pg_name
         FROM tenants t
         LEFT JOIN tenant_details td ON td.tenant_id = t.id
         LEFT JOIN rooms r ON r.id = td.room_id
         LEFT JOIN pgs p ON p.id = td.pg_id
         WHERE t.id = ? LIMIT 1`, [tenantId]);
    return rows[0] || null;
};

exports.getRoommates = async (req, res) => {
    try {
        const me = await loadMe(req.tenant.id);
        if (!me || !me.room_id) return res.json({ success: true, data: { has_roommates: false, roommates: [] } });
        const [rows] = await db.execute(
            `SELECT t.id, t.full_name, t.email, t.country_code, t.phone, t.gender, t.nationality, td.arrival_date
             FROM tenant_details td
             INNER JOIN tenants t ON t.id = td.tenant_id
             WHERE td.room_id = ? AND td.pg_id = ? AND td.tenant_id <> ?
               AND t.role = 'tenant' AND t.is_active = 1
             ORDER BY t.full_name`, [me.room_id, me.pg_id, me.id]);
        // Only share what a roommate reasonably needs: no rent, documents, ID numbers or parent details.
        const roommates = rows.map(r => ({
            id: r.id,
            full_name: r.full_name,
            phone: r.phone ? `${r.country_code || ""} ${r.phone}`.trim() : null,
            email: r.email || null,
            gender: r.gender || null,
            nationality: r.nationality || null,
            arrival_date: r.arrival_date ? new Date(r.arrival_date).toISOString().slice(0, 10) : null
        }));
        return res.json({
            success: true,
            data: { has_roommates: roommates.length > 0, room_number: me.room_number, pg_name: me.pg_name, roommates }
        });
    } catch (e) {
        console.error("Roommates error:", e);
        return res.status(500).json({ success: false, message: "Could not load roommate details." });
    }
};

/**
 * Legacy endpoint for app builds released before the approval flow. It now reports that a checkout can only
 * happen after an approved request, so an old build can never skip the approval step.
 */
exports.checkoutEligibility = async (req, res) => {
    try {
        const me = await loadMe(req.tenant.id);
        if (!me) return res.status(404).json({ success: false, message: "Account not found." });
        const { due, bills } = await checkoutService.outstandingDues(db, me.id);
        return res.json({
            success: true,
            data: {
                can_checkout: false,
                requires_approval: true,
                outstanding_amount: due, unpaid_bills: bills,
                pg_name: me.pg_name, room_number: me.room_number
            }
        });
    } catch (e) {
        console.error("Checkout eligibility error:", e);
        return res.status(500).json({ success: false, message: "Could not check your account right now." });
    }
};
