const express = require("express");
const userActivity = require("../middleware/user.activity.middleware");
const activityAudit = require("../middleware/activity.audit.middleware");
const router = express.Router();

const tenantDocumentController = require("../controllers/tenant.document.controller");
const tenantAuthMiddleware = require("../middleware/tenant.auth.middleware");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");
const upload = require("../middleware/upload.middleware");
const overviewController = require("../controllers/admin.overview.controller");

// ============ TENANT ROUTES (Protected) ============
// Tenants can upload, view, and download their own documents - NO DELETE
router.get("/types", tenantAuthMiddleware, userActivity, tenantDocumentController.getDocumentTypes);
router.post("/upload", tenantAuthMiddleware, userActivity, upload.single('document'), tenantDocumentController.uploadDocument);
router.get("/my-documents", tenantAuthMiddleware, userActivity, tenantDocumentController.getMyDocuments);
// Bulk download (zip) — must be registered before /:documentId/download
router.post("/my-documents/download", tenantAuthMiddleware, userActivity, tenantDocumentController.downloadMyDocumentsBulk);

// Vehicle (must be before /:documentId routes)
router.get("/vehicle", tenantAuthMiddleware, userActivity, tenantDocumentController.getMyVehicle);
router.put("/vehicle", tenantAuthMiddleware, userActivity, tenantDocumentController.updateMyVehicle);
router.patch("/vehicle", tenantAuthMiddleware, userActivity, tenantDocumentController.updateMyVehicle);

router.get("/:documentId/download", tenantAuthMiddleware, userActivity, tenantDocumentController.downloadMyDocument);

// ============ ADMIN ROUTES (Protected) ============
// Admins have full CRUD permissions
// Mounted on a separate router to avoid tenantAuthMiddleware leak
const adminRouter = express.Router();
adminRouter.use(authMiddleware);
adminRouter.use(roleMiddleware("super_admin", "admin"));

// ONE-CALL document completeness for every active tenant (replaces N requests)
adminRouter.get("/status-summary", overviewController.getDocumentStatusSummary);

// REVIEW WORKFLOW (approve / reject) - Requires documents.edit permission
adminRouter.get("/review-summary", permissionMiddleware("documents", "view"), tenantDocumentController.getReviewSummary);
adminRouter.post("/review/bulk", permissionMiddleware("documents", "edit"), tenantDocumentController.reviewDocumentsBulk);
adminRouter.post("/mark-seen", permissionMiddleware("documents", "view"), tenantDocumentController.markDocumentsSeen);
adminRouter.post("/:documentId/review", permissionMiddleware("documents", "edit"), tenantDocumentController.reviewDocumentAdmin);
adminRouter.put("/:documentId/efrro-dates", permissionMiddleware("documents", "edit"), tenantDocumentController.setEfrroDates);
adminRouter.post("/:documentId/efrro-rescan", permissionMiddleware("documents", "edit"), tenantDocumentController.rescanEfrro);

// CROP / RESTORE - Requires documents.edit permission (super admins always)
adminRouter.get("/:documentId/crop", permissionMiddleware("documents", "edit"), tenantDocumentController.getCropEditor);
adminRouter.post("/:documentId/crop", permissionMiddleware("documents", "edit"), tenantDocumentController.cropDocument);
adminRouter.delete("/:documentId/crop", permissionMiddleware("documents", "edit"), tenantDocumentController.restoreDocument);

// GET ALL DOCUMENTS - Requires documents.view permission
adminRouter.get(
    "/all",
    permissionMiddleware("documents", "view"),
    tenantDocumentController.getDocumentsAdmin
);

// GET DOCUMENTS FOR SPECIFIC TENANT - Requires documents.view permission
adminRouter.get(
    "/tenant/:tenantId",
    permissionMiddleware("documents", "view"),
    tenantDocumentController.getTenantDocumentsAdmin
);

// Vehicle status for a tenant
adminRouter.get(
    "/tenant/:tenantId/vehicle",
    permissionMiddleware("documents", "view"),
    tenantDocumentController.getTenantVehicleAdmin
);

// DELETE DOCUMENT - Requires documents.delete permission
adminRouter.delete(
    "/:documentId",
    permissionMiddleware("documents", "delete"),
    tenantDocumentController.deleteDocumentAdmin
);

// DELETE ALL DOCUMENTS FOR TENANT - Requires documents.delete permission
adminRouter.delete(
    "/tenant/:tenantId/all",
    permissionMiddleware("documents", "delete"),
    tenantDocumentController.deleteAllDocumentsAdmin
);

// DOWNLOAD MULTIPLE DOCUMENTS - Requires documents.view permission
adminRouter.post(
    "/download",
    permissionMiddleware("documents", "view"),
    tenantDocumentController.downloadDocuments
);

// DOWNLOAD / PREVIEW SINGLE DOCUMENT - Requires documents.view permission
// The file is streamed through the API (not redirected to Cloudinary) so PDFs such as agreements
// always open: correct Content-Type, inline preview, real file name on download.
const sendAdminDocument = (inline) => async (req, res) => {
    try {
        const document = await require("../models/tenant.document.model").getDocumentById(req.params.documentId);
        if (!document) {
            return res.status(404).json({ success: false, message: "Document not found" });
        }
        return await require("../services/document.file.service").sendDocument(res, document, { inline });
    } catch (error) {
        if (res.headersSent) return res.end();
        console.error("Document delivery error:", error.message);
        return res.status(error.status || 500).json({
            success: false,
            message: error.status ? error.message : "Could not open the document. Please try again."
        });
    }
};
adminRouter.get("/:documentId/view", permissionMiddleware("documents", "view"), sendAdminDocument(true));
adminRouter.get("/:documentId/download", permissionMiddleware("documents", "view"), sendAdminDocument(false));

// Mount admin routes under /admin
router.use("/admin", adminRouter);

module.exports = router;