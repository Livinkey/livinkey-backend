const express = require("express");
const router = express.Router();

const checkoutController = require("../controllers/checkout.controller");
const authMiddleware = require("../middleware/auth.middleware");
const activityAudit = require("../middleware/activity.audit.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");

// Admin side of the checkout module. Super admins always pass; other admins need the "checkouts" permission.
router.use(authMiddleware);
router.use(activityAudit);
router.use(roleMiddleware("super_admin", "admin"));

const canView = permissionMiddleware("checkouts", "view");
const canDecide = permissionMiddleware("checkouts", "edit");

router.get("/stats", canView, checkoutController.stats);
router.get("/", canView, checkoutController.list);
router.get("/:id", canView, checkoutController.getOne);

router.post("/delete", permissionMiddleware("checkouts", "delete"), checkoutController.remove);
router.post("/:id/approve", canDecide, checkoutController.approve);
router.post("/:id/reject", canDecide, checkoutController.reject);
router.post("/:id/refund", canDecide, checkoutController.refund);

module.exports = router;
