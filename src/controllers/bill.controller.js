const billService = require("../services/bill.service");
const Electricity = require("../services/electricity.service");

const createBill = async (req, res) => {
    try {
        const {
            tenant_id,
            tenant_ids,
            rent_amount,
            electricity_amount,
            maintenance_amount,
            other_charges,
            other_charges_note,
            billing_month,
            payment_details_source,
            payment_bank_name,
            payment_account_holder_name,
            payment_account_number,
            payment_ifsc_code,
            payment_upi_id,
            bill_mode,
            pg_id,
            room_id,
            previous_reading,
            current_reading,
            inverter_previous_reading,
            inverter_current_reading,
            rent_excluded_tenant_ids,
            rent_override_tenant_ids
        } = req.body;

        // undefined = "decide automatically"; an array = the admin's choice
        const idList = (value) => {
            if (value === undefined || value === null || value === "") return undefined;
            let list = value;
            if (typeof list === "string") {
                try { list = JSON.parse(list); } catch (_) { list = list.split(","); }
            }
            return (Array.isArray(list) ? list : [list]).map(Number).filter(Number.isInteger);
        };

        let selectedTenantIds = [];
        if (tenant_ids) {
            if (Array.isArray(tenant_ids)) selectedTenantIds = tenant_ids;
            else {
                try { selectedTenantIds = JSON.parse(tenant_ids); }
                catch (_) { selectedTenantIds = String(tenant_ids).split(','); }
            }
        }
        if (!selectedTenantIds.length && tenant_id) selectedTenantIds = [tenant_id];

        if (!selectedTenantIds.length) {
            return res.status(400).json({
                success: false,
                message: "At least one tenant is required"
            });
        }

        const billData = {
            rent_amount: parseFloat(rent_amount || 0),
            rent_excluded_tenant_ids: idList(rent_excluded_tenant_ids),
            rent_override_tenant_ids: idList(rent_override_tenant_ids),
            electricity_amount: parseFloat(electricity_amount || 0),
            maintenance_amount: parseFloat(maintenance_amount || 0),
            other_charges: parseFloat(other_charges || 0),
            other_charges_note: other_charges_note || null,
            billing_month: billing_month || null,
            payment_details_source: payment_details_source || 'pg',
            payment_bank_name: payment_bank_name?.trim() || null,
            payment_account_holder_name: payment_account_holder_name?.trim() || null,
            payment_account_number: payment_account_number?.trim() || null,
            payment_ifsc_code: payment_ifsc_code?.trim() || null,
            payment_upi_id: payment_upi_id?.trim() || null,
            created_by: req.admin.id,
            admin_name: req.admin.name || req.admin.full_name || 'Admin',
            pg_id: pg_id ? Number(pg_id) : null,
            room_id: room_id ? Number(room_id) : null,
            bill_mode: ['group','full','full_bill'].includes(String(bill_mode || '').toLowerCase()) ? 'group' : 'individual'
        };

        // Meter readings -> amount. The server recomputes the amount from the PG's
        // electricity formula so the figure can never be tampered with by a client.
        const hasReadings = previous_reading !== undefined && previous_reading !== '' && current_reading !== undefined && current_reading !== '';
        if (hasReadings) {
            const resolvedPg = await Electricity.resolvePgId({ pgId: billData.pg_id, roomId: billData.room_id, tenantIds: selectedTenantIds });
            const tariff = resolvedPg ? await Electricity.getSettings(resolvedPg) : null;
            if (!tariff || !tariff.configured || !tariff.is_active) {
                return res.status(400).json({ success: false, message: "No electricity formula is set for this PG yet. Ask a Super Admin to set it, or enter the amount manually." });
            }
            // Two-meter PGs (main + inverter) need all four readings.
            const calc = Electricity.calculate(tariff, previous_reading, current_reading, {
                inverterPrevious: inverter_previous_reading, inverterCurrent: inverter_current_reading
            });
            billData.electricity_amount = calc.total;
            billData.meter_mode = calc.meter_mode;
            billData.previous_reading = calc.previous;
            billData.current_reading = calc.current;
            billData.main_units = calc.main_units;
            if (calc.meter_mode === "dual") {
                billData.inverter_previous_reading = calc.inverter_previous;
                billData.inverter_current_reading = calc.inverter_current;
                billData.inverter_units = calc.inverter_units;
            }
            billData.units_consumed = calc.units;
            billData.electricity_rate = calc.effective_rate;
            billData.electricity_breakdown = JSON.stringify({ ...calc, tariff_mode: tariff.billing_mode });
        }

        const files = {
            meterImage: req.files?.meterImage || [],
            paymentQr: req.files?.paymentQr || []
        };

        const result = await billService.createBillsForTenants(selectedTenantIds, billData, files);

        const noCharge = result.skipped_count ? ` ${result.skipped_count} tenant(s) had nothing to pay, so no bill was sent to them.` : "";
        return res.status(201).json({
            success: true,
            message: (result.failed_count
                ? `Bills created for ${result.created_count} tenant(s); ${result.failed_count} tenant(s) failed.`
                : `Bills created and sent successfully to ${result.created_count} tenant(s).`) + noCharge,
            data: result
        });

    } catch (error) {
        console.error("Create Bill Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/** GET /bills/rent-status?room_id=&billing_month= - who in the room has already paid this month's rent. */
const getRentStatus = async (req, res) => {
    try {
        const data = await billService.getRoomRentStatus(parseInt(req.query.room_id, 10), String(req.query.billing_month || ""));
        return res.status(200).json({ success: true, data });
    } catch (error) {
        console.error("Rent status error:", error);
        return res.status(400).json({ success: false, message: error.message || "Could not check the rent status." });
    }
};

const getUnpaidTenants = async (req, res) => {
    try {
        const tenants = await billService.getUnpaidTenants();

        return res.status(200).json({
            success: true,
            count: tenants.length,
            data: tenants
        });

    } catch (error) {
        console.error("Get Unpaid Tenants Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getBills = async (req, res) => {
    try {
        const { status, tenant_id, search, pg_id } = req.query;

        const bills = await billService.getBills({
            status,
            tenant_id: tenant_id ? parseInt(tenant_id) : null,
            search,
            pg_id: pg_id ? parseInt(pg_id) : null
        });

        return res.status(200).json({
            success: true,
            count: bills.length,
            data: bills
        });

    } catch (error) {
        console.error("Get Bills Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getBillById = async (req, res) => {
    try {
        const { id } = req.params;
        const bill = await billService.getBillById(id);

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "Bill not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: bill
        });

    } catch (error) {
        console.error("Get Bill By ID Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getBillsByTenant = async (req, res) => {
    try {
        const { tenantId } = req.params;
        const bills = await billService.getBillsByTenant(tenantId);

        return res.status(200).json({
            success: true,
            count: bills.length,
            data: bills
        });

    } catch (error) {
        console.error("Get Bills By Tenant Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const getBillStats = async (req, res) => {
    try {
        const { pg_id } = req.query;
        const stats = await billService.getBillStats({
            pg_id: pg_id ? parseInt(pg_id) : null
        });

        return res.status(200).json({
            success: true,
            data: stats
        });

    } catch (error) {
        console.error("Get Bill Stats Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const processDelayedPayments = async (req, res) => {
    try {
        const processedCount = await billService.processDelayedPayments();

        return res.status(200).json({
            success: true,
            message: `Processed ${processedCount} delayed bill(s)`,
            processed_count: processedCount
        });

    } catch (error) {
        console.error("Process Delayed Payments Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * FIXED: addPayment - Now requires paid_from, paid_till, AND payment proof
 */
const addPayment = async (req, res) => {
    try {
        const { id } = req.params;
        const { amount, payment_method, transaction_id, is_partial, paid_from, paid_till } = req.body;

        if (!amount || amount <= 0) {
            return res.status(400).json({
                success: false,
                message: "Valid payment amount is required"
            });
        }

        // Paid from / till are mandatory only when the bill carries rent
        if ((!paid_from || !paid_till) && await billService.billHasRent(parseInt(id, 10))) {
            return res.status(400).json({
                success: false,
                message: "Paid from and paid till dates are required"
            });
        }

        // ✅ FIXED: Require proof for admin-added payments
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Payment proof screenshot is required"
            });
        }

        const payment = await billService.addPayment(
            parseInt(id),
            {
                amount: parseFloat(amount),
                payment_method: payment_method || 'qr_code',
                transaction_id: transaction_id || null,
                is_partial: is_partial === true || is_partial === 'true' ? 1 : 0,
                created_by: req.admin.id,
                paid_from: paid_from,
                paid_till: paid_till
            }
        );

        return res.status(201).json({
            success: true,
            message: "Payment recorded successfully",
            data: payment
        });

    } catch (error) {
        console.error("Add Payment Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

const sendCustomMessage = async (req, res) => {
    try {
        const { id } = req.params;
        const { subject, message } = req.body;
        // "app" = in-app notification, "external" = WhatsApp with e-mail fallback, "both".
        // Older clients send nothing and keep the previous behaviour ("external").
        const channel = String(req.body.channel || "external").toLowerCase();

        if (!["app", "external", "both"].includes(channel)) {
            return res.status(400).json({ success: false, message: "Choose where to send the message: app, external or both." });
        }

        if (!subject || !message) {
            return res.status(400).json({
                success: false,
                message: "Subject and message are required"
            });
        }

        const messageData = {
            admin_name: req.admin.name || 'Livinkey Admin',
            subject,
            message,
            channel
        };

        const files = {
            adminQr: req.files?.adminQr || []
        };

        const bill = await billService.sendCustomMessageToTenant(
            parseInt(id),
            messageData,
            files
        );

        const list = bill.delivery.recipients;
        const names = { whatsapp: "WhatsApp", email: "email", sms: "SMS" };
        const parts = [];
        if (channel !== "external") parts.push(`In-app: ${list.filter((r) => r.app).length}/${list.length}`);
        if (channel !== "app") {
            const via = Object.entries(names)
                .map(([key, label]) => [label, list.filter((r) => r.external === key).length])
                .filter(([, n]) => n).map(([label, n]) => `${label} ${n}`);
            const missed = list.filter((r) => !r.external);
            if (missed.length) {
                const why = missed.every((r) => r.duplicate) ? "same message was just sent" : "not delivered";
                via.push(`${why}: ${missed.map((r) => r.name).join(", ")}`);
            }
            parts.push(via.join(", "));
        }

        return res.status(200).json({
            success: true,
            message: `${bill.delivered ? "Message sent" : "Message saved on the bill, with delivery problems"}. ${parts.join(" · ")}`,
            data: bill
        });

    } catch (error) {
        console.error("Send Custom Message Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

// Cash Payment Controllers
const requestCashPaymentOTP = async (req, res) => {
    try {
        const { id } = req.params;
        const { amount, paid_from, paid_till, notes } = req.body;

        if (!amount || amount <= 0) {
            return res.status(400).json({
                success: false,
                message: "Valid payment amount is required"
            });
        }

        if ((!paid_from || !paid_till) && await billService.billHasRent(parseInt(id, 10))) {
            return res.status(400).json({
                success: false,
                message: "Paid from and paid till dates are required"
            });
        }

        const result = await billService.requestCashPaymentOTP(
            parseInt(id),
            {
                amount: parseFloat(amount),
                paid_from,
                paid_till,
                notes: notes || null,
                verified_by: req.admin.id
            }
        );

        return res.status(200).json({
            success: true,
            message: "OTP sent to tenant's email. Please ask tenant for the 4-digit OTP.",
            data: result
        });

    } catch (error) {
        console.error("Request Cash Payment OTP Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

/**
 * FIXED: verifyCashPayment - Now uses paid_till from admin
 * Already correct - just keeping as is
 */
const verifyCashPayment = async (req, res) => {
    try {
        const { id } = req.params;
        const { otp, amount, paid_from, paid_till, notes } = req.body;

        if (!otp) {
            return res.status(400).json({
                success: false,
                message: "OTP is required"
            });
        }

        if (!amount || amount <= 0) {
            return res.status(400).json({
                success: false,
                message: "Valid payment amount is required"
            });
        }

        if ((!paid_from || !paid_till) && await billService.billHasRent(parseInt(id, 10))) {
            return res.status(400).json({
                success: false,
                message: "Paid from and paid till dates are required"
            });
        }

        const bill = await billService.verifyCashPayment(
            parseInt(id),
            otp,
            {
                amount: parseFloat(amount),
                paid_from,
                paid_till,
                notes: notes || null,
                verified_by: req.admin.id
            }
        );

        return res.status(200).json({
            success: true,
            message: "Cash payment verified and recorded successfully",
            data: bill
        });

    } catch (error) {
        console.error("Verify Cash Payment Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

const getCashPayments = async (req, res) => {
    try {
        const { tenant_id, status, search } = req.query;

        const payments = await billService.getCashPayments({
            tenant_id: tenant_id ? parseInt(tenant_id) : null,
            status: status || 'verified',
            search
        });

        return res.status(200).json({
            success: true,
            count: payments.length,
            data: payments
        });

    } catch (error) {
        console.error("Get Cash Payments Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};


const updateBill = async (req, res) => {
    try {
        const billId = parseInt(req.params.id);
        if (!billId) {
            return res.status(400).json({ success: false, message: "Invalid bill ID" });
        }

        const {
            rent_amount,
            electricity_amount,
            maintenance_amount,
            other_charges,
            other_charges_note,
            clear_meter_1,
            clear_meter_2
        } = req.body;

        const billData = { updated_by: req.admin.id };
        if (rent_amount !== undefined) billData.rent_amount = parseFloat(rent_amount);
        if (electricity_amount !== undefined) billData.electricity_amount = parseFloat(electricity_amount);
        if (maintenance_amount !== undefined) billData.maintenance_amount = parseFloat(maintenance_amount);
        if (other_charges !== undefined) billData.other_charges = parseFloat(other_charges);
        if (other_charges_note !== undefined) billData.other_charges_note = other_charges_note;
        if (clear_meter_1 !== undefined) billData.clear_meter_1 = clear_meter_1;
        if (clear_meter_2 !== undefined) billData.clear_meter_2 = clear_meter_2;

        const files = {
            meterImage: req.files?.meterImage || [],
            paymentQr: req.files?.paymentQr || []
        };

        const bill = await billService.updateBill(billId, billData, files);

        return res.status(200).json({
            success: true,
            message: "Bill updated successfully",
            data: bill
        });
    } catch (error) {
        console.error("Update Bill Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

const deleteBill = async (req, res) => {
    try {
        const billId = parseInt(req.params.id);
        if (!billId) {
            return res.status(400).json({ success: false, message: "Invalid bill ID" });
        }

        await billService.deleteBill(billId, req.admin.id);

        return res.status(200).json({
            success: true,
            message: "Bill deleted successfully"
        });
    } catch (error) {
        console.error("Delete Bill Error:", error);
        return res.status(400).json({
            success: false,
            message: error.message || "Internal server error"
        });
    }
};

module.exports = {
    createBill,
    getRentStatus,
    getUnpaidTenants,
    getBills,
    getBillById,
    getBillsByTenant,
    getBillStats,
    processDelayedPayments,
    addPayment,
    sendCustomMessage,
    requestCashPaymentOTP,
    verifyCashPayment,
    getCashPayments,
    updateBill,
    deleteBill
};