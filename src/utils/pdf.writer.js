/**
 * Tiny dependency-free PDF writer (A4, standard Helvetica fonts, JPEG and PNG images).
 * Enough for receipts / statements: text, lines, rectangles, vector paths, images, clickable links.
 *
 * Coordinates use a TOP-LEFT origin in points (1pt = 1/72in), like a screen: y grows downwards.
 *
 *   const pdf = new PdfDoc();
 *   pdf.text("Hello", 40, 60, { size: 14, bold: true });
 *   pdf.rect(40, 80, 200, 30, { stroke: "#000", lineWidth: 1 });
 *   const img = PdfDoc.jpeg(fs.readFileSync("logo.jpg"));
 *   pdf.image(img, 40, 120, 120);            // width 120, height keeps the aspect ratio
 *   const buffer = pdf.toBuffer();
 */
const zlib = require("zlib");

// Helvetica advance widths (1/1000 em) for ASCII 32..126
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

// characters outside ASCII that WinAnsi (cp1252) can show, plus safe replacements for the rest
const CP1252 = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f };
const REPLACE = { "₹": "Rs.", "·": "-", "→": "->", "\u00a0": " " };

const toWin = (str) => {
    const out = [];
    for (const ch of String(str ?? "")) {
        const rep = REPLACE[ch] !== undefined ? REPLACE[ch] : ch;
        for (const c of rep) {
            const code = c.codePointAt(0);
            if (code === 10 || code === 13 || code === 9) out.push(32);
            else if (code >= 32 && code <= 126) out.push(code);
            else if (code >= 160 && code <= 255) out.push(code);
            else if (CP1252[c] !== undefined) out.push(CP1252[c]);
            else out.push(63); // "?"
        }
    }
    return Buffer.from(out);
};

const esc = (buf) => {
    let s = "";
    for (const b of buf) {
        if (b === 0x28 || b === 0x29 || b === 0x5c) s += "\\" + String.fromCharCode(b);
        else if (b < 32 || b > 126) s += "\\" + b.toString(8).padStart(3, "0");
        else s += String.fromCharCode(b);
    }
    return s;
};

const num = (n) => (Math.round(n * 100) / 100).toString();

const hexRgb = (hex, fallback = [0, 0, 0]) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    if (!m) return fallback;
    const v = parseInt(m[1], 16);
    return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255];
};

class PdfDoc {
    constructor({ width = 595.28, height = 841.89, title = "", author = "Livinkey" } = {}) {
        this.W = width; this.H = height; this.title = title; this.author = author;
        this.pages = [];   // each: { ops: string[], images: Set }
        this.images = [];  // { data, w, h, comps }
        this.addPage();
    }

    addPage() { this.cur = { ops: [], images: new Set(), links: [] }; this.pages.push(this.cur); return this; }

    /** Width of `str` in points. */
    static textWidth(str, size = 10, bold = false) {
        const table = bold ? W_BOLD : W_REG;
        let w = 0;
        for (const b of toWin(str)) w += (b >= 32 && b <= 126 ? table[b - 32] : 556);
        return (w * size) / 1000;
    }

    /** Break `str` into lines no wider than `maxWidth`. */
    static wrap(str, maxWidth, size = 10, bold = false) {
        const lines = [];
        for (const para of String(str ?? "").split(/\r?\n/)) {
            let line = "";
            for (const word of para.split(/\s+/).filter(Boolean)) {
                const test = line ? `${line} ${word}` : word;
                if (PdfDoc.textWidth(test, size, bold) <= maxWidth || !line) line = test; else { lines.push(line); line = word; }
            }
            lines.push(line);
        }
        return lines;
    }

    /**
     * @param opts { size=10, bold=false, italic=false, align="left"|"center"|"right", width (box for align), color="#000", underline }
     * y is the TOP of the text line.
     */
    text(str, x, y, opts = {}) {
        const { size = 10, bold = false, italic = false, align = "left", width = 0, color = "#000000", underline = false } = opts;
        const buf = toWin(str);
        const w = PdfDoc.textWidth(str, size, bold);
        let px = x;
        if (align === "center") px = x + (width - w) / 2;
        else if (align === "right") px = x + width - w;
        const py = this.H - y - size * 0.8; // baseline
        const font = bold ? "F2" : italic ? "F3" : "F1";
        const [r, g, b] = hexRgb(color);
        this.cur.ops.push(`BT /${font} ${num(size)} Tf ${num(r)} ${num(g)} ${num(b)} rg ${num(px)} ${num(py)} Td (${esc(buf)}) Tj ET`);
        if (underline) this.line(px, y + size * 0.95, px + w, y + size * 0.95, { color, lineWidth: 0.6 });
        return w;
    }

    line(x1, y1, x2, y2, { color = "#000000", lineWidth = 1, dash = null } = {}) {
        const [r, g, b] = hexRgb(color);
        this.cur.ops.push(`q ${num(r)} ${num(g)} ${num(b)} RG ${num(lineWidth)} w ${dash ? `[${dash.join(" ")}] 0 d ` : ""}${num(x1)} ${num(this.H - y1)} m ${num(x2)} ${num(this.H - y2)} l S Q`);
        return this;
    }

    rect(x, y, w, h, { stroke = null, fill = null, lineWidth = 1 } = {}) {
        const ops = ["q"];
        if (fill) { const [r, g, b] = hexRgb(fill); ops.push(`${num(r)} ${num(g)} ${num(b)} rg`); }
        if (stroke) { const [r, g, b] = hexRgb(stroke); ops.push(`${num(r)} ${num(g)} ${num(b)} RG ${num(lineWidth)} w`); }
        ops.push(`${num(x)} ${num(this.H - y - h)} ${num(w)} ${num(h)} re ${fill && stroke ? "B" : fill ? "f" : "S"} Q`);
        this.cur.ops.push(ops.join(" "));
        return this;
    }


    /**
     * Filled / stroked vector path. `cmds` use the same TOP-LEFT coordinates as everything else:
     *   ["M", x, y]  ["L", x, y]  ["C", x1, y1, x2, y2, x3, y3]  ["Z"]
     */
    path(cmds, { fill = null, stroke = null, lineWidth = 1 } = {}) {
        const ops = ["q"];
        if (fill) { const [r, g, b] = hexRgb(fill); ops.push(`${num(r)} ${num(g)} ${num(b)} rg`); }
        if (stroke) { const [r, g, b] = hexRgb(stroke); ops.push(`${num(r)} ${num(g)} ${num(b)} RG ${num(lineWidth)} w`); }
        for (const c of cmds) {
            const k = c[0];
            const pt = (i) => `${num(c[i])} ${num(this.H - c[i + 1])}`;
            if (k === "M") ops.push(`${pt(1)} m`);
            else if (k === "L") ops.push(`${pt(1)} l`);
            else if (k === "C") ops.push(`${pt(1)} ${pt(3)} ${pt(5)} c`);
            else if (k === "Z") ops.push("h");
        }
        ops.push(fill && stroke ? "B" : fill ? "f" : "S", "Q");
        this.cur.ops.push(ops.join(" "));
        return this;
    }

    /** Rounded rectangle (radius r), top-left coordinates. */
    roundRect(x, y, w, h, r, opts = {}) {
        const k = r * 0.5523;
        return this.path([
            ["M", x + r, y], ["L", x + w - r, y], ["C", x + w - r + k, y, x + w, y + r - k, x + w, y + r],
            ["L", x + w, y + h - r], ["C", x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h],
            ["L", x + r, y + h], ["C", x + r - k, y + h, x, y + h - r + k, x, y + h - r],
            ["L", x, y + r], ["C", x, y + r - k, x + r - k, y, x + r, y], ["Z"],
        ], opts);
    }

    /** Clickable area that opens `url` (http/https only). */
    link(x, y, w, h, url) {
        if (!/^https?:\/\//i.test(String(url || ""))) return this;
        this.cur.links.push({ x, y, w, h, url: String(url) });
        return this;
    }

    /** Parse a JPEG buffer into something image() understands. Throws if it is not a (supported) JPEG. */
    static jpeg(buf) {
        if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error("Not a JPEG image");
        let i = 2;
        while (i < buf.length) {
            if (buf[i] !== 0xff) { i++; continue; }
            const marker = buf[i + 1];
            if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
            const len = buf.readUInt16BE(i + 2);
            if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7), comps = buf[i + 9];
                if (![1, 3].includes(comps)) throw new Error("Only grayscale or RGB JPEG images are supported");
                return { data: buf, w, h, comps };
            }
            i += 2 + len;
        }
        throw new Error("Could not read the JPEG size");
    }

    /**
     * Parse a PNG (8-bit gray / gray+alpha / RGB / RGBA, not interlaced) into an image image() understands.
     * Transparency is kept (soft mask), so a signature with no background prints as ink only.
     */
    static png(buf) {
        const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) throw new Error("Not a PNG image");
        let i = 8, w = 0, h = 0, depth = 0, ctype = -1, interlace = 0; const idat = [];
        while (i + 8 <= buf.length) {
            const len = buf.readUInt32BE(i), type = buf.toString("latin1", i + 4, i + 8), body = buf.subarray(i + 8, i + 8 + len);
            if (type === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; interlace = body[12]; }
            else if (type === "IDAT") idat.push(body);
            else if (type === "IEND") break;
            i += 12 + len;
        }
        if (!w || !h || w * h > 12e6) throw new Error("Unsupported PNG size");
        if (depth !== 8 || ![0, 2, 4, 6].includes(ctype) || interlace) throw new Error("Only 8-bit, non-interlaced PNG images are supported");
        const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
        const raw = zlib.inflateSync(Buffer.concat(idat));
        const stride = w * ch;
        if (raw.length < (stride + 1) * h) throw new Error("Damaged PNG image");
        const px = Buffer.alloc(stride * h);
        for (let y = 0; y < h; y++) {
            const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
            for (let x = 0; x < stride; x++) {
                const a = x >= ch ? px[dst + x - ch] : 0;
                const b = y ? px[dst - stride + x] : 0;
                const c = (x >= ch && y) ? px[dst - stride + x - ch] : 0;
                let v = raw[src + x];
                if (f === 1) v += a;
                else if (f === 2) v += b;
                else if (f === 3) v += (a + b) >> 1;
                else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
                else if (f !== 0) throw new Error("Damaged PNG image");
                px[dst + x] = v & 255;
            }
        }
        const comps = (ctype === 0 || ctype === 4) ? 1 : 3, hasAlpha = ctype === 4 || ctype === 6;
        const color = Buffer.alloc(w * h * comps), alpha = hasAlpha ? Buffer.alloc(w * h) : null;
        for (let n = 0; n < w * h; n++) {
            for (let k = 0; k < comps; k++) color[n * comps + k] = px[n * ch + k];
            if (alpha) alpha[n] = px[n * ch + comps];
        }
        return { kind: "png", w, h, comps, color: zlib.deflateSync(color), alpha: alpha ? zlib.deflateSync(alpha) : null };
    }

    /** Draw a parsed JPEG. Give `w` (height follows the aspect ratio) and/or `h`; the image is fitted inside both. */
    image(img, x, y, w = 0, h = 0) {
        let dw = w, dh = h;
        if (w && !h) dh = (img.h / img.w) * w;
        else if (h && !w) dw = (img.w / img.h) * h;
        else if (w && h) { const s = Math.min(w / img.w, h / img.h); dw = img.w * s; dh = img.h * s; x += (w - dw) / 2; y += (h - dh) / 2; }
        let idx = this.images.indexOf(img);
        if (idx < 0) { this.images.push(img); idx = this.images.length - 1; }
        this.cur.images.add(idx);
        this.cur.ops.push(`q ${num(dw)} 0 0 ${num(dh)} ${num(x)} ${num(this.H - y - dh)} cm /Im${idx} Do Q`);
        return { width: dw, height: dh };
    }

    toBuffer() {
        const objs = []; // index = object number - 1
        const add = (body) => { objs.push(body); return objs.length; };

        const catalogId = add(null);
        const pagesId = add(null);
        const f1 = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
        const f2 = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
        const f3 = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>"));

        const imageIds = this.images.map((im) => {
            if (im.kind === "png") {
                const maskId = im.alpha ? add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${im.alpha.length} >>\nstream\n`), im.alpha, Buffer.from("\nendstream")])) : 0;
                const hd = Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.comps === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /FlateDecode ${maskId ? `/SMask ${maskId} 0 R ` : ""}/Length ${im.color.length} >>\nstream\n`);
                return add(Buffer.concat([hd, im.color, Buffer.from("\nendstream")]));
            }
            const head = Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.comps === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.data.length} >>\nstream\n`);
            return add(Buffer.concat([head, im.data, Buffer.from("\nendstream")]));
        });

        const pageIds = this.pages.map((pg) => {
            const content = zlib.deflateSync(Buffer.from(pg.ops.join("\n"), "latin1"));
            const cid = add(Buffer.concat([Buffer.from(`<< /Filter /FlateDecode /Length ${content.length} >>\nstream\n`), content, Buffer.from("\nendstream")]));
            const xo = [...pg.images].map((i) => `/Im${i} ${imageIds[i]} 0 R`).join(" ");
            const annotIds = (pg.links || []).map((l) => add(Buffer.from(`<< /Type /Annot /Subtype /Link /Rect [${num(l.x)} ${num(this.H - l.y - l.h)} ${num(l.x + l.w)} ${num(this.H - l.y)}] /Border [0 0 0] /A << /S /URI /URI (${esc(Buffer.from(l.url, "latin1"))}) >> >>`)));
            const annots = annotIds.length ? `/Annots [${annotIds.map((i) => `${i} 0 R`).join(" ")}]` : "";
            return add(Buffer.from(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(this.W)} ${num(this.H)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> ${xo ? `/XObject << ${xo} >>` : ""} >> /Contents ${cid} 0 R ${annots} >>`));
        });

        const infoId = add(Buffer.from(`<< /Title (${esc(toWin(this.title))}) /Author (${esc(toWin(this.author))}) /Producer (Livinkey) >>`));
        objs[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
        objs[catalogId - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

        const parts = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
        const offsets = [];
        let pos = parts[0].length;
        objs.forEach((body, i) => {
            offsets.push(pos);
            const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
            parts.push(chunk); pos += chunk.length;
        });
        const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`];
        offsets.forEach((o) => xref.push(`${String(o).padStart(10, "0")} 00000 n \n`));
        xref.push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${pos}\n%%EOF\n`);
        parts.push(Buffer.from(xref.join("")));
        return Buffer.concat(parts);
    }
}

module.exports = PdfDoc;
