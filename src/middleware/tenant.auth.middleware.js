// middleware/tenant.auth.middleware.js
const appPresence = require("../services/app.presence.service");
const {
    sendAuthError, verifyRequestToken, assertAccountActive, enforcePasswordChangeScope, AuthError
} = require("../utils/auth.core");

const tenantAuthMiddleware = async (req, res, next) => {
    try {
        const decoded = verifyRequestToken(req);
        if (decoded.role !== "tenant") {
            throw new AuthError(403, "FORBIDDEN", "You don't have access to this area.");
        }
        await enforcePasswordChangeScope(decoded, req);
        await assertAccountActive(decoded);
        req.tenant = decoded;
        appPresence.record(req, decoded.id);
        next();
    } catch (error) {
        return sendAuthError(res, error);
    }
};

module.exports = tenantAuthMiddleware;
