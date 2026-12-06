const express = require("express");
const router = express.Router();
const c = require("../controllers/story.controller");
const storyUpload = require("../middleware/story.upload.middleware");
const tenantAuthMiddleware = require("../middleware/tenant.auth.middleware");
const userActivity = require("../middleware/user.activity.middleware");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");

// ---- tenant app
router.get("/feed", tenantAuthMiddleware, userActivity, c.feed);
router.post("/:id/view", tenantAuthMiddleware, c.markViewed);

// ---- admin panel
const admin = express.Router();
admin.use(authMiddleware);
admin.use(roleMiddleware("super_admin", "admin"));
admin.get("/", permissionMiddleware("stories", "view"), c.adminList);
admin.post("/", permissionMiddleware("stories", "add"), storyUpload, c.create);
admin.get("/:id/viewers", permissionMiddleware("stories", "view"), c.viewers);
admin.delete("/:id", permissionMiddleware("stories", "delete"), c.remove);
router.use("/admin", admin);

module.exports = router;
