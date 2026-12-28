const db = require("../config/db");
const crypto = require("crypto");
const adminNotificationService = require("../services/admin.notification.service");
const mailService = require("../services/mail.service");
const messagingService = require("../services/messaging.service");
const NotificationEventManager = require("../utils/notification.events");

/**
 * Content fingerprint for a broadcast campaign.
 * Same admin + content + channels + recipient set => same fingerprint.
 * force_new campaigns get a salt so intentional resends are a *new* audited campaign.
 */
function broadcastFingerprint({ adminId, title, message, recipient_type, tenantIds, send_push, send_email, forceSalt = null }) {
    const sortedIds = [...tenantIds].map(Number).filter(Number.isFinite).sort((a, b) => a - b).join(",");
    const raw = [
        String(adminId),
        String(recipient_type || ""),
        String(title || "").trim(),
        String(message || "").trim(),
        send_push ? "1" : "0",
        send_email ? "1" : "0",
        sortedIds,
        forceSalt ? `force:${forceSalt}` : "",
    ].join("|");
    return crypto.createHash("sha256").update(raw).digest("hex");
}

async function findCampaignByFingerprint(fingerprint) {
    const [rows] = await db.execute(
        `SELECT id, admin_id, title, message, status, recipient_count, created_at, completed_at, force_new
         FROM admin_notification_campaigns WHERE fingerprint = ? LIMIT 1`,
        [fingerprint]
    );
    return rows && rows[0] ? rows[0] : null;
}

async function campaignRecipientSummary(campaignId) {
    const [rows] = await db.execute(
        `SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN messaging_status IN ('accepted','sent','delivered') THEN 1 ELSE 0 END) AS messaging_ok,
            SUM(CASE WHEN messaging_status = 'failed' THEN 1 ELSE 0 END) AS messaging_failed,
            SUM(CASE WHEN messaging_status IN ('pending','unknown','queued') THEN 1 ELSE 0 END) AS messaging_unknown,
            SUM(CASE WHEN messaging_status = 'skipped' THEN 1 ELSE 0 END) AS messaging_skipped,
            SUM(CASE WHEN messaging_status = 'not_requested' THEN 1 ELSE 0 END) AS messaging_not_requested,
            SUM(CASE WHEN in_app_status IN ('sent','ok') THEN 1 ELSE 0 END) AS in_app_ok,
            SUM(CASE WHEN in_app_status = 'failed' THEN 1 ELSE 0 END) AS in_app_failed
         FROM admin_notification_campaign_recipients WHERE campaign_id = ?`,
        [campaignId]
    );
    return rows && rows[0] ? rows[0] : {};
}

/**
 * Create campaign row. UNIQUE(fingerprint) is the atomic lock — only one winner.
 * Returns { campaignId, existing } where existing is set if fingerprint already claimed.
 */
async function createCampaignRow(fields) {
    try {
        const [r] = await db.execute(
            `INSERT INTO admin_notification_campaigns (
                fingerprint, admin_id, recipient_type, title, message,
                send_push, send_email, link, recipient_count, status, force_new, parent_campaign_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
            [
                fields.fingerprint,
                fields.adminId,
                fields.recipient_type,
                fields.title,
                fields.message,
                fields.send_push ? 1 : 0,
                fields.send_email ? 1 : 0,
                fields.link || null,
                fields.recipient_count,
                fields.force_new ? 1 : 0,
                fields.parent_campaign_id || null,
            ]
        );
        return { campaignId: r.insertId, existing: null };
    } catch (e) {
        if (e && (e.code === "ER_DUP_ENTRY" || String(e.message || "").includes("Duplicate"))) {
            const existing = await findCampaignByFingerprint(fields.fingerprint);
            return { campaignId: null, existing };
        }
        throw e;
    }
}

async function upsertRecipient(campaignId, tenantId, patch) {
    const cols = Object.keys(patch);
    if (!cols.length) {
        await db.execute(
            `INSERT IGNORE INTO admin_notification_campaign_recipients (campaign_id, tenant_id) VALUES (?, ?)`,
            [campaignId, tenantId]
        );
        return;
    }
    const sets = cols.map((c) => `${c} = ?`).join(", ");
    const vals = cols.map((c) => patch[c]);
    await db.execute(
        `INSERT INTO admin_notification_campaign_recipients (campaign_id, tenant_id, ${cols.join(", ")})
         VALUES (?, ?, ${cols.map(() => "?").join(", ")})
         ON DUPLICATE KEY UPDATE ${sets}`,
        [campaignId, tenantId, ...vals, ...vals]
    );
}

/**
 * Send notification to tenants (individual, by PG, or all)
 * POST /api/admin-notifications/send
 *
 * Creates a persistent campaign with UNIQUE fingerprint. Identical content is refused
 * forever unless force_new=true (audited new campaign). Per-tenant delivery rows track
 * in-app and messaging outcomes so partial runs are not blindly repeated.
 */
exports.sendTenantNotification = async (req, res) => {
    try {
        const adminId = req.admin.id;
        const {
            recipient_type, // 'individual', 'pg', 'all'
            tenant_ids, // array of tenant IDs (for individual)
            pg_ids, // array of PG IDs (for pg)
            title,
            message,
            send_push = true,
            send_email = false,
            link = "",
            force_new = false, // explicit audited resend of same content
            parent_campaign_id = null,
        } = req.body;

        if (link && !(String(link).trim().startsWith("https://") || String(link).trim().startsWith("http://"))) {
            return res.status(400).json({
                success: false,
                message: "Link must start with http:// or https://"
            });
        }

        if (!recipient_type || !['individual', 'pg', 'all'].includes(recipient_type)) {
            return res.status(400).json({
                success: false,
                message: "Valid recipient_type is required: 'individual', 'pg', or 'all'"
            });
        }

        if (!title || !title.trim()) {
            return res.status(400).json({ success: false, message: "Title is required" });
        }

        if (!message || !message.trim()) {
            return res.status(400).json({ success: false, message: "Message is required" });
        }

        let tenantIds = [];

        if (recipient_type === 'individual') {
            if (!tenant_ids || !Array.isArray(tenant_ids) || tenant_ids.length === 0) {
                return res.status(400).json({
                    success: false,
                    message: "tenant_ids array is required for individual notifications"
                });
            }
            tenantIds = tenant_ids.map(id => parseInt(id));
        } else if (recipient_type === 'pg') {
            if (!pg_ids || !Array.isArray(pg_ids) || pg_ids.length === 0) {
                return res.status(400).json({
                    success: false,
                    message: "pg_ids array is required for PG-based notifications"
                });
            }

            const connection = await db.getConnection();
            const placeholders = pg_ids.map(() => '?').join(',');
            const [tenants] = await connection.execute(
                `SELECT DISTINCT t.id
                 FROM tenants t
                 INNER JOIN tenant_details td ON t.id = td.tenant_id
                 WHERE t.role = 'tenant'
                 AND t.is_active = 1
                 AND td.pg_id IN (${placeholders})`,
                pg_ids
            );
            connection.release();
            tenantIds = tenants.map(t => t.id);
        } else if (recipient_type === 'all') {
            const connection = await db.getConnection();
            const [tenants] = await connection.execute(
                `SELECT id FROM tenants WHERE role = 'tenant' AND is_active = 1`
            );
            connection.release();
            tenantIds = tenants.map(t => t.id);
        }

        if (tenantIds.length === 0) {
            return res.status(404).json({
                success: false,
                message: "No active tenants found for the selected recipients"
            });
        }

        const titleTrim = title.trim();
        const messageTrim = message.trim();
        const linkTrim = link && String(link).trim() ? String(link).trim() : "";
        const wantForceNew = !!force_new;

        // Content fingerprint is permanent. force_new salts it so the resend is a new campaign row.
        const forceSalt = wantForceNew ? `${Date.now()}:${adminId}` : null;
        const fingerprint = broadcastFingerprint({
            adminId,
            title: titleTrim,
            message: messageTrim,
            recipient_type,
            tenantIds,
            send_push: !!send_push,
            send_email: !!send_email,
            forceSalt,
        });

        const { campaignId, existing } = await createCampaignRow({
            fingerprint,
            adminId,
            recipient_type,
            title: titleTrim,
            message: messageTrim,
            send_push: !!send_push,
            send_email: !!send_email,
            link: linkTrim || null,
            recipient_count: tenantIds.length,
            force_new: wantForceNew,
            parent_campaign_id: parent_campaign_id || null,
        });

        if (!campaignId && existing) {
            let summary = {};
            try { summary = await campaignRecipientSummary(existing.id); } catch (_) {}
            return res.status(409).json({
                success: false,
                code: "DUPLICATE_BROADCAST",
                message:
                    "An identical notification campaign already exists. No second send was started. " +
                    "Use force_new=true only if you intentionally need a new campaign (audited). " +
                    "Prefer checking campaign status and retrying only failed recipients.",
                data: {
                    existing_campaign_id: existing.id,
                    existing_status: existing.status,
                    existing_created_at: existing.created_at,
                    existing_completed_at: existing.completed_at,
                    summary,
                },
            });
        }

        if (!campaignId) {
            return res.status(500).json({ success: false, message: "Could not create campaign lock" });
        }

        // Pre-create recipient rows so partial progress is visible even if the process dies mid-run.
        for (const tid of tenantIds) {
            await upsertRecipient(campaignId, tid, {
                in_app_status: "pending",
                messaging_status: send_email ? "pending" : "not_requested",
            });
        }

        const notificationData = {
            title: titleTrim,
            message: req.admin.name ? `${messageTrim}\n\n— ${req.admin.name}` : messageTrim,
            entity_id: campaignId,
            entity_type: "admin_message",
            link: linkTrim || "/tenant-notifications",
            icon: "📢",
            color: "#3498db",
        };

        // In-app + push (bulk). We still mark each recipient after.
        let sentCount = 0;
        try {
            sentCount = await adminNotificationService.sendNotificationsToTenants(
                tenantIds,
                "ADMIN_MESSAGE",
                notificationData,
                send_push ? { title: titleTrim, body: messageTrim } : null
            );
            for (const tid of tenantIds) {
                await upsertRecipient(campaignId, tid, { in_app_status: "sent" });
            }
        } catch (inAppErr) {
            console.error("In-app bulk send failed:", inAppErr.message);
            for (const tid of tenantIds) {
                await upsertRecipient(campaignId, tid, {
                    in_app_status: "failed",
                    error_message: String(inAppErr.message || "in-app failed").slice(0, 500),
                });
            }
        }

        let messagingOk = 0;
        let messagingFailed = 0;
        let messagingSkipped = 0;
        let messagingUnknown = 0;

        if (send_email) {
            const connection = await db.getConnection();
            const [tenants] = await connection.execute(
                `SELECT id, full_name, email, phone, country_code
                 FROM tenants
                 WHERE id IN (${tenantIds.map(() => "?").join(",")})`,
                tenantIds
            );
            connection.release();

            for (const tenant of tenants) {
                // Per-recipient key: campaign + tenant (messaging.service also appends userId).
                const perRecipientKey = `campaign:${campaignId}:tenant:${tenant.id}`;
                try {
                    const r = await messagingService.sendMessage({
                        userId: tenant.id,
                        userType: "tenant",
                        phone: tenant.phone,
                        countryCode: tenant.country_code,
                        email: tenant.email,
                        name: tenant.full_name,
                        type: "custom",
                        title: titleTrim,
                        body: messageTrim,
                        origin: "admin",
                        adminName: req.admin.name || null,
                        dedupKey: perRecipientKey,
                        // Long window: campaign row is the permanent guard; this is a safety net.
                        dedupWindowSec: 7 * 24 * 3600,
                        link: { target: "notifications", params: { title: titleTrim, campaign_id: campaignId } },
                        richEmail: () =>
                            mailService.sendCustomAdminNotificationEmail(
                                tenant.email,
                                tenant.full_name,
                                titleTrim,
                                messageTrim,
                                req.admin.name || "Livinkey Team",
                                { footerNote: "Sent from system · Livinkey admin" }
                            ),
                        metadata: { campaign_id: campaignId },
                    });

                    // sendMessage throws on hard failure; a returned object means the provider chain
                    // accepted at least one channel (or skipped as duplicate). Bigtos has no delivery
                    // receipts — status is acceptance, not handset proof.
                    if (r && r.skippedDuplicate) {
                        messagingSkipped++;
                        await upsertRecipient(campaignId, tenant.id, {
                            messaging_status: "skipped",
                            messaging_channel: r.channel || null,
                        });
                    } else if (r) {
                        const st =
                            r.status === "sent" || r.status === "delivered"
                                ? r.status
                                : "accepted";
                        messagingOk++;
                        await upsertRecipient(campaignId, tenant.id, {
                            messaging_status: st,
                            messaging_channel: r.channel || r.primaryChannel || null,
                            messaging_sid: r.sid || (r.whatsapp && r.whatsapp.sid) || null,
                        });
                    } else {
                        messagingUnknown++;
                        await upsertRecipient(campaignId, tenant.id, {
                            messaging_status: "unknown",
                        });
                    }
                } catch (sendError) {
                    messagingFailed++;
                    console.error(`Failed to deliver message to tenant ${tenant.id}:`, sendError.message);
                    await upsertRecipient(campaignId, tenant.id, {
                        messaging_status: "failed",
                        error_message: String(sendError.message || "send error").slice(0, 500),
                    });
                }
            }
        }

        // Mark campaign completed (partial outcomes live on recipient rows).
        await db.execute(
            `UPDATE admin_notification_campaigns SET status = 'completed', completed_at = NOW() WHERE id = ?`,
            [campaignId]
        );

        // Keep legacy history log for the existing UI.
        try {
            const connection = await db.getConnection();
            try {
                await connection.execute(
                    `INSERT INTO admin_notification_logs (
                        admin_id, recipient_type, recipient_count, recipient_ids,
                        title, message, send_push, send_email, sent_at
                     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
                    [
                        adminId,
                        recipient_type,
                        tenantIds.length,
                        JSON.stringify(tenantIds),
                        titleTrim,
                        messageTrim,
                        send_push ? 1 : 0,
                        send_email ? 1 : 0,
                    ]
                );
            } catch (logErr) {
                if (logErr && (logErr.code === "ER_BAD_FIELD_ERROR" || String(logErr.message || "").includes("recipient_ids"))) {
                    await connection.execute(
                        `INSERT INTO admin_notification_logs (
                            admin_id, recipient_type, recipient_count,
                            title, message, send_push, send_email, sent_at
                         ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
                        [
                            adminId,
                            recipient_type,
                            tenantIds.length,
                            titleTrim,
                            messageTrim,
                            send_push ? 1 : 0,
                            send_email ? 1 : 0,
                        ]
                    );
                } else {
                    throw logErr;
                }
            }
            connection.release();
        } catch (logOuter) {
            console.error("admin_notification_logs insert failed:", logOuter.message);
        }

        const summary = await campaignRecipientSummary(campaignId);

        return res.status(200).json({
            success: true,
            message: "Notification campaign completed",
            data: {
                campaign_id: campaignId,
                total_tenants: tenantIds.length,
                in_app_sent: sentCount,
                messaging: {
                    ok: messagingOk,
                    failed: messagingFailed,
                    skipped: messagingSkipped,
                    unknown: messagingUnknown,
                    requested: !!send_email,
                },
                summary,
                recipient_type,
                // Bigtos does not post delivery receipts: "accepted" is not handset proof.
                delivery_note:
                    "Messaging statuses reflect provider acceptance (or failure), not guaranteed WhatsApp handset delivery.",
            },
        });
    } catch (error) {
        console.error("Send Tenant Notification Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error",
        });
    }
};

/**
 * GET /api/admin-notifications/campaigns/:id
 * Campaign + per-recipient delivery breakdown (for partial-run inspection).
 */
exports.getCampaign = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!id) {
            return res.status(400).json({ success: false, message: "Invalid campaign id" });
        }
        const [camps] = await db.execute(`SELECT * FROM admin_notification_campaigns WHERE id = ? LIMIT 1`, [id]);
        if (!camps || !camps[0]) {
            return res.status(404).json({ success: false, message: "Campaign not found" });
        }
        const summary = await campaignRecipientSummary(id);
        const [recipients] = await db.execute(
            `SELECT r.*, t.full_name, t.phone, t.email
             FROM admin_notification_campaign_recipients r
             LEFT JOIN tenants t ON t.id = r.tenant_id
             WHERE r.campaign_id = ?
             ORDER BY r.tenant_id ASC
             LIMIT 5000`,
            [id]
        );
        return res.status(200).json({
            success: true,
            data: { campaign: camps[0], summary, recipients },
        });
    } catch (error) {
        console.error("Get Campaign Error:", error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
};

/**
 * POST /api/admin-notifications/campaigns/:id/retry-failed
 * Retries only recipients whose messaging_status is failed (never accepted/sent/skipped).
 * Keeps the same campaign id; does not create a duplicate broadcast of successful rows.
 */
exports.retryFailedCampaignRecipients = async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!id) {
            return res.status(400).json({ success: false, message: "Invalid campaign id" });
        }
        const [camps] = await db.execute(`SELECT * FROM admin_notification_campaigns WHERE id = ? LIMIT 1`, [id]);
        if (!camps || !camps[0]) {
            return res.status(404).json({ success: false, message: "Campaign not found" });
        }
        const campaign = camps[0];
        if (!campaign.send_email) {
            return res.status(400).json({
                success: false,
                message: "This campaign did not request messaging channels; nothing to retry.",
            });
        }

        const [failed] = await db.execute(
            `SELECT r.tenant_id, t.full_name, t.email, t.phone, t.country_code
             FROM admin_notification_campaign_recipients r
             INNER JOIN tenants t ON t.id = r.tenant_id
             WHERE r.campaign_id = ? AND r.messaging_status = 'failed'`,
            [id]
        );

        if (!failed.length) {
            return res.status(200).json({
                success: true,
                message: "No failed messaging recipients to retry",
                data: { retried: 0, campaign_id: id },
            });
        }

        let ok = 0;
        let stillFailed = 0;
        let skipped = 0;

        for (const tenant of failed) {
            const perRecipientKey = `campaign:${id}:tenant:${tenant.tenant_id}:retry`;
            try {
                const r = await messagingService.sendMessage({
                    userId: tenant.tenant_id,
                    userType: "tenant",
                    phone: tenant.phone,
                    countryCode: tenant.country_code,
                    email: tenant.email,
                    name: tenant.full_name,
                    type: "custom",
                    title: campaign.title,
                    body: campaign.message,
                    origin: "admin",
                    adminName: req.admin.name || null,
                    dedupKey: perRecipientKey,
                    dedupWindowSec: 7 * 24 * 3600,
                    link: { target: "notifications", params: { title: campaign.title, campaign_id: id } },
                    richEmail: () =>
                        mailService.sendCustomAdminNotificationEmail(
                            tenant.email,
                            tenant.full_name,
                            campaign.title,
                            campaign.message,
                            req.admin.name || "Livinkey Team",
                            { footerNote: "Sent from system · Livinkey admin" }
                        ),
                    metadata: { campaign_id: id, retry: true },
                });
                if (r && r.skippedDuplicate) {
                    skipped++;
                    await upsertRecipient(id, tenant.tenant_id, { messaging_status: "skipped" });
                } else if (r) {
                    ok++;
                    const st = r.status === "sent" || r.status === "delivered" ? r.status : "accepted";
                    await upsertRecipient(id, tenant.tenant_id, {
                        messaging_status: st,
                        messaging_channel: r.channel || r.primaryChannel || null,
                        messaging_sid: r.sid || (r.whatsapp && r.whatsapp.sid) || null,
                        error_message: null,
                    });
                } else {
                    stillFailed++;
                    await upsertRecipient(id, tenant.tenant_id, {
                        messaging_status: "failed",
                        error_message: "Retry: no channel accepted",
                    });
                }
            } catch (e) {
                stillFailed++;
                await upsertRecipient(id, tenant.tenant_id, {
                    messaging_status: "failed",
                    error_message: String(e.message || "retry error").slice(0, 500),
                });
            }
        }

        const summary = await campaignRecipientSummary(id);
        return res.status(200).json({
            success: true,
            message: `Retry finished: ${ok} accepted, ${stillFailed} still failed, ${skipped} skipped`,
            data: { campaign_id: id, retried: failed.length, ok, stillFailed, skipped, summary },
        });
    } catch (error) {
        console.error("Retry Campaign Error:", error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
};

exports.getNotificationHistory = async (req, res) => {
    try {
        // Parse and validate limit and offset as integers
        let limit = parseInt(req.query.limit) || 50;
        let offset = parseInt(req.query.offset) || 0;
        
        // Ensure valid ranges
        if (limit < 1) limit = 1;
        if (limit > 500) limit = 500; // Max 500 records per request
        if (offset < 0) offset = 0;
        
        const adminId = req.admin.id;

        const connection = await db.getConnection();
        
        // NOTE: LIMIT and OFFSET are inlined (not bound as ?) because mysql2's
        // prepared-statement protocol (execute) can throw ER_WRONG_ARGUMENTS
        // when binding LIMIT/OFFSET. Safe here since both values are validated
        // integers above and never derived from raw user input.
        const [logs] = await connection.execute(
            `
            SELECT 
                nl.*,
                a.name as admin_name
            FROM admin_notification_logs nl
            LEFT JOIN admins a ON nl.admin_id = a.id
            ORDER BY nl.sent_at DESC
            LIMIT ${limit} OFFSET ${offset}
            `
        );
        connection.release();

        return res.status(200).json({
            success: true,
            count: logs.length,
            data: logs
        });

    } catch (error) {
        console.error("Get Notification History Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Get recipients for a notification history entry
 * GET /api/admin-notifications/history/:id/recipients
 */
exports.getNotificationRecipients = async (req, res) => {
    try {
        const logId = parseInt(req.params.id);
        if (isNaN(logId) || logId < 1) {
            return res.status(400).json({ success: false, message: "Invalid notification ID" });
        }

        const connection = await db.getConnection();
        const [logs] = await connection.execute(
            `SELECT nl.*, a.name as admin_name
             FROM admin_notification_logs nl
             LEFT JOIN admins a ON nl.admin_id = a.id
             WHERE nl.id = ?`,
            [logId]
        );
        if (!logs.length) {
            connection.release();
            return res.status(404).json({ success: false, message: "Notification log not found" });
        }
        const log = logs[0];

        let recipientIds = [];
        if (log.recipient_ids) {
            try {
                recipientIds = typeof log.recipient_ids === 'string'
                    ? JSON.parse(log.recipient_ids)
                    : log.recipient_ids;
            } catch (_) {
                recipientIds = [];
            }
        }
        if (!Array.isArray(recipientIds)) recipientIds = [];
        recipientIds = recipientIds.map(id => parseInt(id)).filter(id => Number.isFinite(id) && id > 0);

        // Older logs had no recipient_ids column. Reconstruct from in-app
        // notification rows matched by title + message (near sent_at).
        if (recipientIds.length === 0 && log.title && log.message) {
            const isGuest = String(log.recipient_type || '').toLowerCase() === 'guest';
            try {
                if (isGuest) {
                    const [rows] = await connection.execute(
                        `SELECT DISTINCT gn.guest_id AS id
                         FROM guest_notifications gn
                         WHERE gn.title = ? AND gn.message = ?
                           AND gn.created_at BETWEEN DATE_SUB(?, INTERVAL 2 HOUR)
                                                AND DATE_ADD(?, INTERVAL 2 HOUR)`,
                        [log.title, log.message, log.sent_at, log.sent_at]
                    );
                    recipientIds = rows.map(r => r.id);
                    if (recipientIds.length === 0) {
                        const [rows2] = await connection.execute(
                            `SELECT DISTINCT gn.guest_id AS id
                             FROM guest_notifications gn
                             WHERE gn.title = ? AND gn.message = ?
                             ORDER BY gn.created_at DESC LIMIT 500`,
                            [log.title, log.message]
                        );
                        recipientIds = rows2.map(r => r.id);
                    }
                } else {
                    const [rows] = await connection.execute(
                        `SELECT DISTINCT tn.tenant_id AS id
                         FROM tenant_notifications tn
                         WHERE tn.title = ? AND tn.message = ?
                           AND tn.created_at BETWEEN DATE_SUB(?, INTERVAL 2 HOUR)
                                                AND DATE_ADD(?, INTERVAL 2 HOUR)`,
                        [log.title, log.message, log.sent_at, log.sent_at]
                    );
                    recipientIds = rows.map(r => r.id);
                    if (recipientIds.length === 0) {
                        const [rows2] = await connection.execute(
                            `SELECT DISTINCT tn.tenant_id AS id
                             FROM tenant_notifications tn
                             WHERE tn.title = ? AND tn.message = ?
                             ORDER BY tn.created_at DESC LIMIT 500`,
                            [log.title, log.message]
                        );
                        recipientIds = rows2.map(r => r.id);
                    }
                }
            } catch (fallbackErr) {
                console.error("Recipient fallback lookup failed:", fallbackErr.message);
            }
        }

        let recipients = [];
        if (recipientIds.length > 0) {
            const placeholders = recipientIds.map(() => '?').join(',');
            const [rows] = await connection.execute(
                `
                SELECT t.id, t.full_name, t.email, t.phone, t.country_code, t.role,
                       COALESCE(t.status, 'active') AS status, t.is_active,
                       p.name AS pg_name, r.room_number
                FROM tenants t
                LEFT JOIN tenant_details td ON t.id = td.tenant_id
                LEFT JOIN pgs p ON td.pg_id = p.id
                LEFT JOIN rooms r ON td.room_id = r.id
                WHERE t.id IN (${placeholders})
                ORDER BY t.full_name ASC
                `,
                recipientIds
            );
            recipients = rows;
        }

        // Resolve linked campaign (direct id or best match by content + time window).
        let campaign = null;
        let campaignSummary = null;
        let campaignRecipients = null;
        try {
            let campaignId = log.campaign_id ? parseInt(log.campaign_id, 10) : null;
            if (!campaignId && log.title && log.message) {
                const [cands] = await connection.execute(
                    `SELECT id FROM admin_notification_campaigns
                     WHERE admin_id = ? AND title = ? AND message = ?
                       AND created_at BETWEEN DATE_SUB(?, INTERVAL 2 HOUR) AND DATE_ADD(?, INTERVAL 2 HOUR)
                     ORDER BY created_at DESC LIMIT 1`,
                    [log.admin_id, log.title, log.message, log.sent_at, log.sent_at]
                );
                if (cands && cands[0]) campaignId = cands[0].id;
            }
            if (campaignId) {
                const [camps] = await connection.execute(
                    `SELECT * FROM admin_notification_campaigns WHERE id = ? LIMIT 1`,
                    [campaignId]
                );
                if (camps && camps[0]) {
                    campaign = camps[0];
                    const [sumRows] = await connection.execute(
                        `SELECT
                            COUNT(*) AS total,
                            SUM(CASE WHEN messaging_status IN ('accepted','sent','delivered') THEN 1 ELSE 0 END) AS messaging_ok,
                            SUM(CASE WHEN messaging_status = 'failed' THEN 1 ELSE 0 END) AS messaging_failed,
                            SUM(CASE WHEN messaging_status IN ('pending','unknown','queued') THEN 1 ELSE 0 END) AS messaging_unknown,
                            SUM(CASE WHEN messaging_status = 'skipped' THEN 1 ELSE 0 END) AS messaging_skipped,
                            SUM(CASE WHEN messaging_status = 'not_requested' THEN 1 ELSE 0 END) AS messaging_not_requested,
                            SUM(CASE WHEN in_app_status IN ('sent','ok') THEN 1 ELSE 0 END) AS in_app_ok,
                            SUM(CASE WHEN in_app_status = 'failed' THEN 1 ELSE 0 END) AS in_app_failed
                         FROM admin_notification_campaign_recipients WHERE campaign_id = ?`,
                        [campaignId]
                    );
                    campaignSummary = sumRows && sumRows[0] ? sumRows[0] : null;
                    const [cRec] = await connection.execute(
                        `SELECT r.*, t.full_name, t.phone, t.email
                         FROM admin_notification_campaign_recipients r
                         LEFT JOIN tenants t ON t.id = r.tenant_id
                         WHERE r.campaign_id = ?
                         ORDER BY
                           CASE r.messaging_status
                             WHEN 'failed' THEN 0
                             WHEN 'unknown' THEN 1
                             WHEN 'pending' THEN 2
                             ELSE 3
                           END,
                           r.tenant_id ASC
                         LIMIT 5000`,
                        [campaignId]
                    );
                    campaignRecipients = cRec;
                }
            }
        } catch (campErr) {
            console.error("Campaign resolve for history detail:", campErr.message);
        }

        connection.release();
        return res.status(200).json({
            success: true,
            data: {
                log: {
                    id: log.id,
                    title: log.title,
                    message: log.message,
                    recipient_type: log.recipient_type,
                    recipient_count: log.recipient_count,
                    send_push: log.send_push,
                    send_email: log.send_email,
                    sent_at: log.sent_at,
                    admin_name: log.admin_name,
                    campaign_id: campaign ? campaign.id : (log.campaign_id || null),
                },
                recipients,
                campaign,
                campaign_summary: campaignSummary,
                campaign_recipients: campaignRecipients,
                note: recipients.length === 0 && log.recipient_count > 0
                    ? 'Could not reconstruct recipients for this older notification (no matching in-app records found).'
                    : null
            }
        });
    } catch (error) {
        console.error("Get Notification Recipients Error:", error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
};

/**
 * ============================================================
 * NEW: Delete a notification log by ID
 * DELETE /api/admin-notifications/:id
 * ============================================================
 */
exports.deleteNotificationLog = async (req, res) => {
    try {
        const { id } = req.params;
        const adminId = req.admin.id;
        
        // Validate ID
        const logId = parseInt(id);
        if (isNaN(logId) || logId < 1) {
            return res.status(400).json({
                success: false,
                message: "Invalid notification ID"
            });
        }

        const connection = await db.getConnection();
        
        // Check if the log exists and get its admin_id for permission check
        const [existing] = await connection.execute(
            `SELECT id, admin_id FROM admin_notification_logs WHERE id = ?`,
            [logId]
        );
        
        if (existing.length === 0) {
            connection.release();
            return res.status(404).json({
                success: false,
                message: "Notification log not found"
            });
        }
        
        // Super admins can delete any log, regular admins can only delete their own
        const isSuperAdmin = req.admin.role === 'super_admin';
        if (!isSuperAdmin && existing[0].admin_id !== adminId) {
            connection.release();
            return res.status(403).json({
                success: false,
                message: "You can only delete notifications that you sent"
            });
        }
        
        // Delete the log
        await connection.execute(
            `DELETE FROM admin_notification_logs WHERE id = ?`,
            [logId]
        );
        connection.release();

        return res.status(200).json({
            success: true,
            message: "Notification log deleted successfully"
        });

    } catch (error) {
        console.error("Delete Notification Log Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * ============================================================
 * NEW: Delete multiple notification logs
 * DELETE /api/admin-notifications
 * Body: { ids: [1, 2, 3] }
 * ============================================================
 */
exports.deleteMultipleNotificationLogs = async (req, res) => {
    try {
        const { ids } = req.body;
        const adminId = req.admin.id;
        const isSuperAdmin = req.admin.role === 'super_admin';

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Please provide an array of notification IDs to delete"
            });
        }

        // Validate all IDs are numbers
        const logIds = ids.map(id => parseInt(id)).filter(id => !isNaN(id) && id > 0);
        if (logIds.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid notification IDs provided"
            });
        }

        const connection = await db.getConnection();
        
        // For regular admins, check ownership
        if (!isSuperAdmin) {
            const placeholders = logIds.map(() => '?').join(',');
            const [logs] = await connection.execute(
                `
                SELECT id FROM admin_notification_logs 
                WHERE id IN (${placeholders}) AND admin_id = ?
                `,
                [...logIds, adminId]
            );
            
            if (logs.length !== logIds.length) {
                connection.release();
                return res.status(403).json({
                    success: false,
                    message: "You can only delete notifications that you sent"
                });
            }
        }

        // Delete the logs
        const placeholders = logIds.map(() => '?').join(',');
        const [result] = await connection.execute(
            `DELETE FROM admin_notification_logs WHERE id IN (${placeholders})`,
            logIds
        );
        connection.release();

        return res.status(200).json({
            success: true,
            message: `${result.affectedRows} notification log(s) deleted successfully`,
            deleted_count: result.affectedRows
        });

    } catch (error) {
        console.error("Delete Multiple Notification Logs Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Get PGs with tenant counts (for filter dropdown)
 * GET /api/admin-notifications/pg-list
 */
exports.getPGList = async (req, res) => {
    try {
        const connection = await db.getConnection();
        const [pgs] = await connection.execute(
            `
            SELECT 
                p.id,
                p.name,
                COUNT(DISTINCT t.id) as tenant_count
            FROM pgs p
            LEFT JOIN tenant_details td ON p.id = td.pg_id
            LEFT JOIN tenants t ON td.tenant_id = t.id AND t.role = 'tenant' AND t.is_active = 1
            WHERE p.is_active = 1
            GROUP BY p.id, p.name
            ORDER BY p.name ASC
            `
        );
        connection.release();

        return res.status(200).json({
            success: true,
            data: pgs.map(pg => ({
                ...pg,
                tenant_count: parseInt(pg.tenant_count) || 0
            }))
        });

    } catch (error) {
        console.error("Get PG List Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Get tenants by PG (for individual selection)
 * GET /api/admin-notifications/tenants-by-pg/:pgId
 */
exports.getTenantsByPG = async (req, res) => {
    try {
        const { pgId } = req.params;
        const { search } = req.query;

        let query = `
            SELECT 
                t.id,
                t.full_name,
                t.email,
                t.phone,
                r.room_number
            FROM tenants t
            INNER JOIN tenant_details td ON t.id = td.tenant_id
            INNER JOIN rooms r ON td.room_id = r.id
            WHERE t.role = 'tenant' 
            AND t.is_active = 1
            AND td.pg_id = ?
        `;
        const params = [pgId];

        if (search) {
            query += ` AND (t.full_name LIKE ? OR t.email LIKE ?)`;
            const searchPattern = `%${search}%`;
            params.push(searchPattern, searchPattern);
        }

        query += ` ORDER BY t.full_name ASC`;

        const connection = await db.getConnection();
        const [tenants] = await connection.execute(query, params);
        connection.release();

        return res.status(200).json({
            success: true,
            data: tenants
        });

    } catch (error) {
        console.error("Get Tenants By PG Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

/**
 * Get all active tenants (for individual selection)
 * GET /api/admin-notifications/all-tenants
 */
exports.getAllTenants = async (req, res) => {
    try {
        const { search } = req.query;

        let query = `
            SELECT 
                t.id,
                t.full_name,
                t.email,
                t.phone,
                p.name as pg_name,
                r.room_number
            FROM tenants t
            LEFT JOIN tenant_details td ON t.id = td.tenant_id
            LEFT JOIN pgs p ON td.pg_id = p.id
            LEFT JOIN rooms r ON td.room_id = r.id
            WHERE t.role = 'tenant' 
            AND t.is_active = 1
        `;
        const params = [];

        if (search) {
            query += ` AND (t.full_name LIKE ? OR t.email LIKE ? OR p.name LIKE ?)`;
            const searchPattern = `%${search}%`;
            params.push(searchPattern, searchPattern, searchPattern);
        }

        query += ` ORDER BY t.full_name ASC`;

        const connection = await db.getConnection();
        const [tenants] = await connection.execute(query, params);
        connection.release();

        return res.status(200).json({
            success: true,
            data: tenants
        });

    } catch (error) {
        console.error("Get All Tenants Error:", error);
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
