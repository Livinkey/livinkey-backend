const express = require("express");
const userActivity = require("../middleware/user.activity.middleware");
const activityAudit = require("../middleware/activity.audit.middleware");
const router = express.Router();

const tenantController = require("../controllers/tenant.controller");
const tenantAuthController = require("../controllers/tenant.auth.controller");
const tenantProfileController = require("../controllers/tenant.profile.controller");
const tenantHomeController = require("../controllers/tenant.home.controller");
const tenantAgreementController = require("../controllers/tenant.agreement.controller");
const authMiddleware = require("../middleware/auth.middleware");
const tenantAuthMiddleware = require("../middleware/tenant.auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");
const upload = require("../middleware/upload.middleware");

// ============================================================
// FCM TOKEN MANAGEMENT - Import Firebase config
// ============================================================
const firebase = require('../config/firebase');

// ============ TENANT AUTH ROUTES ============
// Public routes (no authentication needed)
router.post("/auth/login", tenantAuthController.login);
router.post("/auth/forgot-password", tenantAuthController.forgotPassword);
router.post("/auth/verify-otp", tenantAuthController.verifyOTP);
router.post("/auth/reset-password", tenantAuthController.resetPassword);

// Change password route requires tenant authentication
router.post("/auth/change-password", tenantAuthMiddleware, tenantAuthController.changePassword);

// ============ TENANT HOME ROUTE (Protected) ============
router.get("/home", tenantAuthMiddleware, tenantHomeController.getTenantHomeData);
router.get("/agreement", tenantAuthMiddleware, tenantAgreementController.getAgreement);
router.post("/agreement/accept", tenantAuthMiddleware, tenantAgreementController.acceptAgreement);
// Tenant downloads their own currently accepted agreement as PDF
router.get("/agreement/pdf", tenantAuthMiddleware, tenantAgreementController.downloadMyAcceptedAgreement);

// ============ TENANT PROFILE ROUTES (Protected) ============
router.get("/profile", tenantAuthMiddleware, tenantProfileController.getProfile);

// Self-service (mobile app): roommates + checkout
const tenantSelfController = require("../controllers/tenant.self.controller");
router.get("/roommates", tenantAuthMiddleware, tenantSelfController.getRoommates);

// Checkout: request -> admin approval -> tenant completes (see controllers/checkout.controller.js)
const checkoutController = require("../controllers/checkout.controller");
router.get("/checkout/status", tenantAuthMiddleware, checkoutController.tenantStatus);
router.post("/checkout/request", tenantAuthMiddleware, checkoutController.tenantRequest);
router.post("/checkout/cancel", tenantAuthMiddleware, checkoutController.tenantCancel);
router.post("/checkout", tenantAuthMiddleware, checkoutController.tenantComplete);
// Kept so older app builds get a clear answer instead of a 404: they can no longer check out directly.
router.get("/checkout/eligibility", tenantAuthMiddleware, tenantSelfController.checkoutEligibility);

// ============================================================
// FCM TOKEN MANAGEMENT (Add after auth routes)
// ============================================================

// Update FCM token for a tenant
router.post(
    '/device/fcm-token',
    tenantAuthMiddleware,
    userActivity,
    async (req, res) => {
        try {
            const tenantId = req.tenant.id;
            const { fcm_token, device_type, app_version, event } = req.body;
            
            if (!fcm_token) {
                return res.status(400).json({
                    success: false,
                    message: 'FCM token is required'
                });
            }
            
            await firebase.saveFCMToken(
                tenantId, 
                fcm_token, 
                device_type || 'android',
                { appVersion: app_version, opened: event !== 'refresh', installId: require('../services/app.presence.service').clientInfo(req).installId }
            );
            
            return res.status(200).json({
                success: true,
                message: 'FCM token saved successfully'
            });
        } catch (error) {
            console.error('Save FCM token error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
);

// Remove FCM token on logout
router.delete(
    '/device/fcm-token',
    tenantAuthMiddleware,
    userActivity,
    async (req, res) => {
        try {
            const tenantId = req.tenant.id;
            const { fcm_token } = req.body || {};
            
            // Only this phone signs out: a phone without a push token must never sign out the others.
            // (The auth middleware also records the sign-out against this install.)
            if (fcm_token) await firebase.removeFCMToken(tenantId, fcm_token);

            return res.status(200).json({
                success: true,
                message: 'FCM token removed successfully'
            });
        } catch (error) {
            console.error('Remove FCM token error:', error);
            return res.status(500).json({
                success: false,
                message: 'Internal server error'
            });
        }
    }
);

// ============ ADMIN ROUTES ============
const uploadFields = upload.fields([
    { name: 'document', maxCount: 1 },
    { name: 'otherDocuments', maxCount: 5 }
]);

// All admin routes require authentication and admin role
router.use(authMiddleware);
router.use(activityAudit);

// CREATE TENANT - Requires tenants.add permission
router.post(
    "/",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "add"),
    uploadFields,
    tenantController.createTenant
);

// GET ALL TENANTS - Requires tenants.view permission
router.get(
    "/",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getAllTenants
);

// GET TENANT STATS - Requires tenants.view permission
router.get(
    "/stats",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getTenantStats
);

// GET GUEST STATS - Requires tenants.view permission
router.get(
    "/stats/guests",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getGuestStats
);

// GET E-FRRO STATS - Requires tenants.view permission
router.get(
    "/stats/efrro",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getEFRROStats
);

// GET E-FRRO EXPIRING LIST - Requires tenants.view permission
router.get(
    "/efrro/expiring",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getEFRROExpiringList
);

// Download currently accepted agreement as a professional PDF (tenant view permission required).
router.get(
    "/:id/agreement.pdf",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantAgreementController.downloadAcceptedAgreement
);

// ============ ARCHIVE / CHECKOUT / RESTORE ============
router.get(
    "/archive/list",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "view"),
    tenantController.getArchivedTenants
);

router.get(
    "/archive/stats",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "view"),
    tenantController.getArchiveStats
);

// Admin override only: normal checkouts are requested by the tenant, approved in the Checkouts module and
// completed by the tenant in the app. Super admins can still check a tenant out on their behalf (lost phone,
// tenant already left); it is recorded in the same Checkouts ledger.
router.post(
    "/:id/checkout",
    roleMiddleware("super_admin"),
    tenantController.checkoutTenant
);

router.post(
    "/:id/restore",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "edit"),
    tenantController.restoreTenant
);

router.post(
    "/archive/restore-bulk",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "edit"),
    tenantController.restoreTenantsBulk
);

router.delete(
    "/:id/permanent",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "delete"),
    tenantController.permanentDeleteTenant
);

router.post(
    "/archive/permanent-bulk",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("archive", "delete"),
    tenantController.permanentDeleteTenantsBulk
);

// ============ RENT PAYMENTS (record / correct / void; profile edits never touch payments) ============
const rentPaymentController = require("../controllers/tenant.rent.payment.controller");

router.get(
    "/:id/rent-payments",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    rentPaymentController.list
);
router.post(
    "/:id/rent-payments",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    rentPaymentController.record
);
router.put(
    "/:id/rent-payments/:paymentId",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    rentPaymentController.correct
);
// Voiding reverses money, so it also needs the "delete" right on bills (super admins always have it).
router.delete(
    "/:id/rent-payments/:paymentId",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    permissionMiddleware("bills", "delete"),
    rentPaymentController.void
);

// FULL DETAILS (View) - tenants.view
router.get(
    "/:id/full",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getTenantFullDetails
);

// BLOCK / UNBLOCK - tenants.edit
router.post(
    "/:id/block",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    tenantController.blockTenant
);
router.post(
    "/:id/unblock",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    tenantController.unblockTenant
);

// RESET PASSWORD - super admin only. New temporary credentials are generated and sent to the tenant.
router.post(
    "/:id/reset-password",
    roleMiddleware("super_admin"),
    tenantController.resetTenantPassword
);

// GET TENANT BY ID - Requires tenants.view permission
router.get(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    tenantController.getTenantById
);

// UPDATE TENANT - Requires tenants.edit permission
router.put(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    uploadFields,
    tenantController.updateTenant
);

// DELETE TENANT - Requires tenants.delete permission
router.delete(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "delete"),
    tenantController.deleteTenant
);

// SEND MESSAGE TO GUEST - Requires tenants.edit permission
router.post(
    "/:id/send-message",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "edit"),
    tenantController.sendMessage
);

// CHECK E-FRRO EXPIRY - Requires tenants.view permission
router.post(
    "/check-efrro-expiry",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "view"),
    async (req, res) => {
        try {
            const tenantService = require("../services/tenant.service");
            const result = await tenantService.checkAndSendEFRROExpiryNotifications();
            
            return res.status(200).json({
                success: true,
                message: "e-FRRO expiry notifications processed successfully",
                data: result
            });
        } catch (error) {
            console.error("e-FRRO expiry check error:", error);
            return res.status(500).json({
                success: false,
                message: error.message || "Internal server error"
            });
        }
    }
);

module.exports = router;