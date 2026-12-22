/**
 * Reads the validity period (FROM / TILL) out of an uploaded e-FRRO / Residential Permit.
 *
 * Runs entirely on this server - the document is never sent to an outside service:
 *   PDF with a text layer  -> text read directly (pdf.js)
 *   scan / photo           -> OCR (tesseract.js, English data installed from npm)
 *
 * It only says "confident" when it is safe to write the dates automatically. Anything doubtful is
 * returned as not confident, with a reason, so that an admin enters the dates instead. A wrong expiry
 * date is worse than a missing one, so every check below errs on the side of asking.
 */
const path = require("path");

const MAX_PAGES = 4;
const OCR_WIDTH = 1700;
const MAX_VALIDITY_DAYS = 2000; // about 5.5 years; longer than any student / employment permit

// ------------------------------------------------------------------ dates
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
// Indian documents are day-first.
const DATE_RE = new RegExp(
    [
        "\\b(\\d{4})-(\\d{2})-(\\d{2})\\b",                                          // 2026-07-31
        "\\b(\\d{1,2})\\s?[\\/\\-.]\\s?(\\d{1,2})\\s?[\\/\\-.]\\s?(\\d{4})\\b",     // 31/07/2026
        `\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-\\/.]*${MON}[\\s\\-\\/.,']*(\\d{4})\\b`, // 31 Jul 2026, 31-July-2026
        `\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`                   // July 31, 2026
    ].join("|"),
    "gi"
);

const iso = (y, m, d) => {
    y = +y; m = +m; d = +d;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (y < 2000 || y > 2100 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return dt.toISOString().slice(0, 10);
};

function datesIn(line) {
    const out = [];
    DATE_RE.lastIndex = 0;
    let m;
    while ((m = DATE_RE.exec(line))) {
        let value = null;
        if (m[1]) value = iso(m[1], m[2], m[3]);
        else if (m[4]) value = iso(m[6], m[5], m[4]);
        else if (m[7]) value = iso(m[9], MONTHS[m[8].toLowerCase()], m[7]);
        else if (m[10]) value = iso(m[12], MONTHS[m[10].toLowerCase()], m[11]);
        out.push({ value, start: m.index, end: m.index + m[0].length });
    }
    return out;
}

// OCR often reads 0 as O and 1 as l / I / | inside dates.
const repairDigits = (line) =>
    line.replace(/(?<![A-Za-z])[0-9OoIl|]{1,2}[\/\-.][0-9OoIl|]{1,2}[\/\-.][0-9OoIl|]{4}(?![A-Za-z])/g,
        (t) => t.replace(/[Oo]/g, "0").replace(/[Il|]/g, "1"));

// "Till" is often read as "Tit", "Ti1l" or "TiIl".
const repairWords = (line) => line.replace(/\b(valid(?:ity)?\s+)t[il1|]{1,2}[il1|t]\b/gi, "$1Till");

// ------------------------------------------------------------------ labels
const EXCLUDE_RE = /birth|d\.?o\.?b\b|issue|arriv|print|generat|appli|submi|payment|receipt|journey|entry|\bdated?\s*:?\s*$/i;
const TILL_RE = /valid(?:ity)?\s*(?:till|up\s?to|upto|until|to|through)\b|expir|\btill\b|\buntil\b|\bup\s?to\b|\bupto\b|\bto\b|[-–—]\s*$/i;
const FROM_RE = /\bfrom\b|w\.?\s?e\.?\s?f\b|commenc|start\s*date/i;

const PERMIT_WORDS = /residen(?:tial|ce)|permit|registration|\bstay\b|e-?\s?frro/i;
const SCORE = { permit: 3, generic: 2, visa: 1 };

const sectionHeader = (line) => {
    if (datesIn(line).length) return null;
    if (/passport\s*(details|particulars|information)|(details|particulars)\s+of\s+passport/i.test(line)) return "passport";
    if (/visa\s*(details|particulars|information)|(details|particulars)\s+of\s+visa/i.test(line)) return "visa";
    if (/(residen(tial|ce)\s*permit|registration|permit)\s*(details|particulars|information)?\s*:?\s*$/i.test(line)) return "permit";
    return null;
};

/** Which document-part does a date belong to? `null` = must never be used (passport). */
const classOf = (context, section) => {
    if (PERMIT_WORDS.test(context)) return "permit";
    if (/passport/i.test(context)) return null;
    if (/\bvisa\b/i.test(context)) return "visa";
    if (section === "passport") return null;
    return section || "generic";
};

function collectCandidates(lines) {
    const found = [];
    let section = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        section = sectionHeader(line) || section;
        const dates = datesIn(line);
        if (!dates.length) continue;

        const prev = i > 0 && !datesIn(lines[i - 1]).length ? lines[i - 1] : "";

        // Table layout: "Valid From   Valid Till" on one row, the two dates on the next.
        const bare = dates.length >= 2 && !/[a-z]{3,}/i.test(line.replace(DATE_RE, " "));
        if (bare && FROM_RE.test(prev) && /till|expir|up\s?to|until|valid\s*to/i.test(prev)) {
            const cls = classOf(prev, section);
            const fromFirst = prev.search(FROM_RE) < prev.search(/till|expir|up\s?to|until|valid\s*to/i);
            if (cls) {
                if (dates[0].value) found.push({ kind: fromFirst ? "from" : "till", value: dates[0].value, cls });
                if (dates[1].value) found.push({ kind: fromFirst ? "till" : "from", value: dates[1].value, cls });
            }
            continue;
        }

        let cursor = 0;
        let rangeClass = null; // class of the "from" date, inherited by the "to" date next to it
        for (const d of dates) {
            let label = line.slice(cursor, d.start);
            cursor = d.end;
            const onOwnLine = !/[a-z]{2,}/i.test(label) && !/^\s*[-–—]\s*$/.test(label);
            if (onOwnLine) label = `${prev} ${label}`;
            if (!d.value) continue;

            const tail = label.slice(-45); // the words nearest to the date are its label
            let kind = null;
            const fromAt = lastIndex(tail, FROM_RE);
            const tillAt = lastIndex(tail, TILL_RE);
            if (tillAt >= 0 && tillAt >= fromAt) kind = "till";
            else if (fromAt >= 0) kind = "from";
            if (!kind) continue;
            // "Date of issue ... valid till X": only the words after the last validity word matter.
            const after = tail.slice(Math.max(0, kind === "till" ? tillAt : fromAt));
            if (EXCLUDE_RE.test(after)) continue;

            const wholeContext = onOwnLine ? label : line.slice(0, d.start);
            let cls = classOf(wholeContext, section);
            if (kind === "till" && rangeClass && /^\s*(to|till|until|up\s?to|upto|[-–—])\s*:?\s*$/i.test(tail)) cls = rangeClass;
            if (!cls) continue;
            if (kind === "from") rangeClass = cls;
            found.push({ kind, value: d.value, cls });
        }
    }
    return found;
}

function lastIndex(text, re) {
    const g = new RegExp(re.source, "gi");
    let at = -1, m;
    while ((m = g.exec(text))) {
        at = m.index;
        if (g.lastIndex === m.index) g.lastIndex++;
    }
    return at;
}

// ------------------------------------------------------------------ document checks
const looksLikeEfrro = (text) =>
    /e-?\s?f\.?r\.?r\.?o|\bfrro\b|foreigners?\s+regional|foreigners?\s+registration|registration\s+officer|residen(tial|ce)\s+permit|bureau\s+of\s+immigration|(certificate\s+of\s+registration|registration\s+certificate)/i.test(text)
    && !/arrival\s+report\s+of\s+foreigner/i.test(text); // that is a Form C

const isOnlyAnAcknowledgement = (text) =>
    /acknowledge?ment|under\s+process|application\s+(has\s+been\s+)?(received|submitted)/i.test(text)
    && !/residen(tial|ce)\s+permit\s*(no|number)/i.test(text);

const nameMatches = (text, tenantName) => {
    const flat = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z]+/g, " ");
    const words = flat(tenantName).split(" ").filter((w) => w.length >= 3);
    if (!words.length) return true;
    const hay = ` ${flat(text)} `;
    const hits = words.filter((w) => hay.includes(` ${w} `)).length;
    return hits >= Math.ceil(words.length / 2);
};

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/**
 * Pure text -> result. `from` / `till` may be filled even when not confident (used to pre-fill the
 * manual form).
 */
function parseEfrroText(rawText, { tenantName } = {}) {
    const lines = String(rawText || "")
        .split(/\r?\n/)
        .map((l) => repairWords(repairDigits(l.replace(/[|_\[\]{}~]/g, " ").replace(/[ \t]+/g, " ").trim())))
        .filter(Boolean);
    const text = lines.join("\n");
    const found = collectCandidates(lines);

    const best = (kind, filter = () => true) => {
        const list = found.filter((c) => c.kind === kind && filter(c));
        if (!list.length) return { value: null, cls: null, ambiguous: false };
        const top = Math.max(...list.map((c) => SCORE[c.cls]));
        const values = [...new Set(list.filter((c) => SCORE[c.cls] === top).map((c) => c.value))].sort();
        return { value: values[values.length - 1], cls: list.find((c) => SCORE[c.cls] === top).cls, ambiguous: values.length > 1 };
    };

    const till = best("till");
    const from = best("from", (c) => (!till.value || c.value < till.value) && (!till.cls || SCORE[c.cls] >= Math.min(SCORE[till.cls], 2)));

    const fail = (reason) => ({ confident: false, from: from.value, till: till.value, reason });
    if (!text.trim()) return fail("No readable text was found on the document.");
    if (!looksLikeEfrro(text)) return fail("This does not look like an e-FRRO / Residential Permit.");
    if (isOnlyAnAcknowledgement(text)) return fail("This looks like an application acknowledgement, not the issued permit.");
    if (!till.value && !from.value) return fail("The validity dates could not be found.");
    if (!till.value) return fail("The \"valid till\" date could not be read.");
    if (!from.value) return fail("The \"valid from\" date could not be read.");
    if (till.cls === "visa" || from.cls === "visa") return fail("Only visa dates were found, not the permit's own validity.");
    if (till.ambiguous || from.ambiguous) return fail("The document shows more than one validity period.");
    const span = daysBetween(from.value, till.value);
    if (span <= 0 || span > MAX_VALIDITY_DAYS) return fail("The dates read do not form a sensible validity period.");
    if (!nameMatches(text, tenantName)) return fail("The tenant's name could not be matched on the document.");
    return { confident: true, from: from.value, till: till.value, reason: null };
}

// ------------------------------------------------------------------ getting text out of the file
const canvasLib = () => require("@napi-rs/canvas");

/** Grayscale (optionally high-contrast black & white) copy, scaled to a width OCR likes. */
function prepare(source, { binarise = false, rotate = 0 } = {}) {
    const { createCanvas } = canvasLib();
    const scale = Math.min(3, OCR_WIDTH / Math.max(source.width, 1));
    const w = Math.round(source.width * scale), h = Math.round(source.height * scale);
    const side = rotate % 180 !== 0;
    const canvas = createCanvas(side ? h : w, side ? w : h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotate * Math.PI) / 180);
    ctx.drawImage(source, -w / 2, -h / 2, w, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
        px[i] = px[i + 1] = px[i + 2] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    }
    flattenBackground(px, canvas.width, canvas.height);
    if (binarise) {
        for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = px[i] < 190 ? 0 : 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toBuffer("image/png");
}

/**
 * Removes shadows and the grey surroundings of a photographed page: every pixel is divided by the
 * brightness of the paper around it, so the background becomes white and the print stays dark.
 */
function flattenBackground(px, width, height) {
    const block = 24;
    const cols = Math.ceil(width / block), rows = Math.ceil(height / block);
    const paper = new Float32Array(cols * rows);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const c = Math.floor(y / block) * cols + Math.floor(x / block);
            const v = px[(y * width + x) * 4];
            if (v > paper[c]) paper[c] = v;
        }
    }
    const at = (c, r) => paper[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))];
    for (let y = 0; y < height; y++) {
        const fy = y / block - 0.5, r = Math.floor(fy), ty = fy - r;
        for (let x = 0; x < width; x++) {
            const fx = x / block - 0.5, c = Math.floor(fx), tx = fx - c;
            const bg = (at(c, r) * (1 - tx) + at(c + 1, r) * tx) * (1 - ty) + (at(c, r + 1) * (1 - tx) + at(c + 1, r + 1) * tx) * ty;
            const i = (y * width + x) * 4;
            px[i] = px[i + 1] = px[i + 2] = Math.min(255, (px[i] / Math.max(bg, 60)) * 255);
        }
    }
}

async function createOcrWorker() {
    const { createWorker } = require("tesseract.js");
    const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
    const worker = await createWorker("eng", 1, { langPath, cacheMethod: "none", gzip: true, errorHandler: () => {} });
    await worker.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: "300" });
    return worker;
}

/**
 * OCR every page twice (plain and high-contrast). The dates are accepted only when the two reads do
 * not contradict each other - a single mis-read digit would otherwise go unnoticed.
 */
async function readByOcr(images, opts) {
    const worker = await createOcrWorker();
    try {
        // psm 3 = automatic layout, psm 4 = single column; both keep table rows (the default mode drops them).
        const read = async (variant) => {
            await worker.setParameters({ tessedit_pageseg_mode: variant.psm || (variant.binarise ? "4" : "3") });
            const texts = [];
            for (const image of images) {
                const { data } = await worker.recognize(prepare(image, variant));
                texts.push(data.text);
            }
            return parseEfrroText(texts.join("\n"), opts);
        };
        let first = await read({});
        let rotate = 0;
        // Sideways / upside-down photo: nothing recognisable at all -> try the other orientations.
        for (const angle of [90, 270, 180]) {
            if (first.till || first.from) break;
            const turned = await read({ rotate: angle });
            if (turned.till || turned.from) { first = turned; rotate = angle; }
        }
        const reads = [first, await read({ binarise: true, rotate })];
        // Neither was enough (small or tilted photo): one more read with the text treated as one block.
        if (!reads.some((r) => r.confident)) reads.push(await read({ rotate, psm: "6" }));
        const clash = (k) => new Set(reads.map((r) => r[k]).filter(Boolean)).size > 1;
        const chosen = reads.find((r) => r.confident) || reads.find((r) => r.till && r.from) || first;
        if (clash("from") || clash("till")) {
            return { ...chosen, confident: false, reason: "The scan is not clear enough: two readings gave different dates." };
        }
        return chosen;
    } finally {
        await worker.terminate().catch(() => {});
    }
}

async function openPdf(buffer) {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
    return pdfjs.getDocument({
        data: new Uint8Array(buffer),
        standardFontDataUrl: path.join(root, "standard_fonts") + path.sep,
        cMapUrl: path.join(root, "cmaps") + path.sep,
        cMapPacked: true,
        isEvalSupported: false, // never execute anything found inside an uploaded PDF
        verbosity: 0
    }).promise;
}

/** Join pdf.js text items back into visual lines. */
function toLines(items) {
    const rows = [];
    for (const it of items) {
        if (!it.str || !it.str.trim()) continue;
        const y = it.transform[5], x = it.transform[4];
        let row = rows.find((r) => Math.abs(r.y - y) <= 3);
        if (!row) rows.push((row = { y, cells: [] }));
        row.cells.push({ x, s: it.str });
    }
    return rows.sort((a, b) => b.y - a.y).map((r) => r.cells.sort((a, b) => a.x - b.x).map((c) => c.s).join(" ")).join("\n");
}

async function readPdf(buffer, opts) {
    const pdf = await openPdf(buffer);
    try {
        const pages = Math.min(pdf.numPages, MAX_PAGES);
        const texts = [];
        for (let i = 1; i <= pages; i++) texts.push(toLines((await (await pdf.getPage(i)).getTextContent()).items));
        const text = texts.join("\n");
        const fromText = parseEfrroText(text, opts);
        // A real text layer is exact, so trust its verdict. Scans have (almost) no text.
        if (fromText.confident || text.replace(/\s/g, "").length > 200) return fromText;

        const { createCanvas } = canvasLib();
        const images = [];
        for (let i = 1; i <= pages; i++) {
            const page = await pdf.getPage(i);
            const base = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: Math.min(4, OCR_WIDTH / base.width) });
            const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height));
            await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
            images.push(canvas);
        }
        return await readByOcr(images, opts);
    } finally {
        await pdf.destroy().catch(() => {});
    }
}

/** @returns {Promise<{confident:boolean, from:?string, till:?string, reason:?string}>} */
async function readEfrro({ buffer, contentType }, opts = {}) {
    if (contentType === "application/pdf") return readPdf(buffer, opts);
    if (/heic|heif/.test(contentType || "")) {
        return { confident: false, from: null, till: null, reason: "HEIC photos cannot be read automatically." };
    }
    const image = await canvasLib().loadImage(buffer);
    return readByOcr([image], opts);
}

module.exports = { readEfrro, parseEfrroText, datesIn };
