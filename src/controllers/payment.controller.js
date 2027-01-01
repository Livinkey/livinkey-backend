// payment.controller.js
const billService = require("../services/bill.service");
const paymentService = require("../services/payment.service");
const db = require("../config/db");
const { generatePaymentReceipt } = require("../services/receipt.service");

/**
 * Generate payment link for a bill
 */
const generatePaymentLink = async (req, res) => {
    try {
        const { id } = req.params;
        
        const result = await billService.generateBillPaymentOptions(parseInt(id));
        
        return res.status(200).json({
            success: true,
            message: "Payment link generated successfully",
            data: result
        });
        
    } catch (error) {
        console.error("Generate Payment Link Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/**
 * Get payment status
 */
const getPaymentStatus = async (req, res) => {
    try {
        const { transactionId } = req.params;
        
        const connection = await db.getConnection();
        const [transactions] = await connection.execute(
            `SELECT * FROM payment_transactions WHERE gateway_order_id = ? OR id = ?`,
            [transactionId, transactionId]
        );
        connection.release();
        
        if (transactions.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Transaction not found"
            });
        }
        
        return res.status(200).json({
            success: true,
            data: transactions[0]
        });
        
    } catch (error) {
        console.error("Get Payment Status Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Webhook handler for payment gateways
 */
const handleWebhook = async (req, res) => {
    try {
        const { gateway } = req.params;
        const payload = req.body;
        
        const result = await paymentService.processWebhook(gateway, payload, { headers: req.headers, rawBody: req.rawBody });
        
        return res.status(200).json({
            success: true,
            message: "Webhook processed successfully",
            data: result
        });
        
    } catch (error) {
        // 200 = intentionally ignored event (do not make the gateway retry)
        if (error.status === 200) {
            return res.status(200).json({ success: true, message: "Event ignored" });
        }
        console.error("Webhook Handler Error:", error.message);
        return res.status(error.status || 500).json({
            success: false,
            message: error.status && error.status < 500 ? error.message : "Webhook could not be processed"
        });
    }
};

/**
 * Get payment history for a tenant - FIXED with proper joins
 */
const getPaymentHistory = async (req, res) => {
    try {
        const { tenantId } = req.params;
        
        if (!tenantId) {
            return res.status(400).json({
                success: false,
                message: "Tenant ID is required"
            });
        }

        const connection = await db.getConnection();
        
        // Get all transactions for this tenant with PG info
        const [transactions] = await connection.execute(
            `
            SELECT 
                pt.*,
                p.name as pg_name,
                r.room_number
            FROM payment_transactions pt
            LEFT JOIN bills b ON pt.bill_id = b.id
            LEFT JOIN tenant_details td ON b.tenant_id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE pt.tenant_id = ?
            ORDER BY pt.created_at DESC
            `,
            [tenantId]
        );
        
        // Get bill payments (manual payments added by admin)
        const [billPayments] = await connection.execute(
            `
            SELECT 
                bp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                p.name as pg_name,
                r.room_number
            FROM bill_payments bp
            INNER JOIN bills b ON bp.bill_id = b.id
            LEFT JOIN tenant_details td ON b.tenant_id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE (b.tenant_id = ? OR EXISTS (
                SELECT 1
                FROM bill_group_members bgm
                INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                WHERE bg.bill_id = b.id AND bgm.tenant_id = ?
            ))
            AND NOT EXISTS (
                SELECT 1
                FROM payment_proofs pp
                WHERE pp.bill_id = bp.bill_id
                  AND pp.transaction_id = bp.transaction_id
                  AND pp.status IN ('pending', 'verified')
            )
            ORDER BY bp.created_at DESC
            `,
            [tenantId, tenantId]
        );
        
        // Get cash payments
        const [cashPayments] = await connection.execute(
            `
            SELECT 
                cp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                p.name as pg_name,
                r.room_number,
                a.name as verified_by_name
            FROM cash_payments cp
            INNER JOIN bills b ON cp.bill_id = b.id
            LEFT JOIN tenant_details td ON b.tenant_id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            LEFT JOIN admins a ON cp.verified_by = a.id
            WHERE (b.tenant_id = ? OR EXISTS (
                SELECT 1
                FROM bill_group_members bgm
                INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                WHERE bg.bill_id = b.id AND bgm.tenant_id = ?
            ))
            ORDER BY cp.created_at DESC
            `,
            [tenantId, tenantId]
        );
        
        // Get payment proofs (shared by tenant)
        const [paymentProofs] = await connection.execute(
            `
            SELECT 
                pp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                p.name as pg_name,
                r.room_number
            FROM payment_proofs pp
            INNER JOIN bills b ON pp.bill_id = b.id
            LEFT JOIN tenant_details td ON b.tenant_id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE (pp.tenant_id = ? OR EXISTS (
                SELECT 1
                FROM bill_group_members bgm
                INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                WHERE bg.bill_id = pp.bill_id AND bgm.tenant_id = ?
            ))
            ORDER BY pp.created_at DESC
            `,
            [tenantId, tenantId]
        );
        
        // Get tenant info
        const [tenantInfo] = await connection.execute(
            `
            SELECT 
                t.id,
                t.full_name,
                t.email,
                t.phone,
                t.nationality,
                p.name as pg_name,
                r.room_number
            FROM tenants t
            LEFT JOIN tenant_details td ON t.id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE t.id = ?
            `,
            [tenantId]
        );
        
        connection.release();

        // Format the response with proper number parsing
        const response = {
            tenant: tenantInfo[0] || null,
            online_payments: billPayments.map(p => ({
                ...p,
                amount: parseFloat(p.amount) || 0,
                bill_total: parseFloat(p.bill_total) || 0,
                rent_amount: parseFloat(p.rent_amount) || 0,
                electricity_amount: parseFloat(p.electricity_amount) || 0,
                maintenance_amount: parseFloat(p.maintenance_amount) || 0,
                other_charges: parseFloat(p.other_charges) || 0,
                fine_amount: parseFloat(p.fine_amount) || 0
            })),
            cash_payments: cashPayments.map(p => ({
                ...p,
                amount: parseFloat(p.amount) || 0,
                bill_total: parseFloat(p.bill_total) || 0,
                rent_amount: parseFloat(p.rent_amount) || 0,
                electricity_amount: parseFloat(p.electricity_amount) || 0,
                maintenance_amount: parseFloat(p.maintenance_amount) || 0,
                other_charges: parseFloat(p.other_charges) || 0,
                fine_amount: parseFloat(p.fine_amount) || 0
            })),
            payment_proofs: paymentProofs.map(p => ({
                ...p,
                amount_paid: parseFloat(p.amount_paid) || 0,
                bill_total: parseFloat(p.bill_total) || 0,
                rent_amount: parseFloat(p.rent_amount) || 0,
                electricity_amount: parseFloat(p.electricity_amount) || 0,
                maintenance_amount: parseFloat(p.maintenance_amount) || 0,
                other_charges: parseFloat(p.other_charges) || 0,
                fine_amount: parseFloat(p.fine_amount) || 0
            })),
            transactions: transactions.map(t => ({
                ...t,
                amount: parseFloat(t.amount) || 0
            }))
        };
        
        return res.status(200).json({
            success: true,
            data: response
        });
        
    } catch (error) {
        console.error("Get Payment History Error:", error);
        return res.status(500).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/**
 * GET /payments/history?ids=1,2,3
 * The same online / cash / proof rows as getPaymentHistory, for up to 500 tenants
 * with three queries in total (the Payments page used to send one request per tenant).
 */
const getPaymentHistoryBulk = async (req, res) => {
    try {
        const ids = [...new Set(String(req.query.ids || "").split(",").map(Number).filter(n => Number.isInteger(n) && n > 0))];
        if (!ids.length || ids.length > 500) {
            return res.status(400).json({ success: false, message: "Send between 1 and 500 tenant ids." });
        }

        const BILL_COLUMNS = `b.total_amount as bill_total, b.billing_month, b.period_from, b.period_till,
                b.status as bill_status, b.rent_amount, b.electricity_amount, b.maintenance_amount,
                b.other_charges, b.fine_amount, b.sent_at as bill_date, b.valid_until as bill_due_date,
                p.name as pg_name, r.room_number`;
        const PLACE_JOINS = `LEFT JOIN tenant_details td ON b.tenant_id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id`;
        // (bill, tenant) pairs: the bill's own tenant plus everyone sharing its bill group
        const BILL_OWNERS = `(
                SELECT id AS bill_id, tenant_id AS owner_id FROM bills WHERE tenant_id IN (?)
                UNION
                SELECT bg.bill_id, bgm.tenant_id FROM bill_group_members bgm
                INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                WHERE bgm.tenant_id IN (?)
            ) o`;

        const [[billPayments], [cashPayments], [paymentProofs], [failedTransactions]] = await Promise.all([
            db.query(`
                SELECT bp.*, ${BILL_COLUMNS}, o.owner_id
                FROM ${BILL_OWNERS}
                INNER JOIN bills b ON b.id = o.bill_id
                INNER JOIN bill_payments bp ON bp.bill_id = b.id
                ${PLACE_JOINS}
                WHERE NOT EXISTS (
                    SELECT 1 FROM payment_proofs pp
                    WHERE pp.bill_id = bp.bill_id AND pp.transaction_id = bp.transaction_id
                      AND pp.status IN ('pending', 'verified')
                )
                ORDER BY bp.created_at DESC`, [ids, ids]),
            db.query(`
                SELECT cp.*, ${BILL_COLUMNS}, a.name as verified_by_name, o.owner_id
                FROM ${BILL_OWNERS}
                INNER JOIN bills b ON b.id = o.bill_id
                INNER JOIN cash_payments cp ON cp.bill_id = b.id
                ${PLACE_JOINS}
                LEFT JOIN admins a ON cp.verified_by = a.id
                ORDER BY cp.created_at DESC`, [ids, ids]),
            db.query(`
                SELECT pp.*, ${BILL_COLUMNS}, o.owner_id
                FROM (
                    SELECT id AS proof_id, tenant_id AS owner_id FROM payment_proofs WHERE tenant_id IN (?)
                    UNION
                    SELECT pp2.id, bgm.tenant_id FROM bill_group_members bgm
                    INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                    INNER JOIN payment_proofs pp2 ON pp2.bill_id = bg.bill_id
                    WHERE bgm.tenant_id IN (?)
                ) o
                INNER JOIN payment_proofs pp ON pp.id = o.proof_id
                INNER JOIN bills b ON pp.bill_id = b.id
                ${PLACE_JOINS}
                ORDER BY pp.created_at DESC`, [ids, ids]),
            // Gateway attempts that did not go through (successful ones are already in bill_payments)
            db.query(`
                SELECT pt.id, pt.bill_id, pt.tenant_id, pt.amount, pt.payment_type AS payment_method, pt.status,
                       COALESCE(pt.gateway_payment_id, pt.gateway_order_id) AS transaction_id, pt.created_at,
                       pt.tenant_id AS owner_id
                FROM payment_transactions pt
                WHERE pt.tenant_id IN (?) AND pt.status IN ('failed', 'cancelled')`, [ids])
        ]);

        const MONEY = ["bill_total", "rent_amount", "electricity_amount", "maintenance_amount", "other_charges", "fine_amount"];
        const data = {};
        ids.forEach(id => { data[id] = { online_payments: [], cash_payments: [], payment_proofs: [], transactions: [] }; });
        const add = (rows, key, amountField) => rows.forEach(({ owner_id, ...row }) => {
            [amountField, ...MONEY].forEach(f => { row[f] = parseFloat(row[f]) || 0; });
            data[owner_id]?.[key].push(row);
        });
        add(billPayments, "online_payments", "amount");
        add(cashPayments, "cash_payments", "amount");
        add(paymentProofs, "payment_proofs", "amount_paid");
        add(failedTransactions, "transactions", "amount");

        return res.json({ success: true, data });
    } catch (error) {
        console.error("Get Bulk Payment History Error:", error);
        return res.status(500).json({ success: false, message: "Could not load the payment history." });
    }
};

/**
 * ============================================================
 * NEW: Admin receipt viewing.
 *
 * The admin Payments page previously called the TENANT-only
 * `/tenant-payments/receipt/:type/:paymentId` route (protected by
 * tenantAuthMiddleware), which always rejected an admin's JWT with
 * 403 "Invalid user role". These admin-scoped equivalents let an
 * admin view/download the receipt for ANY tenant's payment, matching
 * the tenant version's HTML output exactly.
 * ============================================================
 */

const attachReceiptLedgerContext = async (connection, paymentData, type) => {
    if (!paymentData || (type === 'proof' && paymentData.status !== 'verified')) {
        return paymentData;
    }

    let ledgerId = null;

    if (type === 'online') {
        ledgerId = paymentData.id;
    }

    if (type === 'cash') {
        // Newer cash payments may have a corresponding bill_payments
        // ledger row. Legacy production cash payments may not. Both must
        // produce the same receipt/payment totals.
        const [rows] = await connection.execute(
            `SELECT id
             FROM bill_payments
             WHERE transaction_id = ? AND bill_id = ?
             LIMIT 1`,
            [`CASH-${paymentData.id}`, paymentData.bill_id]
        );
        ledgerId = rows[0]?.id || null;
    }

    if (type === 'proof') {
        const [rows] = await connection.execute(
            `SELECT id
             FROM bill_payments
             WHERE transaction_id = ? AND bill_id = ?
             LIMIT 1`,
            [paymentData.transaction_id, paymentData.bill_id]
        );
        ledgerId = rows[0]?.id || null;
    }

    let paymentDate = paymentData.payment_date || paymentData.created_at || new Date();

    if (ledgerId) {
        const [ledgerRows] = await connection.execute(
            `SELECT id, payment_date, amount
             FROM bill_payments
             WHERE id = ?
             LIMIT 1`,
            [ledgerId]
        );

        if (ledgerRows.length) {
            paymentDate = ledgerRows[0].payment_date;
            paymentData.payment_date = paymentDate;
        }
    }

    /*
     * IMPORTANT:
     * Do not use bills.paid_amount as "paid before this payment".
     * It is a running total and therefore gives incorrect receipt values.
     *
     * The live database contains legacy cash_payments rows that predate the
     * bill_payments ledger. Count verified cash directly, while excluding
     * CASH-<id> ledger rows from bill_payments to prevent double counting.
     */
    const [priorRows] = await connection.execute(
        `SELECT
            COALESCE((
                SELECT SUM(bp.amount)
                FROM bill_payments bp
                WHERE bp.bill_id = ?
                  AND LOWER(COALESCE(bp.payment_method,'')) <> 'cash'
                  AND (
                      bp.payment_date < ?
                      OR (bp.payment_date = ? AND bp.id < ?)
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM cash_payments cp
                      WHERE cp.bill_id = bp.bill_id
                        AND cp.status = 'verified'
                        AND bp.transaction_id = CONCAT('CASH-', cp.id)
                  )
            ), 0)
            +
            COALESCE((
                SELECT SUM(cp.amount)
                FROM cash_payments cp
                WHERE cp.bill_id = ?
                  AND cp.status = 'verified'
                  AND (
                      cp.payment_date < ?
                      OR (cp.payment_date = ? AND cp.id < ?)
                  )
            ), 0) AS paid_before_payment`,
        [
            paymentData.bill_id,
            paymentDate,
            paymentDate,
            Number(ledgerId || Number.MAX_SAFE_INTEGER),
            paymentData.bill_id,
            paymentDate,
            paymentDate,
            type === 'cash' ? Number(paymentData.id) : Number.MAX_SAFE_INTEGER
        ]
    );

    paymentData.paid_before_payment = Number(priorRows[0]?.paid_before_payment || 0);
    paymentData.payment_date = paymentDate;
    paymentData.paid_amount =
        paymentData.paid_before_payment +
        Number(paymentData.amount_paid ?? paymentData.amount ?? 0);

    return paymentData;
};

const _fetchReceiptData = async (type, paymentId) => {
    const connection = await db.getConnection();
    let paymentData = null;

    if (type === 'online') {
        const [rows] = await connection.execute(
            `
            SELECT 
                bp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                b.payment_qr,
                b.partial_payment_qr,
                b.admin_qr,
                b.electricity_meter_image,
                b.tenant_id as receipt_tenant_id,
                t.full_name as tenant_name,
                t.email as tenant_email,
                t.phone as tenant_phone,
                t.nationality,
                p.name as pg_name,
                r.room_number
            FROM bill_payments bp
            INNER JOIN bills b ON bp.bill_id = b.id
            INNER JOIN tenants t ON b.tenant_id = t.id
            LEFT JOIN tenant_details td ON t.id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE bp.id = ?
            `,
            [paymentId]
        );
        paymentData = rows[0];
    } else if (type === 'cash') {
        const [rows] = await connection.execute(
            `
            SELECT 
                cp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                b.payment_qr,
                b.partial_payment_qr,
                b.admin_qr,
                b.electricity_meter_image,
                b.tenant_id as receipt_tenant_id,
                t.full_name as tenant_name,
                t.email as tenant_email,
                t.phone as tenant_phone,
                t.nationality,
                p.name as pg_name,
                r.room_number,
                a.name as verified_by_name
            FROM cash_payments cp
            INNER JOIN bills b ON cp.bill_id = b.id
            INNER JOIN tenants t ON b.tenant_id = t.id
            LEFT JOIN tenant_details td ON t.id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            LEFT JOIN admins a ON cp.verified_by = a.id
            WHERE cp.id = ?
            `,
            [paymentId]
        );
        paymentData = rows[0];
    } else if (type === 'proof') {
        const [rows] = await connection.execute(
            `
            SELECT 
                pp.*,
                b.total_amount as bill_total,
                    b.billing_month,
                    b.period_from,
                    b.period_till,
                b.status as bill_status,
                b.rent_amount,
                b.electricity_amount,
                b.maintenance_amount,
                b.other_charges,
                b.fine_amount,
                b.sent_at as bill_date,
                b.valid_until as bill_due_date,
                b.payment_qr,
                b.partial_payment_qr,
                b.admin_qr,
                b.electricity_meter_image,
                pp.tenant_id as receipt_tenant_id,
                t.full_name as tenant_name,
                t.email as tenant_email,
                t.phone as tenant_phone,
                t.nationality,
                p.name as pg_name,
                r.room_number
            FROM payment_proofs pp
            INNER JOIN bills b ON pp.bill_id = b.id
            INNER JOIN tenants t ON pp.tenant_id = t.id
            LEFT JOIN tenant_details td ON t.id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE pp.id = ?
            `,
            [paymentId]
        );
        paymentData = rows[0];
    }

    if (paymentData) {
        await attachReceiptLedgerContext(connection, paymentData, type);
        if (type === 'proof') {
            const [allocationRows] = await connection.execute(
                `SELECT pa.*, b.billing_month, b.total_amount AS bill_total,
                        b.fine_amount, b.status AS bill_status, r.room_number
                 FROM payment_allocations pa
                 INNER JOIN bills b ON b.id=pa.bill_id
                 LEFT JOIN rooms r ON r.id=b.room_id
                 WHERE pa.payment_proof_id=?
                 ORDER BY pa.allocation_order ASC`,
                [paymentId]
            );
            paymentData.payment_allocations = allocationRows;
        }
    }
    connection.release();
    return paymentData;
};

/** Admin receipt = the very same PDF the tenant app gets. The old web page is only a fallback. */
const sendAdminReceipt = async (res, paymentData, type, paymentId, disposition) => {
    const fileName = `Livinkey-Receipt-${String(paymentId).replace(/[^\w-]/g, '')}`;
    res.setHeader('Cache-Control', 'no-store');
    try {
        const { renderPaymentReceiptPdf } = require("../services/payment.receipt.render");
        const pdf = await renderPaymentReceiptPdf(paymentData, type, paymentData.receipt_tenant_id);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${disposition}; filename="${fileName}.pdf"`);
        return res.send(pdf);
    } catch (pdfError) {
        console.error("Admin receipt PDF failed, sending HTML:", pdfError);
        res.setHeader('Content-Type', 'text/html');
        if (disposition === 'attachment') res.setHeader('Content-Disposition', `attachment; filename="${fileName}.html"`);
        return res.send(generatePaymentReceipt(paymentData, type));
    }
};

/**
 * View payment receipt (Admin - any tenant's payment)
 */
const getReceiptAdmin = async (req, res) => {
    try {
        const { type, paymentId } = req.params;

        if (!['online', 'cash', 'proof'].includes(type)) {
            return res.status(400).json({
                success: false,
                message: "Invalid payment type. Must be 'online', 'cash', or 'proof'"
            });
        }

        const paymentData = await _fetchReceiptData(type, paymentId);

        if (!paymentData) {
            return res.status(404).json({
                success: false,
                message: "Payment not found"
            });
        }
        if (type === 'proof' && paymentData.status !== 'verified') {
            return res.status(400).json({
                success: false,
                message: "A receipt is available only after the payment proof is verified."
            });
        }

        return await sendAdminReceipt(res, paymentData, type, paymentId, 'inline');

    } catch (error) {
        console.error("Get Receipt Admin Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Download payment receipt (Admin - any tenant's payment)
 */
const downloadReceiptAdmin = async (req, res) => {
    try {
        const { type, paymentId } = req.params;

        if (!['online', 'cash', 'proof'].includes(type)) {
            return res.status(400).json({
                success: false,
                message: "Invalid payment type. Must be 'online', 'cash', or 'proof'"
            });
        }

        const paymentData = await _fetchReceiptData(type, paymentId);

        if (!paymentData) {
            return res.status(404).json({
                success: false,
                message: "Payment not found"
            });
        }
        if (type === 'proof' && paymentData.status !== 'verified') {
            return res.status(400).json({
                success: false,
                message: "A receipt is available only after the payment proof is verified."
            });
        }

        return await sendAdminReceipt(res, paymentData, type, paymentId, 'attachment');

    } catch (error) {
        console.error("Download Receipt Admin Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

module.exports = {
    generatePaymentLink,
    getPaymentStatus,
    handleWebhook,
    getPaymentHistory,
    getPaymentHistoryBulk,
    getReceiptAdmin,
    downloadReceiptAdmin
};