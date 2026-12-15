const express = require("express");
const router = express.Router();

const publicPGController = require("../controllers/public.pg.controller");
const siteSettingsController = require("../controllers/site.settings.controller");
const { cacheJson } = require("../utils/response.cache");

// Public data changes rarely and is read by every visitor: serve it from memory.
// (Any admin write clears this cache automatically – see invalidateOnWrite in app.js.)
const short = cacheJson({ ttlSeconds: 30, swrSeconds: 120 });
const medium = cacheJson({ ttlSeconds: 60, swrSeconds: 300 });

// Public welcome message (No Auth)
router.get("/welcome", medium, publicPGController.getWelcomeMessage);

// Maintenance announcement / mode with countdown (set by the developer). Never cached.
// GET /api/public/maintenance?audience=website|app|tenant|guest|admin
router.get("/maintenance", async (req, res) => {
    try {
        const maintenance = require("../services/maintenance.mode.service");
        const allowed = ["website", "app", "tenant", "guest", "admin"];
        const audience = allowed.includes(String(req.query.audience)) ? String(req.query.audience) : null;
        res.set("Cache-Control", "no-store");
        res.json({ success: true, data: maintenance.publicView(await maintenance.getState(), audience) });
    } catch (e) {
        res.set("Cache-Control", "no-store");
        res.json({ success: true, data: { server_time: Date.now(), active: null, upcoming: null } });
    }
});

// Public website configuration (announcement, contact, maintenance flags)
router.get("/site-config", medium, siteSettingsController.getPublicConfig);

// Public PG routes (No Auth Required)
router.get("/pgs/stats", medium, publicPGController.getPGStats);
router.get("/pgs", short, publicPGController.getAllPGs);
router.get("/pgs/:id", short, publicPGController.getPGDetails);

module.exports = router;
