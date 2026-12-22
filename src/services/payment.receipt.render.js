/**
 * The one payment receipt: the tenant app and the admin panel both render it through here,
 * so they can never drift apart.
 */
const db = require("../config/db");
const { buildTenantReceiptPdf } = require("./tenant.receipt.pdf");
const { DEFAULTS } = require("./receipt.pdf");
const Signatures = require("./pg.signature.service");

/** @param tenantId decides which PG's authorised signature is printed. */
const renderPaymentReceiptPdf = async (paymentData, type, tenantId) => {
    let address = DEFAULTS.address, contactLine = DEFAULTS.contact_line;
    try {
        const [[cfg]] = await db.query("SELECT address, contact_line FROM receipt_settings WHERE id = 1");
        if (cfg?.address && !(DEFAULTS.legacy_addresses || []).includes(String(cfg.address).trim())) address = cfg.address;
        if (cfg?.contact_line) contactLine = cfg.contact_line;
    } catch (_) { /* defaults */ }
    const companyLines = String(address).split(/\r?\n/).map((t) => t.trim()).filter(Boolean)
        .filter((t) => !/^livinkey$/i.test(t) && !/^a complete home$/i.test(t));
    const signature = await Signatures.getBufferForTenant(tenantId);
    return buildTenantReceiptPdf(paymentData, type, { companyLines, contactLine, signature });
};

module.exports = { renderPaymentReceiptPdf };
