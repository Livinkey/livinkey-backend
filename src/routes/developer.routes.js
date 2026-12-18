const express = require("express");
const router = express.Router();
const auth = require("../middleware/auth.middleware");
const developerOnly = require("../middleware/developer.middleware");
const c = require("../controllers/developer.controller");

router.use(auth, developerOnly);

router.get("/overview", c.overview);
router.post("/health-check", c.deepChecks);

router.get("/env", c.envList);
router.put("/env/:key", c.envSet);
router.delete("/env/:key", c.envRevert);
router.post("/restart", c.restart);

router.get("/maintenance", c.maintenanceList);
router.post("/maintenance", c.maintenanceCreate);
router.put("/maintenance/:id", c.maintenanceUpdate);
router.post("/maintenance/:id/start", c.maintenanceStart);
router.post("/maintenance/:id/end", c.maintenanceEnd);
router.post("/maintenance/:id/cancel", c.maintenanceCancel);
router.post("/maintenance/:id/extend", c.maintenanceExtend);

router.get("/theme", c.themeGet);
router.put("/theme", c.themeSet);
router.get("/app-theme", c.appThemeGet);
router.put("/app-theme", c.appThemeSet);

router.get("/logs", c.logs);
router.delete("/logs", c.logsClear);

router.get("/db/tables", c.dbTables);
router.post("/db/query", c.dbQuery);

router.post("/tools/test-whatsapp", c.testWhatsapp);
router.post("/tools/check-whatsapp", c.checkWhatsapp);
router.post("/tools/test-email", c.testEmail);
router.post("/tools/clear-caches", c.clearCaches);

router.get("/accounts", c.accounts);
router.post("/accounts/:id/role", c.setRole);

router.get("/audit", c.auditLog);

module.exports = router;
