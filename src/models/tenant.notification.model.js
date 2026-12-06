const db = require("../config/db");

// Notifications older than this many days are deleted automatically (and hidden meanwhile).
const RETENTION_DAYS = Math.max(parseInt(process.env.TENANT_NOTIFICATION_RETENTION_DAYS, 10) || 30, 1);

/**
 * Permanently delete tenant notifications older than the retention period (default 30 days).
 * Deletes in batches so a large backlog never locks the table. Returns the number deleted.
 */
const purgeOldTenantNotifications = async () => {
    let total = 0;
    for (let i = 0; i < 200; i++) {
        const [r] = await db.query(
            `DELETE FROM tenant_notifications WHERE created_at < DATE_SUB(NOW(), INTERVAL ${RETENTION_DAYS} DAY) LIMIT 5000`
        );
        total += r.affectedRows;
        if (r.affectedRows < 5000) break;
    }
    return total;
};

/**
 * Create a notification for a tenant
 */
const createTenantNotification = async (tenantId, notificationData) => {
    const [result] = await db.execute(
        `
        INSERT INTO tenant_notifications (
            tenant_id,
            type,
            title,
            message,
            entity_id,
            entity_type,
            link,
            icon,
            color,
            is_read
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
            tenantId,
            notificationData.type,
            notificationData.title,
            notificationData.message,
            notificationData.entity_id || null,
            notificationData.entity_type || null,
            notificationData.link || null,
            notificationData.icon || null,
            notificationData.color || null,
            0
        ]
    );
    return result.insertId;
};

/**
 * Create notifications for multiple tenants
 */
const createNotificationsForTenants = async (tenantIds, notificationData) => {
    if (!tenantIds || tenantIds.length === 0) return [];
    
    const values = tenantIds.map(tenantId => [
        tenantId,
        notificationData.type,
        notificationData.title,
        notificationData.message,
        notificationData.entity_id || null,
        notificationData.entity_type || null,
        notificationData.link || null,
        notificationData.icon || null,
        notificationData.color || null,
        0
    ]);

    const [result] = await db.query(
        `
        INSERT INTO tenant_notifications (
            tenant_id,
            type,
            title,
            message,
            entity_id,
            entity_type,
            link,
            icon,
            color,
            is_read
        ) VALUES ?
        `,
        [values]
    );
    
    return result;
};

/**
 * Get notifications for a tenant
 */
const getTenantNotifications = async (tenantId, limit = 50, offset = 0) => {
    // Ensure limit and offset are valid integers
    const parsedLimit = parseInt(limit, 10);
    const parsedOffset = parseInt(offset, 10);
    
    if (isNaN(parsedLimit) || parsedLimit < 1) {
        throw new Error('Invalid limit parameter');
    }
    if (isNaN(parsedOffset) || parsedOffset < 0) {
        throw new Error('Invalid offset parameter');
    }
    
    // NOTE: LIMIT/OFFSET are inlined (not bound as ?) because mysql2's
    // prepared-statement protocol (execute) can throw ER_WRONG_ARGUMENTS
    // when binding LIMIT/OFFSET. Safe here since both values are validated
    // integers above and never derived from raw user input.
    const [rows] = await db.execute(
        `
        SELECT 
            id,
            type,
            title,
            message,
            entity_id,
            entity_type,
            link,
            icon,
            color,
            is_read,
            read_at,
            created_at
        FROM tenant_notifications
        WHERE tenant_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL ${RETENTION_DAYS} DAY)
        ORDER BY created_at DESC
        LIMIT ${parsedLimit} OFFSET ${parsedOffset}
        `,
        [tenantId]
    );
    return rows;
};

/**
 * Get unread notifications for a tenant
 */
const getUnreadTenantNotifications = async (tenantId, limit = 20) => {
    // Ensure limit is a valid integer
    const parsedLimit = parseInt(limit, 10);
    if (isNaN(parsedLimit) || parsedLimit < 1) {
        throw new Error('Invalid limit parameter');
    }
    
    // NOTE: LIMIT is inlined (not bound as ?) - see comment in getTenantNotifications above.
    const [rows] = await db.execute(
        `
        SELECT 
            id,
            type,
            title,
            message,
            entity_id,
            entity_type,
            link,
            icon,
            color,
            created_at
        FROM tenant_notifications
        WHERE tenant_id = ? AND is_read = 0 AND created_at >= DATE_SUB(NOW(), INTERVAL ${RETENTION_DAYS} DAY)
        ORDER BY created_at DESC
        LIMIT ${parsedLimit}
        `,
        [tenantId]
    );
    return rows;
};

/**
 * Get unread count for a tenant
 */
const getUnreadTenantCount = async (tenantId) => {
    const [rows] = await db.execute(
        `
        SELECT COUNT(*) as count
        FROM tenant_notifications
        WHERE tenant_id = ? AND is_read = 0 AND created_at >= DATE_SUB(NOW(), INTERVAL ${RETENTION_DAYS} DAY)
        `,
        [tenantId]
    );
    return rows[0].count;
};

/**
 * Mark a notification as read for tenant
 */
const markTenantNotificationAsRead = async (notificationId, tenantId) => {
    const [result] = await db.execute(
        `
        UPDATE tenant_notifications
        SET is_read = 1, read_at = NOW()
        WHERE id = ? AND tenant_id = ?
        `,
        [notificationId, tenantId]
    );
    return result.affectedRows > 0;
};

/**
 * Mark all notifications as read for a tenant
 */
const markAllTenantNotificationsAsRead = async (tenantId) => {
    const [result] = await db.execute(
        `
        UPDATE tenant_notifications
        SET is_read = 1, read_at = NOW()
        WHERE tenant_id = ? AND is_read = 0 AND created_at >= DATE_SUB(NOW(), INTERVAL ${RETENTION_DAYS} DAY)
        `,
        [tenantId]
    );
    return result.affectedRows;
};

/**
 * Delete a notification for tenant
 */
const deleteTenantNotification = async (notificationId, tenantId) => {
    const [result] = await db.execute(
        `
        DELETE FROM tenant_notifications
        WHERE id = ? AND tenant_id = ?
        `,
        [notificationId, tenantId]
    );
    return result.affectedRows > 0;
};

/**
 * Get notification by ID for tenant
 */
const getTenantNotificationById = async (notificationId, tenantId) => {
    const [rows] = await db.execute(
        `
        SELECT 
            id,
            type,
            title,
            message,
            entity_id,
            entity_type,
            link,
            icon,
            color,
            is_read,
            read_at,
            created_at
        FROM tenant_notifications
        WHERE id = ? AND tenant_id = ?
        `,
        [notificationId, tenantId]
    );
    return rows[0] || null;
};

module.exports = {
    createTenantNotification,
    createNotificationsForTenants,
    getTenantNotifications,
    getUnreadTenantNotifications,
    getUnreadTenantCount,
    markTenantNotificationAsRead,
    markAllTenantNotificationsAsRead,
    deleteTenantNotification,
    getTenantNotificationById,
    purgeOldTenantNotifications,
    RETENTION_DAYS
};