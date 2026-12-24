/**
 * While a "block" maintenance window is active, every API call from the targeted audiences answers
 * 503 { code: "MAINTENANCE", maintenance: {...} } – the apps and the admin panel turn that into the
 * maintenance banner with the countdown. Developers always pass.
 *
 * Always allowed: /health, the public status endpoint, payment & WhatsApp webhooks (money / messages
 * in flight must not be lost) and the admin login calls (so the developer can sign in).
 */
const jwt = require("jsonwebtoken");
const maintenance = require("../services/maintenance.mode.service");

const ALWAYS = [
    /^\/api\/public\/maintenance\/?$/,
    /^\/api\/public\/(app-config|app-theme-assets)(\/|$)/,   // theme must never break the app, even while blocked
    /^\/api\/webhooks\//,
    /^\/api\/app\/session-ended\/?$/,   // only records a sign-out
    /^\/api\/payments\/(webhook|callback)/,
    /^\/api\/developer(\/|$)/,           // protected by its own developer-only guard
    /^\/api\/auth\/(login|verify-otp|resend-otp|forgot-password|verify-forgot-password-otp|resend-forgot-password-otp|reset-password|change-password)\/?$/
];

const bearer = (req) => {
    const h = String(req.headers.authorization || "");
    return h.startsWith("Bearer ") ? h.slice(7) : null;
};

const peek = (req) => {
    const t = bearer(req);
    if (!t) return null;
    try { return jwt.verify(t, process.env.JWT_SECRET); } catch (_) { return null; }
};

const audienceOf = (decoded, path) => {
    if (decoded) {
        if (decoded.role === "tenant") return "tenant";
        if (decoded.role === "guest") return "guest";
        if (["developer", "super_admin", "admin"].includes(decoded.role)) return "admin";
    }
    if (/^\/api\/(auth|admins|developer)\b/.test(path)) return "admin";
    if (/^\/api\/public\b/.test(path)) return "website";
    if (/^\/api\/guests?\b/.test(path)) return "guest";
    if (/^\/api\/tenants?\b/.test(path)) return "tenant";
    return null;
};

const isDeveloperToken = async (decoded) => {
    if (!decoded || !["developer", "super_admin"].includes(decoded.role)) return false;
    try {
        const { assertAccountActive } = require("../utils/auth.core");
        const account = await assertAccountActive(decoded);
        return account && account.role === "developer";
    } catch (_) { return false; }
};

module.exports = async (req, res, next) => {
    try {
        const path = String(req.originalUrl || req.url).split("?")[0];
        if (ALWAYS.some((re) => re.test(path))) return next();
        const state = await maintenance.getState();
        const w = state.active;
        if (!w || w.mode !== "block") return next();

        const decoded = peek(req);
        const audience = audienceOf(decoded, path);
        const allTargets = maintenance.AUDIENCES.every((a) => w.targets.includes(a));
        if (audience ? !w.targets.includes(audience) : !allTargets) return next();
        if (await isDeveloperToken(decoded)) return next();

        const view = maintenance.publicView(state, null).active;
        const retry = w.ends_at ? Math.max(1, Math.ceil((w.ends_at - Date.now()) / 1000)) : 300;
        res.set("Retry-After", String(retry));
        return res.status(503).json({
            success: false, code: "MAINTENANCE",
            message: w.message || "We are doing scheduled maintenance. Please check back soon.",
            maintenance: { ...view, server_time: Date.now() }
        });
    } catch (e) {
        return next(); // never lock everyone out because of a bug in the gate
    }
};
