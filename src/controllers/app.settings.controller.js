const AppSettings = require("../services/app.settings.service");

const who = (req) => req.admin?.name || req.admin?.email || `Admin #${req.admin?.id}`;

/** GET /api/app-settings  (super admin) */
exports.get = async (req, res) => {
    try {
        const [cleaningLimit, prefs] = await Promise.all([
            AppSettings.getCleaningLimit(),
            AppSettings.getAdminMessagePrefs(req.admin.id),
        ]);
        return res.json({
            success: true,
            data: {
                maintenance: { cleaning_limit: cleaningLimit, default_limit: AppSettings.DEFAULT_CLEANING_LIMIT, min: AppSettings.MIN_LIMIT, max: AppSettings.MAX_LIMIT },
                message_types: AppSettings.ADMIN_MESSAGE_TYPES.map((t) => ({ ...t, enabled: prefs[t.key] })),
            },
        });
    } catch (error) {
        console.error("Get App Settings Error:", error);
        return res.status(500).json({ success: false, message: error.message || "Internal server error" });
    }
};

/** PUT /api/app-settings/maintenance  body: { cleaning_limit } */
exports.updateMaintenance = async (req, res) => {
    try {
        const value = await AppSettings.setCleaningLimit(req.body?.cleaning_limit, who(req));
        return res.json({ success: true, message: `Cleaning limit set to ${value} per day`, data: { cleaning_limit: value } });
    } catch (error) {
        return res.status(error.status || 500).json({ success: false, message: error.message || "Internal server error" });
    }
};

/** PUT /api/app-settings/message-types  body: { maintenance_new: false, ... } (only the signed-in super admin's own switches) */
exports.updateMessageTypes = async (req, res) => {
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const known = new Set(AppSettings.ADMIN_MESSAGE_TYPES.map((t) => t.key));
        if (!Object.keys(body).some((k) => known.has(k))) {
            return res.status(400).json({ success: false, message: "Provide at least one valid message type." });
        }
        const prefs = await AppSettings.setAdminMessagePrefs(req.admin.id, body);
        return res.json({
            success: true,
            message: "Message settings saved",
            data: AppSettings.ADMIN_MESSAGE_TYPES.map((t) => ({ ...t, enabled: prefs[t.key] })),
        });
    } catch (error) {
        console.error("Update Message Types Error:", error);
        return res.status(500).json({ success: false, message: error.message || "Internal server error" });
    }
};
