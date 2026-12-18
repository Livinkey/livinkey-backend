const express = require("express");
const activityAudit = require("../middleware/activity.audit.middleware");
const router = express.Router();

const pgController = require("../controllers/pg.controller");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");
const upload = require("../middleware/upload.middleware");
const offerController = require("../controllers/pg.offer.controller");
const roomsDisplayController = require("../controllers/pg.rooms.display.controller");
const signatureController = require("../controllers/pg.signature.controller");

// Configure multer for multiple files
const uploadFields = upload.fields([
    { name: 'images', maxCount: 5 },
    { name: 'paymentQr', maxCount: 1 }
]);

// All routes require authentication
router.use(authMiddleware);
router.use(activityAudit);

// CREATE PG - Requires pgs.add permission
router.post(
    "/",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "add"),
    uploadFields,
    pgController.createPG
);

// GET ALL PGs - Requires pgs.view permission
router.get(
    "/",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "view"),
    pgController.getAllPGs
);

// GET PG STATS - Requires pgs.view permission
router.get(
    "/stats",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "view"),
    pgController.getPGStats
);

// ---------------- OFFERS (super admin / admins with PG edit access) ----------------
router.get("/offers/all", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "view"), offerController.listAll);
router.get("/:id/offers", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "view"), offerController.list);
router.post("/:id/offers", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), offerController.create);
router.put("/:id/offers/:offerId", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), offerController.update);
router.patch("/:id/offers/:offerId/toggle", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), offerController.toggle);
router.delete("/:id/offers/:offerId", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), offerController.remove);

// ---------------- DEFAULT OWNER / MANAGER SIGNATURE (printed on that PG's agreement + receipt PDFs) ----------------
router.get("/:id/signature", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "view"), signatureController.get);
router.put("/:id/signature", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), signatureController.save);
router.delete("/:id/signature", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), signatureController.remove);

// ---------------- MANUAL ROOM COUNTS shown on the website & guest app ----------------
router.get("/:id/room-display", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "view"), roomsDisplayController.get);
router.put("/:id/room-display", roleMiddleware("super_admin", "admin"), permissionMiddleware("pgs", "edit"), roomsDisplayController.save);

// CHANGE HOW MANY TENANTS A ROOM ALLOWS - from Tenants > Add tenant (needs tenants.add)
router.put(
    "/rooms/:roomId/capacity",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("tenants", "add"),
    pgController.updateRoomCapacity
);

// GET PG BY ID - Requires pgs.view permission
router.get(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "view"),
    pgController.getPGById
);

// UPDATE PG - Requires pgs.edit permission
router.put(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "edit"),
    uploadFields,
    pgController.updatePG
);

// DELETE PG - Requires pgs.delete permission
router.delete(
    "/:id",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "delete"),
    pgController.deletePG
);

// TOGGLE PG STATUS - Requires pgs.edit permission
router.patch(
    "/:id/status",
    roleMiddleware("super_admin", "admin"),
    permissionMiddleware("pgs", "edit"),
    pgController.togglePGStatus
);

module.exports = router;