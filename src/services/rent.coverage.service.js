"use strict";
/**
 * "Has this tenant already paid (or already been billed) the rent for a month?"
 *
 * Used by bill creation so that a tenant who paid e.g. January - December in advance can still be
 * billed for electricity / maintenance / other charges WITHOUT rent.
 *
 * States per tenant, for one billing month (YYYY-MM):
 *   paid   - a settled rent bill, a paid period, or the tenant's recorded paid window covers the month
 *   billed - an unpaid bill for this month already carries the tenant's rent (charging again would double it)
 *   due    - rent can be charged (partial_till is set when only the first days of the month are paid)
 *
 * A month counts as paid when the paid periods cover all of it, or cover its 15th day. With rent cycles
 * that start mid-month (16 Jan - 15 Feb) this gives each monthly payment exactly one billing month.
 *
 * Also the one place that answers "whose rent is on this bill?", so that paying a bill WITHOUT rent
 * never moves anybody's paid-from / paid-till dates.
 */
const db = require("../config/db");

const pad2 = (n) => String(n).padStart(2, "0");

const monthRange = (month) => {
    const [y, m] = month.split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start: `${month}-01`, mid: `${month}-15`, end: `${month}-${pad2(last)}` };
};

const nextDay = (day) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
};

/** Joins touching / overlapping [from, till] periods. */
const mergePeriods = (periods) => {
    const sorted = periods.filter((p) => p.from && p.till && p.from <= p.till).sort((a, b) => a.from.localeCompare(b.from));
    const out = [];
    for (const p of sorted) {
        const last = out[out.length - 1];
        if (last && p.from <= nextDay(last.till)) last.till = p.till > last.till ? p.till : last.till;
        else out.push({ ...p });
    }
    return out;
};

/** Pure rule, exported for tests. */
const judgePeriods = (periods, month) => {
    const { start, mid, end } = monthRange(month);
    const merged = mergePeriods(periods);
    const covering = merged.find((p) => p.from <= mid && p.till >= mid) || merged.find((p) => p.from <= start && p.till >= end);
    if (covering) return { covered: true, paid_from: covering.from, paid_till: covering.till };
    const partial = merged.find((p) => p.from <= start && p.till >= start);
    return { covered: false, partial_till: partial ? partial.till : null };
};

// A bill is "this tenant's rent" when it includes rent and it is either their own bill,
// or a shared room bill on which their share of the rent was charged.
const RENT_OF_TENANT = `b.rent_included = 1 AND (
        (b.bill_group_id IS NULL AND b.tenant_id = ?)
        OR EXISTS (SELECT 1 FROM bill_group_members m INNER JOIN bill_groups g ON g.id = m.bill_group_id
                    WHERE g.bill_id = b.id AND m.tenant_id = ? AND m.rent_included = 1))`;

const rentStatusFor = async (conn, tenantId, month) => {
    const { start, end } = monthRange(month);

    const [ledger] = await conn.query(
        `SELECT DATE_FORMAT(bp.paid_from, '%Y-%m-%d') AS \`from\`, DATE_FORMAT(bp.paid_till, '%Y-%m-%d') AS till
           FROM bill_payments bp INNER JOIN bills b ON b.id = bp.bill_id
          WHERE b.deleted_at IS NULL AND b.status = 'paid' AND bp.paid_from IS NOT NULL AND bp.paid_till IS NOT NULL
            AND bp.paid_from <= ? AND bp.paid_till >= ? AND ${RENT_OF_TENANT}`,
        [end, start, tenantId, tenantId]
    );
    const fromLedger = judgePeriods(ledger, month);
    if (fromLedger.covered) return { state: "paid", paid_from: fromLedger.paid_from, paid_till: fromLedger.paid_till };

    const [monthBills] = await conn.query(
        `SELECT b.id, b.status FROM bills b
          WHERE b.deleted_at IS NULL AND b.billing_month = ? AND b.rent_amount > 0 AND ${RENT_OF_TENANT}
          ORDER BY (b.status = 'paid') DESC, b.id DESC`,
        [month, tenantId, tenantId]
    );
    if (monthBills.length) {
        const bill = monthBills[0];
        return bill.status === "paid" ? { state: "paid", bill_id: bill.id } : { state: "billed", bill_id: bill.id };
    }

    const [[stored]] = await conn.query(
        `SELECT DATE_FORMAT(paid_from, '%Y-%m-%d') AS \`from\`, DATE_FORMAT(paid_till, '%Y-%m-%d') AS till
           FROM tenant_details WHERE tenant_id = ?`,
        [tenantId]
    );
    const all = judgePeriods(stored ? [...ledger, stored] : ledger, month);
    if (all.covered) return { state: "paid", paid_from: all.paid_from, paid_till: all.paid_till };
    return { state: "due", partial_till: all.partial_till || null };
};

const rentStatusForMany = async (conn, tenantIds, month) => {
    const out = new Map();
    for (const id of tenantIds) out.set(Number(id), await rentStatusFor(conn, Number(id), month));
    return out;
};

const prettyDay = (d) => {
    if (!d) return "";
    const [y, m, day] = String(d).slice(0, 10).split("-");
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${Number(day)} ${names[Number(m) - 1]} ${y}`;
};

/** Short text stored on a bill when rent is left out, shown to the tenant and the admin. */
const exclusionNote = (status) => {
    if (status && status.state === "paid") {
        return status.paid_till ? `Rent already paid up to ${prettyDay(status.paid_till)}` : "Rent already paid for this month";
    }
    if (status && status.state === "billed") return `Rent for this month is on bill #${status.bill_id}`;
    return "Rent is not included in this bill";
};

/** Tenants whose rent is charged on this bill. Empty for a bill without rent. */
const rentTenantIds = async (conn, billId) => {
    const [[bill]] = await conn.query(`SELECT tenant_id, rent_included, bill_group_id FROM bills WHERE id = ?`, [billId]);
    if (!bill || !Number(bill.rent_included)) return [];
    const [members] = await conn.query(
        `SELECT m.tenant_id, m.rent_included FROM bill_group_members m
          INNER JOIN bill_groups g ON g.id = m.bill_group_id WHERE g.bill_id = ?`,
        [billId]
    );
    if (!members.length) return [Number(bill.tenant_id)];
    return members.filter((m) => Number(m.rent_included)).map((m) => Number(m.tenant_id));
};

module.exports = { monthRange, mergePeriods, judgePeriods, rentStatusFor, rentStatusForMany, exclusionNote, rentTenantIds, prettyDay };
