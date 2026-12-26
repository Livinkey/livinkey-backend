"use strict";
/**
 * Admin endpoints for a tenant's rent payments.
 *   GET    /api/tenants/:id/rent-payments               list + paid window + warnings
 *   POST   /api/tenants/:id/rent-payments               record a NEW payment
 *   PUT    /api/tenants/:id/rent-payments/:paymentId    correct an admin-recorded payment
 *   DELETE /api/tenants/:id/rent-payments/:paymentId    void an admin-recorded payment
 * All the rules live in services/rent.payment.service.js.
 */
const RentPayments = require("../services/rent.payment.service");
const ActivityService = require("../services/activity.log.service");

const fail = (res, error, fallback) => {
    if (error && error.name === "RentPaymentError") {
        return res.status(error.status).json({
            success: false,
            message: error.message,
            code: error.code,
            ...(error.details ? { details: error.details } : {})
        });
    }
    console.error(fallback, error);
    return res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
};

const tenantIdOf = (req) => {
    const id = parseInt(req.params.id, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
};
const paymentIdOf = (req) => {
    const id = parseInt(req.params.paymentId, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
};

const audit = (req, action, tenantId, billId, metadata) =>
    ActivityService.adminAction(req, action, "payments", { tenantId, entityType: "bill", entityId: billId, metadata }).catch(() => {});

const list = async (req, res) => {
    try {
        const tenantId = tenantIdOf(req);
        if (!tenantId) return res.status(400).json({ success: false, message: "Invalid tenant id." });
        const data = await RentPayments.listTenantPayments(tenantId);
        return res.json({ success: true, data });
    } catch (e) { return fail(res, e, "List rent payments error:"); }
};

const record = async (req, res) => {
    try {
        const tenantId = tenantIdOf(req);
        if (!tenantId) return res.status(400).json({ success: false, message: "Invalid tenant id." });
        const result = await RentPayments.recordPayment({ tenantId, adminId: req.admin.id, input: req.body || {} });
        if (!result.duplicate) {
            audit(req, "tenant_payment_recorded", tenantId, result.bill_id, {
                payment_id: result.payment_id, scope: result.input.scope, amount: result.input.amount, paid_from: result.input.paid_from,
                paid_till: result.input.paid_till, overlap_confirmed: result.input.allow_overlap
            });
        }
        const data = await RentPayments.listTenantPayments(tenantId);
        return res.status(result.duplicate ? 200 : 201).json({
            success: true,
            duplicate: !!result.duplicate,
            message: result.duplicate ? "This payment was already recorded."
                : result.input.scope === "room" ? `Shared room payment recorded for ${result.recipients.length} tenants.`
                : result.input.scope === "split" ? `Recorded ${result.recipients.length} separate rent payments.`
                : "Rent payment recorded.",
            data
        });
    } catch (e) { return fail(res, e, "Record rent payment error:"); }
};

const correct = async (req, res) => {
    try {
        const tenantId = tenantIdOf(req);
        const paymentId = paymentIdOf(req);
        if (!tenantId || !paymentId) return res.status(400).json({ success: false, message: "Invalid request." });
        const result = await RentPayments.correctPayment({ tenantId, paymentId, adminId: req.admin.id, input: req.body || {} });
        audit(req, "tenant_payment_corrected", tenantId, result.bill_id, { payment_id: paymentId, reason: result.reason, amount: req.body && req.body.amount, paid_from: req.body && req.body.paid_from, paid_till: req.body && req.body.paid_till });
        const data = await RentPayments.listTenantPayments(tenantId);
        return res.json({ success: true, message: "Payment corrected.", data });
    } catch (e) { return fail(res, e, "Correct rent payment error:"); }
};

const voidIt = async (req, res) => {
    try {
        const tenantId = tenantIdOf(req);
        const paymentId = paymentIdOf(req);
        if (!tenantId || !paymentId) return res.status(400).json({ success: false, message: "Invalid request." });
        const result = await RentPayments.voidPayment({ tenantId, paymentId, adminId: req.admin.id, reason: req.body && req.body.reason });
        audit(req, "tenant_payment_voided", tenantId, result.bill_id, { payment_id: paymentId, reason: result.reason });
        const data = await RentPayments.listTenantPayments(tenantId);
        return res.json({ success: true, message: "Payment voided.", data });
    } catch (e) { return fail(res, e, "Void rent payment error:"); }
};

module.exports = { list, record, correct, void: voidIt };
