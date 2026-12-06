const express = require("express");
const userActivity = require("../middleware/user.activity.middleware");
const activityAudit = require("../middleware/activity.audit.middleware");
const router = express.Router();

const maintenanceController = require("../controllers/maintenance.controller");
const tenantAuthMiddleware = require("../middleware/tenant.auth.middleware");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");
const upload = require("../middleware/upload.middleware");

// ============ TENANT ROUTES (Protected) ============
// Tenant routes are NOT mounted under /admin, so they use tenantAuthMiddleware
// These are separate from admin routes

// Create maintenance request (tenant)
router.post(
    "/request",
    tenantAuthMiddleware, userActivity,  userActivity,
    upload.single('image'),
    maintenanceController.createRequest
);

// Which dates are fully booked for a service type (max N requests per type per date)
router.get("/availability", tenantAuthMiddleware, userActivity, maintenanceController.getAvailability);

// Get my requests (tenant)
router.get("/my-requests", tenantAuthMiddleware, userActivity, maintenanceController.getMyRequests);

// Get my stats (tenant)
router.get("/my-stats", tenantAuthMiddleware, userActivity, maintenanceController.getMyStats);

// ============================================================
// NEW: Tenant completes a maintenance request
// ============================================================
router.put(
    "/:id/complete-by-tenant",
    tenantAuthMiddleware, userActivity,  userActivity,
    maintenanceController.completeRequestByTenant
);

// ============ ADMIN ROUTES (Protected) ============
// Admin routes are mounted on a separate router to avoid tenantAuthMiddleware leak
const adminRouter = express.Router();
adminRouter.use(authMiddleware);
adminRouter.use(roleMiddleware("super_admin", "admin"));

// GET ALL REQUESTS - Requires maintenance.view permission
adminRouter.get(
    "/all",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.getAllRequestsAdmin
);

// GET ADMIN STATS - Requires maintenance.view permission
adminRouter.get(
    "/stats",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.getAdminStats
);

// RECENT FORWARD RECIPIENTS - must be registered before "/:id"
adminRouter.get(
    "/forward-recipients",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.getForwardRecipients
);

// FORWARD DETAILS TO ANY PHONE NUMBER (WhatsApp -> SMS) - Requires maintenance.edit permission
adminRouter.post(
    "/:id/forward",
    permissionMiddleware("maintenance", "edit"),
    maintenanceController.forwardRequest
);

// FORWARD HISTORY OF ONE REQUEST
adminRouter.get(
    "/:id/forwards",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.getForwards
);

// GET REQUEST BY ID - Requires maintenance.view permission
adminRouter.get(
    "/:id",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.getRequestByIdAdmin
);

// START REQUEST - Requires maintenance.edit permission
adminRouter.put(
    "/:id/start",
    permissionMiddleware("maintenance", "edit"),
    maintenanceController.startRequest
);

// COMPLETE REQUEST - Requires maintenance.edit permission
adminRouter.put(
    "/:id/complete",
    permissionMiddleware("maintenance", "edit"),
    maintenanceController.completeRequest
);

// DELETE REQUEST - Requires maintenance.delete permission
adminRouter.delete(
    "/:id",
    permissionMiddleware("maintenance", "delete"),
    maintenanceController.deleteRequestAdmin
);

// ============================================================
// NEW: Check for pending completion reminders (Admin only)
// This is primarily for cron jobs but also accessible via API
// ============================================================
adminRouter.post(
    "/check-reminders",
    permissionMiddleware("maintenance", "view"),
    maintenanceController.checkPendingCompletionReminders
);

// Mount admin routes under /admin
router.use("/admin", adminRouter);

module.exports = router;