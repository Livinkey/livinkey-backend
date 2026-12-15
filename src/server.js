// server.js - Livinkey API bootstrap

require("dotenv").config();

// Capture log lines for the Developer console (must be first so nothing is missed).
require("./services/log.buffer").install();
const envStore = require("./services/env.store");

const PORT = process.env.PORT || 5000;

// These are loaded AFTER settings saved in the Developer console were applied to process.env
// (see the bottom of this file), so every module sees them exactly like .env values.
let app, db, cron, billService, tenantService, NotificationEventManager;
const loadModules = () => {
    app = require("./app");
    db = require("./config/db");
    cron = require("node-cron");
    require("./services/jobs.registry").instrument(cron);   // lets the Developer console show job health
    billService = require("./services/bill.service");
    tenantService = require("./services/tenant.service");
    NotificationEventManager = require("./utils/notification.events");
};

let server;

// Warn loudly about unsafe or unfinished configuration
function checkConfiguration() {
    const warn = (m) => console.warn(`⚠️  CONFIG: ${m}`);
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
        warn("JWT_SECRET should be a random string of at least 32 characters.");
    }
    if (!process.env.MERCHANT_UPI_ID || /your_|merchant@upi/i.test(process.env.MERCHANT_UPI_ID)) {
        warn("MERCHANT_UPI_ID is not set to a real UPI ID – UPI payments will not reach you.");
    }
    if (!process.env.BIGTOS_API_KEY || /^(your|paste|enter)/i.test(process.env.BIGTOS_API_KEY)) {
        warn("BIGTOS_API_KEY is not configured – WhatsApp/SMS messages cannot be sent.");
    }
    if (process.env.BIGTOS_VALIDATE_WEBHOOK !== "false" && !process.env.BIGTOS_WEBHOOK_SECRET) {
        warn("BIGTOS_WEBHOOK_SECRET is not set – incoming WhatsApp webhooks will be rejected.");
    }
    if (process.env.CASHFREE_APP_ID && !process.env.CASHFREE_SECRET_KEY) {
        warn("Cashfree is partly configured.");
    }
}

async function startServer() {
    checkConfiguration();
    try {
        // Start answering requests IMMEDIATELY (health checks / first visitors) – do not wait for the DB.
        server = app.listen(PORT, '0.0.0.0', () => {
            console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
            console.log(`🔒 CORS restricted to Livinkey origins`);
        });
        server.keepAliveTimeout = 65 * 1000;   // longer than typical proxy idle timeouts (avoids 502 on reused connections)
        server.headersTimeout = 66 * 1000;

        // Test database connection and pre-warm the pool (several connections ready before the first user)
        const connection = await db.getConnection();
        console.log("✅ MySQL Connected");
        connection.release();
        const warm = Math.min(4, parseInt(process.env.DB_POOL_LIMIT, 10) || 4);
        Promise.all(Array.from({ length: warm }, () => db.query("SELECT 1"))).catch(() => {});
        if (typeof app.runBackgroundSetup === "function") app.runBackgroundSetup();

        // Keep the database connections and (on free hosting) the server itself awake.
        // Free hosts put idle servers to sleep; the first visitor then waits 30-60s. A light ping every
        // 4 minutes prevents that. Disable with KEEP_WARM=false. For best results use an always-on plan.
        if (process.env.KEEP_WARM !== "false") {
            setInterval(() => { db.query("SELECT 1").catch(() => {}); }, 4 * 60 * 1000).unref();
            const selfUrl = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_API_URL;
            if (selfUrl && /^https?:\/\//.test(selfUrl)) {
                setInterval(() => {
                    require("axios").get(selfUrl.replace(/\/$/, "") + "/health", { timeout: 10000 }).catch(() => {});
                }, 4 * 60 * 1000).unref();
            }
        }

        // Cron job 1: Run every day at midnight to process delayed payments
        cron.schedule('0 0 * * *', async () => {
            console.log('🔄 Processing delayed payments...');
            try {
                const count = await billService.processDelayedPayments();
                console.log(`✅ Processed ${count} delayed bill(s)`);
            } catch (error) {
                console.error('❌ Error processing delayed payments:', error);
            }
        });
        console.log('📅 Delayed payment processor scheduled to run daily at midnight');

        // e-FRRO jobs run in the BUSINESS time zone (APP_TIMEZONE, default India) - not the server's (often UTC).
        const EFRRO_TZ = { timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata' };

        const runEfrroTenantJob = async (label = '') => {
            console.log(`🔄 Checking e-FRRO expiries${label}...`);
            try {
                const result = await tenantService.checkAndSendEFRROExpiryNotifications();
                console.log(`✅ e-FRRO check done: ${result.expiredCount || 0} expired, ${result.expiringCount || 0} expiring (30 days)`);
                console.log(`   👤 tenants reminded: ${result.tenantEmailsSent} (failed ${result.tenantEmailErrors}) · admins reported: ${result.adminEmailsSent} (failed ${result.adminEmailErrors})`);
                console.log(`   📨 by channel: WhatsApp ${result.byChannel?.whatsapp || 0}, SMS ${result.byChannel?.sms || 0}, e-mail ${result.byChannel?.email || 0} · duplicates skipped ${result.skippedDuplicates || 0}`);
                (result.failures || []).forEach((f) => console.error(`   ❌ ${f.kind} ${f.who}: ${f.error}`));
            } catch (error) {
                console.error('❌ Error checking e-FRRO expiries:', error);
            }
        };
        const runEfrroAdminInAppJob = async (label = '') => {
            console.log(`🔄 Checking e-FRRO expiry notifications${label}...`);
            try {
                const count = await NotificationEventManager.checkEFRROExpiry();
                console.log(`✅ Sent ${count} e-FRRO expiry notification(s) to admins`);
            } catch (error) {
                console.error('❌ Error checking e-FRRO expiry:', error);
            }
        };

        // Cron job 2: every day at 9:00 AM - reminders to tenants + summary to super admins (expiring AND expired)
        cron.schedule('0 9 * * *', () => runEfrroTenantJob(), EFRRO_TZ);
        console.log(`📅 e-FRRO expiry checker scheduled daily at 9:00 AM (${EFRRO_TZ.timezone})`);

        // Cron job 3: every day at 10:00 AM - in-app notifications for admins
        cron.schedule('0 10 * * *', () => runEfrroAdminInAppJob(), EFRRO_TZ);
        console.log(`📅 e-FRRO notification scheduler running daily at 10:00 AM (${EFRRO_TZ.timezone})`);

        // Catch-up: a restart / deploy / sleeping host can swallow the 9:00 or 10:00 run. If the server comes up later
        // in the day, run what was missed once. Both jobs are de-duplicated, so a normal day is never sent twice.
        setTimeout(async () => {
            const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: EFRRO_TZ.timezone }).format(new Date()));
            if (hour >= 9 && hour < 21) await runEfrroTenantJob(' (catch-up after start)');
            if (hour >= 10 && hour < 21) await runEfrroAdminInAppJob(' (catch-up after start)');
        }, 2 * 60 * 1000).unref();

        // Cron job 4: Check overdue payment notifications (daily at 11:00 AM)
        cron.schedule('0 11 * * *', async () => {
            console.log('🔄 Checking overdue payment notifications...');
            try {
                const count = await NotificationEventManager.checkOverduePayments();
                console.log(`✅ Sent ${count} overdue payment notification(s)`);
            } catch (error) {
                console.error('❌ Error checking overdue payments:', error);
            }
        });
        console.log('📅 Overdue payment notification scheduler running daily at 11:00 AM');

        // Cron job 5: Check tenant stay expiry (daily at 9:15 AM)
        cron.schedule('15 9 * * *', async () => {
            console.log('🔄 Checking tenant stay periods ending in one month...');
            try {
                const count = await NotificationEventManager.checkTenantStayExpiry();
                console.log(`✅ Sent ${count} tenant stay expiry reminder(s)`);
            } catch (error) {
                console.error('❌ Error checking tenant stay expiry:', error);
            }
        });
        console.log('📅 Tenant stay expiry checker scheduled daily at 9:15 AM');

        // Cron job 6a: Check document reminders (daily at 9:30 AM)
        cron.schedule('30 9 * * *', async () => {
            console.log('🔄 Checking document reminders...');
            try {
                const result = await tenantService.checkAndSendDocumentReminders();
                console.log(`✅ Document reminders sent: ${result.sent} (checked ${result.totalChecked || 0} tenants)`);
            } catch (error) {
                console.error('❌ Error checking document reminders:', error);
            }
        });
        console.log('📅 Document reminder checker scheduled to run daily at 9:30 AM');

        // Cron job 7: Check payment reminders (daily at 8:00 AM)
        cron.schedule('0 8 * * *', async () => {
            console.log('🔄 Checking payment reminders...');
            try {
                const result = await billService.checkAndSendPaymentReminders();
                console.log(`✅ Payment reminders sent: ${result.sent} (checked ${result.totalChecked || 0} tenants)`);
            } catch (error) {
                console.error('❌ Error checking payment reminders:', error);
            }
        });
        console.log('📅 Payment reminder checker scheduled to run daily at 8:00 AM');
        // ============================================================
        // NEW: Cron job for maintenance completion reminders
        // Runs every 10 minutes to check for in_progress requests
        // older than 20 minutes
        // ============================================================
        cron.schedule('*/10 * * * *', async () => {
            console.log('🔄 Checking maintenance completion reminders...');
            try {
                const maintenanceService = require("./services/maintenance.service");
                const result = await maintenanceService.checkAndSendCompletionReminders();
                if (result.sent > 0) {
                    console.log(`✅ Sent ${result.sent} maintenance completion reminder(s)`);
                }
            } catch (error) {
                console.error('❌ Error checking maintenance completion reminders:', error);
            }
        });
        console.log('📅 Maintenance completion reminder scheduler running every 10 minutes');

        // WhatsApp delivery verification (Bigtos History API): escalate to the other number / e-mail only on a confirmed failure
        require('./services/delivery.verifier').start();

        // Stories: remove media of expired stories (hourly)
        cron.schedule('20 * * * *', () => require('./controllers/story.controller').cleanupExpired());

        // Tenant notifications older than 30 days (TENANT_NOTIFICATION_RETENTION_DAYS) are deleted automatically
        const purgeNotifications = async () => {
            try {
                const n = await require('./models/tenant.notification.model').purgeOldTenantNotifications();
                if (n) console.log(`🧹 Deleted ${n} tenant notification(s) older than the retention period`);
            } catch (error) {
                console.error('❌ Notification cleanup failed:', error.message);
            }
        };
        cron.schedule('45 3 * * *', purgeNotifications);
        setTimeout(purgeNotifications, 60 * 1000);

        // Housekeeping: expired smart links and old duplicate-guard rows
        cron.schedule('30 3 * * *', () => require('./services/links.service').purgeExpired());
        // ------------------------------------------------------------
        // App install check: every 6 hours ask FCM (dry run, silent) which
        // saved devices no longer exist, and mark those as uninstalled.
        // ------------------------------------------------------------
        const runInstallProbe = async () => {
            try {
                const firebase = require("./config/firebase");
                const r = await firebase.probeInstalledDevices();
                if (r && !r.skipped) console.log(`📱 Install check: ${r.checked} device(s) checked, ${r.uninstalled} marked uninstalled`);
            } catch (error) {
                console.error('❌ Install check failed:', error.message);
            }
        };
        cron.schedule('15 */6 * * *', runInstallProbe);
        setTimeout(runInstallProbe, 2 * 60 * 1000);
        console.log('📅 App install check scheduled every 6 hours');
    } catch (error) {
        console.error("❌ Database Connection Failed");
        console.error(error.message);
        process.exit(1);
    }
}

envStore.applyAtBoot()
    .catch((e) => console.warn("Developer-console settings could not be applied:", e.message))
    .then(() => { loadModules(); return startServer(); });

// Graceful shutdown & safety nets
const shutdown = (signal) => {
    console.log(`${signal} received – shutting down gracefully`);
    if (server) server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason));
