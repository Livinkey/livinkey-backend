const NotificationService = require("../services/notification.service");
const db = require("../config/db");
const efrroRules = require('./efrro');
const AppSettings = require("../services/app.settings.service");
const { generateNotificationMessages } = NotificationService;
const tenantNotificationService = require("../services/tenant.notification.service");
const guestNotificationService = require("../services/guest.notification.service");

/**
 * Event handlers for various actions that trigger notifications
 */
class NotificationEventManager {
    
    /**
     * Check and send e-FRRO expiry notifications
     * This should be called by a cron job
     */
    static async checkEFRROExpiry() {
        try {
            // Active international tenants that are inside the 30-day window, expire today, or ALREADY expired.
            const [tenants] = await db.execute(
                `
                SELECT 
                    t.id,
                    t.full_name,
                    t.email,
                    td.efrro_till,
                    DATEDIFF(td.efrro_till, CURDATE()) as days_until_expiry
                FROM tenants t
                JOIN tenant_details td ON t.id = td.tenant_id
                WHERE 
                    t.role = 'tenant'
                    AND t.status = 'active'
                    AND (t.is_active = 1 OR t.is_active IS NULL)
                    AND td.residency = 'international'
                    AND td.efrro_till IS NOT NULL
                    AND DATEDIFF(td.efrro_till, CURDATE()) <= 30
                `
            );

            let sent = 0;
            for (const tenant of tenants) {
                const days = Number(tenant.days_until_expiry);
                if (!efrroRules.shouldNotifyAdminInApp(days)) continue;

                try {
                    // once a day per tenant, even if the job runs twice (restart catch-up / manual run)
                    const [already] = await db.execute(
                        `SELECT id FROM admin_notifications WHERE type = 'tenant_efrro_expiry' AND entity_type = 'tenant' AND entity_id = ? AND created_at >= CURDATE() LIMIT 1`,
                        [tenant.id]
                    );
                    if (already.length) continue;

                    const messageData = generateNotificationMessages.tenantEFRROExpiry(tenant, days);
                    await NotificationService.sendNotificationToAllAdmins(
                        'TENANT_EFRRO_EXPIRY',
                        {
                            ...messageData,
                            entity_id: tenant.id,
                            entity_type: 'tenant',
                            link: `/tenants/${tenant.id}`
                        }
                    );
                    sent++;
                } catch (err) {
                    console.error(`e-FRRO admin notification failed for tenant ${tenant.id}:`, err.message);
                }
            }

            return sent;
        } catch (error) {
            console.error('Error checking e-FRRO expiry:', error);
            return 0;
        }
    }

    /**
     * Check and send overdue payment notifications
     * This should be called by a cron job
     */
    static async checkOverduePayments() {
        try {
            const connection = await db.getConnection();
            
            // Get tenants with overdue payments at 7, 14, 21 days
            const [tenants] = await connection.execute(
                `
                SELECT 
                    t.id,
                    t.full_name,
                    t.email,
                    td.paid_till,
                    DATEDIFF(CURDATE(), td.paid_till) as days_overdue
                FROM tenants t
                JOIN tenant_details td ON t.id = td.tenant_id
                WHERE 
                    t.role = 'tenant'
                    AND td.paid_till < CURDATE()
                    AND DATEDIFF(CURDATE(), td.paid_till) IN (7, 14, 21, 30)
                `
            );
            connection.release();

            for (const tenant of tenants) {
                const messageData = generateNotificationMessages.tenantPaymentDue(
                    tenant,
                    tenant.days_overdue
                );

                await NotificationService.sendNotificationToAllAdmins(
                    'TENANT_EXPIRY',
                    {
                        ...messageData,
                        entity_id: tenant.id,
                        entity_type: 'tenant',
                        link: `/tenants/${tenant.id}`
                    }
                );
            }

            return tenants.length;
        } catch (error) {
            console.error('Error checking overdue payments:', error);
            return 0;
        }
    }

    /**
     * Check tenant stay periods ending in exactly one month.
     * Runs daily and is date-exact, so each tenant is notified once for the matching end date.
     * WhatsApp is attempted first; email is used as fallback.
     */
    static async checkTenantStayExpiry() {
        const db = require('../config/db');
        const messagingService = require('../services/messaging.service');
        const { sendTenantStayExpiryEmail, sendAdminStayExpiryEmail } = require('../services/mail.service');
        try {
            const connection = await db.getConnection();
            const [tenants] = await connection.execute(`
                SELECT t.id, t.full_name, t.email, t.country_code, t.phone, t.international_phone,
                       td.period_of_stay, td.arrival_date, p.name AS pg_name,
                       DATE_ADD(td.arrival_date, INTERVAL td.period_of_stay MONTH) AS stay_end_date
                FROM tenants t
                INNER JOIN tenant_details td ON td.tenant_id = t.id
                LEFT JOIN pgs p ON p.id = td.pg_id
                WHERE t.role='tenant' AND t.is_active=1 AND td.period_of_stay BETWEEN 1 AND 12
                  AND td.arrival_date IS NOT NULL
                  AND DATE_ADD(td.arrival_date, INTERVAL td.period_of_stay MONTH) = DATE_ADD(CURDATE(), INTERVAL 1 MONTH)`);
            const [admins] = await connection.execute(`SELECT id, name, email, phone FROM admins WHERE is_active=1 AND role IN ('super_admin','developer')`);
            connection.release();

            let sent = 0;
            for (const tenant of tenants) {
                const endDate = new Date(tenant.stay_end_date).toISOString().slice(0,10);
                const dedupeConnection = await db.getConnection();
                const [dedupeResult] = await dedupeConnection.execute(
                    `INSERT IGNORE INTO tenant_stay_expiry_notifications (tenant_id, stay_end_date) VALUES (?, ?)`,
                    [tenant.id, endDate]
                );
                dedupeConnection.release();
                if (dedupeResult.affectedRows === 0) continue;
                const message = `Hello ${tenant.full_name}, your agreed stay at ${tenant.pg_name || 'Livinkey'} will end in one month (${endDate}), as per your agreement. Please contact the Super Admin if you require an extension.`;
                // WhatsApp -> SMS -> e-mail (the dedicated e-mail is used when the chain reaches e-mail right away)
                try {
                    await messagingService.sendMessage({
                        userId: tenant.id, userType: 'tenant', phone: tenant.phone, countryCode: tenant.country_code,
                        email: tenant.email, name: tenant.full_name, type: 'custom',
                        title: 'Stay period ending soon', body: message,
                        richEmail: () => sendTenantStayExpiryEmail(tenant.email, tenant.full_name, tenant.pg_name, endDate)
                    });
                } catch (e) { console.error('Tenant stay reminder failed on every channel:', tenant.id, e.message); }

                for (const admin of admins) {
                    if (!(await AppSettings.isAdminMessageEnabled(admin.id, 'tenant_stay_expiry'))) continue;
                    const adminMessage = `Tenant ${tenant.full_name}'s agreed stay at ${tenant.pg_name || 'Livinkey'} will end in one month (${endDate}). Contact the tenant regarding extension if required.`;
                    try {
                        await messagingService.sendMessage({
                            userId: admin.id, userType: 'admin', phone: admin.phone, email: admin.email, name: admin.name,
                            type: 'custom', title: 'Tenant stay ending soon', body: adminMessage,
                            richEmail: () => sendAdminStayExpiryEmail(admin.email, admin.name, tenant.full_name, tenant.pg_name, endDate)
                        });
                    } catch (e) { console.error('Admin stay reminder failed on every channel:', admin.id, e.message); }
                }

                const messageData = NotificationService.generateNotificationMessages.tenantStayExpiry(tenant, endDate);
                await NotificationService.sendNotificationToSuperAdmins('TENANT_STAY_EXPIRY', { ...messageData, entity_id: tenant.id, entity_type: 'tenant', link: `/tenants/${tenant.id}` });
                await tenantNotificationService.sendTenantNotification(tenant.id, 'STAY_EXPIRY', { title: 'Stay Period Ending Soon', message });
                sent++;
            }
            return sent;
        } catch (error) {
            console.error('Error checking tenant stay expiry:', error);
            return 0;
        }
    }

    /**
     * Handle tenant creation event
     */
    static async onTenantCreated(tenant) {
        const messageData = generateNotificationMessages.tenantRegistered(tenant);
        
        await NotificationService.sendNotificationToAllAdmins(
            'TENANT_REGISTERED',
            {
                ...messageData,
                link: `/tenants/${tenant.id}`
            }
        );
    }

    /**
     * Handle guest creation event
     */
    static async onGuestCreated(guest) {
        const messageData = generateNotificationMessages.guestRegistered(guest);
        
        await NotificationService.sendNotificationToAllAdmins(
            'GUEST_REGISTERED',
            {
                ...messageData,
                link: `/tenants/${guest.id}`
            }
        );
    }

    /**
     * Handle bill creation event
     */
    static async onBillCreated(bill, tenant) {
        const messageData = generateNotificationMessages.billCreated(bill, tenant);
        
        await NotificationService.sendNotificationToAllAdmins(
            'BILL_CREATED',
            {
                ...messageData,
                link: `/bills/${bill.id}`
            }
        );
    }

    /**
     * Handle bill payment event
     */
    static async onBillPaid(bill, tenant) {
        const messageData = generateNotificationMessages.billPaid(bill, tenant);
        
        await NotificationService.sendNotificationToAllAdmins(
            'BILL_PAID',
            {
                ...messageData,
                link: `/bills/${bill.id}`
            }
        );
    }

    /**
     * Handle partial bill payment event
     */
    static async onBillPartiallyPaid(bill, tenant) {
        const messageData = generateNotificationMessages.billPartiallyPaid(bill, tenant);
        
        await NotificationService.sendNotificationToAllAdmins(
            'BILL_PARTIALLY_PAID',
            {
                ...messageData,
                link: `/bills/${bill.id}`
            }
        );
    }

    /**
     * Handle fine applied event
     */
    static async onFineApplied(bill, tenant, fineAmount) {
        const messageData = generateNotificationMessages.fineApplied(bill, tenant, fineAmount);
        
        await NotificationService.sendNotificationToAllAdmins(
            'BILL_FINE_APPLIED',
            {
                ...messageData,
                link: `/bills/${bill.id}`
            }
        );
    }

    /**
     * Handle cash payment verification event
     */
    static async onCashPaymentVerified(bill, tenant) {
        const messageData = generateNotificationMessages.cashPaymentVerified(bill, tenant);
        
        await NotificationService.sendNotificationToAllAdmins(
            'CASH_PAYMENT_VERIFIED',
            {
                ...messageData,
                link: `/bills/${bill.id}`
            }
        );
    }

    /**
     * Handle PG creation event
     */
    static async onPGCreated(pg) {
        const messageData = generateNotificationMessages.pgCreated(pg);
        
        await NotificationService.sendNotificationToAllAdmins(
            'PG_CREATED',
            {
                ...messageData,
                link: `/pgs/${pg.id}`
            }
        );
    }

    /**
     * Handle PG update event
     */
    static async onPGUpdated(pg) {
        const messageData = generateNotificationMessages.pgUpdated(pg);
        
        await NotificationService.sendNotificationToAllAdmins(
            'PG_UPDATED',
            {
                ...messageData,
                link: `/pgs/${pg.id}`
            }
        );
    }

    /**
     * Handle PG status change event
     */
    static async onPGStatusChanged(pg, status) {
        const type = status ? 'PG_ACTIVATED' : 'PG_DEACTIVATED';
        const messageData = status 
            ? generateNotificationMessages.pgActivated(pg)
            : generateNotificationMessages.pgDeactivated(pg);
        
        await NotificationService.sendNotificationToAllAdmins(
            type,
            {
                ...messageData,
                link: `/pgs/${pg.id}`
            }
        );
    }

    /**
     * Handle admin creation event
     */
    static async onAdminCreated(admin, createdBy) {
        const messageData = generateNotificationMessages.adminCreated(admin);
        
        // Send to super admins only
        await NotificationService.sendNotificationToSuperAdmins(
            'ADMIN_CREATED',
            {
                ...messageData,
                link: `/admins/${admin.id}`
            }
        );
    }

    /**
     * Handle feedback submission event
     */
    static async onFeedbackSubmitted(feedback) {
        const messageData = generateNotificationMessages.feedbackSubmitted(feedback);
        
        await NotificationService.sendNotificationToAllAdmins(
            'FEEDBACK_SUBMITTED',
            {
                ...messageData,
                entity_id: feedback.id,
                entity_type: 'feedback',
                link: `/feedbacks/${feedback.id}`
            }
        );
    }

    /**
     * Handle maintenance request creation event (NEW)
     */
    static async onMaintenanceCreated(request) {
        const messageData = generateNotificationMessages.maintenanceCreated(request);
        
        await NotificationService.sendNotificationToAllAdmins(
            'MAINTENANCE_CREATED',
            {
                ...messageData,
                entity_id: request.id,
                entity_type: 'maintenance',
                link: `/maintenance/${request.id}`
            }
        );
    }

    /**
     * Handle maintenance status update event (NEW)
     */
    static async onMaintenanceStatusUpdated(request) {
        const messageData = generateNotificationMessages.maintenanceUpdated(request);
        
        await NotificationService.sendNotificationToAllAdmins(
            'MAINTENANCE_UPDATED',
            {
                ...messageData,
                entity_id: request.id,
                entity_type: 'maintenance',
                link: `/maintenance/${request.id}`
            }
        );
    }

    /**
     * Send notification to tenant when bill is created
     */
    static async onTenantBillCreated(bill, tenant, actorName = null) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.billCreated(bill);
        
        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'BILL_CREATED',
            {
                ...messageData,
                actor_name: actorName,
                link: `/tenant-payments/bill`
            }
        );
    }

    /**
     * Send notification to tenant when bill is paid
     */
    static async onTenantBillPaid(bill, tenant, actorName = null) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.billPaid(bill);
        
        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'BILL_PAID',
            {
                ...messageData,
                actor_name: actorName,
                link: `/tenant-payments/history`
            }
        );
    }

    /**
     * Send notification to tenant when partial payment is made
     */
    static async onTenantBillPartiallyPaid(bill, tenant, actorName = null) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.billPartiallyPaid(bill);
        
        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'BILL_PARTIALLY_PAID',
            {
                ...messageData,
                actor_name: actorName,
                link: `/tenant-payments/history`
            }
        );
    }

    /**
     * Send notification to tenant when maintenance is created
     */
    static async onTenantMaintenanceCreated(request) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.maintenanceCreated(request);
        
        await tenantNotificationService.sendTenantNotification(
            request.tenant_id,
            'MAINTENANCE_CREATED',
            {
                ...messageData,
                link: `/maintenance/my-requests`
            }
        );
    }

    /**
     * Send notification to tenant when maintenance is started
     */
    static async onTenantMaintenanceStarted(request) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.maintenanceStarted(request);
        
        await tenantNotificationService.sendTenantNotification(
            request.tenant_id,
            'MAINTENANCE_STARTED',
            {
                ...messageData,
                link: `/maintenance/my-requests`
            }
        );
    }

    /**
     * Send notification to tenant when maintenance is completed
     */
    static async onTenantMaintenanceCompleted(request) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.maintenanceCompleted(request);
        
        await tenantNotificationService.sendTenantNotification(
            request.tenant_id,
            'MAINTENANCE_COMPLETED',
            {
                ...messageData,
                link: `/maintenance/my-requests`
            }
        );
    }

    /**
     * Send notification to guests when a new PG is added
     */
    static async onGuestPGAdded(pg) {
        try {
            // Get all active guests
            const connection = await db.getConnection();
            const [guests] = await connection.execute(
                `SELECT id FROM tenants WHERE role = 'guest' AND is_active = 1`
            );
            connection.release();

            if (guests.length === 0) return;

            const guestIds = guests.map(guest => guest.id);
            const messageData = guestNotificationService.generateGuestNotificationMessages.pgAdded(pg);
            
            await guestNotificationService.sendNotificationsToGuests(
                guestIds,
                'PG_ADDED',
                {
                    ...messageData,
                    link: `/public/pgs/${pg.id}`
                }
            );
        } catch (error) {
            console.error('Error sending PG added notification to guests:', error);
        }
    }

    /**
     * Send notification to guests when a room becomes vacant
     */
    static async onGuestRoomVacant(room, pgName) {
        try {
            const connection = await db.getConnection();
            const [guests] = await connection.execute(
                `SELECT id FROM tenants WHERE role = 'guest' AND is_active = 1`
            );
            connection.release();

            if (guests.length === 0) return;

            const guestIds = guests.map(guest => guest.id);
            const roomData = { ...room, pg_name: pgName };
            const messageData = guestNotificationService.generateGuestNotificationMessages.vacantRoom(roomData);
            
            await guestNotificationService.sendNotificationsToGuests(
                guestIds,
                'VACANT_ROOM',
                {
                    ...messageData,
                    link: `/public/pgs/${room.pg_id}`
                }
            );
        } catch (error) {
            console.error('Error sending vacant room notification to guests:', error);
        }
    }


    /**
     * Send notification to tenant when bill fine is applied
     */
    static async onTenantBillFineApplied(bill, fineAmount) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.billFineApplied(bill, fineAmount);
        
        await tenantNotificationService.sendTenantNotification(
            bill.tenant_id,
            'BILL_FINE_APPLIED',
            {
                ...messageData,
                link: `/tenant-payments/bill`
            }
        );
    }

    /**
     * Send notification to guests when PG is updated
     */
    static async onGuestPGUpdated(pg) {
        try {
            const connection = await db.getConnection();
            const [guests] = await connection.execute(
                `SELECT id FROM tenants WHERE role = 'guest' AND is_active = 1`
            );
            connection.release();

            if (guests.length === 0) return;

            const guestIds = guests.map(guest => guest.id);
            const messageData = guestNotificationService.generateGuestNotificationMessages.pgUpdated(pg);
            
            await guestNotificationService.sendNotificationsToGuests(
                guestIds,
                'PG_UPDATED',
                {
                    ...messageData,
                    link: `/public/pgs/${pg.id}`
                }
            );
        } catch (error) {
            console.error('Error sending PG updated notification to guests:', error);
        }
    }

    // ============================================================
    // NEW: Document reminder notification to tenant
    // ============================================================
    static async onTenantDocumentReminder(tenant, docLabel) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.documentReminder(docLabel);

        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'DOCUMENT_REMINDER',
            {
                ...messageData,
                link: `/documents`
            }
        );
    }

    // ============================================================
    // NEW: e-FRRO expiry notification to tenant (in-app)
    // ============================================================
    static async onTenantEFRROExpiry(tenant, daysUntilExpiry) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.efrroExpiry(daysUntilExpiry);

        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'EFRRO_EXPIRY',
            {
                ...messageData,
                link: `/documents`
            }
        );
    }

    // ============================================================
    // NEW: Payment (rent due) reminder notification to tenant
    // ============================================================
    static async onTenantPaymentReminder(tenant, daysLeft) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.paymentReminder(daysLeft);

        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'PAYMENT_REMINDER',
            {
                ...messageData,
                link: `/tenant-payments/bill`
            }
        );
    }

    // ============================================================
    // NEW: Bill overdue notification to tenant
    // ============================================================
    static async onTenantBillOverdue(bill, tenant, daysOverdue) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.billOverdue(bill, daysOverdue);

        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'BILL_OVERDUE',
            {
                ...messageData,
                link: `/tenant-payments/bill`
            }
        );
    }

    // ============================================================
    // NEW: Feedback submission confirmation to tenant
    // ============================================================
    static async onTenantFeedbackSubmitted(tenantId) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.feedbackSubmitted();

        await tenantNotificationService.sendTenantNotification(
            tenantId,
            'FEEDBACK_SUBMITTED',
            {
                ...messageData,
                link: `/profile`
            }
        );
    }

    // ============================================================
    // FIXED: Notify admins when a tenant submits a payment proof
    // ============================================================
    static async onPaymentProofSubmitted(proof) {
        const messageData = generateNotificationMessages.paymentProofSubmitted(proof);

        await NotificationService.sendNotificationToAllAdmins(
            'PAYMENT_PROOF_SUBMITTED',
            {
                ...messageData,
                link: `/bills/payment-proofs/${proof.id}`
            }
        );
    }

    // ============================================================
    // FIXED: Notify tenant when their payment proof is verified
    // ============================================================
    static async onTenantPaymentProofVerified(bill, tenant, actorName = null) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.paymentProofVerified(bill);

        await tenantNotificationService.sendTenantNotification(
            tenant.id,
            'PAYMENT_PROOF_VERIFIED',
            {
                ...messageData,
                actor_name: actorName,
                link: `/tenant-payments/history`
            }
        );
    }

    // ============================================================
    // FIXED: Notify tenant when their payment proof is rejected
    // ============================================================
    static async onTenantPaymentProofRejected(tenantId, reason, actorName = null) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.paymentProofRejected(reason);

        await tenantNotificationService.sendTenantNotification(
            tenantId,
            'PAYMENT_PROOF_REJECTED',
            {
                ...messageData,
                actor_name: actorName,
                link: `/tenant-payments/history`
            }
        );
    }

    /**
     * Send notification to tenant when fine is adjusted
     */
    static async onTenantFineAdjusted(bill, oldFineAmount, newFineAmount) {
        const messageData = tenantNotificationService.generateTenantNotificationMessages.fineAdjusted(bill, oldFineAmount, newFineAmount);
        
        await tenantNotificationService.sendTenantNotification(
            bill.tenant_id,
            'BILL_FINE_ADJUSTED',
            {
                ...messageData,
                link: `/tenant-payments/bill`
            }
        );
    }

    /**
     * Send admin message notification to tenants
     */
    static async onAdminMessageSent(tenantIds, title, message) {
        const notificationData = {
            title: title,
            message: message,
            entity_type: 'admin_message',
            link: '/tenant-notifications',
            icon: '📢',
            color: '#3498db'
        };

        await tenantNotificationService.sendNotificationsToTenants(
            tenantIds,
            'ADMIN_MESSAGE',
            notificationData
        );
    }
}

module.exports = NotificationEventManager;