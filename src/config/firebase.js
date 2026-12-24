const admin = require('firebase-admin');
const path = require('path');
const fs = require('fs');

// Initialize Firebase Admin SDK
let firebaseApp;
let messaging;
let isFirebaseEnabled = false;

try {
  let serviceAccount = null;
  
  // Option 1: Try environment variable (Production - Render)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      console.log('✅ Firebase service account loaded from environment variable');
    } catch (parseError) {
      console.error('❌ Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', parseError.message);
    }
  }
  
  // Option 2: Try local file (Development - only if env var not found)
  if (!serviceAccount) {
    const serviceAccountPath = path.join(__dirname, '../firebase-service-account.json');
    
    if (fs.existsSync(serviceAccountPath)) {
      try {
        serviceAccount = require(serviceAccountPath);
        console.log('✅ Firebase service account loaded from local file');
      } catch (fileError) {
        console.warn('⚠️ Failed to load local service account file:', fileError.message);
      }
    } else {
      console.log('ℹ️ Local Firebase service account file not found at:', serviceAccountPath);
    }
  }
  
  // Initialize Firebase if we have service account
  if (serviceAccount) {
    firebaseApp = admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      projectId: serviceAccount.project_id,
    });
    isFirebaseEnabled = true;
    console.log('✅ Firebase initialized successfully');
  } else {
    console.log('ℹ️ Firebase push notifications disabled - no service account found');
  }
} catch (error) {
  console.warn('⚠️ Firebase initialization failed:', error.message);
  console.log('ℹ️ Firebase push notifications will be disabled');
}

// Only create messaging if Firebase is enabled
if (isFirebaseEnabled && admin.messaging) {
  try {
    messaging = admin.messaging();
  } catch (e) {
    console.warn('⚠️ Failed to initialize Firebase messaging:', e.message);
    messaging = null;
  }
} else {
  messaging = null;
}

/**
 * Get FCM tokens for a tenant
 */
const getTenantFCMTokens = async (tenantId) => {
  try {
    const db = require('./db');
    const connection = await db.getConnection();
    
    try {
      const [rows] = await connection.execute(
        `SELECT fcm_token FROM tenant_devices 
         WHERE tenant_id = ? AND is_active = 1`,
        [tenantId]
      );
      return rows.map(row => row.fcm_token);
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error('Error getting FCM tokens:', error);
    return [];
  }
};

/**
 * Register / refresh a device for a person. Called on every app launch, so it
 * also doubles as the "last opened" heartbeat.
 *
 * opts: { appVersion, opened (bool) }
 * A token that is (re)registered is, by definition, installed: any earlier
 * "uninstalled" / "logged out" markers are cleared. If the same physical phone
 * was used by someone else before, that other person's row is switched to
 * logged-out so they stop receiving this person's pushes (they stay "installed").
 */
const saveFCMToken = async (tenantId, fcmToken, deviceType = 'android', opts = {}) => {
  const db = require('./db');
  const connection = await db.getConnection();
  const appVersion = opts.appVersion ? String(opts.appVersion).slice(0, 40) : null;
  // tenant_devices.device_type is an ENUM('android','ios','web'): whatever the app sends, store a valid value
  // (an invalid one would make the whole registration - and so the "installed" tracking - fail for that phone).
  const dt = String(deviceType || '').trim().toLowerCase();
  deviceType = /^(ios|iphone|ipad|ipados|apple)$/.test(dt) ? 'ios' : (dt === 'web' ? 'web' : 'android');
  const installId = opts.installId || null;
  const opened = opts.opened !== false; // default: registration happens on app open

  try {
    const [existing] = await connection.execute(
      `SELECT id FROM tenant_devices WHERE tenant_id = ? AND fcm_token = ?`,
      [tenantId, fcmToken]
    );

    if (existing.length > 0) {
      await connection.execute(
        `UPDATE tenant_devices
            SET is_active = 1, device_type = ?, last_seen_at = NOW(),
                last_opened_at = CASE WHEN ? = 1 THEN NOW() ELSE last_opened_at END,
                app_version = COALESCE(?, app_version),
                install_id = COALESCE(?, install_id),
                logged_out_at = NULL, uninstalled_at = NULL, updated_at = NOW()
          WHERE id = ?`,
        [deviceType, opened ? 1 : 0, appVersion, installId, existing[0].id]
      );
    } else {
      await connection.execute(
        `INSERT INTO tenant_devices
           (tenant_id, fcm_token, device_type, is_active, created_at, last_seen_at, last_opened_at, app_version, install_id)
         VALUES (?, ?, ?, 1, NOW(), NOW(), NOW(), ?, ?)`,
        [tenantId, fcmToken, deviceType, appVersion, installId]
      );
    }

    // The push token changed on the same installed app: the old one is finished.
    if (installId) {
      await connection.execute(
        `DELETE FROM tenant_devices WHERE tenant_id = ? AND install_id = ? AND fcm_token <> ?`,
        [tenantId, installId, fcmToken]
      );
    }

    // Same phone, different account: the previous account is logged out on it.
    await connection.execute(
      `UPDATE tenant_devices SET is_active = 0, logged_out_at = COALESCE(logged_out_at, NOW())
        WHERE fcm_token = ? AND tenant_id <> ? AND is_active = 1`,
      [fcmToken, tenantId]
    );
  } finally {
    connection.release();
  }
};

/**
 * Send push notification to a single device
 */
const sendPushNotification = async (fcmToken, notification, data = {}) => {
  if (!fcmToken) {
    console.warn('No FCM token provided');
    return null;
  }

  // Skip if Firebase is not enabled
  if (!isFirebaseEnabled || !messaging) {
    console.log('ℹ️ Push notification skipped - Firebase not configured');
    return null;
  }

  try {
    const message = {
      token: fcmToken,
      notification: {
        title: notification.title || 'Livinkey',
        body: notification.body || 'You have a new notification',
      },
      data: {
        type: data.type || 'general',
        entity_id: String(data.entity_id || ''),
        action: data.action || 'open',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
        title: String(notification.title || 'Livinkey'),
        body: String(notification.body || 'You have a new notification'),
      },
      android: {
        priority: 'high',
        notification: {
          sound: 'default',
          channelId: 'livinkey_channel',
          priority: 'high',
          visibility: 'public',
          icon: 'ic_stat_notification',
          color: '#92C24A',
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            badge: 1,
          },
        },
        headers: {
          'apns-priority': '10',
        },
      },
    };

    const response = await messaging.send(message);
    return response;
  } catch (error) {
    console.error('❌ Failed to send push notification:', error);
    return null;
  }
};

/**
 * Send push notification to multiple devices
 */
const sendPushNotificationToMultiple = async (fcmTokens, notification, data = {}) => {
  if (!fcmTokens || fcmTokens.length === 0) {
    console.warn('No FCM tokens provided');
    return null;
  }

  // Skip if Firebase is not enabled
  if (!isFirebaseEnabled || !messaging) {
    console.log('ℹ️ Push notifications skipped - Firebase not configured');
    return null;
  }

  // FCM limit is 500 tokens per multicast
  const chunks = [];
  for (let i = 0; i < fcmTokens.length; i += 500) {
    chunks.push(fcmTokens.slice(i, i + 500));
  }

  const results = [];
  for (const chunk of chunks) {
    try {
      const message = {
        tokens: chunk,
        notification: {
          title: notification.title || 'Livinkey',
          body: notification.body || 'You have a new notification',
        },
        data: {
          type: String(data.type || 'general'),
          entity_id: String(data.entity_id || ''),
          action: String(data.action || 'open'),
          link: String(data.link || ''),
          click_action: 'FLUTTER_NOTIFICATION_CLICK',
          title: String(notification.title || 'Livinkey'),
          body: String(notification.body || 'You have a new notification'),
        },
        android: {
          priority: 'high',
          ttl: 24 * 60 * 60 * 1000,
          notification: {
            sound: 'default',
            channelId: 'livinkey_channel',
            priority: 'high',
            visibility: 'public',
            icon: 'ic_stat_notification',
            color: '#92C24A',
          },
        },
        apns: {
          payload: {
            aps: {
              sound: 'default',
              badge: 1,
            },
          },
          headers: {
            'apns-priority': '10',
          },
        },
      };

      const response = await messaging.sendEachForMulticast(message);
      await deactivateDeadTokens(chunk, response.responses);
      results.push({
        successCount: response.successCount,
        failureCount: response.failureCount,
        responses: response.responses,
      });
      
    } catch (error) {
      console.error('❌ Multicast failed:', error);
      results.push({ error: error.message });
    }
  }

  return results;
};

/**
 * Remove invalid FCM token
 */
const removeFCMToken = async (tenantId, fcmToken) => {
  const db = require('./db');
  const connection = await db.getConnection();
  
  try {
    await connection.execute(
      `UPDATE tenant_devices SET is_active = 0, logged_out_at = NOW(), updated_at = NOW()
       WHERE tenant_id = ? AND fcm_token = ?`,
      [tenantId, fcmToken]
    );
  } finally {
    connection.release();
  }
};

/**
 * Remove all FCM tokens for a tenant
 */
const removeAllFCMTokens = async (tenantId) => {
  const db = require('./db');
  const connection = await db.getConnection();
  
  try {
    await connection.execute(
      `UPDATE tenant_devices SET is_active = 0, logged_out_at = NOW(), updated_at = NOW()
       WHERE tenant_id = ?`,
      [tenantId]
    );
  } finally {
    connection.release();
  }
};

/**
 * Deactivate tokens FCM reports as dead (uninstalled app / rotated token) so
 * we stop sending to them and the "push sent" numbers stay honest.
 */
const deactivateDeadTokens = async (tokens, responses) => {
  try {
    const dead = [];
    (responses || []).forEach((r, i) => {
      const code = r && r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token') {
        dead.push(tokens[i]);
      }
    });
    if (!dead.length) return;
    const db = require('./db');
    await db.query(
      `UPDATE tenant_devices SET is_active = 0, uninstalled_at = COALESCE(uninstalled_at, NOW()), updated_at = NOW() WHERE fcm_token IN (?)`,
      [dead]
    );
  } catch (e) {
    console.error('Failed to deactivate dead FCM tokens:', e.message);
  }
};


/**
 * Ask FCM (dry run - nothing is delivered, nobody is notified) whether each
 * known token is still valid. Tokens FCM reports as not registered belong to
 * apps that were uninstalled (or whose data was cleared) and are marked
 * "uninstalled". Logged-out-but-installed devices are checked too, so a person
 * who simply logged out is never mistaken for an uninstall.
 * Returns { checked, uninstalled }.
 */
const probeInstalledDevices = async (opts = {}) => {
  if (!isFirebaseEnabled || !messaging) return { checked: 0, uninstalled: 0, skipped: true };
  const db = require('./db');
  const where = opts.tenantId ? 'AND tenant_id = ?' : '';
  const [rows] = await db.query(
    `SELECT DISTINCT fcm_token FROM tenant_devices WHERE uninstalled_at IS NULL ${where}`,
    opts.tenantId ? [opts.tenantId] : []
  );
  const tokens = rows.map(r => r.fcm_token).filter(Boolean);
  let uninstalled = 0;

  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    try {
      const response = await messaging.sendEach(
        chunk.map(token => ({ token, data: { type: 'probe' } })),
        true // dryRun
      );
      const dead = [];
      response.responses.forEach((r, idx) => {
        const code = r && r.error && r.error.code;
        if (code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token') dead.push(chunk[idx]);
      });
      if (dead.length) {
        await db.query(
          `UPDATE tenant_devices SET is_active = 0, uninstalled_at = COALESCE(uninstalled_at, NOW()), updated_at = NOW()
            WHERE fcm_token IN (?)`, [dead]);
        uninstalled += dead.length;
      }
      await db.query(`UPDATE tenant_devices SET last_probe_at = NOW(), updated_at = updated_at WHERE fcm_token IN (?)`, [chunk]);
    } catch (e) {
      console.error('Install probe chunk failed:', e.message);
    }
  }
  return { checked: tokens.length, uninstalled };
};

/**
 * One call that does everything for "push this to a person" – looks up the
 * person's active devices (tenants AND guests share tenant_devices) and sends.
 * Never throws; returns the number of devices that accepted the message.
 */
const sendPushToUser = async (userId, notification, data = {}) => {
  try {
    if (String(process.env.ENABLE_PUSH_NOTIFICATIONS).toLowerCase() !== 'true') return 0;
    const tokens = await getTenantFCMTokens(userId);
    if (!tokens.length) return 0;
    const results = await sendPushNotificationToMultiple(tokens, notification, data);
    if (!Array.isArray(results)) return 0;
    return results.reduce((n, r) => n + (r.successCount || 0), 0);
  } catch (e) {
    console.error('sendPushToUser failed:', e.message);
    return 0;
  }
};

/** Push to many people at once (one token lookup for everybody). */
const sendPushToUsers = async (userIds, notification, data = {}) => {
  try {
    if (String(process.env.ENABLE_PUSH_NOTIFICATIONS).toLowerCase() !== 'true') return 0;
    if (!userIds || !userIds.length) return 0;
    const db = require('./db');
    const [rows] = await db.query(
      `SELECT DISTINCT fcm_token FROM tenant_devices WHERE tenant_id IN (?) AND is_active = 1`,
      [userIds]
    );
    const tokens = rows.map(r => r.fcm_token).filter(Boolean);
    if (!tokens.length) return 0;
    const results = await sendPushNotificationToMultiple(tokens, notification, data);
    if (!Array.isArray(results)) return 0;
    return results.reduce((n, r) => n + (r.successCount || 0), 0);
  } catch (e) {
    console.error('sendPushToUsers failed:', e.message);
    return 0;
  }
};

module.exports = {
  getTenantFCMTokens,
  saveFCMToken,
  sendPushNotification,
  sendPushNotificationToMultiple,
  removeFCMToken,
  removeAllFCMTokens,
  sendPushToUser,
  sendPushToUsers,
  probeInstalledDevices,
  sendToUser: (userId, n, d) => sendPushToUser(userId, { title: n.title, body: n.body }, d || {}),
  isFirebaseEnabled,  // Export this so other modules can check
};