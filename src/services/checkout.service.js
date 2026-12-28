/**
 * Checkout lifecycle - the single source of truth for a tenant leaving the PG.
 *
 *   tenant requests (leaving date >= 1 month away)
 *        |
 *        v
 *   PENDING --(admin rejects, reason required)--> REJECTED
 *        |  \--(tenant withdraws)--------------> CANCELLED
 *        v
 *   APPROVED --(admin withdraws approval, reason)--> REJECTED
 *        |  \--(tenant withdraws)----------------> CANCELLED
 *        v   (only the TENANT can do this, on/after the approved leaving date, with no dues)
 *   COMPLETED  ->  tenant becomes status 'checked_out', bed freed, signed out
 *        |
 *        v
 *   room security: refund_status pending -> refunded (any method, recorded by an admin). It is ONE amount
 *   per room: returning it on one record closes it for every roommate (see room.deposit.service.js).
 *
 * Every date comparison happens in SQL (CURDATE / DATE_ADD) so the server, the database and the
 * tenant agree on what "today" and "one month" mean. Dates always leave SQL as 'YYYY-MM-DD'.
 */
const db = require("../config/db");
const RoomDeposit = require("./room.deposit.service");
const ensureSchema = () => require("../config/room.billing.schema")();
const tenantService = require("./tenant.service");
const NotificationService = require("./notification.service");
const TenantNotificationService = require("./tenant.notification.service");

const NOTICE_MONTHS = 1;
const OPEN_STATUSES = ["pending", "approved"];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

class CheckoutError extends Error {
    constructor(status, message, code = null, extra = null) {
        super(message);
        this.name = "CheckoutError";
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

const D = (col) => `DATE_FORMAT(${col}, '%Y-%m-%d')`;
const money = (v) => Math.round(Number(v || 0) * 100) / 100;
const inr = (v) => `₹${money(v).toLocaleString("en-IN")}`;

/** Outstanding dues across the tenant's own bills and shared room bills. */
const DUES_SQL = (tenantExpr) => `
    SELECT COALESCE(SUM(GREATEST(b.total_amount + COALESCE(b.fine_amount,0) - COALESCE(b.paid_amount,0), 0)), 0)
    FROM bills b
    WHERE b.deleted_at IS NULL AND b.status <> 'paid'
      AND (b.tenant_id = ${tenantExpr} OR b.bill_group_id IN (
            SELECT m.bill_group_id FROM bill_group_members m WHERE m.tenant_id = ${tenantExpr}))`;

const outstandingDues = async (executor, tenantId) => {
    const [rows] = await executor.execute(
        `SELECT COALESCE(SUM(GREATEST(b.total_amount + COALESCE(b.fine_amount,0) - COALESCE(b.paid_amount,0), 0)), 0) AS due,
                COUNT(*) AS bills
         FROM bills b
         WHERE b.deleted_at IS NULL AND b.status <> 'paid'
           AND (b.tenant_id = ? OR b.bill_group_id IN (
                 SELECT m.bill_group_id FROM bill_group_members m WHERE m.tenant_id = ?))`,
        [tenantId, tenantId]
    );
    return { due: money(rows[0].due), bills: Number(rows[0].bills || 0) };
};

const dbDates = async (executor = db) => {
    const [rows] = await executor.execute(
        `SELECT ${D("CURDATE()")} AS today, ${D(`DATE_ADD(CURDATE(), INTERVAL ${NOTICE_MONTHS} MONTH)`)} AS min_leaving_date`
    );
    return rows[0];
};

/** Validates a 'YYYY-MM-DD' string as a real calendar date. Returns it normalised, or null. */
const normaliseDate = async (executor, value) => {
    const v = String(value || "").trim().slice(0, 10);
    if (!ISO_DATE.test(v)) return null;
    // Reject impossible days (e.g. 2027-02-31) in code: databases differ in how strictly they parse them.
    const [y, m, d] = v.split("-").map(Number);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
    const [rows] = await executor.execute(`SELECT ${D("STR_TO_DATE(?, '%Y-%m-%d')")} AS d`, [v]);
    return rows[0].d || null;
};

const REQUEST_COLUMNS = `
    c.id, c.tenant_id, c.tenant_name, c.tenant_email, c.tenant_phone,
    c.pg_id, c.pg_name, c.room_id, c.room_number,
    ${D("c.arrival_date")} AS arrival_date,
    CASE WHEN c.deposit_id IS NOT NULL AND c.refund_status <> 'refunded' AND c.status IN ('pending','approved','completed')
         THEN (SELECT GREATEST(d.amount - d.settled, 0) FROM room_deposits d WHERE d.id = c.deposit_id)
         ELSE c.security_fee END AS security_fee,
    c.deposit_id,
    (SELECT d.returned_to FROM room_deposits d WHERE d.id = c.deposit_id AND d.amount > 0 AND d.settled >= d.amount) AS security_returned_to,
    (SELECT GROUP_CONCAT(x.full_name ORDER BY x.full_name SEPARATOR ', ')
       FROM tenant_details xd INNER JOIN tenants x ON x.id = xd.tenant_id
      WHERE xd.deposit_id = c.deposit_id AND x.id <> c.tenant_id) AS security_shared_with,
    c.source, c.status,
    c.requested_at,
    ${D("c.requested_leaving_date")} AS requested_leaving_date,
    ${D("c.approved_leaving_date")} AS approved_leaving_date,
    ${D("c.actual_leaving_date")} AS actual_leaving_date,
    c.tenant_reason, c.decided_by, c.decided_by_name, c.decided_at, c.decision_note, c.cancelled_at,
    c.completed_at,
    c.refund_status, c.deduction_amount, c.deduction_note, c.refund_amount, c.refunded_at, c.refunded_by_name,
    DATEDIFF(COALESCE(c.approved_leaving_date, c.requested_leaving_date), CURDATE()) AS days_to_leave,
    DATEDIFF(c.requested_leaving_date, DATE(c.requested_at)) AS notice_days`;

const loadRequest = async (executor, id, lock = false) => {
    await ensureSchema();
    const [rows] = await executor.execute(
        `SELECT ${REQUEST_COLUMNS} FROM checkout_requests c WHERE c.id = ? LIMIT 1${lock ? " FOR UPDATE" : ""}`, [id]
    );
    return rows[0] || null;
};

const loadTenantSnapshot = async (executor, tenantId, lock = false) => {
    await require("../config/room.billing.schema")();
    // Lock ONLY the tenant row (joined room / PG rows must stay free for other work).
    if (lock) await executor.execute(`SELECT id FROM tenants WHERE id = ? FOR UPDATE`, [tenantId]);
    const [rows] = await executor.execute(
        `SELECT t.id, t.full_name, t.email, t.country_code, t.phone, t.status, t.is_active, t.role,
                td.pg_id, td.room_id, td.deposit_id,
                COALESCE((SELECT GREATEST(d.amount - d.settled, 0) FROM room_deposits d WHERE d.id = td.deposit_id),
                         td.security_deposit, td.security_fee) AS security_fee, ${D("td.arrival_date")} AS arrival_date,
                p.name AS pg_name, r.room_number
         FROM tenants t
         LEFT JOIN tenant_details td ON td.tenant_id = t.id
         LEFT JOIN pgs p ON p.id = td.pg_id
         LEFT JOIN rooms r ON r.id = td.room_id
         WHERE t.id = ? LIMIT 1`, [tenantId]
    );
    return rows[0] || null;
};

const assertActiveTenant = (me) => {
    if (!me) throw new CheckoutError(404, "Account not found.");
    if (me.role && me.role !== "tenant") throw new CheckoutError(403, "Only tenants can request a checkout.");
    if ((me.status && me.status !== "active") || me.is_active === 0) {
        throw new CheckoutError(400, "Your stay is already closed.");
    }
};

const findOpen = async (executor, tenantId, lock = false) => {
    const [rows] = await executor.execute(
        `SELECT ${REQUEST_COLUMNS} FROM checkout_requests c
         WHERE c.tenant_id = ? AND c.status IN ('pending','approved')
         ORDER BY c.id DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`, [tenantId]
    );
    return rows[0] || null;
};

const notifyAdmins = (type, data) =>
    NotificationService.sendNotificationToAuthorizedAdmins(type, { entity_type: "checkout", ...data }, "checkouts")
        .catch(e => console.error("Checkout admin notification failed:", e.message));

const notifyTenant = (tenantId, type, data) =>
    TenantNotificationService.sendTenantNotification(tenantId, type, { entity_type: "checkout", ...data })
        .catch(e => console.error("Checkout tenant notification failed:", e.message));

/**
 * What a departing tenant's record should say about the room's security. Locks the room's deposit so a
 * refund being recorded at the same moment cannot be missed.
 */
const securityAtDeparture = async (conn, me) => {
    const d = await RoomDeposit.lock(conn, me.deposit_id);
    if (!d) {
        const fee = money(me.security_fee);
        return { id: null, amount: fee, status: fee > 0 ? "pending" : "not_due" };
    }
    const amount = money(d.amount);
    const status = amount <= 0 ? "not_due" : RoomDeposit.balanceOf(d) > 0 ? "pending" : "refunded";
    return { id: d.id, amount, status, returned: status === "refunded" ? d : null };
};

const applySecurity = async (conn, requestId, sec) => {
    await conn.execute(
        `UPDATE checkout_requests
         SET deposit_id = ?, security_fee = ?, refund_status = ?, refund_amount = ?, refunded_at = ?, refunded_by_name = ?
         WHERE id = ?`,
        [sec.id, sec.amount, sec.status, sec.returned ? 0 : null, sec.returned?.returned_at || null,
         sec.returned?.returned_by_name || null, requestId]);
};

/* ------------------------------------------------------------------ */
/* Tenant side (mobile app)                                           */
/* ------------------------------------------------------------------ */

/** Everything the app needs to render the checkout screen in one call. */
const getTenantStatus = async (tenantId) => {
    const me = await loadTenantSnapshot(db, tenantId);
    if (!me) throw new CheckoutError(404, "Account not found.");
    const dates = await dbDates();
    const { due, bills } = await outstandingDues(db, tenantId);

    const open = await findOpen(db, tenantId);
    let request = open;
    let state = open ? open.status : "none";

    if (!open) {
        const [rows] = await db.execute(
            `SELECT ${REQUEST_COLUMNS} FROM checkout_requests c WHERE c.tenant_id = ? ORDER BY c.id DESC LIMIT 1`, [tenantId]
        );
        // Show the last decision only if it was a rejection the tenant still needs to see.
        if (rows[0] && rows[0].status === "rejected") { request = rows[0]; state = "rejected"; }
    }

    const blockers = [];
    let canCheckout = false;
    if (state === "approved") {
        if (request.days_to_leave > 0) blockers.push("LEAVING_DATE_NOT_REACHED");
        if (due > 0) blockers.push("DUES_PENDING");
        canCheckout = blockers.length === 0;
    }

    return {
        state,                                   // none | pending | approved | rejected
        request,
        can_request: state === "none" || state === "rejected",
        can_checkout: canCheckout,
        blockers,
        policy: { notice_months: NOTICE_MONTHS, today: dates.today, min_leaving_date: dates.min_leaving_date },
        stay: {
            pg_name: me.pg_name, room_number: me.room_number,
            arrival_date: me.arrival_date, security_fee: money(me.security_fee),
            ...(await securityFlags(me))
        },
        dues: { outstanding_amount: due, unpaid_bills: bills }
    };
};

/** Lets the app say "shared by the room" / "already returned" instead of promising each roommate the full fee. */
const securityFlags = async (me) => {
    if (!me.deposit_id) return { security_shared: false, security_returned: false };
    const [[f]] = await db.execute(
        `SELECT d.amount > 0 AND d.settled >= d.amount AS returned,
                (SELECT COUNT(*) FROM tenant_details x WHERE x.deposit_id = d.id) AS people
           FROM room_deposits d WHERE d.id = ?`, [me.deposit_id]);
    return { security_shared: Number(f?.people) > 1, security_returned: !!Number(f?.returned) };
};

const requestCheckout = async (tenantId, { leaving_date, reason } = {}) => {
    const conn = await db.getConnection();
    let created;
    try {
        await conn.beginTransaction();

        // Locking the tenant row serialises concurrent requests (double taps, two devices).
        const me = await loadTenantSnapshot(conn, tenantId, true);
        assertActiveTenant(me);

        if (await findOpen(conn, tenantId, true)) {
            throw new CheckoutError(409, "You already have an open checkout request.", "REQUEST_EXISTS");
        }

        const leaving = await normaliseDate(conn, leaving_date);
        if (!leaving) throw new CheckoutError(400, "Please choose a valid leaving date.", "INVALID_DATE");

        const { min_leaving_date } = await dbDates(conn);
        if (leaving < min_leaving_date) {
            throw new CheckoutError(
                400,
                `Checkout must be requested at least ${NOTICE_MONTHS} month before you leave. The earliest leaving date you can choose is ${min_leaving_date}.`,
                "NOTICE_TOO_SHORT",
                { min_leaving_date }
            );
        }

        const cleanReason = String(reason || "").trim().slice(0, 500) || null;
        const phone = me.phone ? `${me.country_code || ""} ${me.phone}`.trim() : null;

        const [result] = await conn.execute(
            `INSERT INTO checkout_requests
                (tenant_id, tenant_name, tenant_email, tenant_phone, pg_id, pg_name, room_id, room_number,
                 arrival_date, security_fee, source, requested_leaving_date, tenant_reason, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'tenant', ?, ?, 'pending')`,
            [tenantId, me.full_name, me.email, phone, me.pg_id || null, me.pg_name || null, me.room_id || null,
             me.room_number || null, me.arrival_date || null, money(me.security_fee), leaving, cleanReason]
        );
        await conn.execute(`UPDATE checkout_requests SET deposit_id = ? WHERE id = ?`, [me.deposit_id || null, result.insertId]);
        created = await loadRequest(conn, result.insertId);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }

    await notifyAdmins("CHECKOUT_REQUESTED", {
        title: "Checkout request",
        message: `${created.tenant_name} (${created.pg_name || "PG"}${created.room_number ? `, room ${created.room_number}` : ""}) wants to leave on ${created.requested_leaving_date}.${created.tenant_reason ? ` Reason: ${created.tenant_reason}` : ""}`,
        entity_id: created.id, link: "/checkouts"
    });
    return created;
};


const cancelRequest = async (tenantId) => {
    const conn = await db.getConnection();
    let cancelled;
    try {
        await conn.beginTransaction();
        const me = await loadTenantSnapshot(conn, tenantId, true);
        assertActiveTenant(me);
        const open = await findOpen(conn, tenantId, true);
        if (!open) throw new CheckoutError(404, "You have no open checkout request.");
        await conn.execute(
            `UPDATE checkout_requests SET status = 'cancelled', cancelled_at = NOW() WHERE id = ? AND status IN ('pending','approved')`,
            [open.id]
        );
        cancelled = await loadRequest(conn, open.id);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    await notifyAdmins("CHECKOUT_CANCELLED", {
        title: "Checkout request withdrawn",
        message: `${cancelled.tenant_name} withdrew their checkout request${cancelled.pg_name ? ` (${cancelled.pg_name}${cancelled.room_number ? `, room ${cancelled.room_number}` : ""})` : ""}.`,
        entity_id: cancelled.id, link: "/checkouts"
    });
    return cancelled;
};

/** The tenant's own, final step. Only possible after approval, on/after the leaving date, with no dues. */
const completeByTenant = async (tenantId) => {
    const conn = await db.getConnection();
    let done;
    try {
        await conn.beginTransaction();
        const me = await loadTenantSnapshot(conn, tenantId, true);
        assertActiveTenant(me);

        const open = await findOpen(conn, tenantId, true);
        if (!open) {
            throw new CheckoutError(403, "Please request a checkout first. Checkout needs approval from the property team.", "NOT_REQUESTED");
        }
        if (open.status === "pending") {
            throw new CheckoutError(403, "Your checkout request is still waiting for approval.", "NOT_APPROVED");
        }
        if (open.days_to_leave > 0) {
            throw new CheckoutError(409, `You can check out from your approved leaving date, ${open.approved_leaving_date}.`, "TOO_EARLY",
                { approved_leaving_date: open.approved_leaving_date });
        }

        const { due } = await outstandingDues(conn, tenantId);
        if (due > 0) {
            throw new CheckoutError(409,
                `You still have ${inr(due)} outstanding. Please clear your dues before checking out.`,
                "DUES_PENDING", { outstanding_amount: due });
        }

        const { today } = await dbDates(conn);
        await tenantService.checkoutTenant(
            tenantId, today, null, `Checked out by tenant (approved request #${open.id})`, conn
        );

        await conn.execute(
            `UPDATE checkout_requests SET status = 'completed', completed_at = NOW(), actual_leaving_date = ?
             WHERE id = ? AND status = 'approved'`,
            [today, open.id]
        );
        await applySecurity(conn, open.id, await securityAtDeparture(conn, me));
        done = await loadRequest(conn, open.id);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }

    await notifyAdmins("CHECKOUT_COMPLETED", {
        title: "Tenant checked out",
        message: `${done.tenant_name} checked out of ${done.pg_name || "the PG"}${done.room_number ? `, room ${done.room_number}` : ""}.${done.refund_status === "refunded" ? " The room's security was already returned; nothing more is due." : done.refund_status === "pending" ? ` The room's security of ${inr(done.security_fee)} is ready to be returned (once for the whole room).` : ""}`,
        entity_id: done.id, link: "/checkouts"
    });
    return done;
};

/* ------------------------------------------------------------------ */
/* Admin side                                                         */
/* ------------------------------------------------------------------ */

const adminActor = (admin) => ({ id: admin?.id || null, name: admin?.name || admin?.full_name || null });

const approve = async (id, admin, { leaving_date, note } = {}) => {
    const actor = adminActor(admin);
    const conn = await db.getConnection();
    let row;
    try {
        await conn.beginTransaction();
        const cur = await loadRequest(conn, id, true);
        if (!cur) throw new CheckoutError(404, "Checkout request not found.");
        if (cur.status !== "pending") throw new CheckoutError(409, `This request is already ${cur.status}.`);

        let leaving = cur.requested_leaving_date;
        if (leaving_date) {
            const norm = await normaliseDate(conn, leaving_date);
            if (!norm) throw new CheckoutError(400, "Please choose a valid leaving date.");
            const { today } = await dbDates(conn);
            if (norm < today) throw new CheckoutError(400, "The approved leaving date cannot be in the past.");
            leaving = norm;
        }
        await conn.execute(
            `UPDATE checkout_requests
             SET status = 'approved', approved_leaving_date = ?, decided_by = ?, decided_by_name = ?, decided_at = NOW(), decision_note = ?
             WHERE id = ? AND status = 'pending'`,
            [leaving, actor.id, actor.name, String(note || "").trim().slice(0, 500) || null, id]
        );
        row = await loadRequest(conn, id);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }

    const changed = row.approved_leaving_date !== row.requested_leaving_date;
    await notifyTenant(row.tenant_id, "CHECKOUT_APPROVED", {
        title: "Checkout approved",
        message: `Your checkout is approved for ${row.approved_leaving_date}${changed ? ` (you asked for ${row.requested_leaving_date})` : ""}. Open Check out in the app on that day to complete it. ${row.security_returned_to ? "Your room's security has already been returned." : `The room's security of ${inr(row.security_fee)}${row.security_shared_with ? " (one amount for the whole room)" : ""} will be returned by cash, UPI, bank transfer or another method.`}`,
        entity_id: row.id
    });
    return row;
};

const reject = async (id, admin, { reason } = {}) => {
    const actor = adminActor(admin);
    const why = String(reason || "").trim().slice(0, 500);
    if (why.length < 3) throw new CheckoutError(400, "Please give a reason for rejecting this request.");

    const conn = await db.getConnection();
    let row, wasApproved;
    try {
        await conn.beginTransaction();
        const cur = await loadRequest(conn, id, true);
        if (!cur) throw new CheckoutError(404, "Checkout request not found.");
        if (!OPEN_STATUSES.includes(cur.status)) throw new CheckoutError(409, `This request is already ${cur.status}.`);
        wasApproved = cur.status === "approved";
        await conn.execute(
            `UPDATE checkout_requests
             SET status = 'rejected', approved_leaving_date = NULL, decided_by = ?, decided_by_name = ?, decided_at = NOW(), decision_note = ?
             WHERE id = ? AND status IN ('pending','approved')`,
            [actor.id, actor.name, why, id]
        );
        row = await loadRequest(conn, id);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }

    await notifyTenant(row.tenant_id, "CHECKOUT_REJECTED", {
        title: wasApproved ? "Checkout approval withdrawn" : "Checkout request declined",
        message: `${wasApproved ? "Your approved checkout was withdrawn" : "Your checkout request was declined"}. Reason: ${why}`,
        entity_id: row.id
    });
    return row;
};

/** Records the return of the room's security (after deductions, if any). Once, for the whole room. */
const recordRefund = async (id, admin, { deduction_amount, deduction_note } = {}) => {
    const actor = adminActor(admin);
    const deduction = money(deduction_amount);
    if (!(deduction >= 0)) throw new CheckoutError(400, "Deduction must be zero or more.");
    const note = String(deduction_note || "").trim().slice(0, 255);
    await ensureSchema();

    const conn = await db.getConnection();
    let row;
    try {
        await conn.beginTransaction();
        // The room's deposit is locked first, so two roommates' records can never both be paid.
        const [[link]] = await conn.execute(`SELECT deposit_id FROM checkout_requests WHERE id = ?`, [id]);
        const dep = await RoomDeposit.lock(conn, link?.deposit_id);
        const cur = await loadRequest(conn, id, true);
        if (!cur) throw new CheckoutError(404, "Checkout record not found.");
        if (cur.status !== "completed") throw new CheckoutError(409, "The security can only be returned after the tenant has checked out.");
        if (cur.refund_status === "refunded" || (dep && Number(dep.amount) > 0 && RoomDeposit.balanceOf(dep) <= 0)) {
            throw new CheckoutError(409, "This room's security has already been returned.");
        }
        const fee = dep ? RoomDeposit.balanceOf(dep) : money(cur.security_fee);
        if (fee <= 0) throw new CheckoutError(409, "There is no security on record for this room.");
        if (deduction > fee) throw new CheckoutError(400, `The deduction cannot be more than the security (${inr(fee)}).`);
        if (deduction > 0 && note.length < 3) throw new CheckoutError(400, "Please say what the deduction is for.");

        await conn.execute(
            `UPDATE checkout_requests
             SET refund_status = 'refunded', deduction_amount = ?, deduction_note = ?, refund_amount = ?,
                 refunded_at = NOW(), refunded_by = ?, refunded_by_name = ?
             WHERE id = ? AND status = 'completed' AND refund_status <> 'refunded'`,
            [deduction, deduction > 0 ? note : null, money(fee - deduction), actor.id, actor.name, id]
        );
        if (dep) {
            await conn.execute(
                `UPDATE room_deposits SET settled = amount, returned_at = NOW(), returned_to = ?, returned_by_name = ? WHERE id = ?`,
                [cur.tenant_name, actor.name, dep.id]);
            // Roommates who already left are settled by this same payment (amount 0: nothing is paid twice).
            await conn.execute(
                `UPDATE checkout_requests
                 SET refund_status = 'refunded', refund_amount = 0, refunded_at = NOW(), refunded_by = ?, refunded_by_name = ?
                 WHERE deposit_id = ? AND id <> ? AND status = 'completed' AND refund_status = 'pending'`,
                [actor.id, actor.name, dep.id, id]);
            await RoomDeposit.mirror(conn, dep.id);
        }
        row = await loadRequest(conn, id);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    return row;
};

/**
 * Super-admin override for a tenant who cannot (or will not) check out from the app - for example a lost
 * phone or a tenant who already left. Recorded in the same ledger, flagged source = 'admin'.
 */
const adminOverrideCheckout = async (tenantId, admin, { checkout_date, reason } = {}) => {
    const actor = adminActor(admin);
    const why = String(reason || "").trim().slice(0, 500);
    if (why.length < 3) throw new CheckoutError(400, "Please give a reason for checking this tenant out on their behalf.");

    const conn = await db.getConnection();
    let done;
    try {
        await conn.beginTransaction();
        const me = await loadTenantSnapshot(conn, tenantId, true);
        assertActiveTenant(me);
        const date = await normaliseDate(conn, checkout_date);
        if (!date) throw new CheckoutError(400, "Checkout date is required.");

        await tenantService.checkoutTenant(tenantId, date, actor.id, `Admin checkout: ${why}`, conn);

        const sec = await securityAtDeparture(conn, me);
        const fee = sec.amount;
        const open = await findOpen(conn, tenantId, true);
        if (open) {
            await conn.execute(
                `UPDATE checkout_requests
                 SET status = 'completed', source = 'admin', completed_at = NOW(), actual_leaving_date = ?,
                     approved_leaving_date = COALESCE(approved_leaving_date, ?),
                     decided_by = COALESCE(decided_by, ?), decided_by_name = COALESCE(decided_by_name, ?),
                     decided_at = COALESCE(decided_at, NOW()), decision_note = COALESCE(decision_note, ?)
                 WHERE id = ?`,
                [date, date, actor.id, actor.name, `Checked out by admin: ${why}`, open.id]
            );
            await applySecurity(conn, open.id, sec);
            done = await loadRequest(conn, open.id);
        } else {
            const phone = me.phone ? `${me.country_code || ""} ${me.phone}`.trim() : null;
            const [r] = await conn.execute(
                `INSERT INTO checkout_requests
                    (tenant_id, tenant_name, tenant_email, tenant_phone, pg_id, pg_name, room_id, room_number, arrival_date,
                     security_fee, source, requested_leaving_date, tenant_reason, status, approved_leaving_date,
                     decided_by, decided_by_name, decided_at, decision_note, completed_at, actual_leaving_date, refund_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?, 'completed', ?, ?, ?, NOW(), ?, NOW(), ?, ?)`,
                [tenantId, me.full_name, me.email, phone, me.pg_id || null, me.pg_name || null, me.room_id || null,
                 me.room_number || null, me.arrival_date || null, fee, date, why, date, actor.id, actor.name,
                 `Checked out by admin: ${why}`, date, sec.status]
            );
            await applySecurity(conn, r.insertId, sec);
            done = await loadRequest(conn, r.insertId);
        }
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    return done;
};

const buildFilters = (f = {}) => {
    const where = [];
    const params = [];
    const status = String(f.status || "").trim();
    if (status === "open") where.push("c.status IN ('pending','approved')");
    else if (["pending", "approved", "rejected", "cancelled", "completed"].includes(status)) { where.push("c.status = ?"); params.push(status); }
    if (f.pg_id) { where.push("c.pg_id = ?"); params.push(parseInt(f.pg_id, 10)); }
    if (["tenant", "admin"].includes(f.source)) { where.push("c.source = ?"); params.push(f.source); }
    if (["not_due", "pending", "refunded"].includes(f.refund_status)) { where.push("c.refund_status = ?"); params.push(f.refund_status); }
    const leaveExpr = "COALESCE(c.actual_leaving_date, c.approved_leaving_date, c.requested_leaving_date)";
    if (f.year) { where.push(`YEAR(${leaveExpr}) = ?`); params.push(parseInt(f.year, 10)); }
    if (f.month) { where.push(`MONTH(${leaveExpr}) = ?`); params.push(parseInt(f.month, 10)); }
    if (f.search) {
        const s = `%${String(f.search).trim()}%`;
        where.push("(c.tenant_name LIKE ? OR c.tenant_email LIKE ? OR c.tenant_phone LIKE ? OR c.room_number LIKE ? OR c.pg_name LIKE ?)");
        params.push(s, s, s, s, s);
    }
    return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
};

/** Records that still matter: a live request, or a deposit that has not been handed back. */
const PROTECTED_SQL = `(c.status IN ('pending','approved')
    OR (c.status = 'completed' AND c.refund_status = 'pending' AND c.security_fee > 0))`;

/**
 * Permanently deletes checkout records: the ticked ones (ids) or everything matching the filters (all).
 * Only the checkout ledger is touched, never the tenant, their bills or documents.
 */
const deleteRecords = async ({ ids, all, filters, include_protected } = {}) => {
    await ensureSchema();
    let sql, params;
    if (all === true) {
        ({ sql, params } = buildFilters(filters || {}));
    } else {
        params = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
        if (!params.length) throw new CheckoutError(400, "Select at least one checkout record to delete.");
        sql = `WHERE c.id IN (${params.map(() => "?").join(",")})`;
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
            `SELECT c.id, ${PROTECTED_SQL} AS is_protected FROM checkout_requests c ${sql} FOR UPDATE`, params);
        const targets = rows.filter(r => include_protected === true || !Number(r.is_protected)).map(r => r.id);
        for (let i = 0; i < targets.length; i += 500) {
            const chunk = targets.slice(i, i + 500);
            const marks = chunk.map(() => "?").join(",");
            // Remember deleted departures, or the start-up back-fill would create them again.
            await conn.execute(
                `INSERT INTO checkout_deleted (tenant_id, deleted_at)
                 SELECT DISTINCT tenant_id, NOW() FROM checkout_requests WHERE id IN (${marks}) AND status = 'completed'
                 ON DUPLICATE KEY UPDATE deleted_at = NOW()`, chunk);
            await conn.execute(`DELETE FROM checkout_requests WHERE id IN (${marks})`, chunk);
        }
        await conn.commit();
        return { deleted: targets.length, skipped: rows.length - targets.length };
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
};

const list = async (filters = {}) => {
    await ensureSchema();
    const { sql, params } = buildFilters(filters);
    const [rows] = await db.execute(
        `SELECT ${REQUEST_COLUMNS},
                CASE WHEN c.status IN ('pending','approved') THEN (${DUES_SQL("c.tenant_id")}) ELSE NULL END AS outstanding_dues
         FROM checkout_requests c
         ${sql}
         ORDER BY
            CASE c.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
            CASE WHEN c.status IN ('pending','approved') THEN COALESCE(c.approved_leaving_date, c.requested_leaving_date) END ASC,
            COALESCE(c.completed_at, c.decided_at, c.requested_at) DESC
         LIMIT 2000`,
        params
    );
    return rows;
};

const getById = async (id) => {
    const row = await loadRequest(db, id);
    if (!row) return null;
    if (OPEN_STATUSES.includes(row.status)) {
        const { due, bills } = await outstandingDues(db, row.tenant_id);
        row.outstanding_dues = due;
        row.unpaid_bills = bills;
    }
    return row;
};

const stats = async () => {
    await ensureSchema();
    // A room's security is one amount however many roommates are waiting on it: count it once.
    const [[due]] = await db.execute(`
        SELECT COUNT(*) AS n, COALESCE(SUM(x.amount), 0) AS amount FROM (
            SELECT COALESCE(MAX(GREATEST(d.amount - d.settled, 0)), MAX(c.security_fee)) AS amount
              FROM checkout_requests c LEFT JOIN room_deposits d ON d.id = c.deposit_id
             WHERE c.status = 'completed' AND c.refund_status = 'pending'
             GROUP BY COALESCE(c.deposit_id, -c.id)
        ) x`);
    const [[s]] = await db.execute(`
        SELECT
            COALESCE(SUM(status = 'pending'), 0) AS pending,
            COALESCE(SUM(status = 'approved'), 0) AS approved,
            COALESCE(SUM(status = 'completed'), 0) AS completed,
            COALESCE(SUM(status = 'rejected'), 0) AS rejected,
            COALESCE(SUM(status = 'cancelled'), 0) AS cancelled,
            COALESCE(SUM(status = 'approved' AND approved_leaving_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)), 0) AS departing_30d,
            COALESCE(SUM(status = 'approved' AND approved_leaving_date < CURDATE()), 0) AS overdue_departures,
            COALESCE(SUM(CASE WHEN refund_status = 'refunded' THEN refund_amount END), 0) AS refunded_total,
            COALESCE(SUM(CASE WHEN refund_status = 'refunded' THEN deduction_amount END), 0) AS deducted_total,
            COALESCE(SUM(status = 'completed' AND DATE_FORMAT(completed_at, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')), 0) AS completed_this_month,
            COUNT(*) AS total
        FROM checkout_requests`);

    const [monthly] = await db.execute(`
        SELECT DATE_FORMAT(m, '%Y-%m') AS month,
               (SELECT COUNT(*) FROM checkout_requests WHERE DATE_FORMAT(requested_at, '%Y-%m') = DATE_FORMAT(m, '%Y-%m')) AS requested,
               (SELECT COUNT(*) FROM checkout_requests WHERE status = 'completed'
                   AND DATE_FORMAT(COALESCE(actual_leaving_date, completed_at), '%Y-%m') = DATE_FORMAT(m, '%Y-%m')) AS left_count
        FROM (
            SELECT DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL n MONTH) AS m
            FROM (SELECT 0 n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5
                  UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9 UNION SELECT 10 UNION SELECT 11) seq
        ) months
        ORDER BY m ASC`);

    const [upcoming] = await db.execute(
        `SELECT ${REQUEST_COLUMNS} FROM checkout_requests c
         WHERE c.status = 'approved' ORDER BY c.approved_leaving_date ASC LIMIT 8`);

    return { ...s, refunds_pending: due.n, refunds_pending_amount: due.amount, monthly, upcoming };
};

module.exports = {
    CheckoutError, NOTICE_MONTHS,
    getTenantStatus, requestCheckout, cancelRequest, completeByTenant, outstandingDues,
    approve, reject, recordRefund, adminOverrideCheckout,
    list, getById, stats, deleteRecords
};
