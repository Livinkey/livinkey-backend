// middleware/guest.auth.middleware.js
const appPresence = require("../services/app.presence.service");
const {
    sendAuthError, verifyRequestToken, assertAccountActive, enforcePasswordChangeScope, AuthError
} = require("../utils/auth.core");

const guestAuthMiddleware = async (req, res, next) => {
    try {
        const decoded = verifyRequestToken(req);
        if (decoded.role !== "guest") {
            throw new AuthError(403, "FORBIDDEN", "You don't have access to this area.");
        }
        await enforcePasswordChangeScope(decoded, req);
        await assertAccountActive(decoded);
        req.guest = decoded;
        appPresence.record(req, decoded.id);
        next();
    } catch (error) {
        return sendAuthError(res, error);
    }
};

module.exports = guestAuthMiddleware;
