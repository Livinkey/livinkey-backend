const express = require("express");
const router = express.Router();

const ctrl = require("../controllers/app.settings.controller");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const activityAudit = require("../middleware/activity.audit.middleware");

// Super Admin only
router.get("/", authMiddleware, roleMiddleware("super_admin"), ctrl.get);
router.put("/maintenance", authMiddleware, activityAudit, roleMiddleware("super_admin"), ctrl.updateMaintenance);
router.put("/message-types", authMiddleware, activityAudit, roleMiddleware("super_admin"), ctrl.updateMessageTypes);

module.exports = router;
