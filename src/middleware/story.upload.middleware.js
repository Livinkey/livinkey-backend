/** Upload handling for stories: one image (<= 8 MB) or one short video (<= 40 MB). Real type is read from the file's bytes. */
const multer = require("multer");

const IMG_MAX = 8 * 1024 * 1024;
const VID_MAX = 40 * 1024 * 1024;

const detect = (b) => {
    if (!b || b.length < 12) return null;
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg" };
    if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: "image", mime: "image/png" };
    if (b.slice(0, 4).toString("ascii") === "GIF8") return { kind: "image", mime: "image/gif" };
    if (b.slice(0, 4).toString("ascii") === "RIFF" && b.slice(8, 12).toString("ascii") === "WEBP") return { kind: "image", mime: "image/webp" };
    if (b.slice(4, 8).toString("ascii") === "ftyp") {
        const brand = b.slice(8, 12).toString("ascii");
        if (["heic", "heix", "hevc", "mif1", "msf1"].includes(brand)) return { kind: "image", mime: "image/heic" };
        return { kind: "video", mime: brand.startsWith("qt") ? "video/quicktime" : "video/mp4" };
    }
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: "video", mime: "video/webm" };
    return null;
};

const uploader = multer({ storage: multer.memoryStorage(), limits: { fileSize: VID_MAX, files: 1 } }).single("media");

const handle = (req, res, next) => {
    uploader(req, res, (err) => {
        if (err) {
            const tooBig = err.code === "LIMIT_FILE_SIZE";
            return res.status(tooBig ? 413 : 400).json({ success: false, message: tooBig ? "That file is too large. Photos can be up to 8 MB and videos up to 40 MB." : "The file could not be uploaded." });
        }
        if (req.file) {
            const real = detect(req.file.buffer);
            if (!real) return res.status(400).json({ success: false, message: "Only photos (JPG, PNG, WebP, HEIC) and videos (MP4, MOV, WebM) can be posted as a story." });
            if (real.kind === "image" && req.file.size > IMG_MAX) return res.status(413).json({ success: false, message: "Photos can be up to 8 MB." });
            req.file.mimetype = real.mime; req.file.kind = real.kind;
        }
        next();
    });
};

module.exports = handle;
