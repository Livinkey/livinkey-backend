const express = require("express");
const router = express.Router();
const c = require("../controllers/receipt.controller");
const authMiddleware = require("../middleware/auth.middleware");
const roleMiddleware = require("../middleware/role.middleware");
const permissionMiddleware = require("../middleware/permission.middleware");

// Public, signed, expiring PDF link (sent to tenants over WhatsApp / SMS). No login.
router.get("/file/:token", c.publicFile);
router.get("/file/:token/:name", c.publicFile);

router.use(authMiddleware);
router.use(roleMiddleware("super_admin", "admin"));

router.get("/settings", permissionMiddleware("receipts", "view"), c.getSettings);
router.put("/settings", permissionMiddleware("receipts", "edit"), c.saveSettings);
router.get("/next-number", permissionMiddleware("receipts", "view"), c.getNextNumber);
router.get("/tenants", permissionMiddleware("receipts", "view"), c.searchTenants);
router.get("/tenants/:id/sources", permissionMiddleware("receipts", "view"), c.tenantSources);
router.get("/prefill/tenant/:id", permissionMiddleware("receipts", "view"), c.prefillTenant);
router.get("/prefill/bill/:id", permissionMiddleware("receipts", "view"), c.prefillBill);
router.get("/prefill/payment/:id", permissionMiddleware("receipts", "view"), c.prefillPayment);
router.post("/preview", permissionMiddleware("receipts", "view"), c.previewPdf);

router.get("/", permissionMiddleware("receipts", "view"), c.list);
router.post("/", permissionMiddleware("receipts", "add"), c.create);
router.get("/:id", permissionMiddleware("receipts", "view"), c.getOne);
router.put("/:id", permissionMiddleware("receipts", "edit"), c.update);
router.delete("/:id", permissionMiddleware("receipts", "delete"), c.remove);
router.get("/:id/pdf", permissionMiddleware("receipts", "view"), c.pdf);
router.get("/:id/link", permissionMiddleware("receipts", "view"), c.link);
router.post("/:id/send", permissionMiddleware("receipts", "message"), c.send);

module.exports = router;
