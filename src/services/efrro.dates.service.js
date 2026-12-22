/**
 * Keeps a tenant's e-FRRO FROM / TILL in step with the approved e-FRRO document.
 *
 * tenant_documents.efrro_scan_status:
 *   processing    the approved document is being read
 *   applied       dates were read and written to the tenant automatically
 *   needs_review  could not be read safely -> an admin enters the dates
 *   manual        an admin entered / corrected the dates
 *
 * Everything that reads expiry (tenant list, reports, reminders, the app) already uses
 * tenant_details.efrro_from / efrro_till, so writing those two columns is all that is needed.
 */
const path = require("path");
const { fork } = require("child_process");
const db = require("../config/db");

const SYNC_WAIT_MS = 20000;   // how long "Approve" waits before finishing in the background
const READ_LIMIT_MS = 120000; // a read that takes longer is abandoned

const ymd = (v) => {
    if (!v) return null;
    if (typeof v === "string") return v.slice(0, 10);
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
};
const pretty = (v) => (v ? new Date(`${ymd(v)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

/** Today in the business time zone, as YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" }).format(new Date());

/**
 * May the tenant upload a new e-FRRO over this approved one? Only AFTER the validity on record has passed
 * (the TILL day itself is still valid; there is no early window).
 */
const renewalState = async (tenantId, approved) => {
    const dates = await tenantDates(tenantId);
    const till = dates?.till || null;
    if (["processing", "needs_review"].includes(approved.efrro_scan_status)) {
        return { allowed: false, till, message: "Your e-FRRO is approved and the office is still confirming its dates. Please try again later." };
    }
    if (till && till < today()) return { allowed: true, till };
    const message = till
        ? `Your e-FRRO is approved and valid till ${pretty(till)}. You can upload the new one only after it expires.`
        : `"E-FRRO" is already approved. Contact the office if it needs to change.`;
    return { allowed: false, till, message };
};

const loadDocument = async (documentId) => {
    const [rows] = await db.execute(
        `SELECT d.*, t.full_name, td.efrro_from AS current_from, td.efrro_till AS current_till, td.tenant_id AS details_id
         FROM tenant_documents d
         JOIN tenants t ON t.id = d.tenant_id
         LEFT JOIN tenant_details td ON td.tenant_id = d.tenant_id
         WHERE d.id = ?`,
        [documentId]
    );
    return rows[0] || null;
};

const saveScan = (documentId, status, { from = null, till = null, note = null } = {}) =>
    db.execute(
        `UPDATE tenant_documents
         SET efrro_scan_status = ?, efrro_detected_from = ?, efrro_detected_till = ?, efrro_scan_note = ?, efrro_scanned_at = NOW()
         WHERE id = ?`,
        [status, from, till, note ? String(note).slice(0, 500) : null, documentId]
    );

const writeTenantDates = (tenantId, from, till) =>
    db.execute(`UPDATE tenant_details SET efrro_from = ?, efrro_till = ? WHERE tenant_id = ?`, [from, till, tenantId]);

/** Once a newer permit has its dates, older ones stop asking for them. */
const retireOlder = (tenantId, documentId) =>
    db.execute(
        `UPDATE tenant_documents SET efrro_scan_status = NULL, efrro_scan_note = NULL
         WHERE tenant_id = ? AND document_type = 'efrro' AND id < ? AND efrro_scan_status = 'needs_review'`,
        [tenantId, documentId]
    );

const tellAdmins = async (doc, title, message) => {
    try {
        await require("./notification.service").sendNotificationToAllAdmins("DOCUMENT_UPLOADED", {
            title, message, entity_id: doc.id, entity_type: "document", link: "/documents"
        });
    } catch (e) { console.error("e-FRRO admin notification failed:", e.message); }
};

/** Only the newest e-FRRO of a tenant may set the dates. */
const newerExists = async (doc) => {
    const [rows] = await db.execute(
        `SELECT id FROM tenant_documents
         WHERE tenant_id = ? AND document_type = 'efrro' AND review_status = 'approved' AND deleted_at IS NULL AND id > ? LIMIT 1`,
        [doc.tenant_id, doc.id]
    );
    return rows.length > 0;
};

/** Read the file in a separate process; it is killed if it takes too long. */
const readInChild = (file, tenantName) => new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, "efrro.reader.child.js"), [], { serialization: "advanced", execArgv: [] });
    const done = (fn, value) => { clearTimeout(timer); fn(value); child.kill("SIGKILL"); };
    const timer = setTimeout(() => done(reject, new Error("Reading took too long")), READ_LIMIT_MS);
    child.once("message", (m) => (m.error ? done(reject, new Error(m.error)) : done(resolve, m.result)));
    child.once("error", (e) => done(reject, e));
    child.once("exit", (code, signal) => done(reject, new Error(`Reader stopped (${signal || code})`)));
    child.send({ buffer: file.buffer, contentType: file.contentType, tenantName });
});

const scan = async (documentId) => {
    const doc = await loadDocument(documentId);
    if (!doc) return { status: "removed" };
    let result;
    try {
        const { fetchDocumentFile } = require("./document.file.service");
        await db.execute(`UPDATE tenant_documents SET efrro_scan_note = 'reading' WHERE id = ? AND efrro_scan_status = 'processing'`, [documentId]);
        const file = await fetchDocumentFile(doc);
        result = await readInChild(file, doc.full_name);
    } catch (e) {
        console.error(`e-FRRO read failed for document ${documentId}:`, e.message);
        result = { confident: false, from: null, till: null, reason: "The file could not be read." };
    }

    // An admin may have typed the dates while we were reading: never overwrite that.
    const fresh = await loadDocument(documentId);
    if (!fresh) return { status: "removed" };
    if (fresh.efrro_scan_status === "manual") {
        return { status: "manual", from: ymd(fresh.efrro_detected_from), till: ymd(fresh.efrro_detected_till) };
    }

    if (result.confident) {
        if (!fresh.details_id) result = { ...result, confident: false, reason: "This tenant has no stay details to update." };
        else if (await newerExists(fresh)) result = { ...result, confident: false, reason: "A newer e-FRRO has already been approved." };
        else if (fresh.current_till && result.till < ymd(fresh.current_till)) {
            result = { ...result, confident: false, reason: `It is valid only till ${pretty(result.till)}, earlier than the date already on record (${pretty(fresh.current_till)}).` };
        }
    }

    if (result.confident) {
        await writeTenantDates(fresh.tenant_id, result.from, result.till);
        await saveScan(documentId, "applied", result);
        await retireOlder(fresh.tenant_id, documentId);
        await tellAdmins(fresh, "e-FRRO dates updated", `${fresh.full_name}: valid ${pretty(result.from)} to ${pretty(result.till)} (read automatically).`);
        return { status: "applied", from: result.from, till: result.till };
    }

    await saveScan(documentId, "needs_review", { from: result.from, till: result.till, note: result.reason });
    await tellAdmins(fresh, "Enter e-FRRO dates", `${fresh.full_name}: the dates could not be set automatically. ${result.reason}`);
    return { status: "needs_review", from: result.from, till: result.till, note: result.reason };
};

// One document at a time: OCR is memory-hungry and the server is small.
let queue = Promise.resolve();
const queued = new Map();
const enqueue = (documentId) => {
    const id = Number(documentId);
    if (queued.has(id)) return queued.get(id);
    const job = queue
        .then(() => scan(id))
        .catch((e) => {
            console.error("e-FRRO scan error:", e.message);
            return saveScan(id, "needs_review", { note: "Automatic reading failed." })
                .catch(() => {})
                .then(() => ({ status: "needs_review", note: "Automatic reading failed." }));
        })
        .finally(() => queued.delete(id));
    queued.set(id, job);
    queue = job;
    return job;
};

/**
 * Start reading an approved e-FRRO. Resolves with the outcome, or with {status:'processing'} when it
 * takes longer than `waitMs` (the read carries on and admins are notified when it finishes).
 */
const startScan = async (documentId, { waitMs = SYNC_WAIT_MS } = {}) => {
    await saveScan(documentId, "processing");
    const job = enqueue(documentId);
    if (!waitMs) return { status: "processing" };
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ status: "processing" }), waitMs); });
    return Promise.race([job, late]).finally(() => clearTimeout(timer));
};

const approvedEfrro = async (documentId) => {
    const doc = await loadDocument(documentId);
    if (!doc || doc.document_type !== "efrro") throw new Error("e-FRRO document not found.");
    if (doc.review_status !== "approved") throw new Error("Approve the e-FRRO first.");
    return doc;
};

const rescan = async (documentId) => {
    await approvedEfrro(documentId);
    return startScan(documentId);
};

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const setManually = async (documentId, from, till) => {
    const doc = await approvedEfrro(documentId);
    if (!isDate(from) || !isDate(till)) throw new Error("Enter both the FROM and the TILL date.");
    if (till <= from) throw new Error("The TILL date must be after the FROM date.");
    if (!doc.details_id) throw new Error("This tenant has no stay details to update.");
    await writeTenantDates(doc.tenant_id, from, till);
    await saveScan(documentId, "manual", { from, till });
    await retireOlder(doc.tenant_id, documentId);
    return { status: "manual", from, till };
};

/**
 * For the tenant edit form: are the dates on record the ones taken from the approved document?
 * (If so the form shows them locked.)
 */
const sourceForTenant = async (tenantId) => {
    const [rows] = await db.execute(
        `SELECT d.id, d.efrro_scan_status, d.efrro_detected_from, d.efrro_detected_till, d.efrro_scan_note, td.efrro_from, td.efrro_till
         FROM tenant_documents d
         LEFT JOIN tenant_details td ON td.tenant_id = d.tenant_id
         WHERE d.tenant_id = ? AND d.document_type = 'efrro' AND d.review_status = 'approved' AND d.deleted_at IS NULL
         ORDER BY d.id DESC LIMIT 1`,
        [tenantId]
    );
    const d = rows[0];
    if (!d || !d.efrro_scan_status) return null;
    const automatic = d.efrro_scan_status === "applied"
        && ymd(d.efrro_detected_from) === ymd(d.efrro_from)
        && ymd(d.efrro_detected_till) === ymd(d.efrro_till);
    return { document_id: d.id, status: d.efrro_scan_status, automatic, note: d.efrro_scan_note || null };
};

const tenantDates = async (tenantId) => {
    const [rows] = await db.execute(`SELECT efrro_from, efrro_till FROM tenant_details WHERE tenant_id = ?`, [tenantId]);
    return rows[0] ? { from: ymd(rows[0].efrro_from), till: ymd(rows[0].efrro_till) } : null;
};

/** The tenant edit form changed the dates: the document no longer waits for them. */
const noteProfileEdit = async (tenantId, before) => {
    const now = await tenantDates(tenantId);
    if (!now || !now.from || !now.till || (now.from === before.from && now.till === before.till)) return;
    const source = await sourceForTenant(tenantId);
    if (source) await saveScan(source.document_id, "manual", now);
};

/**
 * After a restart: start the reads that were still waiting. One that was being read when the server
 * stopped is handed to an admin instead, so a file that crashes the server cannot do so again and again.
 */
const resumePending = async () => {
    const [rows] = await db.query(
        `SELECT id, efrro_scan_note FROM tenant_documents WHERE efrro_scan_status = 'processing' AND deleted_at IS NULL ORDER BY id LIMIT 50`
    );
    for (const r of rows) {
        if (r.efrro_scan_note === "reading") await saveScan(r.id, "needs_review", { note: "Reading was interrupted by a server restart." });
        else enqueue(r.id);
    }
    return rows.length;
};

module.exports = { renewalState, startScan, rescan, setManually, sourceForTenant, tenantDates, noteProfileEdit, resumePending };
