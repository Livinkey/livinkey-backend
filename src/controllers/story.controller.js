/**
 * Stories – short posts (text / photo / video) that tenants see for 24 hours, like Instagram stories.
 * Admin side: post, list, see who viewed, delete.  Tenant side: feed + mark viewed.
 */
const db = require("../config/db");
const { uploadFile, deleteFile } = require("../services/upload.service");

const STORY_HOURS = Number(process.env.STORY_HOURS) > 0 ? Number(process.env.STORY_HOURS) : 24;
const FONTS = ["classic", "modern", "serif", "script", "bold", "mono"];
const ok = (res, data, extra = {}) => res.json({ success: true, data, ...extra });
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const clean = (v, n) => { const s = String(v ?? "").trim(); return s ? s.slice(0, n) : null; };
const colorOk = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ""));
// "#112233" or "linear-gradient(135deg,#112233,#445566)" only - nothing else is stored or rendered
const bgOk = (v) => colorOk(v) || /^linear-gradient\(\d{1,3}deg,\s*#[0-9a-fA-F]{6}(\s+\d{1,3}%)?,\s*#[0-9a-fA-F]{6}(\s+\d{1,3}%)?\)$/.test(String(v || ""));

const thumbOf = (url, kind) => {
    if (!url) return null;
    if (kind === "video") return url.replace("/video/upload/", "/video/upload/so_0,w_360,h_640,c_fill,f_jpg/").replace(/\.[a-z0-9]+(\?.*)?$/i, ".jpg");
    return url.replace("/image/upload/", "/image/upload/w_360,h_640,c_fill,q_auto/");
};

const shape = (s, extra = {}) => ({
    id: s.id, type: s.type, text: s.text_content, font: s.font_key, background: s.bg_style, text_color: s.text_color, text_align: s.text_align,
    media_url: s.media_url, thumb_url: s.thumb_url, caption: s.caption, duration_sec: s.duration_sec,
    audience_type: s.audience_type, pg_ids: s.pg_ids ? String(s.pg_ids).split(",").map(Number).filter(Boolean) : [],
    created_at: s.created_at, expires_at: s.expires_at, author: s.admin_name || "Livinkey", ...extra,
});

/** Active tenants a story is meant for. */
const audienceTenantIds = async (audienceType, pgIds) => {
    if (audienceType === "pg" && pgIds.length) {
        const [r] = await db.query(`SELECT t.id FROM tenants t JOIN tenant_details td ON td.tenant_id = t.id WHERE t.role = 'tenant' AND (t.status IS NULL OR t.status = 'active') AND td.pg_id IN (?)`, [pgIds]);
        return r.map((x) => x.id);
    }
    const [r] = await db.query(`SELECT t.id FROM tenants t WHERE t.role = 'tenant' AND (t.status IS NULL OR t.status = 'active')`);
    return r.map((x) => x.id);
};

// ---------------------------------------------------------------- admin
const create = async (req, res) => {
    let uploaded = null;
    try {
        const b = req.body || {};
        const file = req.file || null;
        const type = file ? file.kind : "text";
        if (b.type && b.type !== type && !(b.type === "text" && !file)) return fail(res, 400, "The selected story type does not match the uploaded file.");

        const text = clean(b.text_content, 500);
        const caption = clean(b.caption, 300);
        if (type === "text" && !text) return fail(res, 400, "Type something for your text story.");

        let audience = b.audience_type === "pg" ? "pg" : "all";
        const pgIds = audience === "pg" ? String(b.pg_ids || "").split(",").map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 50) : [];
        if (audience === "pg" && !pgIds.length) return fail(res, 400, "Choose at least one PG, or post to all tenants.");

        const font = FONTS.includes(b.font_key) ? b.font_key : "modern";
        const bg = bgOk(b.bg_style) ? b.bg_style : "#1f2a1c";
        const color = colorOk(b.text_color) ? b.text_color : "#ffffff";
        const align = ["left", "center", "right"].includes(b.text_align) ? b.text_align : "center";
        let duration = parseInt(b.duration_sec, 10);
        if (type === "video") duration = Math.min(Math.max(Number.isFinite(duration) ? duration : 15, 3), 30);
        else duration = Math.min(Math.max(Number.isFinite(duration) ? duration : 6, 3), 15);

        let mediaUrl = null, publicId = null, resType = null, thumb = null;
        if (file) {
            uploaded = await uploadFile(file, "livinkey/stories");
            mediaUrl = uploaded.secure_url; publicId = uploaded.public_id; resType = uploaded.resource_type || (type === "video" ? "video" : "image");
            thumb = thumbOf(mediaUrl, type);
        }

        const [r] = await db.query(
            `INSERT INTO stories (admin_id, admin_name, type, text_content, font_key, bg_style, text_color, text_align, media_url, media_public_id, media_resource_type, thumb_url, caption, duration_sec, audience_type, pg_ids, expires_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, DATE_ADD(NOW(), INTERVAL ? HOUR))`,
            [req.admin?.id || null, req.admin?.name || null, type, text, font, bg, color, align, mediaUrl, publicId, resType, thumb, caption, duration, audience, pgIds.length ? pgIds.join(",") : null, STORY_HOURS]);

        const [[row]] = await db.query("SELECT * FROM stories WHERE id = ?", [r.insertId]);

        // push (in the background; never blocks or fails the post)
        if (String(b.notify) !== "false" && String(b.notify) !== "0") {
            (async () => {
                try {
                    const ids = await audienceTenantIds(audience, pgIds);
                    const firebase = require("../config/firebase");
                    const body = type === "text" ? String(text).slice(0, 90) : (caption ? String(caption).slice(0, 90) : (type === "video" ? "Watch the new video" : "Tap to see the new photo"));
                    await firebase.sendPushToUsers(ids, { title: "New story from Livinkey", body }, { type: "story", action: "open_story", story_id: String(row.id) });
                } catch (e) { console.error("story push failed:", e.message); }
            })();
        }
        return res.status(201).json({ success: true, data: shape(row) });
    } catch (e) {
        if (uploaded && uploaded.public_id) deleteFile(uploaded.public_id, uploaded.resource_type || "image").catch(() => {});
        console.error("create story:", e.message);
        return fail(res, 500, "Could not post the story. Please try again.");
    }
};

const adminList = async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT s.*, (SELECT COUNT(*) FROM story_views v WHERE v.story_id = s.id) AS views
               FROM stories s WHERE s.deleted_at IS NULL AND s.created_at > DATE_SUB(NOW(), INTERVAL 14 DAY) ORDER BY s.created_at DESC LIMIT 200`);
        const out = [];
        const cache = new Map();
        for (const s of rows) {
            const key = `${s.audience_type}|${s.pg_ids || ""}`;
            if (!cache.has(key)) cache.set(key, (await audienceTenantIds(s.audience_type, s.pg_ids ? String(s.pg_ids).split(",").map(Number) : [])).length);
            const active = new Date(s.expires_at).getTime() > Date.now();
            out.push(shape(s, { views: Number(s.views), audience_size: cache.get(key), active }));
        }
        return ok(res, out, { hours: STORY_HOURS });
    } catch (e) { console.error("list stories:", e.message); return fail(res, 500, "Could not load stories."); }
};

const viewers = async (req, res) => {
    try {
        const [[s]] = await db.query("SELECT * FROM stories WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!s) return fail(res, 404, "Story not found.");
        const [rows] = await db.query(
            `SELECT t.id, t.full_name, p.name AS pg_name, r.room_number, v.viewed_at, v.view_count
               FROM story_views v JOIN tenants t ON t.id = v.tenant_id LEFT JOIN tenant_details td ON td.tenant_id = t.id LEFT JOIN pgs p ON p.id = td.pg_id LEFT JOIN rooms r ON r.id = td.room_id
              WHERE v.story_id = ? ORDER BY v.viewed_at DESC`, [s.id]);
        const audience = await audienceTenantIds(s.audience_type, s.pg_ids ? String(s.pg_ids).split(",").map(Number) : []);
        return ok(res, { viewers: rows, audience_size: audience.length, views: rows.length });
    } catch (e) { return fail(res, 500, "Could not load viewers."); }
};

const remove = async (req, res) => {
    try {
        const [[s]] = await db.query("SELECT * FROM stories WHERE id = ? AND deleted_at IS NULL", [req.params.id]);
        if (!s) return fail(res, 404, "Story not found.");
        await db.query("UPDATE stories SET deleted_at = NOW(), media_url = NULL, thumb_url = NULL, media_public_id = NULL WHERE id = ?", [s.id]);
        if (s.media_public_id) deleteFile(s.media_public_id, s.media_resource_type || "image").catch(() => {});
        return ok(res, { deleted: true });
    } catch (e) { return fail(res, 500, "Could not delete the story."); }
};

// ---------------------------------------------------------------- tenant
const feed = async (req, res) => {
    try {
        const tenantId = req.tenant.id;
        const [[td]] = await db.query("SELECT pg_id FROM tenant_details WHERE tenant_id = ?", [tenantId]);
        const pgId = td ? td.pg_id : 0;
        const [rows] = await db.query(
            `SELECT s.*, (v.tenant_id IS NOT NULL) AS viewed
               FROM stories s LEFT JOIN story_views v ON v.story_id = s.id AND v.tenant_id = ?
              WHERE s.deleted_at IS NULL AND s.expires_at > NOW()
                AND (s.audience_type = 'all' OR (s.audience_type = 'pg' AND FIND_IN_SET(?, s.pg_ids)))
              ORDER BY s.created_at ASC LIMIT 60`, [tenantId, pgId]);
        const stories = rows.map((s) => shape(s, { viewed: !!s.viewed }));
        const unseen = stories.filter((s) => !s.viewed).length;
        const firstUnseen = stories.findIndex((s) => !s.viewed);
        res.set("Cache-Control", "no-store");
        return ok(res, { author: "Livinkey", stories, unseen_count: unseen, first_unseen_index: firstUnseen < 0 ? 0 : firstUnseen, preview: stories.length ? stories[stories.length - 1] : null });
    } catch (e) { console.error("story feed:", e.message); return fail(res, 500, "Could not load stories."); }
};

const markViewed = async (req, res) => {
    try {
        const [[td]] = await db.query("SELECT pg_id FROM tenant_details WHERE tenant_id = ?", [req.tenant.id]);
        const [[s]] = await db.query("SELECT id, audience_type, pg_ids FROM stories WHERE id = ? AND deleted_at IS NULL AND expires_at > NOW()", [req.params.id]);
        if (!s) return fail(res, 404, "This story is no longer available.");
        if (s.audience_type === "pg" && !(s.pg_ids && String(s.pg_ids).split(",").map(Number).includes(Number(td?.pg_id)))) return fail(res, 403, "Not available.");
        await db.query("INSERT INTO story_views (story_id, tenant_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE view_count = view_count + 1, viewed_at = NOW()", [s.id, req.tenant.id]);
        return ok(res, { viewed: true });
    } catch (e) { return fail(res, 500, "Could not save."); }
};

// ---------------------------------------------------------------- housekeeping (hourly)
const cleanupExpired = async () => {
    try {
        const [rows] = await db.query("SELECT id, media_public_id, media_resource_type FROM stories WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 HOUR) AND media_public_id IS NOT NULL LIMIT 100");
        for (const s of rows) {
            try { await deleteFile(s.media_public_id, s.media_resource_type || "image"); } catch (_) { /* retry next hour */ continue; }
            await db.query("UPDATE stories SET media_public_id = NULL, media_url = NULL, thumb_url = NULL WHERE id = ?", [s.id]);
        }
        await db.query("DELETE FROM story_views WHERE story_id IN (SELECT id FROM (SELECT id FROM stories WHERE created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)) x)");
        await db.query("DELETE FROM stories WHERE created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)");
        return rows.length;
    } catch (e) { console.error("story cleanup:", e.message); return 0; }
};

module.exports = { create, adminList, viewers, remove, feed, markViewed, cleanupExpired, FONTS };
