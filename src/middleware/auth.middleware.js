const {
    sendAuthError, verifyRequestToken, assertAccountActive, enforcePasswordChangeScope, AuthError
} = require("../utils/auth.core");
const { isAdminRole, effectiveRole } = require("../utils/roles");

const authMiddleware = async (req, res, next) => {
    try {
        const decoded = verifyRequestToken(req);
        if (!isAdminRole(decoded.role)) {
            throw new AuthError(403, "FORBIDDEN", "You don't have access to this area.");
        }
        await enforcePasswordChangeScope(decoded, req);
        const account = await assertAccountActive(decoded);
        // Trust the role stored in the database, not the one baked into an old token.
        // A developer is seen by every existing permission check as a super_admin (effective role);
        // realRole / isDeveloper are only used by the developer console and the account-protection rules.
        const realRole = account.role || decoded.role;
        decoded.realRole = realRole;
        decoded.isDeveloper = realRole === "developer";
        decoded.role = effectiveRole(realRole);
        // The JWT carries no name; use the real person's name from the database so every
        // message, email and audit entry is signed by the actual admin (never by their role).
        if (account.name) decoded.name = account.name;
        req.admin = decoded;
        next();
    } catch (error) {
        return sendAuthError(res, error);
    }
};

module.exports = authMiddleware;
