/**
 * "Pay for the whole room": one roommate settles every bill created by one Split bill.
 *
 * Rules (enforced here, on the server):
 *  - only a tenant who has a bill in that split group can pay for it
 *  - always the FULL remaining amount of the group (no partial room payments)
 *  - blocked while any of those bills already has a proof awaiting verification
 */
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** SQL: is there a pending proof covering bill `b` (its own, or a roommate's room payment)? */
const pendingProofSql = (b = "b") => `EXISTS(
    SELECT 1 FROM payment_proofs ppx
     INNER JOIN bills pbx ON pbx.id = ppx.bill_id
     WHERE ppx.status = 'pending'
       AND (ppx.bill_id = ${b}.id
            OR (ppx.payment_scope = 'room' AND ${b}.split_group_id IS NOT NULL AND pbx.split_group_id = ${b}.split_group_id)))`;

/** Every live bill with money owing in the same split group as `billId`; the payer's own bills come last. */
const getRoomRows = async (connection, tenantId, billId, { lock = false } = {}) => {
    const [target] = await connection.execute(
        `SELECT split_group_id FROM bills WHERE id = ? AND deleted_at IS NULL`, [billId]);
    const groupId = target[0] && target[0].split_group_id;
    if (!groupId) throw new Error("This bill is not part of a split room bill.");

    const [mine] = await connection.execute(
        `SELECT id FROM bills WHERE split_group_id = ? AND tenant_id = ? AND deleted_at IS NULL LIMIT 1`, [groupId, tenantId]);
    if (!mine.length) throw new Error("This room bill does not belong to you.");

    const [rows] = await connection.execute(
        `SELECT b.id, b.tenant_id, b.room_id, b.bill_group_id, b.split_group_id, b.billing_month,
                b.total_amount, b.fine_amount, b.paid_amount, b.status,
                b.payment_upi_id, b.payment_account_holder_name, b.payment_bank_name,
                b.payment_account_number, b.payment_ifsc_code,
                GREATEST(b.total_amount + b.fine_amount - b.paid_amount, 0) AS due_amount,
                0 AS has_verified_partial,
                (SELECT full_name FROM tenants WHERE id = b.tenant_id) AS tenant_name
           FROM bills b
          WHERE b.split_group_id = ? AND b.deleted_at IS NULL
          ORDER BY b.id ${lock ? "FOR UPDATE" : ""}`,
        [groupId]);

    return rows
        .filter((r) => Number(r.due_amount) > 0)
        .sort((a, b) => (Number(a.tenant_id) === Number(tenantId)) - (Number(b.tenant_id) === Number(tenantId)) || a.id - b.id);
};

/** Locking read: sees proofs committed by a roommate a moment ago. */
const hasPendingProof = async (connection, billIds) => {
    if (!billIds.length) return false;
    const marks = billIds.map(() => "?").join(",");
    const [rows] = await connection.execute(
        `SELECT ppx.id FROM payment_proofs ppx
          INNER JOIN bills pbx ON pbx.id = ppx.bill_id
          INNER JOIN bills b ON b.id IN (${marks})
          WHERE ppx.status = 'pending'
            AND (ppx.bill_id = b.id
                 OR (ppx.payment_scope = 'room' AND b.split_group_id IS NOT NULL AND pbx.split_group_id = b.split_group_id))
          LIMIT 1 FOR UPDATE`,
        billIds);
    return rows.length > 0;
};

/** The "pay for the room" offers shown in the tenant app. */
const listRoomOptions = async (connection, tenantId) => {
    const [rows] = await connection.execute(
        `SELECT b.id, b.tenant_id, b.split_group_id, b.billing_month, r.room_number,
                t.full_name AS tenant_name,
                b.payment_upi_id, b.payment_account_holder_name, b.payment_bank_name,
                b.payment_account_number, b.payment_ifsc_code,
                GREATEST(b.total_amount + b.fine_amount - b.paid_amount, 0) AS due_amount,
                ${pendingProofSql("b")} AS has_pending
           FROM bills b
          INNER JOIN tenants t ON t.id = b.tenant_id
           LEFT JOIN rooms r ON r.id = b.room_id
          WHERE b.deleted_at IS NULL
            AND b.split_group_id IN (SELECT split_group_id FROM bills
                                      WHERE tenant_id = ? AND split_group_id IS NOT NULL AND deleted_at IS NULL)
          ORDER BY b.created_at DESC, b.id`,
        [tenantId]);

    const groups = new Map();
    for (const row of rows) {
        if (!groups.has(row.split_group_id)) groups.set(row.split_group_id, []);
        groups.get(row.split_group_id).push(row);
    }

    const options = [];
    for (const list of groups.values()) {
        const open = list.filter((r) => Number(r.due_amount) > 0);
        // Nothing to offer when only the tenant's own share is left (the normal Pay button covers it).
        if (!open.some((r) => Number(r.tenant_id) !== Number(tenantId))) continue;
        const mine = list.find((r) => Number(r.tenant_id) === Number(tenantId));
        const pending = open.some((r) => Number(r.has_pending));
        options.push({
            bill_id: mine.id,
            billing_month: mine.billing_month,
            room_number: mine.room_number,
            upi_id: mine.payment_upi_id,
            account_holder: mine.payment_account_holder_name,
            bank_name: mine.payment_bank_name,
            account_number: mine.payment_account_number,
            ifsc_code: mine.payment_ifsc_code,
            total_due: money(open.reduce((s, r) => s + Number(r.due_amount), 0)),
            can_pay: !pending,
            reason: pending ? "A payment for this room bill is awaiting admin verification." : null,
            shares: list.map((r) => ({
                bill_id: r.id,
                tenant_name: r.tenant_name,
                is_me: Number(r.tenant_id) === Number(tenantId),
                due_amount: money(r.due_amount)
            }))
        });
    }
    return options;
};

module.exports = { pendingProofSql, getRoomRows, hasPendingProof, listRoomOptions };
