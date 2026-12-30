"use strict";
/**
 * Rent payments recorded by an admin (move-in rent, manual entries, corrections).
 *
 * WHY THIS EXISTS
 * ---------------
 * Editing a tenant used to re-run the "initial rent" sync on EVERY save. A name-only edit
 * silently rewrote the tenant's first payment (resetting fines / verifier), a changed
 * "paid till" overwrote the old payment instead of adding a new one, and for tenants without
 * an INITIAL-RENT marker an edit could create a brand new bill + cash payment.
 *
 * THE RULES NOW
 * -------------
 *  1. Editing profile data NEVER touches bills / payments / the paid window.
 *  2. Money only moves through the explicit operations in this file:
 *       record  -> adds a NEW bill + verified cash payment + ledger row (append-only)
 *       correct -> audited in-place fix of an admin-recorded payment (reason required)
 *       void    -> audited reversal of an admin-recorded payment (reason required)
 *  3. Every operation is one DB transaction, locks the tenant row first (so two admins / a
 *     double click cannot interleave), and writes a bill_audit_logs entry.
 *  4. tenant_details.paid_from / paid_till (what the mobile app reads) is always derived from
 *     the payment ledger, never typed in by hand.
 *
 * SHARED ROOMS (same rules as Bills)
 *   scope "self"  -> only this tenant
 *   scope "split" -> one separate payment per selected roommate (own amount each), all or nothing
 *   scope "room"  -> ONE shared payment for the room (rent counted once); a bill group links every
 *                    roommate, so all their paid periods, history, corrections and voids move together
 *
 * Payments verified by the tenant's OTP, payment proofs and gateway payments are NOT handled
 * here and remain exactly as they were (they use the Bills module).
 */

const db = require("../config/db");
const BillModel = require("../models/bill.model");
const { splitEvenly } = require("./room.terms.service");

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
class RentPaymentError extends Error {
    constructor(message, { status = 400, code = "RENT_PAYMENT_ERROR", details = null } = {}) {
        super(message);
        this.name = "RentPaymentError";
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

// ---------------------------------------------------------------------------
// Limits (sanity guards against typos such as year 2206 or an extra zero)
// ---------------------------------------------------------------------------
const MAX_AMOUNT = 10000000;        // ₹1 crore for a single rent payment
const MAX_SPAN_DAYS = 370;          // one payment can cover at most ~12 months
const MAX_FUTURE_DAYS = 730;        // paid-till may be at most 2 years ahead
const MAX_BACKDATE_DAYS = 3650;     // "received on" may be at most 10 years back
const ADMIN_OTP_MARKER = "ADMIN";   // cash_payments.otp value of an admin-recorded payment

const SOURCE = { INITIAL: "initial_rent", ADMIN: "admin_recorded" };

// ---------------------------------------------------------------------------
// Date helpers - everything is handled as plain "YYYY-MM-DD" strings (DATE_FORMAT in SQL),
// never as JS Date objects, so server time zones can never shift a paid period by a day.
// ---------------------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, "0");

const parseDay = (value) => {
    if (value === null || value === undefined) return null;
    let s;
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        s = `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
    } else {
        s = String(value).trim();
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return `${m[1]}-${m[2]}-${m[3]}`;
};

const addDays = (day, n) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

const dayDiff = (a, b) => Math.round((Date.UTC(...b.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x)))) -
    Date.UTC(...a.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))))) / 86400000);

const todayStr = () => new Date().toISOString().slice(0, 10);

const truthy = (v) => v === true || v === 1 || ["1", "true", "yes", "on"].includes(String(v).trim().toLowerCase());
const blank = (v) => v === undefined || v === null || String(v).trim() === "" || String(v).trim().toLowerCase() === "null" || String(v).trim().toLowerCase() === "undefined";
const cleanText = (v, max) => {
    if (blank(v)) return null;
    return String(v).replace(/\s+/g, " ").trim().slice(0, max);
};
const money = (v) => {
    const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").trim());
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const prettyDay = (d) => {
    if (!d) return "-";
    const [y, m, dd] = d.split("-");
    return `${dd}/${m}/${y}`;
};

// ---------------------------------------------------------------------------
// Schema (idempotent, runs once; also invoked lazily by every operation)
// ---------------------------------------------------------------------------
let schemaPromise = null;
let paidWindowNullable = true;

const columnExists = async (conn, table, column) => {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
        [table, column]
    );
    return Number(rows[0].c) > 0;
};
const addColumnIfMissing = async (conn, table, column, ddl) => {
    if (!(await columnExists(conn, table, column))) {
        await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
    }
};
const indexExists = async (conn, table, index) => {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
        [table, index]
    );
    return Number(rows[0].c) > 0;
};

const runSchema = async () => {
    await require("../config/room.billing.schema")(); // bills.rent_included is read below
    const conn = await db.getConnection();
    try {
        // Provenance + lifecycle columns on the cash payment record
        await addColumnIfMissing(conn, "cash_payments", "source", "source VARCHAR(20) NULL");
        await addColumnIfMissing(conn, "cash_payments", "request_id", "request_id VARCHAR(64) NULL");
        await addColumnIfMissing(conn, "cash_payments", "cancelled_at", "cancelled_at DATETIME NULL");
        await addColumnIfMissing(conn, "cash_payments", "cancelled_by", "cancelled_by INT NULL");
        await addColumnIfMissing(conn, "cash_payments", "cancel_reason", "cancel_reason VARCHAR(500) NULL");
        if (!(await indexExists(conn, "cash_payments", "uq_cash_payments_request_id"))) {
            await conn.query(`ALTER TABLE cash_payments ADD UNIQUE KEY uq_cash_payments_request_id (request_id)`);
        }

        // "No payment on record" is stored as NULL/NULL (the app already shows "Payment period not set").
        const [nullable] = await conn.query(
            `SELECT column_name AS col, is_nullable AS nullable FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'tenant_details' AND column_name IN ('paid_from','paid_till')`
        );
        if (nullable.some((r) => String(r.nullable).toUpperCase() === "NO")) {
            try {
                await conn.query(`ALTER TABLE tenant_details MODIFY COLUMN paid_from DATE NULL, MODIFY COLUMN paid_till DATE NULL`);
            } catch (e) {
                console.error("rent payments: could not make paid_from/paid_till nullable:", e.message);
            }
            const [again] = await conn.query(
                `SELECT is_nullable AS nullable FROM information_schema.columns
                 WHERE table_schema = DATABASE() AND table_name = 'tenant_details' AND column_name IN ('paid_from','paid_till')`
            );
            paidWindowNullable = again.every((r) => String(r.nullable).toUpperCase() === "YES");
        } else {
            paidWindowNullable = true;
        }

        // Mark provenance of rows created before these columns existed
        await conn.query(`UPDATE cash_payments SET source = 'initial_rent' WHERE source IS NULL AND notes = 'INITIAL-RENT'`);
        await conn.query(`UPDATE cash_payments SET source = 'admin_recorded' WHERE source IS NULL AND otp = 'ADMIN'`);

        // Legacy ledger-only INITIAL-RENT rows (no cash_payments row) become proper verified cash
        // payments - exactly what the old edit-time sync did lazily. Needed so they can be
        // corrected / voided like every other admin-recorded payment.
        const [legacy] = await conn.query(
            `SELECT bp.id AS ledger_id, bp.bill_id, bp.amount, bp.payment_date,
                    COALESCE(DATE_FORMAT(bp.paid_from,'%Y-%m-%d'), DATE_FORMAT(b.period_from,'%Y-%m-%d')) AS paid_from,
                    COALESCE(DATE_FORMAT(bp.paid_till,'%Y-%m-%d'), DATE_FORMAT(b.period_till,'%Y-%m-%d')) AS paid_till,
                    b.tenant_id, b.created_by
             FROM bill_payments bp INNER JOIN bills b ON b.id = bp.bill_id
             WHERE bp.transaction_id LIKE 'INITIAL-RENT-%'`
        );
        let converted = 0;
        for (const row of legacy) {
            if (!row.paid_from || !row.paid_till) continue;
            try {
                await conn.beginTransaction();
                const [ins] = await conn.execute(
                    `INSERT INTO cash_payments (bill_id, tenant_id, amount, paid_from, paid_till, payment_date, verified_by, otp, status, notes, source)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'ADMIN', 'verified', 'INITIAL-RENT', 'initial_rent')`,
                    [row.bill_id, row.tenant_id, row.amount, row.paid_from, row.paid_till, row.payment_date, row.created_by]
                );
                await conn.execute(
                    `UPDATE bill_payments SET payment_method = 'cash', transaction_id = ?, paid_from = ?, paid_till = ?, is_partial = 0 WHERE id = ?`,
                    [`CASH-${ins.insertId}`, row.paid_from, row.paid_till, row.ledger_id]
                );
                await conn.commit();
                converted++;
            } catch (e) {
                try { await conn.rollback(); } catch (_) { /* ignore */ }
                console.error("rent payments: legacy INITIAL-RENT conversion failed for ledger", row.ledger_id, e.message);
            }
        }
        if (converted) console.log(`✅ Rent payments: converted ${converted} legacy move-in rent ledger row(s)`);
    } finally {
        conn.release();
    }
};

const ensureRentPaymentSchema = () => {
    if (!schemaPromise) {
        schemaPromise = runSchema().catch((e) => {
            schemaPromise = null; // retry on the next call
            throw e;
        });
    }
    return schemaPromise;
};

// ---------------------------------------------------------------------------
// Input normalisation / validation
// ---------------------------------------------------------------------------
const cleanRequestId = (v) => {
    if (blank(v)) return null;
    const s = String(v).trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(s)) {
        throw new RentPaymentError("The request id is not valid. Please reload the page and try again.", { code: "VALIDATION" });
    }
    return s;
};

const normalizeRecordInput = (raw = {}, { today = todayStr() } = {}) => {
    const bad = (message) => new RentPaymentError(message, { status: 400, code: "VALIDATION" });

    const amount = money(raw.amount);
    if (!(amount > 0)) throw bad("Enter the amount received (it must be greater than 0).");
    if (amount > MAX_AMOUNT) throw bad(`The amount looks too large. A single rent payment can be at most ${inr(MAX_AMOUNT)}.`);

    const paid_from = parseDay(raw.paid_from);
    const paid_till = parseDay(raw.paid_till);
    if (!paid_from || !paid_till) throw bad("Enter both the 'Paid from' and 'Paid till' dates.");
    if (paid_till < paid_from) throw bad("'Paid till' must be on or after 'Paid from'.");
    if (dayDiff(paid_from, paid_till) + 1 > MAX_SPAN_DAYS) {
        throw bad(`One payment can cover at most about 12 months. Record a separate payment for each period.`);
    }
    if (paid_from < "2000-01-01") throw bad("'Paid from' is not a sensible date.");
    if (paid_till > addDays(today, MAX_FUTURE_DAYS)) throw bad("'Paid till' is too far in the future. Please check the year.");

    let received_on = null;
    if (!blank(raw.received_on)) {
        received_on = parseDay(raw.received_on);
        if (!received_on) throw bad("'Received on' is not a valid date.");
        if (received_on > addDays(today, 1)) throw bad("'Received on' cannot be in the future.");
        if (received_on < addDays(today, -MAX_BACKDATE_DAYS)) throw bad("'Received on' is too far in the past.");
    }

    return {
        amount,
        paid_from,
        paid_till,
        received_on,
        notes: cleanText(raw.notes, 500),
        notes_provided: raw.notes !== undefined,
        request_id: cleanRequestId(raw.request_id),
        allow_overlap: truthy(raw.allow_overlap),
        scope: ["split", "room"].includes(String(raw.scope || "").toLowerCase()) ? String(raw.scope).toLowerCase() : "self",
        notify_tenant: raw.notify_tenant === undefined ? true : truthy(raw.notify_tenant)
    };
};

const normalizeReason = (reason, what) => {
    const r = cleanText(reason, 400);
    if (!r || r.length < 3) {
        throw new RentPaymentError(`Please enter the reason for ${what} (at least 3 characters). It is kept in the audit trail.`, { status: 400, code: "REASON_REQUIRED" });
    }
    return r;
};

// "received on" -> DATETIME for the ledger. Today (or nothing) = now; a past day = midday of that day.
const paymentDateParam = (receivedOn, today = todayStr()) => (!receivedOn || receivedOn === today ? null : `${receivedOn} 12:00:00`);

// ---------------------------------------------------------------------------
// Tenant + ledger lookups
// ---------------------------------------------------------------------------
const OWN_OR_GROUP = `(b.tenant_id = ? OR EXISTS (
        SELECT 1 FROM bill_group_members bgm INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id
        WHERE bg.bill_id = b.id AND bgm.tenant_id = ?))`;

const loadTenantLocked = async (conn, tenantId) => {
    const [rows] = await conn.execute(
        `SELECT t.id, t.role, t.full_name, t.created_by, COALESCE(t.status, 'active') AS status, t.is_active,
                td.room_id, td.rent,
                DATE_FORMAT(td.paid_from, '%Y-%m-%d') AS paid_from,
                DATE_FORMAT(td.paid_till, '%Y-%m-%d') AS paid_till,
                DATE_FORMAT(td.arrival_date, '%Y-%m-%d') AS arrival_date
         FROM tenants t LEFT JOIN tenant_details td ON td.tenant_id = t.id
         WHERE t.id = ? FOR UPDATE`,
        [tenantId]
    );
    const tenant = rows[0];
    if (!tenant) throw new RentPaymentError("Tenant not found.", { status: 404, code: "TENANT_NOT_FOUND" });
    if (tenant.role !== "tenant") throw new RentPaymentError("Rent payments can only be recorded for tenants.", { status: 400, code: "NOT_A_TENANT" });
    if (tenant.room_id === null || tenant.room_id === undefined) throw new RentPaymentError("This tenant has no stay details yet.", { status: 409, code: "NO_STAY_DETAILS" });
    if (tenant.status !== "active" || Number(tenant.is_active) === 0) {
        throw new RentPaymentError("This tenant is checked out / archived. Restore the tenant before changing payments.", { status: 409, code: "TENANT_INACTIVE" });
    }
    return tenant;
};

/** Dated ledger rows of the tenant (own + shared-group bills) that overlap [from, till]. */
const findOverlaps = async (conn, tenantId, from, till, excludeLedgerId = null) => {
    const [rows] = await conn.execute(
        `SELECT bp.id AS ledger_id, bp.bill_id, bp.amount, bp.payment_method, b.status AS bill_status,
                DATE_FORMAT(bp.paid_from, '%Y-%m-%d') AS paid_from,
                DATE_FORMAT(bp.paid_till, '%Y-%m-%d') AS paid_till
         FROM bill_payments bp INNER JOIN bills b ON b.id = bp.bill_id
         WHERE b.deleted_at IS NULL AND bp.paid_from IS NOT NULL AND bp.paid_till IS NOT NULL
           AND bp.paid_from <= ? AND bp.paid_till >= ?
           AND ${OWN_OR_GROUP}
           ${excludeLedgerId ? "AND bp.id <> ?" : ""}
         ORDER BY bp.paid_from`,
        excludeLedgerId ? [till, from, tenantId, tenantId, excludeLedgerId] : [till, from, tenantId, tenantId]
    );
    return rows;
};

const assertNoOverlap = async (conn, tenantId, from, till, allowOverlap, excludeLedgerId = null) => {
    if (allowOverlap) return;
    const conflicts = await findOverlaps(conn, tenantId, from, till, excludeLedgerId);
    if (!conflicts.length) {
        // An unpaid rent bill for the same days would stay open (and collect fines) next to this payment.
        const open = excludeLedgerId ? [] : (await findOpenBills(conn, tenantId)).filter((b) => b.period_from && b.period_from <= till && b.period_till >= from);
        if (!open.length) return;
        const b = open[0];
        throw new RentPaymentError(
            `There is an unpaid ${b.shared ? "shared room " : ""}bill with ${inr(b.due)} due for ${prettyDay(b.period_from)} to ${prettyDay(b.period_till)}. ` +
            `To settle that bill, collect it from the Bills module. Recording here creates a separate payment and leaves the bill unpaid.`,
            { status: 409, code: "PERIOD_OVERLAP", details: { open_bills: open } }
        );
    }
    const first = conflicts[0];
    throw new RentPaymentError(
        `This period overlaps an existing payment of ${inr(first.amount)} for ${prettyDay(first.paid_from)} to ${prettyDay(first.paid_till)}` +
        `${conflicts.length > 1 ? ` (and ${conflicts.length - 1} more)` : ""}. ` +
        `If that bill is only partly paid, settle it from Bills instead. Otherwise confirm to record it anyway.`,
        { status: 409, code: "PERIOD_OVERLAP", details: { conflicts } }
    );
};

/** Unpaid bills with rent on them (own + shared). */
const findOpenBills = async (conn, tenantId) => {
    const [rows] = await conn.execute(
        `SELECT b.id AS bill_id, DATE_FORMAT(b.period_from, '%Y-%m-%d') AS period_from, DATE_FORMAT(b.period_till, '%Y-%m-%d') AS period_till,
                (b.total_amount + COALESCE(b.fine_amount, 0) - COALESCE(b.paid_amount, 0)) AS due,
                (b.bill_group_id IS NOT NULL) AS shared
         FROM bills b
         WHERE b.deleted_at IS NULL AND b.status <> 'paid' AND b.rent_amount > 0 AND b.rent_included = 1 AND ${OWN_OR_GROUP}
         ORDER BY b.period_from`,
        [tenantId, tenantId]
    );
    return rows.map((r) => ({ ...r, due: Number(r.due), shared: !!Number(r.shared) })).filter((r) => r.due > 0);
};

/** Active tenants in the same room as this tenant (this tenant included). */
const roomOccupants = async (conn, tenantId) => {
    const [rows] = await conn.execute(
        `SELECT t.id, t.full_name, td.rent, r.room_number,
                DATE_FORMAT(td.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(td.paid_till, '%Y-%m-%d') AS paid_till
         FROM tenant_details me
         INNER JOIN tenant_details td ON td.room_id = me.room_id AND td.pg_id = me.pg_id
         INNER JOIN tenants t ON t.id = td.tenant_id
         LEFT JOIN rooms r ON r.id = td.room_id
         WHERE me.tenant_id = ? AND t.role = 'tenant' AND t.is_active = 1 AND COALESCE(t.status, 'active') = 'active'
         ORDER BY t.full_name`,
        [tenantId]
    );
    return rows.map((r) => ({ ...r, rent: Number(r.rent || 0) }));
};

/** Everyone a bill belongs to: the members of its bill group, or just the bill's own tenant. */
const billMemberIds = async (conn, billId, fallbackTenantId) => {
    const [rows] = await conn.execute(
        `SELECT bgm.tenant_id FROM bill_group_members bgm INNER JOIN bill_groups bg ON bg.id = bgm.bill_group_id WHERE bg.bill_id = ?`,
        [billId]
    );
    const ids = rows.length ? rows.map((r) => Number(r.tenant_id)) : [Number(fallbackTenantId)];
    return ids.sort((a, b) => a - b);
};

/** The payment that decides the paid window: furthest paid_till (latest payment wins a tie). */
const bestLedgerWindow = async (conn, tenantId) => {
    const [rows] = await conn.execute(
        `SELECT DATE_FORMAT(bp.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(bp.paid_till, '%Y-%m-%d') AS paid_till
         FROM bill_payments bp INNER JOIN bills b ON b.id = bp.bill_id
         WHERE b.deleted_at IS NULL AND bp.paid_from IS NOT NULL AND bp.paid_till IS NOT NULL AND ${OWN_OR_GROUP}
         ORDER BY bp.paid_till DESC, bp.id DESC LIMIT 1`,
        [tenantId, tenantId]
    );
    return rows[0] ? { from: rows[0].paid_from, till: rows[0].paid_till } : null;
};

const writeWindow = async (conn, tenantId, window, arrivalDate) => {
    let from = window ? window.from : null;
    let till = window ? window.till : null;
    if (!window && !paidWindowNullable) {
        // Very old schema that could not be altered: "nothing paid" = the day before arrival.
        if (!arrivalDate) return;
        from = till = addDays(arrivalDate, -1);
    }
    await conn.execute(`UPDATE tenant_details SET paid_from = ?, paid_till = ? WHERE tenant_id = ?`, [from, till, tenantId]);
};

/**
 * Keep tenant_details.paid_from/paid_till (what the app + lists read) in step with the ledger.
 *   - old: window of the payment that was removed / changed (or null)
 *   - neu: window of the payment that was added / changed (or null)
 * The stored window is only touched when it is affected, so unrelated manual history is left alone.
 */
const refreshPaidWindow = async (conn, tenant, { old = null, neu = null } = {}) => {
    const [rows] = await conn.execute(
        `SELECT DATE_FORMAT(paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(paid_till, '%Y-%m-%d') AS paid_till,
                DATE_FORMAT(arrival_date, '%Y-%m-%d') AS arrival_date
         FROM tenant_details WHERE tenant_id = ? FOR UPDATE`,
        [tenant.id]
    );
    const td = rows[0] || {};
    const matchesOld = old && td.paid_from === old.from && td.paid_till === old.till;

    if (matchesOld) {
        await writeWindow(conn, tenant.id, await bestLedgerWindow(conn, tenant.id), td.arrival_date);
    } else if (neu && (!td.paid_till || neu.till >= td.paid_till)) {
        await writeWindow(conn, tenant.id, neu, td.arrival_date);
    }
    const [after] = await conn.execute(
        `SELECT DATE_FORMAT(paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(paid_till, '%Y-%m-%d') AS paid_till FROM tenant_details WHERE tenant_id = ?`,
        [tenant.id]
    );
    return after[0] || { paid_from: null, paid_till: null };
};

// ---------------------------------------------------------------------------
// Row writers
// ---------------------------------------------------------------------------
const insertRentRows = async (conn, { tenantId, roomId, adminId, amount, from, till, receivedOn, notes, source, requestId }) => {
    const billId = await BillModel.createBill(conn, {
        tenant_id: tenantId, room_id: roomId, billing_month: from.slice(0, 7),
        period_from: from, period_till: till, rent_amount: amount,
        electricity_amount: 0, maintenance_amount: 0, other_charges: 0,
        total_amount: amount, sent_at: new Date(), valid_until: till,
        created_by: adminId, fine_applied_days: 0, initial_email_sent: 0,
        fine_start_date: till, daily_fine_rate: 100, max_fine: 0
    });

    const paidAt = paymentDateParam(receivedOn);
    const [cash] = await conn.execute(
        `INSERT INTO cash_payments (bill_id, tenant_id, amount, paid_from, paid_till, payment_date, verified_by, otp, status, notes, source, request_id)
         VALUES (?, ?, ?, ?, ?, COALESCE(?, NOW()), ?, ?, 'verified', ?, ?, ?)`,
        [billId, tenantId, amount, from, till, paidAt, adminId, ADMIN_OTP_MARKER, notes, source, requestId]
    );
    const cashId = cash.insertId;

    const [ledger] = await conn.execute(
        `INSERT INTO bill_payments (bill_id, amount, payment_date, payment_method, transaction_id, paid_from, paid_till, is_partial)
         VALUES (?, ?, COALESCE(?, NOW()), 'cash', ?, ?, ?, 0)`,
        [billId, amount, paidAt, `CASH-${cashId}`, from, till]
    );

    await conn.execute(`UPDATE bills SET status = 'paid', paid_amount = ? WHERE id = ?`, [amount, billId]);
    return { billId, cashId, ledgerId: ledger.insertId };
};

const snapshot = (o) => JSON.parse(JSON.stringify(o, (k, v) => (v instanceof Date ? v.toISOString() : v)));

// ---------------------------------------------------------------------------
// Serialisation for the admin UI
// ---------------------------------------------------------------------------
const serializeRow = (r, tenantId) => {
    const isAdminRecorded = r.cash_otp === ADMIN_OTP_MARKER;
    const cancelled = r.cash_status === "cancelled";
    const pureRentBill =
        Number(r.electricity_amount || 0) === 0 && Number(r.maintenance_amount || 0) === 0 &&
        Number(r.other_charges || 0) === 0 && Number(r.fine_amount || 0) === 0;
    const manageable = !!(isAdminRecorded && !cancelled && r.cash_id && r.ledger_id && pureRentBill &&
        (Number(r.bill_tenant_id) === Number(tenantId) || !!r.group_names) && Number(r.bill_ledger_count) === 1 && Number(r.bill_proof_count || 0) === 0);

    let kind = "online";
    let label = "Online / proof";
    if (r.cash_id) {
        kind = "cash";
        if (r.cash_source === SOURCE.INITIAL) label = "Move-in rent (recorded by admin)";
        else if (isAdminRecorded) label = "Recorded by admin";
        else label = "Cash (tenant OTP verified)";
    } else if (String(r.payment_method || "").toLowerCase() === "cash") {
        kind = "cash";
        label = "Cash";
    } else if (r.payment_method) {
        label = `${String(r.payment_method).replace(/_/g, " ")}`;
    }
    if (cancelled) label = `${label} - voided`;

    return {
        key: r.cash_id ? `cash-${r.cash_id}` : (r.ledger_id ? `ledger-${r.ledger_id}` : `x-${Math.random()}`),
        payment_id: r.cash_id || null,           // id used by correct / void
        ledger_id: r.ledger_id || null,
        bill_id: r.bill_id,
        kind,
        source: r.cash_source || (r.cash_id ? (isAdminRecorded ? SOURCE.ADMIN : "tenant_cash") : "online"),
        label,
        amount: Number(r.amount),
        paid_from: r.paid_from || null,
        paid_till: r.paid_till || null,
        payment_date: r.payment_date || null,
        method: r.payment_method || (r.cash_id ? "cash" : null),
        status: cancelled ? "voided" : "verified",
        notes: r.notes && r.notes !== "INITIAL-RENT" ? r.notes : null,
        recorded_by: r.recorded_by_name || null,
        voided_at: r.cancelled_at || null,
        void_reason: r.cancel_reason || null,
        bill_status: r.bill_status || null,
        can_manage: manageable,
        shared: !!r.group_names,
        shared_with: r.group_names || null,
        paid_by: r.group_names ? r.payer_name || null : null
    };
};

// ---------------------------------------------------------------------------
// LIST
// ---------------------------------------------------------------------------
const listTenantPayments = async (tenantId) => {
    await ensureRentPaymentSchema();
    const [tenantRows] = await db.execute(
        `SELECT t.id, t.full_name, t.role, COALESCE(t.status, 'active') AS status, t.is_active, td.rent, td.payment_date AS rent_due_day,
                DATE_FORMAT(td.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(td.paid_till, '%Y-%m-%d') AS paid_till,
                DATE_FORMAT(td.arrival_date, '%Y-%m-%d') AS arrival_date
         FROM tenants t INNER JOIN tenant_details td ON td.tenant_id = t.id WHERE t.id = ?`,
        [tenantId]
    );
    const tenant = tenantRows[0];
    if (!tenant) throw new RentPaymentError("Tenant not found.", { status: 404, code: "TENANT_NOT_FOUND" });

    const [ledgerRows] = await db.execute(
        `SELECT bp.id AS ledger_id, bp.bill_id, bp.amount, bp.payment_method, bp.transaction_id, bp.payment_date,
                DATE_FORMAT(bp.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(bp.paid_till, '%Y-%m-%d') AS paid_till,
                b.status AS bill_status, b.tenant_id AS bill_tenant_id,
                b.electricity_amount, b.maintenance_amount, b.other_charges, b.fine_amount,
                cp.id AS cash_id, cp.otp AS cash_otp, cp.status AS cash_status, cp.source AS cash_source, cp.notes,
                cp.cancelled_at, cp.cancel_reason, a.name AS recorded_by_name,
                (SELECT COUNT(*) FROM bill_payments x WHERE x.bill_id = bp.bill_id) AS bill_ledger_count,
                (SELECT COUNT(*) FROM payment_proofs pp WHERE pp.bill_id = bp.bill_id) AS bill_proof_count,
                (SELECT GROUP_CONCAT(gt.full_name ORDER BY gt.full_name SEPARATOR ', ') FROM bill_group_members gm
                   INNER JOIN bill_groups g ON g.id = gm.bill_group_id INNER JOIN tenants gt ON gt.id = gm.tenant_id
                  WHERE g.bill_id = b.id) AS group_names,
                (SELECT pt.full_name FROM tenants pt WHERE pt.id = b.tenant_id) AS payer_name
         FROM bill_payments bp
         INNER JOIN bills b ON b.id = bp.bill_id AND b.deleted_at IS NULL
         LEFT JOIN cash_payments cp ON cp.bill_id = bp.bill_id AND bp.transaction_id = CONCAT('CASH-', cp.id)
         LEFT JOIN admins a ON a.id = cp.verified_by
         WHERE ${OWN_OR_GROUP}
         ORDER BY (bp.paid_till IS NULL), bp.paid_till DESC, bp.id DESC
         LIMIT 150`,
        [tenantId, tenantId]
    );

    // Voided admin-recorded payments stay visible as history (their ledger row is gone).
    const [voidedRows] = await db.execute(
        `SELECT NULL AS ledger_id, cp.bill_id, cp.amount, 'cash' AS payment_method, cp.payment_date,
                DATE_FORMAT(cp.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(cp.paid_till, '%Y-%m-%d') AS paid_till,
                NULL AS bill_status, cp.tenant_id AS bill_tenant_id,
                0 AS electricity_amount, 0 AS maintenance_amount, 0 AS other_charges, 0 AS fine_amount,
                cp.id AS cash_id, cp.otp AS cash_otp, cp.status AS cash_status, cp.source AS cash_source, cp.notes,
                cp.cancelled_at, cp.cancel_reason, a.name AS recorded_by_name, 0 AS bill_ledger_count, 0 AS bill_proof_count,
                (SELECT GROUP_CONCAT(gt.full_name ORDER BY gt.full_name SEPARATOR ', ') FROM bill_group_members gm
                   INNER JOIN bill_groups g ON g.id = gm.bill_group_id INNER JOIN tenants gt ON gt.id = gm.tenant_id
                  WHERE g.bill_id = b.id) AS group_names,
                (SELECT pt.full_name FROM tenants pt WHERE pt.id = b.tenant_id) AS payer_name
         FROM cash_payments cp INNER JOIN bills b ON b.id = cp.bill_id LEFT JOIN admins a ON a.id = cp.verified_by
         WHERE (cp.tenant_id = ? OR EXISTS (SELECT 1 FROM bill_group_members vm INNER JOIN bill_groups vg ON vg.id = vm.bill_group_id
                 WHERE vg.bill_id = cp.bill_id AND vm.tenant_id = ?)) AND cp.status = 'cancelled'
         ORDER BY cp.cancelled_at DESC, cp.id DESC LIMIT 50`,
        [tenantId, tenantId]
    );

    // Verified cash rows that never got a ledger mirror (very old production data).
    const [orphanCash] = await db.execute(
        `SELECT NULL AS ledger_id, cp.bill_id, cp.amount, 'cash' AS payment_method, cp.payment_date,
                DATE_FORMAT(cp.paid_from, '%Y-%m-%d') AS paid_from, DATE_FORMAT(cp.paid_till, '%Y-%m-%d') AS paid_till,
                b.status AS bill_status, b.tenant_id AS bill_tenant_id,
                b.electricity_amount, b.maintenance_amount, b.other_charges, b.fine_amount,
                cp.id AS cash_id, cp.otp AS cash_otp, cp.status AS cash_status, cp.source AS cash_source, cp.notes,
                cp.cancelled_at, cp.cancel_reason, a.name AS recorded_by_name, 0 AS bill_ledger_count, 0 AS bill_proof_count,
                (SELECT GROUP_CONCAT(gt.full_name ORDER BY gt.full_name SEPARATOR ', ') FROM bill_group_members gm
                   INNER JOIN bill_groups g ON g.id = gm.bill_group_id INNER JOIN tenants gt ON gt.id = gm.tenant_id
                  WHERE g.bill_id = b.id) AS group_names,
                (SELECT pt.full_name FROM tenants pt WHERE pt.id = b.tenant_id) AS payer_name
         FROM cash_payments cp INNER JOIN bills b ON b.id = cp.bill_id AND b.deleted_at IS NULL
         LEFT JOIN admins a ON a.id = cp.verified_by
         WHERE cp.tenant_id = ? AND cp.status = 'verified'
           AND NOT EXISTS (SELECT 1 FROM bill_payments bp WHERE bp.bill_id = cp.bill_id AND bp.transaction_id = CONCAT('CASH-', cp.id))`,
        [tenantId]
    );

    const payments = [...ledgerRows, ...orphanCash, ...voidedRows].map((r) => serializeRow(r, tenantId));

    // Warnings: overlapping active periods (the classic sign of a re-recorded payment)
    const active = payments.filter((p) => p.status === "verified" && p.paid_from && p.paid_till);
    const warnings = [];
    for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
            const a = active[i], b = active[j];
            if (a.bill_id === b.bill_id) continue; // instalments of the same bill are normal
            if (a.paid_from <= b.paid_till && b.paid_from <= a.paid_till) {
                warnings.push({
                    type: "overlap",
                    keys: [a.key, b.key],
                    message: `${prettyDay(a.paid_from)}-${prettyDay(a.paid_till)} (${inr(a.amount)}) overlaps ${prettyDay(b.paid_from)}-${prettyDay(b.paid_till)} (${inr(b.amount)}). One of them may be a duplicate.`
                });
            }
        }
    }

    const best = await bestLedgerWindow(db, tenantId);
    let windowSource = "none";
    if (tenant.paid_till) windowSource = best && best.till === tenant.paid_till && best.from === tenant.paid_from ? "ledger" : "stored_only";

    const today = todayStr();
    let coverage = { state: "none", days: null };
    if (tenant.paid_till) {
        const d = dayDiff(today, tenant.paid_till);
        coverage = d >= 0 ? { state: "covered", days: d } : { state: "expired", days: -d };
    }

    const occupants = await roomOccupants(db, tenantId);
    const latestTill = occupants.map((o) => o.paid_till).filter(Boolean).sort().pop() || null;
    const roomRent = Math.max(0, ...occupants.map((o) => o.rent));

    return {
        room: occupants.length > 1 ? {
            room_number: occupants[0].room_number,
            occupants: occupants.map((o) => ({ ...o, share: splitEvenly(o.rent, occupants.length)[0] })),
            suggested: suggestNextPeriod({ paid_till: latestTill, arrival_date: tenant.arrival_date, rent: roomRent })
        } : null,
        open_bills: await findOpenBills(db, tenantId),
        tenant: {
            id: tenant.id, full_name: tenant.full_name, rent: Number(tenant.rent || 0), rent_due_day: tenant.rent_due_day,
            arrival_date: tenant.arrival_date, paid_from: tenant.paid_from, paid_till: tenant.paid_till,
            is_active: tenant.status === "active" && Number(tenant.is_active) !== 0
        },
        window: { paid_from: tenant.paid_from, paid_till: tenant.paid_till, source: windowSource, coverage },
        suggested: suggestNextPeriod({ ...tenant, rent: splitEvenly(Number(tenant.rent || 0), occupants.length || 1)[0] }),
        payments,
        warnings
    };
};

/** Same day next month, minus one day (1 Nov -> 30 Nov, 5 Dec -> 4 Jan, 31 Jan -> 27 Feb). */
const monthEnd = (from) => {
    const [y, mo, d] = from.split("-").map(Number);
    const lastNext = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    const next = new Date(Date.UTC(y, mo, Math.min(d, lastNext)));
    next.setUTCDate(next.getUTCDate() - 1);
    return next.toISOString().slice(0, 10);
};

/** A sensible default for the next payment: the day after the current coverage, one month long. */
const suggestNextPeriod = (tenant) => {
    const base = tenant.paid_till ? addDays(tenant.paid_till, 1) : (tenant.arrival_date || todayStr());
    return { paid_from: base, paid_till: monthEnd(base), amount: Number(tenant.rent || 0) };
};

// ---------------------------------------------------------------------------
// RECORD (append a new payment)
// ---------------------------------------------------------------------------

/** Read-only validation step (no writes) so callers can fail BEFORE doing anything with side effects. */
const prepareRecord = async (conn, tenantId, raw) => {
    await ensureRentPaymentSchema();
    const input = normalizeRecordInput(raw);
    // A retry of a request that was already saved (e.g. the browser timed out) is not an overlap with itself.
    if (input.request_id) {
        const [dup] = await conn.execute(`SELECT id FROM cash_payments WHERE request_id = ? AND tenant_id = ? LIMIT 1`, [input.request_id, tenantId]);
        if (dup.length) return input;
    }
    await assertNoOverlap(conn, tenantId, input.paid_from, input.paid_till, input.allow_overlap);
    return input;
};

/** Writes the payment. Runs inside the caller's transaction. */
const applyRecord = async (conn, tenantId, input, { adminId, roomId = null, source = SOURCE.ADMIN } = {}) => {
    await ensureRentPaymentSchema();
    if (!adminId) throw new RentPaymentError("Could not tell which admin is recording this payment.", { status: 400 });

    // Idempotency: the same request id never records twice (double click / retry after a timeout).
    if (input.request_id) {
        const [dup] = await conn.execute(
            `SELECT cp.id, cp.bill_id, cp.tenant_id FROM cash_payments cp WHERE cp.request_id = ? LIMIT 1`,
            [input.request_id]
        );
        if (dup.length) {
            if (Number(dup[0].tenant_id) !== Number(tenantId)) {
                throw new RentPaymentError("This request id was already used. Please reload the page and try again.", { status: 409, code: "REQUEST_ID_REUSED" });
            }
            return { duplicate: true, payment_id: dup[0].id, bill_id: dup[0].bill_id, window: null };
        }
    }

    const tenant = await loadTenantLocked(conn, tenantId);
    await assertNoOverlap(conn, tenantId, input.paid_from, input.paid_till, input.allow_overlap);

    const ids = await insertRentRows(conn, {
        tenantId, roomId: roomId || tenant.room_id, adminId,
        amount: input.amount, from: input.paid_from, till: input.paid_till,
        receivedOn: input.received_on, notes: source === SOURCE.INITIAL ? "INITIAL-RENT" : input.notes,
        source, requestId: input.request_id
    });

    const window = await refreshPaidWindow(conn, tenant, { neu: { from: input.paid_from, till: input.paid_till } });

    await BillModel.insertBillAudit(conn, {
        bill_id: ids.billId, admin_id: adminId,
        action: source === SOURCE.INITIAL ? "initial_rent_recorded" : "rent_payment_recorded",
        before_data: null,
        after_data: snapshot({ cash_payment_id: ids.cashId, ledger_id: ids.ledgerId, amount: input.amount, paid_from: input.paid_from, paid_till: input.paid_till, received_on: input.received_on, notes: input.notes, overlap_confirmed: input.allow_overlap }),
        note: source === SOURCE.INITIAL ? "Move-in rent recorded when the tenant was added" : "Rent payment recorded by admin"
    });

    return { duplicate: false, payment_id: ids.cashId, bill_id: ids.billId, ledger_id: ids.ledgerId, window, tenant_name: tenant.full_name };
};

/** Move-in rent while creating a tenant (the tenant row + details already exist in this transaction). */
const recordInitialRent = async (conn, { tenantId, roomId, adminId, rent, paidFrom, paidTill }) => {
    const input = normalizeRecordInput({ amount: rent, paid_from: paidFrom, paid_till: paidTill });
    return applyRecord(conn, tenantId, { ...input, notes: "INITIAL-RENT", request_id: null, allow_overlap: true }, { adminId, roomId, source: SOURCE.INITIAL });
};

const withTransaction = async (fn) => {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const out = await fn(conn);
        await conn.commit();
        return out;
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        if (e && e.code === "ER_DUP_ENTRY" && /request_id/.test(String(e.message))) {
            throw new RentPaymentError("This payment was already submitted. Please reload to see it.", { status: 409, code: "DUPLICATE_REQUEST" });
        }
        throw e;
    } finally {
        conn.release();
    }
};

const notifyRecorded = async (tenantId, tenantName, billId) => {
    try {
        const NotificationEventManager = require("../utils/notification.events");
        const bill = await BillModel.getBillById(billId);
        if (bill) await NotificationEventManager.onTenantBillPaid(bill, { id: tenantId, full_name: tenantName });
    } catch (e) {
        console.error("Rent payment notification failed:", e.message);
    }
};

/** Lock several tenant rows in a fixed order (no deadlocks between two admins). */
const lockTenants = async (conn, ids) => {
    const out = [];
    for (const id of [...ids].sort((a, b) => a - b)) out.push(await loadTenantLocked(conn, id));
    return out;
};

const assertNoOverlapForAll = async (conn, tenants, input, excludeLedgerId = null) => {
    for (const t of tenants) {
        try {
            await assertNoOverlap(conn, t.id, input.paid_from, input.paid_till, input.allow_overlap, excludeLedgerId);
        } catch (e) {
            if (e.code === "PERIOD_OVERLAP" && tenants.length > 1) e.message = `${t.full_name}: ${e.message}`;
            throw e;
        }
    }
};

/** Which roommates a "split" / "room" payment is for, validated against the live room assignment. */
const resolveShares = async (conn, tenantId, raw, input) => {
    const occupants = await roomOccupants(conn, tenantId);
    if (occupants.length < 2) {
        throw new RentPaymentError("This tenant does not share the room with another active tenant. Please reload the page.", { status: 409, code: "NOT_SHARED_ROOM" });
    }
    if (input.scope === "room") return occupants.map((o) => ({ tenantId: Number(o.id) }));

    const allowed = new Set(occupants.map((o) => Number(o.id)));
    const shares = (Array.isArray(raw.shares) ? raw.shares : []).map((s) => ({ tenantId: Number(s.tenant_id), amount: money(s.amount) }));
    if (!shares.length) throw new RentPaymentError("Select at least one roommate and enter the amount each one paid.", { code: "VALIDATION" });
    if (new Set(shares.map((s) => s.tenantId)).size !== shares.length || shares.some((s) => !allowed.has(s.tenantId))) {
        throw new RentPaymentError("The list of roommates has changed. Please reload the page and try again.", { status: 409, code: "ROOM_CHANGED" });
    }
    if (shares.some((s) => !(s.amount > 0) || s.amount > MAX_AMOUNT)) throw new RentPaymentError("Enter a valid amount for every selected roommate.", { code: "VALIDATION" });
    return shares.sort((a, b) => a.tenantId - b.tenantId);
};

/** One shared payment for the whole room. */
const recordRoom = async (conn, tenantId, input, shares, adminId) => {
    if (input.request_id) {
        const [dup] = await conn.execute(`SELECT id, bill_id FROM cash_payments WHERE request_id = ? AND tenant_id = ? LIMIT 1`, [input.request_id, tenantId]);
        if (dup.length) return { duplicate: true, payment_id: dup[0].id, bill_id: dup[0].bill_id, recipients: [] };
    }
    const members = await lockTenants(conn, shares.map((s) => s.tenantId));
    const payer = members.find((m) => Number(m.id) === Number(tenantId));
    await assertNoOverlapForAll(conn, members, input);

    const ids = await insertRentRows(conn, {
        tenantId, roomId: payer.room_id, adminId, amount: input.amount, from: input.paid_from, till: input.paid_till,
        receivedOn: input.received_on, notes: input.notes, source: SOURCE.ADMIN, requestId: input.request_id
    });
    const [group] = await conn.execute(`INSERT INTO bill_groups (bill_id, billing_month, created_by) VALUES (?, ?, ?)`, [ids.billId, input.paid_from.slice(0, 7), adminId]);
    await conn.execute(`UPDATE bills SET bill_group_id = ? WHERE id = ?`, [group.insertId, ids.billId]);
    for (const m of members) {
        await conn.execute(`INSERT INTO bill_group_members (bill_group_id, tenant_id) VALUES (?, ?)`, [group.insertId, m.id]);
        await refreshPaidWindow(conn, m, { neu: { from: input.paid_from, till: input.paid_till } });
    }
    await BillModel.insertBillAudit(conn, {
        bill_id: ids.billId, admin_id: adminId, action: "rent_payment_recorded", before_data: null,
        after_data: snapshot({ cash_payment_id: ids.cashId, amount: input.amount, paid_from: input.paid_from, paid_till: input.paid_till, shared_by: members.map((m) => m.id), paid_by: tenantId }),
        note: `Shared room rent recorded by admin for ${members.length} tenants`
    });
    return {
        duplicate: false, payment_id: ids.cashId, bill_id: ids.billId,
        recipients: members.map((m) => ({ id: m.id, name: m.full_name, billId: ids.billId, amount: input.amount, shared: true }))
    };
};

/** One separate payment per roommate, in one transaction. */
const recordSplit = async (conn, tenantId, input, shares, adminId) => {
    await lockTenants(conn, shares.map((s) => s.tenantId));
    const done = [];
    for (const share of shares) {
        const requestId = input.request_id ? `${input.request_id.slice(0, 50)}_${share.tenantId}` : null;
        try {
            const r = await applyRecord(conn, share.tenantId, { ...input, amount: share.amount, request_id: requestId }, { adminId, source: SOURCE.ADMIN });
            done.push({ ...r, id: share.tenantId, amount: share.amount });
        } catch (e) {
            if (e.code === "PERIOD_OVERLAP") {
                const [[t]] = await conn.query(`SELECT full_name FROM tenants WHERE id = ?`, [share.tenantId]);
                e.message = `${t.full_name}: ${e.message}`;
            }
            throw e;
        }
    }
    const fresh = done.filter((d) => !d.duplicate);
    return {
        duplicate: !fresh.length, payment_id: done[0].payment_id, bill_id: done[0].bill_id,
        recipients: fresh.map((d) => ({ id: d.id, name: d.tenant_name, billId: d.bill_id, amount: d.amount, shared: false }))
    };
};

const notifyShared = async (recipient, input) => {
    try {
        const TenantNotifications = require("./tenant.notification.service");
        await TenantNotifications.sendTenantNotification(recipient.id, "BILL_PAID", {
            title: "Room Rent Received",
            message: `Shared room rent of ${inr(recipient.amount)} for ${prettyDay(input.paid_from)} to ${prettyDay(input.paid_till)} has been received.`,
            entity_id: recipient.billId, entity_type: "bill", link: "/tenant-payments/history"
        });
    } catch (e) {
        console.error("Shared rent notification failed:", e.message);
    }
};

const recordPayment = async ({ tenantId, adminId, input: raw }) => {
    await ensureRentPaymentSchema();
    // In split mode each roommate has their own amount; validate the common fields with the first one.
    const isSplit = String((raw && raw.scope) || "").toLowerCase() === "split";
    const input = normalizeRecordInput(isSplit ? { ...raw, amount: raw.shares?.[0]?.amount } : raw);
    if (!adminId) throw new RentPaymentError("Could not tell which admin is recording this payment.", { status: 400 });

    const result = await withTransaction(async (conn) => {
        if (input.scope === "self") {
            const r = await applyRecord(conn, tenantId, input, { adminId, source: SOURCE.ADMIN });
            return { ...r, recipients: r.duplicate ? [] : [{ id: tenantId, name: r.tenant_name, billId: r.bill_id, amount: input.amount, shared: false }] };
        }
        const shares = await resolveShares(conn, tenantId, raw, input);
        return input.scope === "room" ? recordRoom(conn, tenantId, input, shares, adminId) : recordSplit(conn, tenantId, input, shares, adminId);
    });

    if (input.notify_tenant) {
        for (const r of result.recipients) {
            if (r.shared) await notifyShared(r, input);
            else await notifyRecorded(r.id, r.name, r.billId);
        }
    }
    return { ...result, input };
};

// ---------------------------------------------------------------------------
// Shared guard for correct / void
// ---------------------------------------------------------------------------
const loadManageable = async (conn, tenantId, paymentId) => {
    const [cps] = await conn.execute(
        `SELECT cp.*, DATE_FORMAT(cp.paid_from, '%Y-%m-%d') AS pf, DATE_FORMAT(cp.paid_till, '%Y-%m-%d') AS pt
         FROM cash_payments cp WHERE cp.id = ?
           AND (cp.tenant_id = ? OR EXISTS (SELECT 1 FROM bill_group_members gm INNER JOIN bill_groups g ON g.id = gm.bill_group_id
                                            WHERE g.bill_id = cp.bill_id AND gm.tenant_id = ?))
         FOR UPDATE`,
        [paymentId, tenantId, tenantId]
    );
    const cp = cps[0];
    if (!cp) throw new RentPaymentError("Payment not found for this tenant.", { status: 404, code: "PAYMENT_NOT_FOUND" });
    if (cp.status === "cancelled") throw new RentPaymentError("This payment has already been voided.", { status: 409, code: "ALREADY_VOIDED" });
    if (cp.otp !== ADMIN_OTP_MARKER) {
        throw new RentPaymentError("This cash payment was verified by the tenant's OTP, so it cannot be edited here. Manage it from the Bills module.", { status: 409, code: "NOT_ADMIN_RECORDED" });
    }

    const [bills] = await conn.execute(`SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL FOR UPDATE`, [cp.bill_id]);
    const bill = bills[0];
    const memberIds = bill ? await billMemberIds(conn, bill.id, bill.tenant_id) : [];
    if (!bill || !memberIds.includes(Number(tenantId))) {
        throw new RentPaymentError("The bill of this payment is missing or belongs to someone else.", { status: 409, code: "BILL_MISMATCH" });
    }
    if (Number(bill.electricity_amount || 0) !== 0 || Number(bill.maintenance_amount || 0) !== 0 || Number(bill.other_charges || 0) !== 0 || Number(bill.fine_amount || 0) !== 0) {
        throw new RentPaymentError("This bill also contains other charges or a fine, so it must be managed from the Bills module.", { status: 409, code: "BILL_HAS_CHARGES" });
    }

    const [ledger] = await conn.execute(`SELECT * FROM bill_payments WHERE bill_id = ? FOR UPDATE`, [cp.bill_id]);
    if (ledger.length !== 1 || ledger[0].transaction_id !== `CASH-${cp.id}`) {
        throw new RentPaymentError("This bill has other payments recorded against it, so it must be managed from the Bills module.", { status: 409, code: "BILL_HAS_OTHER_PAYMENTS" });
    }
    const [proofs] = await conn.execute(`SELECT COUNT(*) AS c FROM payment_proofs WHERE bill_id = ?`, [cp.bill_id]);
    if (Number(proofs[0].c) > 0) {
        throw new RentPaymentError("A payment proof is attached to this bill, so it must be managed from the Bills module.", { status: 409, code: "BILL_HAS_PROOF" });
    }
    return { cp, bill, ledger: ledger[0], memberIds };
};

// ---------------------------------------------------------------------------
// CORRECT (audited in-place fix of an admin-recorded payment)
// ---------------------------------------------------------------------------
const correctPayment = async ({ tenantId, paymentId, adminId, input: raw }) => {
    await ensureRentPaymentSchema();
    const reason = normalizeReason(raw && raw.reason, "this correction");
    const input = normalizeRecordInput(raw);

    return withTransaction(async (conn) => {
        await loadTenantLocked(conn, tenantId);
        const { cp, bill, ledger, memberIds } = await loadManageable(conn, tenantId, paymentId);

        const today = todayStr();
        const newPaidAt = paymentDateParam(input.received_on, today);
        const oldAmount = Number(cp.amount);
        const unchanged =
            oldAmount === input.amount && cp.pf === input.paid_from && cp.pt === input.paid_till &&
            !input.received_on && (!input.notes_provided || (input.notes || null) === (cp.notes && cp.notes !== "INITIAL-RENT" ? cp.notes : null));
        if (unchanged) throw new RentPaymentError("Nothing was changed.", { status: 400, code: "NO_CHANGES" });

        for (const id of memberIds) await assertNoOverlap(conn, id, input.paid_from, input.paid_till, input.allow_overlap, ledger.id);

        const before = snapshot({
            amount: oldAmount, paid_from: cp.pf, paid_till: cp.pt, payment_date: ledger.payment_date, notes: cp.notes,
            bill: { billing_month: bill.billing_month, rent_amount: bill.rent_amount, total_amount: bill.total_amount, paid_amount: bill.paid_amount, status: bill.status }
        });

        await conn.execute(
            `UPDATE bills SET billing_month = ?, period_from = ?, period_till = ?, rent_amount = ?, total_amount = ?, paid_amount = ?,
                    status = 'paid', valid_until = ?, fine_start_date = ?, fine_amount = 0 WHERE id = ?`,
            [input.paid_from.slice(0, 7), input.paid_from, input.paid_till, input.amount, input.amount, input.amount, input.paid_till, input.paid_till, bill.id]
        );
        await conn.execute(
            `UPDATE cash_payments SET amount = ?, paid_from = ?, paid_till = ?, payment_date = COALESCE(?, payment_date),
                    notes = ${input.notes_provided ? "?" : "notes"} WHERE id = ?`,
            input.notes_provided ? [input.amount, input.paid_from, input.paid_till, newPaidAt, input.notes, cp.id] : [input.amount, input.paid_from, input.paid_till, newPaidAt, cp.id]
        );
        await conn.execute(
            `UPDATE bill_payments SET amount = ?, paid_from = ?, paid_till = ?, payment_date = COALESCE(?, payment_date) WHERE id = ?`,
            [input.amount, input.paid_from, input.paid_till, newPaidAt, ledger.id]
        );

        let window = null;
        for (const id of memberIds) {
            const w = await refreshPaidWindow(conn, { id }, {
                old: { from: cp.pf, till: cp.pt },
                neu: { from: input.paid_from, till: input.paid_till }
            });
            if (id === Number(tenantId)) window = w;
        }

        await BillModel.insertBillAudit(conn, {
            bill_id: bill.id, admin_id: adminId, action: "rent_payment_corrected",
            before_data: before,
            after_data: snapshot({ amount: input.amount, paid_from: input.paid_from, paid_till: input.paid_till, received_on: input.received_on, notes: input.notes_provided ? input.notes : cp.notes }),
            note: `Correction: ${reason}`
        });

        return { payment_id: cp.id, bill_id: bill.id, window, reason };
    });
};

// ---------------------------------------------------------------------------
// VOID (audited reversal of an admin-recorded payment)
// ---------------------------------------------------------------------------
const voidPayment = async ({ tenantId, paymentId, adminId, reason: rawReason }) => {
    await ensureRentPaymentSchema();
    const reason = normalizeReason(rawReason, "voiding this payment");

    return withTransaction(async (conn) => {
        await loadTenantLocked(conn, tenantId);
        const { cp, bill, ledger, memberIds } = await loadManageable(conn, tenantId, paymentId);

        const before = snapshot({
            cash_payment: { id: cp.id, amount: cp.amount, paid_from: cp.pf, paid_till: cp.pt, payment_date: cp.payment_date, notes: cp.notes, source: cp.source, verified_by: cp.verified_by },
            ledger: { id: ledger.id, amount: ledger.amount, payment_method: ledger.payment_method, transaction_id: ledger.transaction_id, payment_date: ledger.payment_date },
            bill: { id: bill.id, billing_month: bill.billing_month, rent_amount: bill.rent_amount, total_amount: bill.total_amount, paid_amount: bill.paid_amount, status: bill.status }
        });

        // 1) the cash record stays as an audit trail, flagged cancelled (every verified-only query already ignores it)
        await conn.execute(
            `UPDATE cash_payments SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = ?, cancel_reason = ? WHERE id = ?`,
            [adminId, reason, cp.id]
        );
        // 2) remove the ledger row so revenue, dashboards, receipts and the tenant's app all drop it at once
        await conn.execute(`DELETE FROM bill_payments WHERE id = ?`, [ledger.id]);
        // 3) hide the bill (soft delete, kept for audit)
        await BillModel.softDeleteBill(conn, bill.id, adminId);
        for (const table of ["tenant_notifications", "admin_notifications"]) {
            try { await conn.execute(`DELETE FROM ${table} WHERE entity_type = 'bill' AND entity_id = ?`, [bill.id]); } catch (_) { /* table may not exist */ }
        }

        let window = null;
        for (const id of memberIds) {
            const w = await refreshPaidWindow(conn, { id }, { old: { from: cp.pf, till: cp.pt } });
            if (id === Number(tenantId)) window = w;
        }

        await BillModel.insertBillAudit(conn, {
            bill_id: bill.id, admin_id: adminId, action: "rent_payment_voided",
            before_data: before, after_data: snapshot({ voided: true, paid_window_after: window }), note: `Voided: ${reason}`
        });

        return { payment_id: cp.id, bill_id: bill.id, window, reason };
    });
};

module.exports = {
    RentPaymentError,
    SOURCE,
    ensureRentPaymentSchema,
    normalizeRecordInput,
    prepareRecord,
    applyRecord,
    recordInitialRent,
    recordPayment,
    correctPayment,
    voidPayment,
    listTenantPayments,
    notifyRecorded,
    suggestNextPeriod,
    // exposed for tests
    _internals: { parseDay, addDays, dayDiff, bestLedgerWindow, refreshPaidWindow, findOverlaps }
};
