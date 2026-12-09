#!/usr/bin/env node
/**
 * e-FRRO expiry check you can run by hand.
 *
 *   node scripts/efrro-check.js          DRY RUN (default): shows who is expired / expiring and who WOULD be
 *                                        reminded today. Sends NOTHING.
 *   node scripts/efrro-check.js --send   runs the real job once (same as the 9:00 AM job): WhatsApp -> SMS -> e-mail
 *                                        to tenants + the summary to super admins. De-duplicated per day, so running
 *                                        it twice on the same day does not message anyone twice.
 */
require("dotenv").config();
const rules = require("../src/utils/efrro");

const send = process.argv.includes("--send");

(async () => {
    const tenantService = require("../src/services/tenant.service");
    const result = await tenantService.checkAndSendEFRROExpiryNotifications({ dryRun: !send });

    console.log(`\n${send ? "SENT" : "DRY RUN (nothing was sent)"} - ${new Date().toLocaleString("en-GB", { timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" })}\n`);
    console.log(`Expired: ${result.expiredCount}   Expiring within 30 days: ${result.expiringCount}\n`);

    const rows = result.tenantDetails.map((t) => ({
        Tenant: t.name,
        "e-FRRO": rules.shortLabel(t.daysUntilExpiry),
        "Valid till": t.expiryDate ? new Date(t.expiryDate).toLocaleDateString("en-GB") : "-",
        "Reminder today?": t.remindToday ? "yes" : "no (not due today)",
    }));
    if (rows.length) console.table(rows);

    console.log(`Tenants ${send ? "reminded" : "that would be reminded"}: ${result.tenantEmailsSent}   (failed: ${result.tenantEmailErrors})`);
    console.log(`Super admins ${send ? "reported" : "that would get the summary"}: ${result.adminEmailsSent}   (failed: ${result.adminEmailErrors})`);
    if (send) {
        console.log(`Delivered via -> WhatsApp: ${result.byChannel.whatsapp}, SMS: ${result.byChannel.sms}, e-mail: ${result.byChannel.email}; duplicates skipped: ${result.skippedDuplicates}`);
        (result.failures || []).forEach((f) => console.log(`  FAILED ${f.kind} ${f.who}: ${f.error}`));
    }
    process.exit(0);
})().catch((e) => {
    console.error("e-FRRO check failed:", e.message);
    process.exit(1);
});
