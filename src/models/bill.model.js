const db = require("../config/db");

const createBill = async (connection, billData) => {
    const [result] = await connection.execute(
        `
        INSERT INTO bills (
            tenant_id,
            room_id,
            billing_month,
            period_from,
            period_till,
            rent_amount,
            electricity_amount,
            electricity_meter_image,
            electricity_meter_public_id,
            electricity_meter_resource_type,
            electricity_meter_image_2,
            electricity_meter_public_id_2,
            electricity_meter_resource_type_2,
            maintenance_amount,
            other_charges,
            other_charges_note,
            total_amount,
            payment_qr,
            payment_qr_public_id,
            payment_qr_resource_type,
            partial_payment_qr,
            partial_payment_qr_public_id,
            partial_payment_qr_resource_type,
            admin_qr,
            admin_qr_public_id,
            admin_qr_resource_type,
            payment_bank_name,
            payment_account_holder_name,
            payment_account_number,
            payment_ifsc_code,
            payment_upi_id,
            payment_details_source,
            payment_details_qr,
            payment_details_qr_public_id,
            payment_details_qr_resource_type,
            sent_at,
            valid_until,
            created_by,
            fine_applied_days,
            last_fine_email_sent,
            initial_email_sent,
            qr_expires_at,
            fine_start_date,
            daily_fine_rate,
            max_fine
        ) VALUES
        (
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?
        )
        `,
        [
            billData.tenant_id,
            billData.room_id || null,
            billData.billing_month || null,
            billData.period_from || null,
            billData.period_till || null,
            billData.rent_amount,
            billData.electricity_amount || 0,
            billData.electricity_meter_image || null,
            billData.electricity_meter_public_id || null,
            billData.electricity_meter_resource_type || null,
            billData.electricity_meter_image_2 || null,
            billData.electricity_meter_public_id_2 || null,
            billData.electricity_meter_resource_type_2 || null,
            billData.maintenance_amount || 0,
            billData.other_charges || 0,
            billData.other_charges_note || null,
            billData.total_amount,
            billData.payment_qr || null,
            billData.payment_qr_public_id || null,
            billData.payment_qr_resource_type || null,
            billData.partial_payment_qr || null,
            billData.partial_payment_qr_public_id || null,
            billData.partial_payment_qr_resource_type || null,
            billData.admin_qr || null,
            billData.admin_qr_public_id || null,
            billData.admin_qr_resource_type || null,
            billData.payment_bank_name || null,
            billData.payment_account_holder_name || null,
            billData.payment_account_number || null,
            billData.payment_ifsc_code || null,
            billData.payment_upi_id || null,
            billData.payment_details_source || 'pg',
            billData.payment_details_qr || null,
            billData.payment_details_qr_public_id || null,
            billData.payment_details_qr_resource_type || null,
            billData.sent_at,
            billData.valid_until,
            billData.created_by,
            billData.fine_applied_days || 0,
            billData.last_fine_email_sent || null,
            billData.initial_email_sent || 0,
            billData.qr_expires_at || null,
            billData.fine_start_date || null,
            billData.daily_fine_rate || 100,
            billData.max_fine || 0
        ]
    );
    // Meter readings (optional) – stored with the bill so tenants and admins can
    // see exactly how the electricity amount was worked out.
    if (billData.current_reading !== undefined && billData.current_reading !== null) {
        await connection.execute(
            `UPDATE bills SET previous_reading = ?, current_reading = ?, units_consumed = ?, electricity_rate = ?, electricity_breakdown = ?,
                    meter_mode = ?, inverter_previous_reading = ?, inverter_current_reading = ?, inverter_units = ?, main_units = ? WHERE id = ?`,
            [billData.previous_reading ?? null, billData.current_reading, billData.units_consumed ?? null, billData.electricity_rate ?? null, billData.electricity_breakdown ?? null,
             billData.meter_mode || "single", billData.inverter_previous_reading ?? null, billData.inverter_current_reading ?? null, billData.inverter_units ?? null, billData.main_units ?? null, result.insertId]
        );
    }
    return result.insertId;
};

/**
 * FIXED: Get unpaid tenants using bills table as source of truth
 */
const getUnpaidTenants = async () => {
    // Kept under the existing endpoint name for frontend compatibility. This
    // endpoint now returns every active tenant with a room assignment, not just
    // tenants without an open bill, because production billing allows multiple
    // simultaneous outstanding bills.
    const [rows] = await db.execute(
        `
        SELECT
            t.id,
            t.full_name,
            t.email,
            t.phone,
            t.role,
            td.rent,
            td.paid_till,
            td.paid_from,
            td.payment_date,
            td.pg_id,
            td.room_id,
            p.name AS pg_name,
            p.payment_bank_name,
            p.payment_account_holder_name,
            p.payment_account_number,
            p.payment_ifsc_code,
            p.payment_upi_id,
            p.payment_qr,
            r.room_number,
            r.capacity AS room_capacity,
            r.rent AS room_rent,
            COALESCE((
                SELECT SUM(GREATEST(b.total_amount + b.fine_amount - b.paid_amount, 0))
                FROM bills b
                WHERE b.deleted_at IS NULL
                  AND b.status <> 'paid'
                  AND (
                    b.tenant_id=t.id OR EXISTS (
                      SELECT 1 FROM bill_group_members bgm
                      INNER JOIN bill_groups bg ON bg.id=bgm.bill_group_id
                      WHERE bg.bill_id=b.id AND bgm.tenant_id=t.id
                    )
                  )
            ), 0) AS outstanding_amount,
            COALESCE((
                SELECT SUM(LEAST(COALESCE(ob.fine_amount, 0), GREATEST(ob.total_amount + ob.fine_amount - ob.paid_amount, 0)))
                FROM bills ob
                WHERE ob.deleted_at IS NULL
                  AND ob.status <> 'paid'
                  AND (
                    ob.tenant_id=t.id OR EXISTS (
                      SELECT 1 FROM bill_group_members obgm
                      INNER JOIN bill_groups obg ON obg.id=obgm.bill_group_id
                      WHERE obg.bill_id=ob.id AND obgm.tenant_id=t.id
                    )
                  )
            ), 0) AS outstanding_fine_amount,
            (
                SELECT b2.status FROM bills b2
                WHERE b2.tenant_id=t.id AND b2.deleted_at IS NULL
                ORDER BY b2.created_at DESC LIMIT 1
            ) AS bill_status,
            (
                SELECT b2.billing_month FROM bills b2
                WHERE b2.tenant_id=t.id AND b2.deleted_at IS NULL
                ORDER BY b2.created_at DESC LIMIT 1
            ) AS last_billing_month,
            (
                SELECT b2.created_at FROM bills b2
                WHERE b2.tenant_id=t.id AND b2.deleted_at IS NULL
                ORDER BY b2.created_at DESC LIMIT 1
            ) AS last_bill_at
        FROM tenants t
        INNER JOIN tenant_details td ON t.id = td.tenant_id
        INNER JOIN pgs p ON td.pg_id = p.id
        INNER JOIN rooms r ON td.room_id = r.id
        WHERE t.role='tenant'
          AND t.is_active=1
          AND r.is_active=1
          AND r.deleted_at IS NULL
          AND td.rent > 0
        ORDER BY p.name, r.room_number, t.full_name
        `
    );
    return rows;
};

const getBills = async (filters = {}) => {
    let query = `
        SELECT 
            b.*,
            t.full_name as tenant_name,
            t.email as tenant_email,
            t.phone as tenant_phone,
            p.name as pg_name,
            r.room_number,
            /* Payment summary:
               - bill_payments is the online/ledger source.
               - cash_payments is the authoritative cash source, including
                 legacy cash payments created before the current ledger flow.
               Cash payments may also have a CASH-<id> bill_payments ledger
               row in newer data, so exclude those from online totals. */
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments
                 WHERE bill_id = b.id
                   AND LOWER(COALESCE(payment_method,'')) <> 'cash'
                   AND NOT EXISTS (
                       SELECT 1
                       FROM cash_payments cp
                       WHERE cp.bill_id = b.id
                         AND cp.status = 'verified'
                         AND bill_payments.transaction_id = CONCAT('CASH-', cp.id)
                   )
                ), 0
            ) +
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments
                 WHERE bill_id = b.id AND is_partial = 1
                   AND LOWER(COALESCE(payment_method,'')) <> 'cash'), 0
            ) as total_partial_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_cash_paid,
            DATEDIFF(NOW(), b.sent_at) as days_since_sent,
            CASE 
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at > NOW() THEN 'active'
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at <= NOW() THEN 'expired'
                ELSE 'none'
            END as qr_status,
            GREATEST((b.total_amount + b.fine_amount - b.paid_amount), 0) as due_amount,
            COALESCE((
                SELECT SUM(GREATEST(ob.total_amount + ob.fine_amount - ob.paid_amount, 0))
                FROM bills ob
                WHERE ob.deleted_at IS NULL
                  AND ob.status <> 'paid'
                  AND (
                    ob.tenant_id=t.id OR EXISTS (
                      SELECT 1 FROM bill_group_members obgm
                      INNER JOIN bill_groups obg ON obg.id=obgm.bill_group_id
                      WHERE obg.bill_id=ob.id AND obgm.tenant_id=t.id
                    )
                  )
            ), 0) AS tenant_outstanding_amount,
            COALESCE((
                /* Fine still unpaid: payments count against charges first. */
                SELECT SUM(LEAST(COALESCE(ob.fine_amount, 0), GREATEST(ob.total_amount + ob.fine_amount - ob.paid_amount, 0)))
                FROM bills ob
                WHERE ob.deleted_at IS NULL
                  AND ob.status <> 'paid'
                  AND (
                    ob.tenant_id=t.id OR EXISTS (
                      SELECT 1 FROM bill_group_members obgm
                      INNER JOIN bill_groups obg ON obg.id=obgm.bill_group_id
                      WHERE obg.bill_id=ob.id AND obgm.tenant_id=t.id
                    )
                  )
            ), 0) AS tenant_outstanding_fine,
        CASE WHEN b.bill_group_id IS NULL THEN 0 ELSE 1 END AS is_group_bill,
        (SELECT COUNT(*) FROM bill_group_members bgm INNER JOIN bill_groups bg ON bg.id=bgm.bill_group_id WHERE bg.bill_id=b.id) AS group_member_count
        FROM bills b
        INNER JOIN tenants t ON b.tenant_id = t.id
        LEFT JOIN tenant_details td ON t.id = td.tenant_id
        LEFT JOIN pgs p ON td.pg_id = p.id
        LEFT JOIN rooms r ON td.room_id = r.id
        WHERE b.deleted_at IS NULL
    `;
    const params = [];

    if (filters.status) {
        if (filters.status === 'unpaid') {
            query += ` AND b.status = 'unpaid'`;
        } else if (filters.status === 'partially_paid') {
            query += ` AND b.status = 'partially_paid'`;
        } else if (filters.status === 'paid') {
            query += ` AND b.status = 'paid'`;
        } else if (filters.status === 'delayed') {
            query += ` AND b.status = 'delayed'`;
        } else if (filters.status === 'overdue') {
            query += ` AND b.status = 'overdue'`;
        }
    }

    if (filters.tenant_id) {
        query += ` AND (b.tenant_id = ? OR EXISTS (SELECT 1 FROM bill_group_members bgm INNER JOIN bill_groups bg ON bg.id=bgm.bill_group_id WHERE bg.bill_id=b.id AND bgm.tenant_id=?))`;
        params.push(filters.tenant_id, filters.tenant_id);
    }

    if (filters.pg_id) {
        query += ` AND td.pg_id = ?`;
        params.push(filters.pg_id);
    }

    if (filters.search) {
        // Every word must match somewhere (name, email, phone, PG, room, month); LIKE wildcards are escaped.
        const words = String(filters.search).trim().split(/\s+/).filter(Boolean).slice(0, 8);
        for (const w of words) {
            query += ` AND (t.full_name LIKE ? OR t.email LIKE ? OR t.phone LIKE ? OR p.name LIKE ? OR r.room_number LIKE ? OR b.billing_month LIKE ?)`;
            const pat = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
            params.push(pat, pat, pat, pat, pat, pat);
        }
    }

    query += ` ORDER BY b.created_at DESC`;

    const [rows] = await db.execute(query, params);
    return rows;
};

const getBillById = async (billId) => {
    const [rows] = await db.execute(
        `
        SELECT 
            b.*,
            t.full_name as tenant_name,
            t.email as tenant_email,
            t.phone as tenant_phone,
            t.nationality as tenant_nationality,
            td.rent as monthly_rent,
            td.payment_date as tenant_payment_date,
            td.pg_id,
            td.room_id,
            p.name as pg_name,
            r.room_number,
            /* Payment summary:
               - bill_payments is the online/ledger source.
               - cash_payments is the authoritative cash source, including
                 legacy cash payments created before the current ledger flow.
               Cash payments may also have a CASH-<id> bill_payments ledger
               row in newer data, so exclude those from online totals. */
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments
                 WHERE bill_id = b.id
                   AND LOWER(COALESCE(payment_method,'')) <> 'cash'
                   AND NOT EXISTS (
                       SELECT 1
                       FROM cash_payments cp
                       WHERE cp.bill_id = b.id
                         AND cp.status = 'verified'
                         AND bill_payments.transaction_id = CONCAT('CASH-', cp.id)
                   )
                ), 0
            ) +
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments
                 WHERE bill_id = b.id AND is_partial = 1
                   AND LOWER(COALESCE(payment_method,'')) <> 'cash'), 0
            ) as total_partial_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_cash_paid,
            DATEDIFF(NOW(), b.sent_at) as days_since_sent,
            CASE 
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at > NOW() THEN 'active'
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at <= NOW() THEN 'expired'
                ELSE 'none'
            END as qr_status,
            GREATEST((b.total_amount + b.fine_amount - b.paid_amount), 0) as due_amount,
            b.cash_payment_otp,
            b.cash_payment_otp_expiry,
            b.cash_payment_verified,
            b.cash_payment_requested_at,
            b.payment_bank_name,
            b.payment_account_holder_name,
            b.payment_account_number,
            b.payment_ifsc_code,
            b.payment_upi_id,
            b.payment_details_source,
            b.payment_details_qr,
            b.payment_details_qr_public_id,
            b.payment_details_qr_resource_type,
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id=b.id AND status='verified'), 0
            ) AS ledger_cash_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments bp2
                 WHERE bp2.bill_id=b.id
                   AND LOWER(COALESCE(bp2.payment_method,''))<>'cash'
                   AND NOT EXISTS (
                       SELECT 1
                       FROM cash_payments cp2
                       WHERE cp2.bill_id=b.id
                         AND cp2.status='verified'
                         AND bp2.transaction_id=CONCAT('CASH-', cp2.id)
                   )
                ), 0
            ) AS ledger_online_paid,
            (SELECT bal.note FROM bill_audit_logs bal WHERE bal.bill_id=b.id ORDER BY bal.created_at DESC, bal.id DESC LIMIT 1) AS admin_note,
            (SELECT a.name FROM bill_audit_logs bal LEFT JOIN admins a ON a.id=bal.admin_id WHERE bal.bill_id=b.id ORDER BY bal.created_at DESC, bal.id DESC LIMIT 1) AS admin_note_by
        FROM bills b
        INNER JOIN tenants t ON b.tenant_id = t.id
        INNER JOIN tenant_details td ON t.id = td.tenant_id
        INNER JOIN pgs p ON td.pg_id = p.id
        INNER JOIN rooms r ON td.room_id = r.id
        WHERE b.id = ? AND b.deleted_at IS NULL
        `,
        [billId]
    );
    const bill = rows[0] || null;
    if (!bill) return null;

    // Production billing balance for the selected tenant. A tenant can now
    // have multiple open bills, and a shared/group bill belongs to every
    // tenant recorded in bill_group_members. The current bill is included in
    // total outstanding but excluded from previous outstanding.
    const tenantId = bill.tenant_id;
    const [outstandingRows] = await db.execute(
        `
        SELECT
            b.id,
            b.billing_month,
            b.created_at,
            b.status,
            b.total_amount,
            b.fine_amount,
            b.paid_amount,
            GREATEST((b.total_amount + b.fine_amount - b.paid_amount), 0) AS due_amount
        FROM bills b
        WHERE b.deleted_at IS NULL
          AND b.status <> 'paid'
          AND GREATEST((b.total_amount + b.fine_amount - b.paid_amount), 0) > 0
          AND (
              b.tenant_id = ?
              OR EXISTS (
                  SELECT 1
                  FROM bill_group_members bgm
                  INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
                  WHERE bg.bill_id = b.id
                    AND bgm.tenant_id = ?
              )
          )
        ORDER BY b.created_at DESC, b.id DESC
        `,
        [tenantId, tenantId]
    );

    const currentBillId = Number(bill.id);
    const outstandingBills = outstandingRows.map(row => ({
        id: Number(row.id),
        billing_month: row.billing_month,
        created_at: row.created_at,
        status: row.status,
        total_amount: Number(row.total_amount) || 0,
        fine_amount: Number(row.fine_amount) || 0,
        paid_amount: Number(row.paid_amount) || 0,
        due_amount: Number(row.due_amount) || 0
    }));

    bill.outstanding_bills = outstandingBills;
    bill.previous_outstanding_bills = outstandingBills.filter(row => row.id !== currentBillId);
    bill.previous_outstanding_amount = bill.previous_outstanding_bills.reduce((sum, row) => sum + row.due_amount, 0);
    bill.total_outstanding_amount = outstandingBills.reduce((sum, row) => sum + row.due_amount, 0);

    return bill;
};

const getBillsByTenant = async (tenantId) => {
    const [rows] = await db.execute(
        `
        SELECT 
            b.*,
            COALESCE(
                (SELECT SUM(amount)
                 FROM bill_payments
                 WHERE bill_id = b.id
                   AND LOWER(COALESCE(payment_method,'')) <> 'cash'
                   AND NOT EXISTS (
                       SELECT 1
                       FROM cash_payments cp
                       WHERE cp.bill_id = b.id
                         AND cp.status = 'verified'
                         AND bill_payments.transaction_id = CONCAT('CASH-', cp.id)
                   )
                ), 0
            ) +
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_paid,
            COALESCE(
                (SELECT SUM(amount)
                 FROM cash_payments
                 WHERE bill_id = b.id AND status = 'verified'), 0
            ) as total_cash_paid,
            CASE 
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at > NOW() THEN 'active'
                WHEN b.qr_expires_at IS NOT NULL AND b.qr_expires_at <= NOW() THEN 'expired'
                ELSE 'none'
            END as qr_status,
            GREATEST((b.total_amount + b.fine_amount - b.paid_amount), 0) as due_amount
        FROM bills b
        WHERE (b.tenant_id = ? OR EXISTS (SELECT 1 FROM bill_group_members bgm INNER JOIN bill_groups bg ON bg.id=bgm.bill_group_id WHERE bg.bill_id=b.id AND bgm.tenant_id=?)) AND b.deleted_at IS NULL
        ORDER BY b.created_at DESC
        `,
        [tenantId, tenantId]
    );
    return rows;
};

const updateBillStatus = async (connection, billId, status, paidAmount = null) => {
    let query = `UPDATE bills SET status = ?`;
    const params = [status];
    
    if (paidAmount !== null) {
        query += `, paid_amount = paid_amount + ?`;
        params.push(paidAmount);
    }
    
    query += ` WHERE id = ?`;
    params.push(billId);
    
    const [result] = await connection.execute(query, params);
    return result.affectedRows;
};

const updateBillFine = async (connection, billId, fineAmount, validUntil, fineAppliedDays, lastFineEmailSent) => {
    const [result] = await connection.execute(
        `
        UPDATE bills
        SET 
            fine_amount = ?,
            valid_until = ?,
            status = 'delayed',
            fine_applied_days = ?,
            last_fine_email_sent = ?
        WHERE id = ?
        `,
        [fineAmount, validUntil, fineAppliedDays, lastFineEmailSent, billId]
    );
    return result.affectedRows;
};

/**
 * FIXED: Create bill payment with paid_from and paid_till
 */
const createBillPayment = async (connection, paymentData) => {
    const [result] = await connection.execute(
        `
        INSERT INTO bill_payments (
            bill_id,
            amount,
            payment_method,
            transaction_id,
            is_partial,
            paid_from,
            paid_till
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
        [
            paymentData.bill_id,
            paymentData.amount,
            paymentData.payment_method || 'qr_code',
            paymentData.transaction_id || null,
            paymentData.is_partial || 0,
            paymentData.paid_from || null,
            paymentData.paid_till || null
        ]
    );
    return result.insertId;
};

/**
 * FIXED: Create cash payment with paid_from and paid_till
 */
const createCashPayment = async (connection, paymentData) => {
    const [result] = await connection.execute(
        `
        INSERT INTO cash_payments (
            bill_id,
            tenant_id,
            amount,
            paid_from,
            paid_till,
            verified_by,
            otp,
            status,
            notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
            paymentData.bill_id,
            paymentData.tenant_id,
            paymentData.amount,
            paymentData.paid_from,
            paymentData.paid_till,
            paymentData.verified_by,
            paymentData.otp,
            'verified',
            paymentData.notes || null
        ]
    );
    return result.insertId;
};

const getCashPayments = async (filters = {}) => {
    let query = `
        SELECT 
            cp.*,
            t.full_name as tenant_name,
            t.email as tenant_email,
            t.phone as tenant_phone,
            p.name as pg_name,
            r.room_number,
            a.name as verified_by_name
        FROM cash_payments cp
        INNER JOIN tenants t ON cp.tenant_id = t.id
        LEFT JOIN tenant_details td ON t.id = td.tenant_id
        LEFT JOIN pgs p ON td.pg_id = p.id
        LEFT JOIN rooms r ON td.room_id = r.id
        LEFT JOIN admins a ON cp.verified_by = a.id
        WHERE 1=1
    `;
    const params = [];

    if (filters.tenant_id) {
        query += ` AND cp.tenant_id = ?`;
        params.push(filters.tenant_id);
    }

    if (filters.status) {
        query += ` AND cp.status = ?`;
        params.push(filters.status);
    }

    if (filters.search) {
        query += ` AND (t.full_name LIKE ? OR t.email LIKE ? OR t.phone LIKE ?)`;
        const searchPattern = `%${filters.search}%`;
        params.push(searchPattern, searchPattern, searchPattern);
    }

    query += ` ORDER BY cp.created_at DESC`;

    const [rows] = await db.execute(query, params);
    return rows;
};

const getOverdueBills = async () => {
    const [rows] = await db.execute(
        `
        SELECT 
            b.*,
            t.full_name as tenant_name,
            t.email as tenant_email,
            td.payment_date as tenant_payment_date,
            DATEDIFF(NOW(), b.sent_at) as days_since_sent
        FROM bills b
        INNER JOIN tenants t ON b.tenant_id = t.id
        LEFT JOIN tenant_details td ON t.id = td.tenant_id
        WHERE b.deleted_at IS NULL AND b.status IN ('unpaid', 'partially_paid', 'delayed')
        AND b.valid_until < NOW()
        AND b.sent_at IS NOT NULL
        AND b.initial_email_sent = 1
        ORDER BY b.valid_until ASC
        `
    );
    return rows;
};

const getBillStats = async (filters = {}) => {
    let where = ` WHERE b.deleted_at IS NULL `;
    const params = [];

    // Optional PG filter via tenant_details
    const needsJoin = !!filters.pg_id;
    if (filters.pg_id) {
        where += ` AND td.pg_id = ? `;
        params.push(filters.pg_id);
    }

    const fromClause = needsJoin
        ? ` FROM bills b
            INNER JOIN tenants t ON b.tenant_id = t.id
            LEFT JOIN tenant_details td ON t.id = td.tenant_id `
        : ` FROM bills b `;

    const [countRows] = await db.execute(
        `
        SELECT
            COUNT(*) as total,
            SUM(CASE WHEN b.status = 'unpaid' THEN 1 ELSE 0 END) as unpaid,
            SUM(CASE WHEN b.status = 'partially_paid' THEN 1 ELSE 0 END) as partially_paid,
            SUM(CASE WHEN b.status = 'paid' THEN 1 ELSE 0 END) as paid,
            SUM(CASE WHEN b.status = 'delayed' THEN 1 ELSE 0 END) as delayed_count,
            SUM(CASE WHEN b.status = 'overdue' THEN 1 ELSE 0 END) as overdue,
            COALESCE(SUM(b.total_amount), 0) as total_billed,
            COALESCE(SUM(b.paid_amount), 0) as total_paid_amount,
            COALESCE(SUM(b.fine_amount), 0) as total_fine_amount,
            COALESCE(SUM(
                GREATEST(
                    (b.total_amount + COALESCE(b.fine_amount, 0) - COALESCE(b.paid_amount, 0)),
                    0
                )
            ), 0) as total_due_amount
        ${fromClause}
        ${where}
        `,
        params
    );

    const row = countRows[0] || {};
    return {
        total: parseInt(row.total) || 0,
        unpaid: parseInt(row.unpaid) || 0,
        partially_paid: parseInt(row.partially_paid) || 0,
        paid: parseInt(row.paid) || 0,
        delayed: parseInt(row.delayed_count) || 0,
        overdue: parseInt(row.overdue) || 0,
        total_billed: parseFloat(row.total_billed) || 0,
        total_paid_amount: parseFloat(row.total_paid_amount) || 0,
        total_fine_amount: parseFloat(row.total_fine_amount) || 0,
        total_due_amount: parseFloat(row.total_due_amount) || 0
    };
};

const updateInitialEmailSent = async (connection, billId) => {
    const [result] = await connection.execute(
        `
        UPDATE bills SET initial_email_sent = 1 WHERE id = ?
        `,
        [billId]
    );
    return result.affectedRows;
};

const updateCustomMessage = async (connection, billId, messageData) => {
    const [result] = await connection.execute(
        `
        UPDATE bills 
        SET 
            custom_message_qr = ?,
            custom_message_qr_public_id = ?,
            custom_message_qr_resource_type = ?,
            custom_message_admin_qr = ?,
            custom_message_admin_qr_public_id = ?,
            custom_message_admin_qr_resource_type = ?,
            last_custom_message = ?,
            last_message_sent = NOW(),
            qr_expires_at = ?
        WHERE id = ?
        `,
        [
            messageData.qr_code_url || null,
            messageData.qr_code_public_id || null,
            messageData.qr_code_resource_type || null,
            messageData.admin_qr_url || null,
            messageData.admin_qr_public_id || null,
            messageData.admin_qr_resource_type || null,
            messageData.message || null,
            messageData.qr_expires_at || null,
            billId
        ]
    );
    return result.affectedRows;
};

const getActiveCustomMessage = async (billId) => {
    const [rows] = await db.execute(
        `
        SELECT 
            custom_message_qr,
            custom_message_qr_public_id,
            custom_message_qr_resource_type,
            custom_message_admin_qr,
            custom_message_admin_qr_public_id,
            custom_message_admin_qr_resource_type,
            last_custom_message,
            qr_expires_at,
            last_message_sent
        FROM bills
        WHERE id = ?
        AND qr_expires_at > NOW()
        AND status != 'paid'
        `,
        [billId]
    );
    return rows[0] || null;
};

const setCashPaymentOTP = async (connection, billId, otp, expiry) => {
    const [result] = await connection.execute(
        `
        UPDATE bills 
        SET 
            cash_payment_otp = ?,
            cash_payment_otp_expiry = ?,
            cash_payment_verified = 0,
            cash_payment_requested_at = NOW()
        WHERE id = ?
        `,
        [otp, expiry, billId]
    );
    return result.affectedRows;
};

const verifyCashPaymentOTP = async (connection, billId, otp) => {
    const [rows] = await connection.execute(
        `
        SELECT id, cash_payment_otp, cash_payment_otp_expiry, cash_payment_verified
        FROM bills
        WHERE id = ?
        AND cash_payment_otp = ?
        AND cash_payment_verified = 0
        AND cash_payment_otp_expiry > NOW()
        `,
        [billId, otp]
    );
    
    if (rows.length === 0) {
        return { valid: false, message: "Invalid or expired OTP" };
    }
    
    await connection.execute(
        `
        UPDATE bills 
        SET 
            cash_payment_verified = 1,
            cash_payment_verified_at = NOW()
        WHERE id = ?
        `,
        [billId]
    );
    
    return { valid: true, message: "OTP verified successfully" };
};

const clearCashPaymentOTP = async (connection, billId) => {
    await connection.execute(
        `
        UPDATE bills 
        SET 
            cash_payment_otp = NULL,
            cash_payment_otp_expiry = NULL,
            cash_payment_verified = 0,
            cash_payment_requested_at = NULL
        WHERE id = ?
        `,
        [billId]
    );
    return true;
};

const updateBillQRCodes = async (connection, billId, qrData) => {
    const [result] = await connection.execute(
        `
        UPDATE bills 
        SET 
            payment_qr = ?,
            payment_qr_public_id = ?,
            payment_qr_resource_type = ?,
            partial_payment_qr = ?,
            partial_payment_qr_public_id = ?,
            partial_payment_qr_resource_type = ?
        WHERE id = ?
        `,
        [
            qrData.payment_qr || null,
            qrData.payment_qr_public_id || null,
            qrData.payment_qr_resource_type || null,
            qrData.partial_payment_qr || null,
            qrData.partial_payment_qr_public_id || null,
            qrData.partial_payment_qr_resource_type || null,
            billId
        ]
    );
    return result.affectedRows;
};


const updateBillAmounts = async (connection, billId, data) => {
    const [result] = await connection.execute(
        `
        UPDATE bills SET
            rent_amount = ?,
            electricity_amount = ?,
            maintenance_amount = ?,
            other_charges = ?,
            other_charges_note = ?,
            total_amount = ?,
            updated_at = NOW()
        WHERE id = ?
        `,
        [
            data.rent_amount,
            data.electricity_amount,
            data.maintenance_amount,
            data.other_charges,
            data.other_charges_note !== undefined ? data.other_charges_note : null,
            data.total_amount,
            billId
        ]
    );
    return result.affectedRows;
};

const updateBillMeterImages = async (connection, billId, meterData) => {
    const fields = [];
    const values = [];
    if (meterData.electricity_meter_image !== undefined) {
        fields.push('electricity_meter_image = ?');
        fields.push('electricity_meter_public_id = ?');
        fields.push('electricity_meter_resource_type = ?');
        values.push(meterData.electricity_meter_image, meterData.electricity_meter_public_id, meterData.electricity_meter_resource_type);
    }
    if (meterData.electricity_meter_image_2 !== undefined) {
        fields.push('electricity_meter_image_2 = ?');
        fields.push('electricity_meter_public_id_2 = ?');
        fields.push('electricity_meter_resource_type_2 = ?');
        values.push(meterData.electricity_meter_image_2, meterData.electricity_meter_public_id_2, meterData.electricity_meter_resource_type_2);
    }
    if (meterData.admin_qr !== undefined) {
        fields.push('admin_qr = ?');
        fields.push('admin_qr_public_id = ?');
        fields.push('admin_qr_resource_type = ?');
        values.push(meterData.admin_qr, meterData.admin_qr_public_id, meterData.admin_qr_resource_type);
    }
    if (!fields.length) return 0;
    values.push(billId);
    const [result] = await connection.execute(
        `UPDATE bills SET ${fields.join(', ')}, updated_at = NOW() WHERE id = ?`,
        values
    );
    return result.affectedRows;
};

const clearMeterImageSlot = async (connection, billId, slot) => {
    if (slot === 2) {
        const [result] = await connection.execute(
            `UPDATE bills SET
                electricity_meter_image_2 = NULL,
                electricity_meter_public_id_2 = NULL,
                electricity_meter_resource_type_2 = NULL
             WHERE id = ?`,
            [billId]
        );
        return result.affectedRows;
    }
    const [result] = await connection.execute(
        `UPDATE bills SET
            electricity_meter_image = NULL,
            electricity_meter_public_id = NULL,
            electricity_meter_resource_type = NULL
         WHERE id = ?`,
        [billId]
    );
    return result.affectedRows;
};

const deleteBill = async (connection, billId) => {
    const [result] = await connection.execute(
        `DELETE FROM bills WHERE id = ?`,
        [billId]
    );
    return result.affectedRows;
};

const hasOpenBillForTenant = async (tenantId, excludeBillId = null, connection = null) => {
    const runner = connection || db;
    let query = `
        SELECT id FROM bills
        WHERE tenant_id = ?
          AND deleted_at IS NULL
          AND status IN ('unpaid', 'partially_paid', 'delayed', 'overdue')
    `;
    const params = [tenantId];
    if (excludeBillId) {
        query += ` AND id != ?`;
        params.push(excludeBillId);
    }
    query += ` LIMIT 1 FOR UPDATE`;
    const [rows] = await runner.execute(query, params);
    return rows.length > 0;
};

const hasBillForPeriod = async (tenantId, billingMonth, excludeBillId = null, connection = null) => {
    const runner = connection || db;
    let query = `
        SELECT id FROM bills
        WHERE tenant_id = ?
          AND billing_month = ?
          AND deleted_at IS NULL
    `;
    const params = [tenantId, billingMonth];
    if (excludeBillId) {
        query += ` AND id != ?`;
        params.push(excludeBillId);
    }
    query += ` LIMIT 1 FOR UPDATE`;
    const [rows] = await runner.execute(query, params);
    return rows.length > 0;
};

const softDeleteBill = async (connection, billId, deletedBy) => {
    const [result] = await connection.execute(
        `UPDATE bills SET deleted_at = NOW(), deleted_by = ? WHERE id = ? AND deleted_at IS NULL`,
        [deletedBy || null, billId]
    );
    return result.affectedRows;
};

const insertBillAudit = async (connection, { bill_id, admin_id, action, before_data, after_data, note }) => {
    try {
        await connection.execute(
            `INSERT INTO bill_audit_logs (bill_id, admin_id, action, before_data, after_data, note)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                bill_id,
                admin_id || null,
                action,
                before_data ? JSON.stringify(before_data) : null,
                after_data ? JSON.stringify(after_data) : null,
                note || null
            ]
        );
    } catch (e) {
        console.warn("bill audit log failed:", e.message);
    }
};

const getBillGroupMembers = async (billId) => {
    const [rows] = await db.execute(`
        SELECT bgm.tenant_id, t.full_name, t.email, t.phone
        FROM bill_group_members bgm
        INNER JOIN bill_groups bg ON bg.id=bgm.bill_group_id
        INNER JOIN tenants t ON t.id=bgm.tenant_id
        WHERE bg.bill_id=? ORDER BY t.full_name`, [billId]);
    return rows;
};

module.exports = {
    createBill,
    getBillGroupMembers,
    getUnpaidTenants,
    getBills,
    getBillById,
    getBillsByTenant,
    updateBillStatus,
    updateBillFine,
    createBillPayment,
    createCashPayment,
    getCashPayments,
    getOverdueBills,
    getBillStats,
    updateInitialEmailSent,
    updateCustomMessage,
    getActiveCustomMessage,
    setCashPaymentOTP,
    verifyCashPaymentOTP,
    clearCashPaymentOTP,
    updateBillQRCodes,
    updateBillAmounts,
    updateBillMeterImages,
    clearMeterImageSlot,
    deleteBill,
    hasOpenBillForTenant,
    hasBillForPeriod,
    softDeleteBill,
    insertBillAudit
};