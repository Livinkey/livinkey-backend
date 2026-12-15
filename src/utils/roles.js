/**
 * Roles of the admin console.
 *
 *   developer    – above the Super Admin. Has every Super Admin power PLUS the Developer console
 *                  (system status, environment settings, maintenance mode, logs, database viewer ...).
 *                  A developer account can only be changed / reset / removed by the developer himself.
 *   super_admin  – full business access, manages normal admins.
 *   admin        – access limited by the permissions a super admin grants.
 *
 * HOW THE DEVELOPER GETS "EVERYTHING A SUPER ADMIN HAS" without touching 140+ role checks:
 * the database (and the JWT) keep the real role "developer", but authMiddleware exposes
 *   req.admin.role      = "super_admin"   (the EFFECTIVE role – every existing guard keeps working)
 *   req.admin.realRole  = "developer"
 *   req.admin.isDeveloper = true
 * Only the routes under /api/developer (and the developer-protection rules in admin.controller)
 * look at isDeveloper.
 */
const DEVELOPER = "developer";
const SUPER_ADMIN = "super_admin";
const ADMIN = "admin";

const ADMIN_ROLES = [DEVELOPER, SUPER_ADMIN, ADMIN];

const isAdminRole = (r) => ADMIN_ROLES.includes(r);
const isDeveloperRole = (r) => r === DEVELOPER;
/** The role every permission check should see. */
const effectiveRole = (r) => (r === DEVELOPER ? SUPER_ADMIN : r);
const roleLabel = (r) => (r === DEVELOPER ? "Developer" : r === SUPER_ADMIN ? "Super Admin" : r === ADMIN ? "Admin" : r);

module.exports = { DEVELOPER, SUPER_ADMIN, ADMIN, ADMIN_ROLES, isAdminRole, isDeveloperRole, effectiveRole, roleLabel };
