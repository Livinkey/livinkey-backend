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

// Mobile app theme + launcher icon chosen in Developer console > App theme. Own 15 s cache (cleared on save).
// GET /api/public/app-config
router.get("/app-config", async (req, res) => {
    try {
        const S = require("../models/site.settings.model");
        const { API_URL } = require("../utils/links");
        res.set("Cache-Control", "public, max-age=15");
        res.json({ success: true, data: await S.getPublicAppConfig(`${API_URL}/api/public/app-theme-assets`) });
    } catch (e) {
        res.set("Cache-Control", "no-store");
        res.json({ success: true, data: { theme: "normal", snow: "off", icon: "default", mode: "same", banner: { text: "" }, assets: {}, version: "0", server_time: Date.now() } });
    }
});
// Definition (palette, effects, decoration) of one festival theme - lets the website preview any theme (?theme=diwali)
// before it is switched on. GET /api/public/theme-defs/:id
router.get("/theme-defs/:id", (req, res) => {
    const def = require("../config/festival.themes").publicDef(String(req.params.id || ""));
    res.set("Cache-Control", "public, max-age=300");
    if (!def) return res.status(404).json({ success: false, message: "Unknown theme" });
    res.json({ success: true, data: def });
});
// Festive graphics the app downloads (never bundled in the app build).
router.use("/app-theme-assets", require("express").static(require("path").join(__dirname, "../assets/app-themes"), { maxAge: "7d", index: false, fallthrough: true }));

// Public website configuration (announcement, contact, maintenance flags)
router.get("/site-config", medium, siteSettingsController.getPublicConfig);

// Public PG routes (No Auth Required)
router.get("/pgs/stats", medium, publicPGController.getPGStats);
router.get("/pgs/cities", short, publicPGController.getPGCities);
router.get("/pgs", short, publicPGController.getAllPGs);
router.get("/pgs/:id", short, publicPGController.getPGDetails);

module.exports = router;
