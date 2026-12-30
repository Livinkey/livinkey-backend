"use strict";
/**
 * Meter reading history: the latest HISTORY_LIMIT readings (previous + current, with photos).
 *
 * The admin and the tenant see the same records. Photos older than a tenant's latest
 * HISTORY_LIMIT readings are deleted from cloud storage; the reading NUMBERS and the bills
 * themselves are never deleted.
 *
 * A photo is kept (even if it is older) while its bill is still unpaid, because it is the
 * evidence for money that is still owed. It is removed by a later clean-up once settled.
 */
const db = require("../config/db");
const { deleteFile } = require("./upload.service");

const HISTORY_LIMIT = 4;

// Own bills, or a shared room bill the tenant belongs to.
const TENANT_BILLS = `((b.tenant_id = ? AND b.bill_group_id IS NULL)
        OR EXISTS (SELECT 1 FROM bill_group_members m INNER JOIN bill_groups g ON g.id = m.bill_group_id
                    WHERE g.bill_id = b.id AND m.tenant_id = ?))`;

const HAS_READING = `(b.current_reading IS NOT NULL OR b.electricity_meter_public_id IS NOT NULL
        OR b.electricity_meter_public_id_2 IS NOT NULL OR b.electricity_meter_image IS NOT NULL
        OR b.electricity_meter_image_2 IS NOT NULL)`;

// Readings an admin removed from "Meter readings" history stay hidden here too.
const NOT_HIDDEN = `NOT EXISTS (SELECT 1 FROM electricity_meter_readings emr WHERE emr.bill_id = b.id AND emr.deleted_at IS NOT NULL)`;

const COLUMNS = `b.id, b.billing_month, b.created_at, b.status, b.meter_mode,
        b.previous_reading, b.current_reading, b.units_consumed, b.main_units,
        b.inverter_previous_reading, b.inverter_current_reading, b.inverter_units,
        b.electricity_amount, b.electricity_meter_image, b.electricity_meter_image_2`;

const num = (v) => (v === null || v === undefined ? null : Number(v));

const shape = (r) => ({
    bill_id: r.id,
    billing_month: r.billing_month,
    recorded_at: r.created_at,
    meter_mode: r.meter_mode || "single",
    previous_reading: num(r.previous_reading),
    current_reading: num(r.current_reading),
    units: num(r.units_consumed),
    main_units: num(r.main_units),
    inverter_previous_reading: num(r.inverter_previous_reading),
    inverter_current_reading: num(r.inverter_current_reading),
    inverter_units: num(r.inverter_units),
    electricity_amount: num(r.electricity_amount),
    images: [r.electricity_meter_image, r.electricity_meter_image_2].filter(Boolean)
});

const forTenant = async (tenantId) => {
    const [rows] = await db.query(
        `SELECT ${COLUMNS} FROM bills b
          WHERE b.deleted_at IS NULL AND ${TENANT_BILLS} AND ${HAS_READING} AND ${NOT_HIDDEN}
          ORDER BY b.created_at DESC, b.id DESC LIMIT ${HISTORY_LIMIT}`,
        [tenantId, tenantId]
    );
    return rows.map(shape);
};

/** Room view for billing staff. Roommates' split bills repeat one reading, so repeats are merged. */
const forRoom = async (roomId) => {
    const [rows] = await db.query(
        `SELECT ${COLUMNS} FROM bills b
          WHERE b.deleted_at IS NULL AND b.room_id = ? AND ${HAS_READING} AND ${NOT_HIDDEN}
          ORDER BY b.created_at DESC, b.id DESC LIMIT 60`,
        [roomId]
    );
    const seen = new Set();
    const out = [];
    for (const r of rows.map(shape)) {
        const key = r.current_reading === null
            ? `photo|${r.billing_month}`
            : [r.billing_month, r.previous_reading, r.current_reading, r.inverter_previous_reading, r.inverter_current_reading].join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(r);
        if (out.length === HISTORY_LIMIT) break;
    }
    // The room total for a split reading is the sum of the shares, so no single share is shown.
    return out.map(({ electricity_amount, ...r }) => r);
};

/** Ids of the bills that make up one tenant's latest readings. */
const latestBillIds = async (tenantId) => {
    const [rows] = await db.query(
        `SELECT b.id FROM bills b WHERE b.deleted_at IS NULL AND ${TENANT_BILLS} AND ${HAS_READING}
          ORDER BY b.created_at DESC, b.id DESC LIMIT ${HISTORY_LIMIT}`,
        [tenantId, tenantId]
    );
    return rows.map((r) => Number(r.id));
};

/**
 * Deletes meter photos that have dropped out of the latest readings of EVERY tenant on their bill.
 * Never throws: a clean-up problem must not break billing.
 */
const pruneImages = async (tenantIds) => {
    let removed = 0;
    try {
        const keep = new Map(); // tenantId -> Set(billId)
        const keptFor = async (id) => {
            if (!keep.has(id)) keep.set(id, new Set(await latestBillIds(id)));
            return keep.get(id);
        };

        for (const tenantId of [...new Set((tenantIds || []).map(Number).filter(Boolean))]) {
            const mine = await keptFor(tenantId);
            const [old] = await db.query(
                `SELECT b.id, b.tenant_id, b.bill_group_id,
                        b.electricity_meter_public_id AS p1, b.electricity_meter_resource_type AS t1,
                        b.electricity_meter_public_id_2 AS p2, b.electricity_meter_resource_type_2 AS t2
                   FROM bills b
                  WHERE b.deleted_at IS NULL AND b.status = 'paid' AND ${TENANT_BILLS}
                    AND (b.electricity_meter_public_id IS NOT NULL OR b.electricity_meter_public_id_2 IS NOT NULL)`,
                [tenantId, tenantId]
            );
            for (const bill of old) {
                if (mine.has(Number(bill.id))) continue;
                if (bill.bill_group_id) {
                    const [members] = await db.query(
                        `SELECT tenant_id FROM bill_group_members WHERE bill_group_id = ?`, [bill.bill_group_id]);
                    let needed = false;
                    for (const m of members) {
                        if ((await keptFor(Number(m.tenant_id))).has(Number(bill.id))) { needed = true; break; }
                    }
                    if (needed) continue;
                }

                await db.query(
                    `UPDATE bills SET electricity_meter_image = NULL, electricity_meter_public_id = NULL,
                            electricity_meter_resource_type = NULL, electricity_meter_image_2 = NULL,
                            electricity_meter_public_id_2 = NULL, electricity_meter_resource_type_2 = NULL,
                            updated_at = updated_at
                      WHERE id = ?`, [bill.id]);

                for (const [publicId, type] of [[bill.p1, bill.t1], [bill.p2, bill.t2]]) {
                    if (!publicId) continue;
                    // Never remove a file another bill still points at.
                    const [[used]] = await db.query(
                        `SELECT COUNT(*) AS c FROM bills WHERE electricity_meter_public_id = ? OR electricity_meter_public_id_2 = ?`,
                        [publicId, publicId]);
                    if (Number(used.c)) continue;
                    try { await deleteFile(publicId, type || "image"); removed++; }
                    catch (e) { console.error("Meter photo clean-up failed:", publicId, e.message); }
                }
            }
        }
    } catch (e) {
        console.error("Meter photo clean-up skipped:", e.message);
    }
    return removed;
};

module.exports = { HISTORY_LIMIT, forTenant, forRoom, pruneImages };
