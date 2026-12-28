/**
 * Checkout endpoints.
 *
 * Tenant (mobile app, tenant token) - mounted by routes/tenant.routes.js under /api/tenants/checkout:
 *   GET    /status      everything the app needs to render the checkout screen
 *   POST   /request     { leaving_date: 'YYYY-MM-DD', reason? }   (>= 1 month ahead)
 *   POST   /cancel      withdraw a pending / approved request
 *   POST   /            complete the checkout (only after approval, on/after the leaving date, no dues)
 *
 * Admin (admin token, "checkouts" permission) - routes/checkout.routes.js under /api/checkouts:
 *   GET    /            ledger (filters: status, pg_id, source, refund_status, year, month, search)
 *   GET    /stats       pipeline counters, deposit totals, 12-month trend, upcoming departures
 *   GET    /:id         one record
 *   POST   /:id/approve { leaving_date?, note? }
 *   POST   /:id/reject  { reason }            (reason required)
 *   POST   /:id/refund  { deduction_amount?, deduction_note? }   (security deposit returned, any payment method)
 */
const service = require("../services/checkout.service");

const fail = (res, e, fallback) => {
    if (e instanceof service.CheckoutError) {
        return res.status(e.status).json({
            success: false, message: e.message,
            ...(e.code ? { code: e.code } : {}), ...(e.extra || {})
        });
    }
    console.error(`${fallback}:`, e);
    return res.status(500).json({ success: false, message: fallback });
};

/* ---------------- tenant ---------------- */

exports.tenantStatus = async (req, res) => {
    try {
        return res.json({ success: true, data: await service.getTenantStatus(req.tenant.id) });
    } catch (e) { return fail(res, e, "Could not load your checkout details right now."); }
};

exports.tenantRequest = async (req, res) => {
    try {
        const row = await service.requestCheckout(req.tenant.id, {
            leaving_date: req.body?.leaving_date, reason: req.body?.reason
        });
        return res.status(201).json({
            success: true,
            message: "Checkout request sent. The property team will review it and you will be notified.",
            data: row
        });
    } catch (e) { return fail(res, e, "Could not send your checkout request."); }
};

exports.tenantCancel = async (req, res) => {
    try {
        await service.cancelRequest(req.tenant.id);
        return res.json({ success: true, message: "Your checkout request has been withdrawn." });
    } catch (e) { return fail(res, e, "Could not withdraw your request."); }
};

exports.tenantComplete = async (req, res) => {
    try {
        if (req.body?.confirm !== true) {
            return res.status(400).json({ success: false, message: "Please confirm that you want to check out." });
        }
        const row = await service.completeByTenant(req.tenant.id);
        const fee = Number(row.security_fee || 0);
        return res.json({
            success: true,
            message: row.refund_status === "pending" && fee > 0
                ? `You have checked out successfully. Your room's security of ₹${fee.toLocaleString("en-IN")}${row.security_shared_with ? " (one amount for the whole room, returned once)" : ""} will be returned by the property team, by cash, UPI, bank transfer or another method. Thank you for staying with us!`
                : row.refund_status === "refunded"
                    ? "You have checked out successfully. Your room's security has already been returned. Thank you for staying with us!"
                    : "You have checked out successfully. Thank you for staying with us!",
            data: { security_fee: row.refund_status === "pending" ? fee : 0 }
        });
    } catch (e) { return fail(res, e, "Could not complete your checkout."); }
};

/* ---------------- admin ---------------- */

exports.list = async (req, res) => {
    try {
        const data = await service.list(req.query || {});
        return res.json({ success: true, count: data.length, data });
    } catch (e) { return fail(res, e, "Could not load checkouts."); }
};

exports.stats = async (req, res) => {
    try {
        const s = await service.stats();
        const num = (v) => Number(v || 0);
        const data = {
            ...s,
            ...Object.fromEntries([
                "pending", "approved", "completed", "rejected", "cancelled", "departing_30d", "overdue_departures",
                "refunds_pending", "refunds_pending_amount", "refunded_total", "deducted_total", "completed_this_month", "total"
            ].map(k => [k, num(s[k])])),
            monthly: (s.monthly || []).map(m => ({ month: m.month, requested: num(m.requested), left_count: num(m.left_count) }))
        };
        return res.json({ success: true, data });
    } catch (e) { return fail(res, e, "Could not load checkout statistics."); }
};

exports.getOne = async (req, res) => {
    try {
        const row = await service.getById(req.params.id);
        if (!row) return res.status(404).json({ success: false, message: "Checkout record not found." });
        return res.json({ success: true, data: row });
    } catch (e) { return fail(res, e, "Could not load this checkout."); }
};

exports.remove = async (req, res) => {
    try {
        if (req.body?.confirm !== "DELETE") {
            return res.status(400).json({ success: false, message: "Please confirm the permanent delete." });
        }
        const data = await service.deleteRecords(req.body);
        const kept = data.skipped ? ` ${data.skipped} open or unreturned-deposit record(s) were kept.` : "";
        return res.json({ success: true, message: `${data.deleted} checkout record(s) permanently deleted.${kept}`, data });
    } catch (e) { return fail(res, e, "Could not delete these records."); }
};

exports.approve = async (req, res) => {
    try {
        const row = await service.approve(req.params.id, req.admin, {
            leaving_date: req.body?.leaving_date, note: req.body?.note
        });
        return res.json({ success: true, message: "Checkout approved. The tenant has been notified.", data: row });
    } catch (e) { return fail(res, e, "Could not approve this request."); }
};

exports.reject = async (req, res) => {
    try {
        const row = await service.reject(req.params.id, req.admin, { reason: req.body?.reason });
        return res.json({ success: true, message: "Checkout rejected. The tenant has been notified with your reason.", data: row });
    } catch (e) { return fail(res, e, "Could not reject this request."); }
};

exports.refund = async (req, res) => {
    try {
        const row = await service.recordRefund(req.params.id, req.admin, {
            deduction_amount: req.body?.deduction_amount, deduction_note: req.body?.deduction_note
        });
        return res.json({ success: true, message: "Room security marked as returned.", data: row });
    } catch (e) { return fail(res, e, "Could not record the deposit return."); }
};
