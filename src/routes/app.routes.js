// POST /api/app/session-ended
// The app calls this when it signs someone out on its own (session expired, password reset, account
// blocked). The token is no longer valid for anything else, but its signature still proves who it was.
const express = require("express");
const jwt = require("jsonwebtoken");
const presence = require("../services/app.presence.service");

const router = express.Router();

router.post("/session-ended", async (req, res) => {
    let user = null;
    try {
        const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
        user = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
    } catch (_) { /* not one of ours */ }
    if (!user || !["tenant", "guest"].includes(user.role) || user.purpose === "download") {
        return res.status(401).json({ success: false, message: "Not signed in." });
    }
    const { installId } = presence.clientInfo(req);
    const fcmToken = typeof req.body?.fcm_token === "string" ? req.body.fcm_token : null;
    if (installId || fcmToken) await presence.signOut(user.id, { installId, fcmToken });
    res.json({ success: true });
});

module.exports = router;
