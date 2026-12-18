/**
 * Default signature of the owner / manager, one per PG.
 *
 *  - The admin saves it in PG management (cropped + background removed by the shared signature editor, so it is already
 *    the shape of the printed box).
 *  - Every generated agreement / receipt PDF asks for it by PG id, so each tenant's documents carry the signature of
 *    the PG they live in.
 *
 * Reads are cached in memory for a short time (PDFs can be generated in bursts) and the cache is cleared on every write.
 */
const db = require("../config/db");
const PdfDoc = require("../utils/pdf.writer");

// Size (pt) of the printed signature area; the admin editor crops to this shape (see assets/js/sig-editor.js).
const SIGNATURE_BOX = { width: 214, height: 42 };
const MAX_BYTES = 400 * 1024;
const TTL_MS = 60 * 1000;

const cache = new Map(); // pgId -> { at, value }
const clearCache = (pgId) => { if (pgId) cache.delete(Number(pgId)); else cache.clear(); };

const mimeOf = (b64) => (String(b64).startsWith("iVBOR") ? "image/png" : "image/jpeg");
const toPgId = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };

/** Validate a data URL from the admin. Returns { b64 } or throws an Error with .status = 400. */
const parseDataUrl = (dataUrl) => {
    const bad = (m) => Object.assign(new Error(m), { status: 400 });
    const m = /^data:image\/(?:jpe?g|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
    if (!m) throw bad("The signature must be a PNG or JPEG image.");
    const buf = Buffer.from(m[1], "base64");
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (buf.length < 100 || !(isJpg || isPng)) throw bad("That signature image is not a valid PNG or JPEG.");
    if (buf.length > MAX_BYTES) throw bad("The signature image is too large (max 400 KB).");
    try { if (isPng) PdfDoc.png(buf); else PdfDoc.jpeg(buf); } catch (err) { throw bad(`That signature image cannot be used on a PDF: ${err.message}.`); }
    return { b64: m[1] };
};

/** { b64, buffer, mime, updated_at } for a PG, or null when it has none. */
const getRow = async (pgId) => {
    const id = toPgId(pgId);
    if (!id) return null;
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    let value = null;
    try {
        const [[row]] = await db.query("SELECT signature_b64, updated_at FROM pg_signatures WHERE pg_id = ?", [id]);
        if (row && row.signature_b64) value = { b64: row.signature_b64, buffer: Buffer.from(row.signature_b64, "base64"), mime: mimeOf(row.signature_b64), updated_at: row.updated_at };
    } catch (e) { console.error("pg signature read:", e.message); return null; } // a missing signature must never break a PDF
    cache.set(id, { at: Date.now(), value });
    return value;
};

/** Raw image buffer for PDFs (PNG keeps its transparency), or null. */
const getBuffer = async (pgId) => (await getRow(pgId))?.buffer || null;

/** Signature of the PG a tenant currently lives in, or null. */
const getBufferForTenant = async (tenantId) => {
    try {
        const [[r]] = await db.query("SELECT pg_id FROM tenant_details WHERE tenant_id = ? LIMIT 1", [tenantId]);
        return r?.pg_id ? await getBuffer(r.pg_id) : null;
    } catch (e) { return null; }
};

const getForAdmin = async (pgId) => {
    const row = await getRow(pgId);
    return {
        has_signature: !!row,
        signature_data_url: row ? `data:${row.mime};base64,${row.b64}` : null,
        updated_at: row?.updated_at || null,
        signature_box: SIGNATURE_BOX,
    };
};

const save = async (pgId, dataUrl, adminId = null) => {
    const id = toPgId(pgId);
    if (!id) throw Object.assign(new Error("Invalid PG."), { status: 400 });
    const [[pg]] = await db.query("SELECT id FROM pgs WHERE id = ? LIMIT 1", [id]);
    if (!pg) throw Object.assign(new Error("PG not found."), { status: 404 });
    if (!dataUrl) {
        await db.query("DELETE FROM pg_signatures WHERE pg_id = ?", [id]);
    } else {
        const { b64 } = parseDataUrl(dataUrl);
        await db.query(
            `INSERT INTO pg_signatures (pg_id, signature_b64, updated_by) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE signature_b64 = VALUES(signature_b64), updated_by = VALUES(updated_by)`,
            [id, b64, adminId]);
    }
    clearCache(id);
    return getForAdmin(id);
};

module.exports = { SIGNATURE_BOX, getBuffer, getBufferForTenant, getForAdmin, save, clearCache };
