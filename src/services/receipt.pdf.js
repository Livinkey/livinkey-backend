/**
 * Receipt PDF (A4) laid out like the Livinkey paper receipt:
 *   title, logo, address, receipt no / date, tenant block, particulars table, Total / Received / Balance,
 *   notes, two signature boxes, contact line.
 */
const fs = require("fs");
const path = require("path");
const PdfDoc = require("../utils/pdf.writer");

const LOGO_FILE = path.join(__dirname, "../assets/livinkey-logo.jpg");
let logoCache = null;
const loadLogo = () => {
    if (logoCache !== null) return logoCache || null;
    try { logoCache = PdfDoc.jpeg(fs.readFileSync(LOGO_FILE)); } catch (_) { logoCache = false; }
    return logoCache || null;
};

const DEFAULTS = {
    title: "Rent Receipt",
    // One line per row. Line 1 = company name, line 2 = tagline. Shown on the RIGHT of the logo (no phone number).
    address: "LIVINKEY\nA COMPLETE HOME\nGSTIN: 03AANFL4626N1ZZ\nPAN: AANFL4626N\nPlot No. 39 & 40, University View Estate,\nMaheru, Phagwara, District Kapurthala,\nPunjab \u2013 144401",
    legacy_addresses: ["Near Happy Living PG, Lawgate, Phagwara, Punjab"],
    contact_line: "www.livinkey.com   |   livinkey@gmail.com   |   +91 98783 83497 ; +91 86998 84987",
    terms: ["Booking amount will not be refunded.", "Security money will not be adjusted in rent, It'll be refunded after check-out.", "30 days prior notice is required to vacate the room."],
    signatory_label: "Livinkey Signatory",
    tenant_label: "Tenant Signature",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isoParts = (v) => {
    if (!v) return null;
    // A JS Date (MySQL DATE column) is built in the server's local time, so read its LOCAL parts - toISOString() would shift the day.
    if (v instanceof Date) {
        if (Number.isNaN(v.getTime())) return null;
        return { y: String(v.getFullYear()), m: v.getMonth() + 1, d: String(v.getDate()).padStart(2, "0") };
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? { y: m[1], m: Number(m[2]), d: m[3] } : null;
};
/** 01-12-26 */
const fmtDay = (v) => { const p = isoParts(v); return p ? `${p.d}-${String(p.m).padStart(2, "0")}-${p.y.slice(2)}` : ""; };
/** 03-Dec-26 */
const fmtBooking = (v) => { const p = isoParts(v); return p ? `${p.d}-${MONTHS[p.m - 1]}-${p.y.slice(2)}` : ""; };

const money = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return "";
    return Math.abs(v - Math.round(v)) < 0.005 ? String(Math.round(v)) : v.toFixed(2);
};

const isBookingItem = (it) => it && (it.key === "booking" || /^booking\s*amount/i.test(String(it.label || "")));

/**
 * Cleans up what the admin typed and works out the amounts.
 *
 * RULE: the Booking Amount is NEVER part of the Total. It is already counted inside the rent, so it is only shown
 * as a line for information. Because it was paid towards that rent, it IS credited to Received (otherwise the
 * tenant would appear to owe it a second time):
 *
 *     Total    = sum of every line except Booking Amount
 *     Received = money received now (the "Received" box) + Booking Amount
 *     Balance  = Total - Received
 *
 * Special case - a receipt that only acknowledges a booking (no other charge): Total 0, Received = the booking,
 * Balance 0.
 * Returns { items, total, received, received_extra, booking, balance }  (received = what the receipt shows).
 */
const normalizeReceipt = (r = {}) => {
    const r2 = (n) => Math.round(n * 100) / 100;
    const items = (Array.isArray(r.items) ? r.items : []).map((it) => ({
        key: it?.key ? String(it.key).slice(0, 20) : undefined,
        label: String(it?.label ?? "").trim().slice(0, 120),
        amount: it?.amount === "" || it?.amount === null || it?.amount === undefined || !Number.isFinite(Number(it.amount)) ? null : r2(Number(it.amount)),
    })).filter((it) => it.label || it.amount !== null);
    const bookingAmt = r2(items.filter(isBookingItem).reduce((s, it) => s + (it.amount || 0), 0));
    const total = r2(items.reduce((s, it) => s + (isBookingItem(it) ? 0 : (it.amount || 0)), 0));
    const extra = r2(Number(r.received) || 0);
    const received = r2(extra + bookingAmt);
    const bookingOnly = total === 0 && bookingAmt > 0;
    // booking_received_earlier is kept (always true) only so older rows / apps that still read the flag keep working.
    return { items, total, received, received_extra: extra, booking: bookingAmt, booking_received_earlier: true, balance: bookingOnly ? 0 : r2(total - received) };
};


// ---- "Download the app" badges (drawn as vectors, so no image files are needed) ----
const APP_STORE_URL = "https://apps.apple.com/in/app/livinkey/id6843593806";
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.livinkey.app";
const BADGE_H = 30;

/** Map a point of the unit square to the box (x, y, size). */
const unit = (x, y, size) => (u, v) => [x + u * size, y + v * size];

const drawAppleLogo = (pdf, x, y, size, color) => {
    const P = unit(x, y, size), c = (a, b, cc, d, e, f) => ["C", ...P(a, b), ...P(cc, d), ...P(e, f)];
    pdf.path([
        ["M", ...P(0.50, 0.30)],
        c(0.42, 0.22, 0.10, 0.24, 0.10, 0.60),
        c(0.10, 0.82, 0.27, 1.00, 0.38, 1.00),
        c(0.45, 1.00, 0.47, 0.96, 0.50, 0.96),
        c(0.53, 0.96, 0.55, 1.00, 0.62, 1.00),
        c(0.74, 1.00, 0.88, 0.84, 0.91, 0.68),
        c(0.78, 0.62, 0.76, 0.42, 0.88, 0.36),
        c(0.80, 0.24, 0.58, 0.22, 0.50, 0.30),
        ["Z"],
    ], { fill: color });
    pdf.path([
        ["M", ...P(0.52, 0.27)],
        c(0.50, 0.14, 0.58, 0.04, 0.72, 0.00),
        c(0.74, 0.12, 0.64, 0.25, 0.52, 0.27),
        ["Z"],
    ], { fill: color });
};

const drawPlayLogo = (pdf, x, y, size) => {
    const P = unit(x, y, size);
    const A = P(0.04, 0.0), B = P(0.04, 1.0), C = P(0.98, 0.5), M = P(0.40, 0.5);
    const tri = (a, b, d, fill) => pdf.path([["M", ...a], ["L", ...b], ["L", ...d], ["Z"]], { fill });
    tri(A, B, M, "#00a0ff");                       // blue (left)
    tri(A, C, M, "#00e676");                       // green (upper)
    tri(B, C, M, "#ff3d44");                       // red (lower)
    tri(P(0.74, 0.27), P(0.74, 0.73), C, "#ffc107"); // yellow (tip)
};

/** Draws the two store badges centred on `cx`, top at `y`; returns the y just below them. */
const drawStoreBadges = (pdf, cx, y) => {
    const GAP = 14, WA = 98, WG = 118;
    const x0 = cx - (WA + GAP + WG) / 2;
    const frame = (x, w) => pdf.roundRect(x, y, w, BADGE_H, 5, { fill: "#000000", stroke: "#a6a6a6", lineWidth: 0.6 });

    // App Store
    frame(x0, WA);
    drawAppleLogo(pdf, x0 + 9, y + 6.5, 17, "#ffffff");
    pdf.text("Download on the", x0 + 33, y + 5.2, { size: 6, color: "#ffffff" });
    pdf.text("App Store", x0 + 33, y + 12.2, { size: 13, bold: true, color: "#ffffff" });
    pdf.link(x0, y, WA, BADGE_H, APP_STORE_URL);

    // Google Play
    const x1 = x0 + WA + GAP;
    frame(x1, WG);
    drawPlayLogo(pdf, x1 + 9, y + 6, 18);
    pdf.text("GET IT ON", x1 + 34, y + 5.2, { size: 6, color: "#ffffff" });
    pdf.text("Google Play", x1 + 34, y + 12.2, { size: 13, bold: true, color: "#ffffff" });
    pdf.link(x1, y, WG, BADGE_H, PLAY_STORE_URL);

    return y + BADGE_H;
};

const buildReceiptPdf = (receipt, settings = {}) => {
    const pdf = new PdfDoc({ title: `Receipt ${receipt.receipt_no || ""}`.trim() });
    const L = 60, R = 535, CW = R - L;
    const calc = normalizeReceipt(receipt);
    const set = { ...DEFAULTS, ...Object.fromEntries(Object.entries(settings || {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")) };
    const terms = (Array.isArray(receipt.terms) && receipt.terms.length ? receipt.terms : Array.isArray(set.terms) ? set.terms : String(set.terms || "").split(/\r?\n/)).map((t) => String(t).trim()).filter(Boolean);

    // ---- header: title on top, LOGO on the left, company details (name, GSTIN, PAN, address - no phone) on the right
    pdf.text(receipt.title || set.title, L, 40, { size: 11, bold: true, align: "center", width: CW });
    let y = 66;
    const logo = loadLogo();
    const LOGO_W = 175, INFO_X = 285, INFO_W = R - INFO_X;
    let rawAddress = String(receipt.address || set.address || "");
    if ((DEFAULTS.legacy_addresses || []).includes(rawAddress.trim())) rawAddress = DEFAULTS.address; // old one-line address -> new company block
    const infoLines = [];
    rawAddress.split(/\r?\n/).map((t) => t.trim()).filter(Boolean).forEach((line, i) => {
        const size = i === 0 ? 14 : i === 1 ? 9.5 : 10;
        PdfDoc.wrap(line, INFO_W, size, i === 0).forEach((w) => infoLines.push({ text: w, size, bold: i === 0, gap: i === 1 ? 5 : 0 }));
    });
    const infoH = infoLines.reduce((h, l) => h + l.size * 1.3 + l.gap, 0);
    const logoDims = logo ? { w: LOGO_W, h: Math.round(LOGO_W * (logo.h / logo.w)) } : { w: 0, h: 0 };
    const hdrH = Math.max(infoH, logoDims.h);
    if (logo) pdf.image(logo, L, y + (hdrH - logoDims.h) / 2, logoDims.w);
    let iy = y + (hdrH - infoH) / 2;
    infoLines.forEach((l) => { pdf.text(l.text, INFO_X, iy, { size: l.size, bold: l.bold, align: "right", width: INFO_W }); iy += l.size * 1.3 + l.gap; });
    y += hdrH + 22;

    if (calc.items.length && calc.balance <= 0 && (calc.total > 0 || calc.booking > 0)) {
        pdf.rect(R - 70, 36, 70, 24, { stroke: "#2e7d32", lineWidth: 1.4 });
        pdf.text("PAID", R - 70, 41, { size: 13, bold: true, color: "#2e7d32", align: "center", width: 70 });
    }

    // ---- receipt no / date
    const kv = (label, value, x, yy, lw, size = 12) => {
        pdf.text(label, x, yy, { size, bold: true });
        pdf.text(value || "", x + lw, yy, { size });
    };
    kv("Receipt No:", String(receipt.receipt_no || ""), L, y, 80);
    kv("Date:", fmtDay(receipt.receipt_date), 340, y, 52);
    y += 38;
    kv("Name:", receipt.name, L, y, 80);
    y += 17;
    kv("PG Name:", receipt.pg_name, L, y, 80);
    y += 17;
    kv("Room No:", String(receipt.room_no || ""), L, y, 80);
    kv("Mobile No:", receipt.mobile, 330, y, 76);
    y += 38;
    kv("Booking From:", fmtBooking(receipt.booking_from), L, y, 98);
    kv("Booking Upto:", fmtBooking(receipt.booking_upto), 330, y, 96);
    y += 44;

    // ---- particulars table
    const cols = [50, 305, 120];
    const x1 = L + cols[0], x2 = x1 + cols[1];
    const headH = 22, rowH = 19;
    const lineW = 1.1;
    const tableTop = y;
    const rows = calc.items.length ? calc.items : [{ label: "", amount: null }];
    const bodyH = rows.length * rowH;

    pdf.rect(L, tableTop, CW, headH + bodyH, { stroke: "#000", lineWidth: lineW });
    pdf.line(L, tableTop + headH, R, tableTop + headH, { lineWidth: lineW });
    pdf.line(x1, tableTop, x1, tableTop + headH + bodyH, { lineWidth: lineW });
    pdf.line(x2, tableTop, x2, tableTop + headH + bodyH, { lineWidth: lineW });
    pdf.text("S. No.", L, tableTop + 5, { size: 11, bold: true, align: "center", width: cols[0] });
    pdf.text("Particulars", x1, tableTop + 5, { size: 11, bold: true, align: "center", width: cols[1] });
    pdf.text("Amount", x2, tableTop + 5, { size: 11, bold: true, align: "center", width: cols[2] });

    let ry = tableTop + headH;
    rows.forEach((it, i) => {
        if (i > 0) pdf.line(L, ry, R, ry, { lineWidth: 0.6 });
        pdf.text(calc.items.length ? String(i + 1) : "", L, ry + 4, { size: 11, align: "right", width: cols[0] - 3 });
        pdf.text(it.label, x1 + 3, ry + 4, { size: 11 });
        if (isBookingItem(it)) pdf.text("(included in rent)", x1, ry + 6, { size: 8, italic: true, color: "#666666", align: "right", width: cols[1] - 6 });
        pdf.text(it.amount === null ? "" : money(it.amount), x2, ry + 4, { size: 11, align: "center", width: cols[2] });
        ry += rowH;
    });

    // ---- notes (left) + totals (right)
    const labelW = 110;
    const lx = x2 - labelW; // label column x
    const sums = [["Total", calc.total, 26], ["Received", calc.received, 28], ["Balance", calc.balance, 32]];
    const sumTop = ry;
    let sy = sumTop;
    sums.forEach(([label, val, h]) => {
        pdf.rect(lx, sy, labelW + cols[2], h, { stroke: "#000", lineWidth: lineW });
        pdf.line(x2, sy, x2, sy + h, { lineWidth: lineW });
        pdf.text(label, lx + 4, sy + h / 2 - 7, { size: 12.5, bold: true });
        pdf.text(money(val), x2, sy + h / 2 - 6.5, { size: 12, align: "center", width: cols[2] });
        sy += h;
    });

    const markers = ["(A)", "(B)", "(C)"];
    let ny = sumTop + 5;
    const noteW = lx - L - 34;
    terms.slice(0, 6).forEach((t, i) => {
        const lines = PdfDoc.wrap(t, noteW, 8);
        pdf.text(markers[i] || `(${i + 1})`, L, ny, { size: 8 });
        lines.forEach((ln) => { pdf.text(ln, L + 30, ny, { size: 8, align: "left" }); ny += 10.5; });
        ny += 3;
    });

    // ---- signatures
    const sigTop = Math.max(sy, ny) + 42;
    const boxW = 222, boxH = 48;
    pdf.rect(L, sigTop, boxW, boxH, { stroke: "#000", lineWidth: lineW });
    pdf.rect(R - boxW, sigTop, boxW, boxH, { stroke: "#000", lineWidth: lineW });
    if (set.signature_jpeg) {
        try { pdf.image(PdfDoc.jpeg(set.signature_jpeg), L + 4, sigTop + 3, boxW - 8, boxH - 6); } catch (_) { /* unreadable signature: leave the box empty */ }
    }
    pdf.text(set.signatory_label, L, sigTop + boxH + 5, { size: 9.5, bold: true, align: "center", width: boxW });
    pdf.text(set.tenant_label, R - boxW, sigTop + boxH + 5, { size: 9.5, bold: true, align: "center", width: boxW });

    // ---- footer
    const footY = sigTop + boxH + 62;
    pdf.text(set.contact_line, 30, footY, { size: 9, color: "#1155cc", align: "center", width: 595.28 - 60 });
    // app download badges (clickable) right under the links / phones line
    pdf.text("Download the Livinkey app", 30, footY + 20, { size: 8.5, color: "#555555", align: "center", width: 595.28 - 60 });
    const badgesBottom = drawStoreBadges(pdf, 595.28 / 2, footY + 34);
    if (receipt.notes) {
        PdfDoc.wrap(`Note: ${receipt.notes}`, CW, 9).slice(0, 4).forEach((ln, i) => pdf.text(ln, L, badgesBottom + 18 + i * 12, { size: 9, color: "#444444" }));
    }
    return pdf.toBuffer();
};

module.exports = { buildReceiptPdf, normalizeReceipt, isBookingItem, fmtDay, fmtBooking, DEFAULTS };
