const Signatures = require("../services/pg.signature.service");
const ActivityService = require("../services/activity.log.service");

const fail = (res, e, label) => {
    if (e && e.status) return res.status(e.status).json({ success: false, message: e.message });
    console.error(`${label}:`, e && e.message);
    return res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
};

/** GET /api/pgs/:id/signature */
exports.get = async (req, res) => {
    try { return res.json({ success: true, data: await Signatures.getForAdmin(req.params.id) }); }
    catch (e) { return fail(res, e, "get pg signature"); }
};

/** PUT /api/pgs/:id/signature   body: { signature_data_url }  (null / empty removes it) */
exports.save = async (req, res) => {
    try {
        const data = await Signatures.save(req.params.id, req.body?.signature_data_url || null, req.admin?.id || null);
        ActivityService.adminAction(req, data.has_signature ? "pg_signature_saved" : "pg_signature_removed", "pgs", { entityType: "pg", entityId: req.params.id, pgId: Number(req.params.id) || null }).catch(() => {});
        return res.json({ success: true, message: data.has_signature ? "Signature saved." : "Signature removed.", data });
    } catch (e) { return fail(res, e, "save pg signature"); }
};

/** DELETE /api/pgs/:id/signature */
exports.remove = async (req, res) => {
    try {
        const data = await Signatures.save(req.params.id, null, req.admin?.id || null);
        ActivityService.adminAction(req, "pg_signature_removed", "pgs", { entityType: "pg", entityId: req.params.id, pgId: Number(req.params.id) || null }).catch(() => {});
        return res.json({ success: true, message: "Signature removed.", data });
    } catch (e) { return fail(res, e, "remove pg signature"); }
};
