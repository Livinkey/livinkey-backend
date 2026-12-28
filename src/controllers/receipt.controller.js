/**
 * Receipts: create / edit / list, fetch data from a tenant, bill or payment, render the PDF,
 * and send it to a phone (WhatsApp, then SMS link) or an e-mail address.
 */
const jwt = require("jsonwebtoken");
const db = require("../config/db");
const { buildReceiptPdf, normalizeReceipt, DEFAULTS } = require("../services/receipt.pdf");
const PdfDoc = require("../utils/pdf.writer");
const { normalizePhone, maskPhone } = require("../utils/phone");
const { API_URL } = require("../utils/links");

const ok = (res, data, extra = {}) => res.json({ success: true, data, ...extra });
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const isoDate = (v) => {
    if (!v) return null;
    // MySQL DATE columns arrive as JS Dates (server-local midnight): use local parts, never toISOString (it shifts the day).
    if (v instanceof Date) {
        if (Number.isNaN(v.getTime())) return null;
        return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    if (!m) return null;
    const mo = Number(m[2]), d = Number(m[3]);
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const clean = (v, n) => { const s = String(v ?? "").trim(); return s ? s.slice(0, n) : null; };
const todayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" }).format(new Date());

// ------------------------------------------------------------------ settings
// Size of the admin-signature box on the printed receipt (points). The admin settings crop to this exact shape.
const SIGNATURE_BOX = { width: 214, height: 42 };
const sigMime = (b64) => (String(b64).startsWith("iVBOR") ? "image/png" : "image/jpeg");
const loadSettings = async () => {
    const [[row]] = await db.query("SELECT * FROM receipt_settings WHERE id = 1");
    const r = row || {};
    let sig = null;
    if (r.signature_b64) { try { sig = Buffer.from(r.signature_b64, "base64"); } catch (_) { sig = null; } }
    return {
        address: r.address || DEFAULTS.address,
        contact_line: r.contact_line || DEFAULTS.contact_line,
        terms: r.terms ? String(r.terms).split(/\r?\n/).map((t) => t.trim()).filter(Boolean) : DEFAULTS.terms,
        signatory_label: r.signatory_label || DEFAULTS.signatory_label,
        signature_jpeg: sig,
        signature_image: sig,
        has_signature: !!sig,
        next_number: r.next_number || null,
    };
};

const getSettings = async (req, res) => {
    try {
        const s = await loadSettings();
        const { signature_jpeg, signature_image, ...safe } = s;
        const [[row]] = await db.query("SELECT signature_b64 FROM receipt_settings WHERE id = 1");
        return ok(res, { ...safe, signature_data_url: row?.signature_b64 ? `data:${sigMime(row.signature_b64)};base64,${row.signature_b64}` : null,
            signature_box: SIGNATURE_BOX, defaults: { ...DEFAULTS } });
    } catch (e) { console.error("receipt settings:", e.message); return fail(res, 500, "Could not load receipt settings."); }
};

const saveSettings = async (req, res) => {
    try {
        const b = req.body || {};
        const sets = []; const params = [];
        const put = (col, val) => { sets.push(`${col} = ?`); params.push(val); };
        if ("address" in b) put("address", clean(b.address, 255));
        if ("contact_line" in b) put("contact_line", clean(b.contact_line, 255));
        if ("terms" in b) put("terms", Array.isArray(b.terms) ? b.terms.map((t) => String(t).trim()).filter(Boolean).join("\n").slice(0, 1500) : clean(b.terms, 1500));
        if ("signatory_label" in b) put("signatory_label", clean(b.signatory_label, 80));
        if ("next_number" in b) put("next_number", Number(b.next_number) > 0 ? Math.floor(Number(b.next_number)) : null);
        if ("signature_data_url" in b) {
            if (!b.signature_data_url) put("signature_b64", null);
            else {
                const m = /^data:image\/(?:jpe?g|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature_data_url));
                if (!m) return fail(res, 400, "The signature must be a PNG or JPEG image.");
                const buf = Buffer.from(m[1], "base64");
                const isJpg = buf[0] === 0xff && buf[1] === 0xd8, isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
                if (buf.length < 100 || !(isJpg || isPng)) return fail(res, 400, "That signature image is not a valid PNG or JPEG.");
                if (buf.length > 400 * 1024) return fail(res, 400, "The signature image is too large (max 400 KB).");
                try { if (isPng) PdfDoc.png(buf); else PdfDoc.jpeg(buf); } catch (err) { return fail(res, 400, `That signature image cannot be used on a receipt: ${err.message}.`); }
                put("signature_b64", m[1]);
            }
        }
        if (!sets.length) return fail(res, 400, "Nothing to update.");
        put("updated_by", req.admin?.id || null);
        await db.query(`UPDATE receipt_settings SET ${sets.join(", ")} WHERE id = 1`, params);
        return getSettings(req, res);
    } catch (e) { console.error("save receipt settings:", e.message); return fail(res, 500, "Could not save receipt settings."); }
};

// ------------------------------------------------------------------ numbering
const nextNumber = async () => {
    const [[mx]] = await db.query("SELECT MAX(CAST(receipt_no AS UNSIGNED)) AS m FROM receipts WHERE receipt_no REGEXP '^[0-9]+$'");
    const [[st]] = await db.query("SELECT next_number FROM receipt_settings WHERE id = 1");
    return Math.max((Number(mx?.m) || 0) + 1, Number(st?.next_number) || 1);
};
const getNextNumber = async (req, res) => { try { return ok(res, { receipt_no: String(await nextNumber()) }); } catch (e) { return fail(res, 500, "Could not get the next receipt number."); } };

// ------------------------------------------------------------------ row <-> api
const parseItems = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (_) { return []; } };
const shape = (r) => ({
    id: r.id, receipt_no: r.receipt_no, receipt_date: isoDate(r.receipt_date), source: r.source, tenant_id: r.tenant_id, bill_id: r.bill_id, payment_ref: r.payment_ref,
    title: r.title, address: r.address, name: r.name, pg_name: r.pg_name, room_no: r.room_no, mobile: r.mobile, email: r.email,
    booking_from: isoDate(r.booking_from), booking_upto: isoDate(r.booking_upto), items: parseItems(r.items),
    booking_received_earlier: !!r.booking_received_earlier, received: Number(r.received), total: Number(r.total), received_total: Number(r.received_total), balance: Number(r.balance),
    terms: r.terms ? String(r.terms).split(/\r?\n/) : null, payment_mode: r.payment_mode, notes: r.notes,
    send_count: r.send_count, last_sent_at: r.last_sent_at, created_at: r.created_at,
});

/** Validate the admin's form and return the column values (or throws {status,message}). */
const readBody = (b) => {
    const bad = (m) => Object.assign(new Error(m), { status: 400 });
    const name = clean(b.name, 150);
    if (!name) throw bad("Tenant name is required.");
    const date = isoDate(b.receipt_date) || todayIso();
    if (b.booking_from && !isoDate(b.booking_from)) throw bad("Booking From is not a valid date.");
    if (b.booking_upto && !isoDate(b.booking_upto)) throw bad("Booking Upto is not a valid date.");
    if (isoDate(b.booking_from) && isoDate(b.booking_upto) && isoDate(b.booking_upto) < isoDate(b.booking_from)) throw bad("Booking Upto cannot be before Booking From.");
    const calc = normalizeReceipt(b);
    if (!calc.items.length) throw bad("Add at least one particular with an amount.");
    if (calc.items.some((i) => i.amount !== null && Math.abs(i.amount) > 99999999)) throw bad("An amount is too large.");
    if (calc.received_extra < 0) throw bad("Received cannot be negative.");
    return {
        receipt_date: date,
        title: clean(b.title, 80) || "Rent Receipt",
        address: clean(b.address, 255),
        name, pg_name: clean(b.pg_name, 150), room_no: clean(b.room_no, 50), mobile: clean(b.mobile, 40), email: clean(b.email, 190),
        booking_from: isoDate(b.booking_from), booking_upto: isoDate(b.booking_upto),
        items: JSON.stringify(calc.items), booking_received_earlier: calc.booking_received_earlier ? 1 : 0,
        received: calc.received_extra, total: calc.total, received_total: calc.received, balance: calc.balance,
        terms: Array.isArray(b.terms) ? b.terms.map((t) => String(t).trim()).filter(Boolean).join("\n").slice(0, 1500) || null : clean(b.terms, 1500),
        payment_mode: clean(b.payment_mode, 40), notes: clean(b.notes, 1000),
        source: ["manual", "tenant", "bill", "payment"].includes(b.source) ? b.source : "manual",
        tenant_id: Number(b.tenant_id) > 0 ? Number(b.tenant_id) : null, bill_id: Number(b.bill_id) > 0 ? Number(b.bill_id) : null, payment_ref: clean(b.payment_ref, 80),
    };
};

const list = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const q = String(req.query.q || "").trim();
        const where = ["deleted_at IS NULL"]; const params = [];
        if (q) { where.push("(receipt_no LIKE ? OR name LIKE ? OR pg_name LIKE ? OR mobile LIKE ? OR room_no LIKE ?)"); const like = `%${q}%`; params.push(like, like, like, like, like); }
        if (req.query.tenant_id) { where.push("tenant_id = ?"); params.push(Number(req.query.tenant_id)); }
        if (isoDate(req.query.from)) { where.push("receipt_date >= ?"); params.push(isoDate(req.query.from)); }
        if (isoDate(req.query.to)) { where.push("receipt_date <= ?"); params.push(isoDate(req.query.to)); }
        if (req.query.status === "due") where.push("balance > 0"); else if (req.query.status === "settled") where.push("balance <= 0");
        const [[c]] = await db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, COALESCE(SUM(received_total),0) AS received, COALESCE(SUM(balance),0) AS balance FROM receipts WHERE ${where.join(" AND ")}`, params);
        const [rows] = await db.query(`SELECT * FROM receipts WHERE ${where.join(" AND ")} ORDER BY receipt_date DESC, id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
        return ok(res, rows.map(shape), { page, limit, total_rows: Number(c.n), totals: { total: Number(c.total), received: Number(c.received), balance: Number(c.balance) } });
    } catch (e) { console.error("list receipts:", e.message); return fail(res, 500, "Could not load receipts."); }
};

const getOne = async (req, res) => {
    try {
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!r) return fail(res, 404, "Receipt not found.");
        const [sends] = await db.query("SELECT id, to_phone, to_email, channel, status, error, created_at FROM receipt_sends WHERE receipt_id = ? ORDER BY id DESC LIMIT 20", [r.id]);
        return ok(res, { ...shape(r), sends });
    } catch (e) { return fail(res, 500, "Could not load the receipt."); }
};

const insertReceipt = async (v, adminId, wantedNo) => {
    for (let attempt = 0; attempt < 4; attempt++) {
        const no = wantedNo && attempt === 0 ? String(wantedNo).trim().slice(0, 40) : String(await nextNumber());
        try {
            const cols = Object.keys(v);
            const [r] = await db.query(`INSERT INTO receipts (receipt_no, ${cols.join(", ")}, created_by) VALUES (?, ${cols.map(() => "?").join(", ")}, ?)`, [no, ...cols.map((c) => v[c]), adminId || null]);
            return r.insertId;
        } catch (e) {
            if (e.code === "ER_DUP_ENTRY") { if (wantedNo && attempt === 0) throw Object.assign(new Error(`Receipt number ${no} already exists.`), { status: 409 }); continue; }
            throw e;
        }
    }
    throw new Error("Could not allocate a receipt number.");
};

const create = async (req, res) => {
    try {
        const v = readBody(req.body || {});
        const id = await insertReceipt(v, req.admin?.id, req.body.receipt_no);
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ?", [id]);
        return res.status(201).json({ success: true, data: shape(r) });
    } catch (e) { if (e.status) return fail(res, e.status, e.message); console.error("create receipt:", e.message); return fail(res, 500, "Could not save the receipt."); }
};

const update = async (req, res) => {
    try {
        const [[old]] = await db.query("SELECT id FROM receipts WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!old) return fail(res, 404, "Receipt not found.");
        const v = readBody(req.body || {});
        const sets = Object.keys(v).map((c) => `${c} = ?`);
        const params = Object.keys(v).map((c) => v[c]);
        if (req.body.receipt_no) { sets.push("receipt_no = ?"); params.push(String(req.body.receipt_no).trim().slice(0, 40)); }
        try { await db.query(`UPDATE receipts SET ${sets.join(", ")} WHERE id = ?`, [...params, old.id]); }
        catch (e) { if (e.code === "ER_DUP_ENTRY") return fail(res, 409, "That receipt number is already used."); throw e; }
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ?", [old.id]);
        return ok(res, shape(r));
    } catch (e) { if (e.status) return fail(res, e.status, e.message); console.error("update receipt:", e.message); return fail(res, 500, "Could not update the receipt."); }
};

const remove = async (req, res) => {
    try {
        const [r] = await db.query("UPDATE receipts SET deleted_at = NOW(), receipt_no = CONCAT(receipt_no, '~del', id) WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!r.affectedRows) return fail(res, 404, "Receipt not found.");
        return ok(res, { deleted: true });
    } catch (e) { return fail(res, 500, "Could not delete the receipt."); }
};

// ------------------------------------------------------------------ PDF
const pdfFor = async (row) => {
    const s = shape(row);
    return buildReceiptPdf({ ...s, terms: s.terms }, await loadSettings());
};
const fileName = (r) => `Receipt-${String(r.receipt_no).replace(/[^A-Za-z0-9_-]+/g, "")}-${String(r.name).replace(/[^A-Za-z0-9]+/g, "_").slice(0, 30)}.pdf`;

const sendPdf = (res, buf, name, download) => {
    res.set({ "Content-Type": "application/pdf", "Content-Length": buf.length, "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"`, "Cache-Control": "private, no-store" });
    return res.end(buf);
};

const pdf = async (req, res) => {
    try {
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!r) return fail(res, 404, "Receipt not found.");
        return sendPdf(res, await pdfFor(r), fileName(r), req.query.download === "1");
    } catch (e) { console.error("receipt pdf:", e.message); return fail(res, 500, "Could not create the PDF."); }
};

/** Live preview while the admin is still typing (nothing is saved). */
const previewPdf = async (req, res) => {
    try {
        const b = req.body || {};
        const calc = normalizeReceipt(b);
        const row = { ...b, receipt_no: b.receipt_no || "—", receipt_date: isoDate(b.receipt_date) || todayIso(), name: b.name || "", items: calc.items, terms: Array.isArray(b.terms) ? b.terms : null };
        const buf = buildReceiptPdf(row, await loadSettings());
        return sendPdf(res, buf, "preview.pdf", false);
    } catch (e) { console.error("receipt preview:", e.message); return fail(res, 500, "Could not create the preview."); }
};

// public, expiring link (what WhatsApp / SMS recipients open) – signed, receipt-only, no login
const signFileToken = (id) => jwt.sign({ rid: id, purpose: "receipt-file" }, process.env.JWT_SECRET, { expiresIn: `${Number(process.env.RECEIPT_LINK_DAYS) || 30}d` });
const publicFile = async (req, res) => {
    try {
        let d; try { d = jwt.verify(String(req.params.token || ""), process.env.JWT_SECRET); } catch (_) { return fail(res, 410, "This receipt link has expired."); }
        if (d.purpose !== "receipt-file") return fail(res, 403, "Invalid link.");
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL", [d.rid]);
        if (!r) return fail(res, 404, "Receipt not found.");
        return sendPdf(res, await pdfFor(r), fileName(r), false);
    } catch (e) { return fail(res, 500, "Could not open the receipt."); }
};
const publicUrl = (r) => `${API_URL}/api/receipts/file/${signFileToken(r.id)}/${encodeURIComponent(fileName(r))}`;

// ------------------------------------------------------------------ send
const logSend = (receiptId, adminId, f) => db.query("INSERT INTO receipt_sends (receipt_id, to_phone, to_email, channel, status, error, sent_by) VALUES (?,?,?,?,?,?,?)",
    [receiptId, f.phone || null, f.email || null, f.channel || null, f.status || "sent", f.error ? String(f.error).slice(0, 300) : null, adminId || null]).catch(() => {});

/**
 * POST /:id/send { phone, country_code, email, message }
 * Phone first: WhatsApp document -> WhatsApp/SMS link. E-mail (PDF attached) only when there is no phone,
 * or when every phone route failed.
 */
const send = async (req, res) => {
    try {
        const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!r) return fail(res, 404, "Receipt not found.");
        const b = req.body || {};
        const e164 = b.phone ? normalizePhone(b.phone, b.country_code || null) : null;
        if (b.phone && !e164) return fail(res, 400, "That phone number is not valid. Include the country code, e.g. +91 98765 43210.");
        const email = clean(b.email, 190);
        if (!e164 && !email) return fail(res, 400, "Enter a phone number or an e-mail address to send the receipt to.");
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, "That e-mail address is not valid.");

        const url = publicUrl(r);
        const caption = clean(b.message, 600) || `Hello ${String(r.name).split(/\s+/)[0]}, here is your Livinkey ${r.title.toLowerCase()} no. ${r.receipt_no}.`;
        const attempts = []; let delivered = null;

        if (e164) {
            try {
                const { sendMedia } = require("../services/whatsapp.service");
                await sendMedia(e164, { url, caption: require("../utils/wa.notice").withNoReply(caption), kind: "File" });
                delivered = "whatsapp"; attempts.push({ channel: "whatsapp", ok: true });
            } catch (e1) {
                attempts.push({ channel: "whatsapp", ok: false, error: e1.message });
                try {
                    const messagingService = require("../services/messaging.service");
                    const out = await messagingService.sendToNumber({ phone: e164, name: r.name, type: "custom", data: { title: `Receipt ${r.receipt_no}`, body: `${caption}\n\nDownload: ${url}` } });
                    if (!out.ok) throw new Error(out.error || "not delivered");
                    delivered = out.channel || "whatsapp"; attempts.push({ channel: out.channel || "link", ok: true });
                } catch (e2) { attempts.push({ channel: "link", ok: false, error: e2.message }); }
            }
        }

        if (!delivered && email) {
            try {
                const transporter = require("../config/mail");
                await transporter.sendMail({
                    from: `"Livinkey" <${process.env.EMAIL_USER}>`, to: email,
                    subject: `Your Livinkey receipt no. ${r.receipt_no}`,
                    text: `${caption}\n\nThe receipt is attached as a PDF.\n\n— Livinkey`,
                    attachments: [{ filename: fileName(r), content: await pdfFor(r), contentType: "application/pdf" }],
                });
                delivered = "email"; attempts.push({ channel: "email", ok: true });
            } catch (e3) { attempts.push({ channel: "email", ok: false, error: e3.message }); }
        }

        await logSend(r.id, req.admin?.id, { phone: e164 ? maskPhone(e164) : null, email, channel: delivered, status: delivered ? "sent" : "failed", error: delivered ? null : attempts.filter((a) => !a.ok).map((a) => `${a.channel}: ${a.error}`).join("; ") });
        if (!delivered) return fail(res, 502, `The receipt could not be delivered. ${attempts.filter((a) => !a.ok).map((a) => `${a.channel}: ${a.error}`).join("; ")}`);
        await db.query("UPDATE receipts SET send_count = send_count + 1, last_sent_at = NOW() WHERE id = ?", [r.id]);
        return ok(res, { channel: delivered, fallback_used: attempts.some((a) => !a.ok), link: url });
    } catch (e) { console.error("send receipt:", e.message); return fail(res, 500, "Could not send the receipt."); }
};

/** A shareable link (for "copy link" / wa.me share from the admin page). */
const link = async (req, res) => {
    const [[r]] = await db.query("SELECT * FROM receipts WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
    if (!r) return fail(res, 404, "Receipt not found.");
    return ok(res, { url: publicUrl(r) });
};

// ------------------------------------------------------------------ prefill
const DEFAULT_LINES = [
    { key: "booking", label: "Booking Amount", amount: null }, { key: "rent", label: "Room Rent", amount: null }, { key: "security", label: "Security Amount", amount: null },
    { key: "electricity", label: "Electricity Bill", amount: null }, { key: "damage", label: "Damage Charges", amount: null }, { key: "guest", label: "Guest Room Charge", amount: null },
    { key: "checkout", label: "Check-Out Charges", amount: null }, { key: "others", label: "Others", amount: null },
];
const withAmounts = (map) => DEFAULT_LINES.map((l) => ({ ...l, amount: map[l.key] !== undefined && Number(map[l.key]) > 0 ? Number(map[l.key]) : null }));

const tenantRow = async (id) => {
    await require("../config/room.billing.schema")();
    const [[t]] = await db.query(
        `SELECT t.id, t.full_name, t.phone, t.country_code, t.email, td.security_fee, td.security_deposit, td.arrival_date,
                (SELECT COUNT(*) FROM tenant_details y INNER JOIN tenants yt ON yt.id = y.tenant_id WHERE y.room_id = td.room_id AND yt.role = 'tenant' AND yt.is_active = 1) AS sharers,
                ROUND(td.rent / GREATEST((SELECT COUNT(*) FROM tenant_details x INNER JOIN tenants xt ON xt.id = x.tenant_id WHERE x.room_id = td.room_id AND xt.role = 'tenant' AND xt.is_active = 1), 1), 2) AS rent, td.paid_from, td.paid_till, p.name AS pg_name, r.room_number
           FROM tenants t LEFT JOIN tenant_details td ON td.tenant_id = t.id LEFT JOIN pgs p ON p.id = td.pg_id LEFT JOIN rooms r ON r.id = td.room_id WHERE t.id = ?`, [id]);
    return t || null;
};
const mobileOf = (t) => [t.country_code, t.phone].filter(Boolean).join(" ").trim();

const prefillTenant = async (req, res) => {
    try {
        const t = await tenantRow(req.params.id);
        if (!t) return fail(res, 404, "Tenant not found.");
        return ok(res, {
            source: "tenant", tenant_id: t.id, name: t.full_name, pg_name: t.pg_name, room_no: t.room_number, mobile: mobileOf(t), email: t.email,
            booking_from: isoDate(t.paid_from) || isoDate(t.arrival_date), booking_upto: isoDate(t.paid_till),
            items: withAmounts({ rent: t.rent, security: t.security_deposit ?? t.security_fee })
                .map((l) => (l.key === "security" && Number(t.sharers) > 1 ? { ...l, label: "Security Amount (whole room, paid once)" } : l)),
            booking_received_earlier: false, received: 0,
        });
    } catch (e) { console.error("prefill tenant:", e.message); return fail(res, 500, "Could not fetch the tenant."); }
};

const billLines = (b) => {
    const lines = [{ key: "rent", label: "Room Rent", amount: Number(b.rent_amount) || null }];
    if (Number(b.electricity_amount) > 0) lines.push({ key: "electricity", label: "Electricity Bill", amount: Number(b.electricity_amount) });
    if (Number(b.maintenance_amount) > 0) lines.push({ key: "maintenance", label: "Maintenance Charges", amount: Number(b.maintenance_amount) });
    if (Number(b.other_charges) > 0) lines.push({ key: "others", label: b.other_charges_note ? `Others (${String(b.other_charges_note).slice(0, 50)})` : "Others", amount: Number(b.other_charges) });
    if (Number(b.fine_amount) > 0) lines.push({ key: "fine", label: "Late Fine", amount: Number(b.fine_amount) });
    return lines;
};

const prefillBill = async (req, res) => {
    try {
        const [[b]] = await db.query("SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!b) return fail(res, 404, "Bill not found.");
        const t = await tenantRow(b.tenant_id);
        const [[p]] = await db.query("SELECT COALESCE(SUM(amount),0) AS paid, MAX(payment_method) AS method FROM bill_payments WHERE bill_id = ?", [b.id]);
        const paid = Number(p.paid) || Number(b.paid_amount) || 0;
        return ok(res, {
            source: "bill", tenant_id: b.tenant_id, bill_id: b.id, title: "Payment Receipt", name: t?.full_name || "", pg_name: t?.pg_name, room_no: t?.room_number, mobile: t ? mobileOf(t) : "", email: t?.email,
            booking_from: isoDate(b.period_from), booking_upto: isoDate(b.period_till), items: billLines(b), booking_received_earlier: false, received: paid, payment_mode: p.method || null,
        });
    } catch (e) { console.error("prefill bill:", e.message); return fail(res, 500, "Could not fetch the bill."); }
};

const prefillPayment = async (req, res) => {
    try {
        const [[pay]] = await db.query("SELECT * FROM bill_payments WHERE id = ?", [req.params.id]);
        if (!pay) return fail(res, 404, "Payment not found.");
        const [[b]] = await db.query("SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL", [pay.bill_id]);
        if (!b) return fail(res, 404, "Bill not found.");
        const t = await tenantRow(b.tenant_id);
        const [[upTo]] = await db.query("SELECT COALESCE(SUM(amount),0) AS paid FROM bill_payments WHERE bill_id = ? AND id <= ?", [b.id, pay.id]);
        return ok(res, {
            source: "payment", tenant_id: b.tenant_id, bill_id: b.id, payment_ref: pay.transaction_id || `PAY-${pay.id}`, title: "Payment Receipt", receipt_date: isoDate(pay.payment_date),
            name: t?.full_name || "", pg_name: t?.pg_name, room_no: t?.room_number, mobile: t ? mobileOf(t) : "", email: t?.email,
            booking_from: isoDate(pay.paid_from) || isoDate(b.period_from), booking_upto: isoDate(pay.paid_till) || isoDate(b.period_till),
            items: billLines(b), booking_received_earlier: false, received: Number(upTo.paid) || Number(pay.amount) || 0, payment_mode: String(pay.payment_method || "").replace(/_/g, " ") || null,
        });
    } catch (e) { console.error("prefill payment:", e.message); return fail(res, 500, "Could not fetch the payment."); }
};

/** Pickers for the editor: recent bills / payments of a tenant. */
const tenantSources = async (req, res) => {
    try {
        const id = Number(req.params.id);
        const [bills] = await db.query("SELECT id, billing_month, period_from, period_till, total_amount, fine_amount, paid_amount, status FROM bills WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 12", [id]);
        const [pays] = await db.query("SELECT bp.id, bp.bill_id, bp.amount, bp.payment_method, bp.payment_date FROM bill_payments bp JOIN bills b ON b.id = bp.bill_id WHERE b.tenant_id = ? ORDER BY bp.id DESC LIMIT 12", [id]);
        return ok(res, { bills, payments: pays });
    } catch (e) { return fail(res, 500, "Could not load the tenant's bills."); }
};

const searchTenants = async (req, res) => {
    try {
        const q = String(req.query.q || "").trim();
        if (q.length < 2) return ok(res, []);
        const like = `%${q}%`;
        const [rows] = await db.query(
            `SELECT t.id, t.full_name, t.phone, t.country_code, p.name AS pg_name, r.room_number
               FROM tenants t LEFT JOIN tenant_details td ON td.tenant_id = t.id LEFT JOIN pgs p ON p.id = td.pg_id LEFT JOIN rooms r ON r.id = td.room_id
              WHERE (t.status IS NULL OR t.status = 'active') AND (t.full_name LIKE ? OR t.phone LIKE ? OR r.room_number LIKE ? OR p.name LIKE ?) ORDER BY t.full_name LIMIT 15`, [like, like, like, like]);
        return ok(res, rows);
    } catch (e) { console.error("receipt tenant search:", e.message); return fail(res, 500, "Search failed."); }
};

module.exports = { getSettings, saveSettings, getNextNumber, list, getOne, create, update, remove, pdf, previewPdf, publicFile, send, link, prefillTenant, prefillBill, prefillPayment, tenantSources, searchTenants, DEFAULT_LINES };
