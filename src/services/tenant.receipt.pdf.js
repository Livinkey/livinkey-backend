/**
 * Tenant payment receipt as a real, print-ready PDF (A4).
 *
 *  ┌──────────────────────────────────────────────────────────┐
 *  │ brand bar                                                │
 *  │ LOGO + company details            PAYMENT RECEIPT        │
 *  │                                   no. / date / time      │
 *  │ ┌──────────────────────────────────────────────────────┐ │
 *  │ │ AMOUNT PAID  Rs. 8,500.00                    [ PAID ]│ │
 *  │ └──────────────────────────────────────────────────────┘ │
 *  │ RECEIVED FROM            PROPERTY                         │
 *  │ BILL BREAKDOWN (table)                                    │
 *  │ PAYMENT DETAILS          SUMMARY                          │
 *  │ (allocations, notes)                    Authorised signatory
 *  │ ── Thank you ──  Get the Livinkey app [App Store][Google Play]
 *  └──────────────────────────────────────────────────────────┘
 *
 * Built on the dependency-free writer in utils/pdf.writer.js (same one the admin Receipts module uses), so the
 * store badges are clickable and a transparent PG signature prints as ink only.
 */
const fs = require("fs");
const path = require("path");
const PdfDoc = require("../utils/pdf.writer");

// ---------------------------------------------------------------- assets
const ASSETS = path.join(__dirname, "../assets");
const imgCache = {};
const loadJpeg = (file) => {
    if (imgCache[file] !== undefined) return imgCache[file] || null;
    try { imgCache[file] = PdfDoc.jpeg(fs.readFileSync(path.join(ASSETS, file))); } catch (_) { imgCache[file] = false; }
    return imgCache[file] || null;
};

const APP_STORE_URL = "https://apps.apple.com/in/app/livinkey/id6843593806";
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.livinkey.app";

// ---------------------------------------------------------------- palette (professional, restrained)
const C = {
    ink: "#1F2937",        // main text
    muted: "#6B7280",      // labels
    faint: "#9CA3AF",
    line: "#E5E7EB",       // hairlines / card borders
    zebra: "#F9FAFB",
    head: "#1F2937",       // table header fill
    green: "#92C24A",      // Livinkey brand
    greenDark: "#4D7A1B",  // brand green that is readable as text on white
    greenSoft: "#F2F8E8",
    amber: "#B45309", amberSoft: "#FFF7E6",
    red: "#B91C1C", redSoft: "#FEF2F2",
    white: "#FFFFFF",
};

// ---------------------------------------------------------------- formatting helpers
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

/** 1234567.5 -> "12,34,567.50" (Indian digit grouping) */
const inr = (v) => {
    const n = Math.round(Math.abs(num(v)) * 100) / 100;
    const [i, d] = n.toFixed(2).split(".");
    const last3 = i.slice(-3), rest = i.slice(0, -3);
    const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
    return `${num(v) < 0 ? "-" : ""}${grouped}.${d}`;
};
const rs = (v) => `Rs. ${inr(v)}`;

const TZ = () => process.env.APP_TIMEZONE || "Asia/Kolkata";
const fmtDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: TZ() });
const fmtTime = (d) => new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: TZ() });
const plain = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const clip = (str, width, size, bold = false) => {
    let s = plain(str);
    if (PdfDoc.textWidth(s, size, bold) <= width) return s;
    while (s.length > 1 && PdfDoc.textWidth(`${s}...`, size, bold) > width) s = s.slice(0, -1);
    return `${s.trimEnd()}...`;
};
const monthLabel = (v) => {
    const s = plain(v);
    const m = /^(\d{4})-(\d{2})/.exec(s);
    if (m) return `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][Number(m[2]) - 1] || m[2]} ${m[1]}`;
    return s;
};
const dayOnly = (v) => {
    if (!v) return "";
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : fmtDate(v);
    const s = String(v);
    return /^\d{4}-\d{2}-\d{2}/.test(s) ? fmtDate(`${s.slice(0, 10)}T12:00:00`) : plain(s);
};

// ---------------------------------------------------------------- the same maths as the HTML receipt (kept identical)
const compute = (paymentData, type) => {
    const amount = num(type === "proof" ? paymentData.amount_paid : paymentData.amount);
    const billTotal = num(paymentData.bill_total || paymentData.total_amount);
    const fine = num(paymentData.fine_amount);
    const billGrandTotal = billTotal + fine;
    const paidBeforeLedger = paymentData.paid_before_payment != null
        ? num(paymentData.paid_before_payment)
        : Math.max(num(paymentData.paid_amount) - amount, 0);
    const dueBefore = Math.max(billGrandTotal - paidBeforeLedger, 0);
    const dueAfter = Math.max(dueBefore - amount, 0);
    return { amount, billTotal, fine, billGrandTotal, dueBefore, dueAfter };
};

const statusOf = (paymentData, type) => {
    const raw = String(paymentData.status || "completed").toLowerCase();
    if (type === "proof") {
        if (raw === "verified") return { label: "PAID", tone: "green", text: "Payment verified" };
        if (raw === "rejected") return { label: "REJECTED", tone: "red", text: "Payment rejected" };
        return { label: "PENDING", tone: "amber", text: "Awaiting verification" };
    }
    if (["failed", "rejected", "cancelled"].includes(raw)) return { label: "FAILED", tone: "red", text: "Payment not completed" };
    if (["pending", "processing", "initiated"].includes(raw)) return { label: "PENDING", tone: "amber", text: "Payment pending" };
    return { label: "PAID", tone: "green", text: "Payment received" };
};

// ---------------------------------------------------------------- drawing helpers
const tone = (t) => (t === "red" ? { fg: C.red, bg: C.redSoft } : t === "amber" ? { fg: C.amber, bg: C.amberSoft } : { fg: C.greenDark, bg: C.greenSoft });

const card = (pdf, x, y, w, h, { fill = C.white, stroke = C.line } = {}) => pdf.roundRect(x, y, w, h, 6, { fill, stroke, lineWidth: 0.8 });

const sectionLabel = (pdf, text, x, y) => {
    pdf.rect(x, y + 1, 3, 9, { fill: C.green });
    pdf.text(text, x + 8, y, { size: 8.5, bold: true, color: C.greenDark });
};

const kv = (pdf, label, value, x, y, w, { bold = false, color = C.ink, size = 9.5 } = {}) => {
    pdf.text(label, x, y, { size: 8.5, color: C.muted });
    const v = clip(value || "-", w - 92, size, bold);
    pdf.text(v, x + 92, y, { size, bold, color, align: "left" });
};

const drawCheck = (pdf, cx, cy, r, color) => {
    pdf.roundRect(cx - r, cy - r, r * 2, r * 2, r, { fill: color });
    pdf.line(cx - r * 0.45, cy + r * 0.02, cx - r * 0.1, cy + r * 0.38, { color: C.white, lineWidth: 1.8 });
    pdf.line(cx - r * 0.1, cy + r * 0.38, cx + r * 0.5, cy - r * 0.32, { color: C.white, lineWidth: 1.8 });
};

const drawCross = (pdf, cx, cy, r, color) => {
    pdf.roundRect(cx - r, cy - r, r * 2, r * 2, r, { fill: color });
    pdf.line(cx - r * 0.35, cy - r * 0.35, cx + r * 0.35, cy + r * 0.35, { color: C.white, lineWidth: 1.8 });
    pdf.line(cx + r * 0.35, cy - r * 0.35, cx - r * 0.35, cy + r * 0.35, { color: C.white, lineWidth: 1.8 });
};

const drawClock = (pdf, cx, cy, r, color) => {
    pdf.roundRect(cx - r, cy - r, r * 2, r * 2, r, { fill: color });
    pdf.line(cx, cy, cx, cy - r * 0.6, { color: C.white, lineWidth: 1.5 });
    pdf.line(cx, cy, cx + r * 0.45, cy + r * 0.2, { color: C.white, lineWidth: 1.5 });
};

/**
 * @param paymentData  row from the receipt query (same object generatePaymentReceipt gets)
 * @param type         'online' | 'cash' | 'proof'
 * @param opts         { companyLines?: string[], contactLine?: string, signature?: Buffer|null }
 * @returns Buffer     the PDF
 */
const buildTenantReceiptPdf = (paymentData, type, opts = {}) => {
    const d = paymentData || {};
    const when = d.payment_date || d.created_at || new Date();
    const receiptNo = d.receipt_number || `LK-${new Date(when).toISOString().slice(0, 7).replace("-", "")}-${d.id || "NA"}`;
    const calc = compute(d, type);
    const st = statusOf(d, type);
    const tc = tone(st.tone);

    const pdf = new PdfDoc({ title: `Payment Receipt ${receiptNo}`.trim() });
    const PAGE_W = 595.28, L = 40, R = PAGE_W - 40, CW = R - L;

    // ---- brand bar
    pdf.rect(0, 0, PAGE_W, 7, { fill: C.green });

    // ---- header: logo + company (left), title + meta (right)
    const logo = loadJpeg("livinkey-logo.jpg");
    let hy = 30;
    if (logo) pdf.image(logo, L, hy, 132);
    const logoH = logo ? Math.round(132 * (logo.h / logo.w)) : 0;
    const companyLines = (opts.companyLines && opts.companyLines.length ? opts.companyLines : []).slice(0, 5);
    let cy = hy + logoH + 6;
    companyLines.forEach((ln) => {
        PdfDoc.wrap(ln, 250, 7.8).slice(0, 2).forEach((w) => { pdf.text(w, L, cy, { size: 7.8, color: C.muted }); cy += 10.2; });
    });

    pdf.text("PAYMENT RECEIPT", L + 250, hy - 2, { size: 21, bold: true, color: C.ink, align: "right", width: CW - 250 });
    const metaX = R - 200;
    const meta = (label, value, yy) => {
        pdf.text(label, metaX, yy, { size: 8.5, color: C.muted });
        pdf.text(value, metaX + 62, yy, { size: 9.5, bold: true, color: C.ink, align: "right", width: 138 });
    };
    meta("Receipt no.", clip(receiptNo, 136, 9.5, true), hy + 32);
    meta("Date", fmtDate(when), hy + 47);
    meta("Time", fmtTime(when), hy + 62);

    // ---- hero: amount + status
    let y = Math.max(cy, hy + logoH + 8, hy + 80) + 12;
    pdf.line(L, y - 6, R, y - 6, { color: C.line, lineWidth: 0.8 });
    const heroH = 58;
    card(pdf, L, y, CW, heroH, { fill: tc.bg, stroke: tc.bg });
    pdf.rect(L, y + 10, 4, heroH - 20, { fill: tc.fg });
    pdf.text("AMOUNT PAID", L + 20, y + 13, { size: 8.5, bold: true, color: C.muted });
    pdf.text(rs(calc.amount), L + 20, y + 26, { size: 25, bold: true, color: C.ink });

    const iconR = 14;
    const pillW = 112;
    const pillX = R - pillW - 16;
    pdf.roundRect(pillX, y + 14, pillW, 26, 13, { fill: tc.fg });
    if (st.tone === "green") drawCheck(pdf, pillX + 15, y + 27, 8.5, tc.fg === C.greenDark ? "#6FA52B" : tc.fg);
    else if (st.tone === "red") drawCross(pdf, pillX + 15, y + 27, 8.5, "#DC2626");
    else drawClock(pdf, pillX + 15, y + 27, 8.5, "#D97706");
    pdf.text(st.label, pillX + 28, y + 21, { size: 12, bold: true, color: C.white, align: "center", width: pillW - 34 });
    pdf.text(st.text, pillX - 20, y + 45, { size: 8.5, color: tc.fg, align: "right", width: pillW + 20 });
    void iconR;
    y += heroH + 14;

    // ---- two info cards
    const gap = 14, cw2 = (CW - gap) / 2, ch = 94;
    card(pdf, L, y, cw2, ch);
    card(pdf, L + cw2 + gap, y, cw2, ch);
    sectionLabel(pdf, "RECEIVED FROM", L + 14, y + 12);
    sectionLabel(pdf, "PROPERTY", L + cw2 + gap + 14, y + 12);
    pdf.text(clip(d.tenant_name || "-", cw2 - 28, 12, true), L + 14, y + 30, { size: 12, bold: true, color: C.ink });
    kv(pdf, "Phone", d.tenant_phone, L + 14, y + 50, cw2 - 28);
    kv(pdf, "Email", d.tenant_email, L + 14, y + 65, cw2 - 28);
    const px = L + cw2 + gap + 14, pw = cw2 - 28;
    pdf.text(clip(d.pg_name || "-", pw, 12, true), px, y + 30, { size: 12, bold: true, color: C.ink });
    kv(pdf, "Room no.", d.room_number, px, y + 50, pw, { bold: true });
    kv(pdf, "Bill month", monthLabel(d.billing_month) || "-", px, y + 65, pw);
    const period = d.period_from ? `${dayOnly(d.period_from)}${d.period_till ? ` to ${dayOnly(d.period_till)}` : ""}` : "";
    if (period) kv(pdf, "Bill period", period, px, y + 79, pw, { size: 8.8 });
    y += ch + 14;

    // ---- bill breakdown table
    sectionLabel(pdf, "BILL BREAKDOWN", L, y);
    y += 17;
    const rows = [];
    const add = (label, v, o = {}) => rows.push({ label, v: num(v), ...o });
    add("Rent", d.rent_amount, { always: true });
    add("Electricity charges", d.electricity_amount);
    add("Maintenance fee", d.maintenance_amount);
    add("Other charges", d.other_charges);
    if (calc.fine > 0) add("Late fee", calc.fine, { warn: true });
    const shown = rows.filter((r) => r.always || r.v > 0);
    const rowH = 21, headH = 23;
    const amtW = 130;
    pdf.roundRect(L, y, CW, headH, 5, { fill: C.head });
    pdf.rect(L, y + headH - 6, CW, 6, { fill: C.head }); // flatten the bottom corners
    pdf.text("DESCRIPTION", L + 14, y + 8, { size: 8.5, bold: true, color: C.white });
    pdf.text("AMOUNT (Rs.)", R - amtW - 14, y + 8, { size: 8.5, bold: true, color: C.white, align: "right", width: amtW });
    let ty = y + headH;
    shown.forEach((r, i) => {
        if (i % 2 === 1) pdf.rect(L, ty, CW, rowH, { fill: C.zebra });
        pdf.text(r.label, L + 14, ty + 7, { size: 10, color: r.warn ? C.red : C.ink });
        pdf.text(inr(r.v), R - amtW - 14, ty + 7, { size: 10, color: r.warn ? C.red : C.ink, align: "right", width: amtW });
        ty += rowH;
    });
    pdf.line(L, ty, R, ty, { color: C.ink, lineWidth: 1 });
    pdf.rect(L, ty, CW, 28, { fill: C.greenSoft });
    pdf.text("Total bill", L + 14, ty + 9, { size: 11, bold: true, color: C.ink });
    pdf.text(inr(calc.billGrandTotal), R - amtW - 14, ty + 9, { size: 11.5, bold: true, color: C.greenDark, align: "right", width: amtW });
    pdf.rect(L, y, CW, ty + 28 - y, { stroke: C.line, lineWidth: 0.8 });
    y = ty + 28 + 14;

    // ---- payment details (left) + summary (right)
    const colH = 98;
    card(pdf, L, y, cw2, colH);
    card(pdf, L + cw2 + gap, y, cw2, colH);
    sectionLabel(pdf, "PAYMENT DETAILS", L + 14, y + 12);
    sectionLabel(pdf, "SUMMARY", L + cw2 + gap + 14, y + 12);

    const method = type === "online" ? "Online payment" : type === "cash" ? "Cash payment" : "UPI / bank transfer";
    const rawTxn = plain(d.transaction_id);
    const txn = (!rawTxn || /^(PRF|CASH)-/i.test(rawTxn)) ? "Verified by property team" : rawTxn;
    let dy = y + 32;
    const detail = (label, value, o) => { kv(pdf, label, value, L + 14, dy, cw2 - 28, o); dy += 15; };
    detail("Method", method);
    if (d.payment_method && !["online", "cash", "proof"].includes(String(d.payment_method).toLowerCase())) detail("Type", String(d.payment_method).toUpperCase());
    detail("Transaction ID", txn, { size: 8.8 });
    if (d.verified_by_name) detail("Verified by", d.verified_by_name);
    const bs = d.bill_status === "paid" ? "Paid in full" : d.bill_status === "partially_paid" ? "Partially paid" : "Unpaid";
    detail("Bill status", bs, { bold: true, color: d.bill_status === "paid" ? C.greenDark : C.amber });

    const sx = L + cw2 + gap + 14, sw = cw2 - 28;
    let sy = y + 34;
    const sumRow = (label, value, o = {}) => {
        pdf.text(label, sx, sy, { size: 9.5, color: o.muted || C.muted });
        pdf.text(value, sx, sy, { size: o.size || 10, bold: !!o.bold, color: o.color || C.ink, align: "right", width: sw });
        sy += 17;
    };
    sumRow("Due before this payment", rs(calc.dueBefore));
    sumRow("Amount paid", rs(calc.amount), { bold: true, color: C.greenDark });
    pdf.line(sx, sy - 4, sx + sw, sy - 4, { color: C.line, lineWidth: 0.8 });
    sy += 3;
    const settled = calc.dueAfter <= 0.004;
    sumRow("Balance due", settled ? "Nil" : rs(calc.dueAfter), { bold: true, size: 11.5, color: settled ? C.greenDark : C.red, muted: C.ink });
    y += colH + 12;

    // ---- allocations (when one payment settled several bills)
    const allocs = Array.isArray(d.payment_allocations) ? d.payment_allocations : [];
    if (allocs.length > 0) {
        sectionLabel(pdf, "PAYMENT ALLOCATION", L, y);
        y += 16;
        const shownA = allocs.slice(0, 4);
        shownA.forEach((a, i) => {
            if (i % 2 === 0) pdf.rect(L, y, CW, 18, { fill: C.zebra });
            const label = `Bill #${a.bill_id}${a.billing_month ? `  -  ${monthLabel(a.billing_month)}` : ""}  -  ${a.is_partial ? "Partial" : "Settled"}`;
            pdf.text(label, L + 14, y + 5, { size: 9.2, color: C.ink });
            pdf.text(rs(a.amount), R - 14 - 120, y + 5, { size: 9.2, bold: true, color: C.ink, align: "right", width: 120 });
            y += 18;
        });
        if (allocs.length > shownA.length) { pdf.text(`+ ${allocs.length - shownA.length} more bill(s)`, L + 14, y + 3, { size: 8.5, color: C.muted }); y += 14; }
        y += 10;
    }

    // ---- notes (left) and authorised signatory (right, only when the PG has a signature saved) share one row
    const sigBuf = opts.signature;
    let sigImg = null;
    if (sigBuf) {
        try { sigImg = (sigBuf[0] === 0x89 && sigBuf[1] === 0x50) ? PdfDoc.png(sigBuf) : PdfDoc.jpeg(sigBuf); } catch (_) { sigImg = null; } // unreadable: leave it out
    }
    const bw = 180, bh = 32, rowTop = y;
    let rowBottom = y;
    if (d.notes && plain(d.notes)) {
        const nw = sigImg ? CW - bw - 16 : CW;
        const lines = PdfDoc.wrap(`Note: ${plain(d.notes)}`, nw - 28, 8.8).slice(0, sigImg ? 4 : 3);
        const nh = lines.length * 11.5 + 14;
        card(pdf, L, y, nw, nh, { fill: C.zebra });
        lines.forEach((ln, i) => pdf.text(ln, L + 14, y + 8 + i * 11.5, { size: 8.8, color: C.muted }));
        rowBottom = y + nh;
    }
    if (sigImg) {
        const bx = R - bw, by = rowTop + 2;
        pdf.image(sigImg, bx, by, bw, bh);
        pdf.line(bx, by + bh + 3, R, by + bh + 3, { color: C.faint, lineWidth: 0.8 });
        pdf.text("Authorised signatory", bx, by + bh + 8, { size: 8.5, bold: true, color: C.muted, align: "center", width: bw });
        pdf.text("Livinkey", bx, by + bh + 19, { size: 8, color: C.faint, align: "center", width: bw });
        rowBottom = Math.max(rowBottom, by + bh + 30);
    }
    y = rowBottom + (rowBottom > rowTop ? 10 : 0);

    // ---- footer: thank-you, app download strip, fine print (pinned to the bottom of the page)
    const apple = loadJpeg("badge-appstore.jpg"), play = loadJpeg("badge-googleplay.jpg");
    const BH = 30, bwA = apple ? BH * (apple.w / apple.h) : 0, bwP = play ? BH * (play.w / play.h) : 0;
    const stripH = 52;
    let fy = Math.max(y + 2, 716);
    if (fy + stripH + 52 > 838) { pdf.addPage(); fy = 60; }

    pdf.text("Thank you for staying with Livinkey!", L, fy, { size: 11, bold: true, color: C.ink, align: "center", width: CW });
    fy += 17;
    card(pdf, L, fy, CW, stripH, { fill: C.greenSoft, stroke: "#DCEBC3" });
    pdf.text("Get the Livinkey app", L + 16, fy + 9, { size: 11.5, bold: true, color: C.ink });
    pdf.text("Pay rent, raise requests and download receipts on the go.", L + 16, fy + 24, { size: 8.8, color: C.muted });
    pdf.text("Available on iOS and Android", L + 16, fy + 36, { size: 8, color: C.greenDark, bold: true });
    let bx2 = R - 14 - bwA - (apple && play ? 10 : 0) - bwP;
    const by2 = fy + (stripH - BH) / 2;
    if (apple) { pdf.image(apple, bx2, by2, 0, BH); pdf.link(bx2, by2, bwA, BH, APP_STORE_URL); bx2 += bwA + 10; }
    if (play) { pdf.image(play, bx2, by2, 0, BH); pdf.link(bx2, by2, bwP, BH, PLAY_STORE_URL); }
    fy += stripH + 9;

    const contact = plain(opts.contactLine) || "www.livinkey.com   |   livinkey@gmail.com";
    pdf.text(clip(contact, CW, 8.5), L, fy, { size: 8.5, color: "#1155cc", align: "center", width: CW });
    pdf.text(`This is a computer-generated receipt and does not require a physical signature.   (c) ${new Date().getFullYear()} Livinkey`, L, fy + 12, { size: 7.5, color: C.faint, align: "center", width: CW });

    return pdf.toBuffer();
};

module.exports = { buildTenantReceiptPdf };
