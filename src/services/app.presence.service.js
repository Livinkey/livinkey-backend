/**
 * "Does this person have the app?"
 *
 * A push registration (tenant_devices) is not enough: it only happens when Apple / Google hand the
 * app a push token, and when that fails (seen on iPhones) the person looked "Not installed" although
 * they were using the app. So every signed-in request made by the app is recorded too. The app's
 * network library identifies itself as "Dart/x.y (dart:io)", so no app update is needed. That text
 * does not say iPhone or Android: the phone type and app version still come from the registration.
 */
const db = require("../config/db");

const THROTTLE_MS = 5 * 60 * 1000;
const lastWrite = new Map();

const isAppRequest = (req) => /\bDart\/\d/.test(String(req.headers["user-agent"] || ""));

/** Fire-and-forget; never delays or fails the request. */
const record = (req, userId) => {
    if (!userId || !isAppRequest(req)) return;
    const loggingOut = req.method === "DELETE" && String(req.originalUrl).includes("/device/fcm-token");
    if (loggingOut) lastWrite.delete(userId);
    else if (Date.now() - (lastWrite.get(userId) || 0) < THROTTLE_MS) return;
    else lastWrite.set(userId, Date.now());

    db.execute(
        `INSERT INTO tenant_app_seen (tenant_id, first_seen_at, last_seen_at, logged_out_at)
         VALUES (?, NOW(), NOW(), ${loggingOut ? "NOW()" : "NULL"})
         ON DUPLICATE KEY UPDATE last_seen_at = NOW(), logged_out_at = VALUES(logged_out_at)`,
        [userId]
    ).catch((e) => {
        lastWrite.delete(userId);
        console.error("App presence update failed:", e.message);
    });
};

/**
 * Use in FROM / JOIN wherever the admin panel READS app status (never for sending pushes).
 * All registered phones, plus one "phone of unknown type" row for people the app was seen for
 * although no registered phone of theirs has it.
 */
const APP_DEVICES = `(
    SELECT tenant_id, device_type, app_version, is_active, created_at, last_opened_at, last_seen_at, logged_out_at, uninstalled_at
      FROM tenant_devices
    UNION ALL
    SELECT s.tenant_id, NULL, NULL, IF(s.logged_out_at IS NULL, 1, 0), s.first_seen_at, s.last_seen_at, s.last_seen_at, s.logged_out_at, NULL
      FROM tenant_app_seen s
     WHERE NOT EXISTS (SELECT 1 FROM tenant_devices x WHERE x.tenant_id = s.tenant_id AND x.uninstalled_at IS NULL)
       AND s.last_seen_at > COALESCE((SELECT MAX(y.uninstalled_at) FROM tenant_devices y WHERE y.tenant_id = s.tenant_id), '1970-01-02')
)`;

module.exports = { record, isAppRequest, APP_DEVICES };
