/**
 * Cropping of tenant documents.
 *
 * NON-DESTRUCTIVE: the file the tenant uploaded is never changed or deleted by a crop. The cropped
 * copy is stored as a new file and becomes the document everybody sees; the upload is remembered in
 * original_* so that an admin can re-crop from full quality, or restore it, at any time.
 */
const db = require("../config/db");
const cloudinary = require("../config/cloudinary");
const axios = require("axios");
const path = require("path");
const TenantDocumentModel = require("../models/tenant.document.model");
const { uploadFile, deleteFile } = require("./upload.service");
const { fetchDocumentFile } = require("./document.file.service");
const { DOCUMENT_TYPES } = require("../config/document.types");
const { detectDocument, WORK } = require("./autocrop");
const { warp } = require("./image.warp");

// Cropped automatically right after upload. Deliberately NOT: passport photo and signature (white
// subject on white paper is too easy to cut), vehicle photo (not a document), agreement (PDF).
const AUTO_TYPES = new Set([
    "tenant_aadhaar_front", "tenant_aadhaar_back", "parent_aadhaar_front", "parent_aadhaar_back",
    "passport", "visa", "arrival_stamp", "c_form", "efrro", "university_id", "vehicle_rc", "driver_license"
]);
const MAX_PIXELS = 60e6;
const MAX_DECODE_SIDE = 4000;

const canvasLib = () => require("@napi-rs/canvas");

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** The file the tenant actually uploaded, whether or not it has been cropped since. */
const sourceOf = (doc) => (doc.original_public_id || doc.original_url ? {
    ...doc,
    document_url: doc.original_url,
    document_public_id: doc.original_public_id,
    document_resource_type: doc.original_resource_type,
    original_name: doc.original_file_name
} : doc);

const renderPdfPage = async (buffer) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
    const pdf = await pdfjs.getDocument({
        data: new Uint8Array(buffer),
        standardFontDataUrl: path.join(root, "standard_fonts") + path.sep,
        cMapUrl: path.join(root, "cmaps") + path.sep,
        cMapPacked: true,
        isEvalSupported: false,
        verbosity: 0
    }).promise;
    try {
        if (pdf.numPages !== 1) throw fail("This PDF has several pages, so it cannot be cropped without losing pages.");
        const page = await pdf.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, 2400 / Math.max(base.width, base.height)) });
        const canvas = canvasLib().createCanvas(Math.round(viewport.width), Math.round(viewport.height));
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        return canvas.toBuffer("image/png");
    } finally {
        await pdf.destroy().catch(() => {});
    }
};

/** Draw onto a white canvas (EXIF rotation is applied by the decoder). */
const decode = async (buffer, maxSide = MAX_DECODE_SIDE) => {
    const { loadImage, createCanvas } = canvasLib();
    const image = await loadImage(buffer);
    if (!image.width || !image.height) throw fail("This image could not be read.");
    if (image.width * image.height > MAX_PIXELS) throw fail("This image is too large to crop.");
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
};

const pixels = (canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

/** Bytes of the uploaded file turned into something the canvas can decode. */
const toImageBuffer = async (doc, file) => {
    if (file.contentType === "application/pdf") return renderPdfPage(file.buffer);
    if (file.contentType === "image/heic" && doc.document_public_id) {
        const url = cloudinary.url(doc.document_public_id, { resource_type: "image", secure: true, sign_url: true, format: "jpg" });
        const res = await axios.get(url, { responseType: "arraybuffer", timeout: 30000, maxContentLength: 25 * 1024 * 1024 });
        return Buffer.from(res.data);
    }
    return file.buffer;
};

const loadSource = async (doc) => {
    const src = sourceOf(doc);
    return decode(await toImageBuffer(src, await fetchDocumentFile(src)));
};

const detectOn = async (canvas) => {
    const { createCanvas } = canvasLib();
    const scale = Math.min(1, WORK / Math.max(canvas.width, canvas.height));
    const small = createCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
    small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
    return detectDocument(pixels(small));
};

const requireDoc = async (documentId) => {
    const doc = await TenantDocumentModel.getDocumentById(documentId);
    if (!doc || doc.deleted_at) throw fail("Document not found", 404);
    if ((DOCUMENT_TYPES[doc.document_type] || {}).pdfOnly) throw fail("Agreements have several pages and cannot be cropped.");
    return doc;
};

/** Store the cropped picture and point the document at it. */
const saveCrop = async (doc, canvas, corners, rotate, source, adminId) => {
    const { createCanvas, ImageData } = canvasLib();
    const out = warp(pixels(canvas), corners, rotate);
    const target = createCanvas(out.width, out.height);
    target.getContext("2d").putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
    const buffer = await target.encode("jpeg", 92);

    const uploadedName = doc.original_file_name || doc.original_name || doc.document_type;
    const name = `${String(uploadedName).replace(/\.[a-z0-9]{2,5}$/i, "")}_cropped.jpg`;
    const result = await uploadFile(
        { buffer, mimetype: "image/jpeg", originalname: name, size: buffer.length },
        `livinkey/tenants/${doc.tenant_id}/documents`
    );

    const first = !(doc.original_public_id || doc.original_url);
    // "AND document_url = ?" : if somebody else changed the document meanwhile, do not overwrite it.
    const onlyIfUntouched = source === "auto" ? "AND review_status = 'pending' AND original_url IS NULL" : "";
    const [r] = await db.execute(
        `UPDATE tenant_documents
            SET original_url = ?, original_public_id = ?, original_resource_type = ?, original_file_name = ?, original_file_size = ?,
                document_url = ?, document_public_id = ?, document_resource_type = ?, original_name = ?, file_size = ?,
                crop_source = ?, cropped_by = ?, cropped_at = NOW(), crop_meta = ?
          WHERE id = ? AND document_url = ? ${onlyIfUntouched}`,
        [
            first ? doc.document_url : doc.original_url,
            first ? doc.document_public_id : doc.original_public_id,
            first ? doc.document_resource_type : doc.original_resource_type,
            first ? doc.original_name : doc.original_file_name,
            first ? doc.file_size : doc.original_file_size,
            result.secure_url, result.public_id, result.resource_type || "image", name, buffer.length,
            source, adminId || null, JSON.stringify({ corners, rotate }),
            doc.id, doc.document_url
        ]
    );
    if (!r.affectedRows) {
        await deleteFile(result.public_id, result.resource_type).catch(() => {});
        throw fail("This document changed while you were cropping it. Please refresh and try again.", 409);
    }
    // the previous crop (never the upload itself) is no longer needed
    if (!first) await deleteFile(doc.document_public_id, doc.document_resource_type).catch(() => {});
    return TenantDocumentModel.getDocumentById(doc.id);
};

/** Picture the crop editor works on, plus the saved (or suggested) corners. */
const editorData = async (documentId) => {
    const doc = await requireDoc(documentId);
    const canvas = await loadSource(doc);
    const { createCanvas } = canvasLib();
    const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height));
    const preview = createCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
    preview.getContext("2d").drawImage(canvas, 0, 0, preview.width, preview.height);
    let saved = null;
    try { saved = JSON.parse(doc.crop_meta); } catch (_) { /* never cropped */ }
    const suggestion = await detectOn(canvas);
    return {
        image: `data:image/jpeg;base64,${(await preview.encode("jpeg", 90)).toString("base64")}`,
        saved, suggestion,
        has_original: !!(doc.original_public_id || doc.original_url),
        source_url: doc.document_url
    };
};

const cropByAdmin = async (documentId, { corners, rotate = 0 }, admin) => {
    const doc = await requireDoc(documentId);
    return saveCrop(doc, await loadSource(doc), corners, Number(rotate) || 0, "manual", admin.id);
};

const restoreOriginal = async (documentId) => {
    const doc = await requireDoc(documentId);
    if (!(doc.original_public_id || doc.original_url)) throw fail("This document has not been cropped.");
    const [r] = await db.execute(
        `UPDATE tenant_documents
            SET document_url = original_url, document_public_id = original_public_id, document_resource_type = original_resource_type,
                original_name = original_file_name, file_size = original_file_size,
                original_url = NULL, original_public_id = NULL, original_resource_type = NULL, original_file_name = NULL,
                original_file_size = NULL, crop_source = NULL, cropped_by = NULL, cropped_at = NULL, crop_meta = NULL
          WHERE id = ? AND document_url = ?`,
        [doc.id, doc.document_url]
    );
    if (!r.affectedRows) throw fail("This document changed meanwhile. Please refresh and try again.", 409);
    await deleteFile(doc.document_public_id, doc.document_resource_type).catch(() => {});
    return TenantDocumentModel.getDocumentById(doc.id);
};

/** Runs after an upload. Never throws: when unsure, the upload simply stays as it is. */
const autoCrop = async (documentId, buffer, mimetype) => {
    try {
        const doc = await TenantDocumentModel.getDocumentById(documentId);
        if (!doc || !AUTO_TYPES.has(doc.document_type) || doc.review_status !== "pending") return;
        if (!["image/jpeg", "image/png", "image/webp"].includes(mimetype)) return;
        const canvas = await decode(buffer);
        const found = await detectOn(canvas);
        if (!found.corners) return;
        await saveCrop(doc, canvas, found.corners, 0, "auto", null);
    } catch (e) {
        console.error(`Auto-crop skipped for document ${documentId}:`, e.message);
    }
};

// One at a time, so several uploads together cannot exhaust a small server's memory.
let queue = Promise.resolve();
const queueAutoCrop = (documentId, file) => {
    if (String(process.env.AUTO_CROP_DOCUMENTS || "true").toLowerCase() === "false") return;
    const { buffer, mimetype } = file;
    queue = queue.then(() => autoCrop(documentId, buffer, mimetype));
};

module.exports = { editorData, cropByAdmin, restoreOriginal, queueAutoCrop, autoCrop, AUTO_TYPES };
