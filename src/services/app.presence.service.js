/**
 * Records what the mobile app tells us about itself. Reading and classifying it: app.status.service.js.
 *
 * Two sources, because neither is enough alone:
 *  - push registrations (tenant_devices): only exist when Apple / Google issued a push token;
 *  - signed-in requests: the app identifies itself with "Dart/x.y (dart:io)", and newer builds also send
 *    X-LK-Install-Id / X-LK-Platform / X-LK-App-Version, which gives one row per phone (tenant_app_installs)
 *    even without a push token. Older builds are still counted per person (tenant_app_seen).
 */
const db = require("../config/db");

const THROTTLE_MS = 5 * 60 * 1000;
const lastWrite = new Map();

const isAppRequest = (req) => /\bDart\/\d/.test(String(req.headers["user-agent"] || ""));

const clientInfo = (req) => {
    const header = (name) => String(req.headers[name] || "").trim();
    const installId = header("x-lk-install-id");
    const platform = header("x-lk-platform").toLowerCase();
    return {
        installId: /^[A-Za-z0-9-]{16,64}$/.test(installId) ? installId : null,
        platform: ["android", "ios"].includes(platform) ? platform : null,
        appVersion: header("x-lk-app-version").slice(0, 40) || null
    };
};

const run = (sql, params) => db.execute(sql, params).catch((e) => console.error("App presence update failed:", e.message));

/** This phone is signed out for this person. Their other phones are not touched. */
const signOut = async (userId, { installId, fcmToken } = {}) => {
    for (const key of lastWrite.keys()) if (key.startsWith(`${userId}|`)) lastWrite.delete(key);
    if (installId) {
        await run(`UPDATE tenant_app_installs SET logged_out_at = NOW() WHERE tenant_id = ? AND install_id = ?`, [userId, installId]);
        await run(`UPDATE tenant_devices SET is_active = 0, logged_out_at = NOW() WHERE tenant_id = ? AND install_id = ?`, [userId, installId]);
    }
    if (fcmToken) {
        await run(`UPDATE tenant_devices SET is_active = 0, logged_out_at = NOW() WHERE tenant_id = ? AND fcm_token = ?`, [userId, fcmToken]);
    }
    // The per-person record only says "logged out" when no identified phone of theirs is still signed in.
    await run(
        `UPDATE tenant_app_seen SET logged_out_at = NOW() WHERE tenant_id = ?
            AND NOT EXISTS (SELECT 1 FROM tenant_app_installs i WHERE i.tenant_id = ? AND i.logged_out_at IS NULL)`,
        [userId, userId]);
};

/** Fire-and-forget; never delays or fails the request. */
const record = (req, userId) => {
    if (!userId || !isAppRequest(req)) return;
    const { installId, platform, appVersion } = clientInfo(req);
    if (req.method === "DELETE" && String(req.originalUrl).includes("/device/fcm-token")) {
        signOut(userId, { installId, fcmToken: req.body && req.body.fcm_token });
        return;
    }

    const key = `${userId}|${installId}|${appVersion}`;
    if (Date.now() - (lastWrite.get(key) || 0) < THROTTLE_MS) return;
    lastWrite.set(key, Date.now());

    run(`INSERT INTO tenant_app_seen (tenant_id, first_seen_at, last_seen_at, logged_out_at)
         VALUES (?, NOW(), NOW(), NULL)
         ON DUPLICATE KEY UPDATE last_seen_at = NOW(), logged_out_at = NULL`, [userId]);
    if (!installId) return;
    run(`INSERT INTO tenant_app_installs (tenant_id, install_id, platform, app_version, first_seen_at, last_seen_at, logged_out_at)
         VALUES (?, ?, ?, ?, NOW(), NOW(), NULL)
         ON DUPLICATE KEY UPDATE platform = COALESCE(?, platform),
                                 app_version = COALESCE(?, app_version),
                                 last_seen_at = NOW(), logged_out_at = NULL`, [userId, installId, platform, appVersion, platform, appVersion]);
    // Same phone, different account: whoever used it before is signed out on it.
    run(`UPDATE tenant_app_installs SET logged_out_at = NOW()
          WHERE install_id = ? AND tenant_id <> ? AND logged_out_at IS NULL`, [installId, userId]);
};

/**
 * One row per phone. Use wherever the admin panel READS app status (never for sending pushes):
 *   1. identified phones (newer app builds),
 *   2. push registrations not covered by 1 (older builds),
 *   3. one "phone type unknown" row for people seen using the app with neither.
 * A phone counts as removed when its push token died and it has not been seen since.
 *
 * Text columns are converted to one collation: the tables were created at different times with different
 * defaults, and MySQL refuses to UNION them otherwise ("Illegal mix of collations").
 */
const text = (column) => `CONVERT(${column} USING utf8mb4) COLLATE utf8mb4_general_ci`;
const APP_DEVICES = `(
    SELECT i.tenant_id, ${text("i.platform")} AS device_type, ${text("i.app_version")} AS app_version,
           IF(i.logged_out_at IS NULL, 1, 0) AS is_active, i.first_seen_at AS created_at,
           i.last_seen_at AS last_opened_at, i.last_seen_at, i.logged_out_at,
           IF(k.alive = 0 AND k.died_at >= i.last_seen_at, k.died_at, NULL) AS uninstalled_at
      FROM tenant_app_installs i
      LEFT JOIN (SELECT tenant_id, install_id, MAX(uninstalled_at) AS died_at, SUM(uninstalled_at IS NULL) AS alive
                   FROM tenant_devices WHERE install_id IS NOT NULL GROUP BY tenant_id, install_id) k
        ON k.tenant_id = i.tenant_id AND k.install_id = i.install_id
    UNION ALL
    SELECT d.tenant_id, ${text("d.device_type")}, ${text("d.app_version")}, d.is_active, d.created_at, d.last_opened_at, d.last_seen_at,
           d.logged_out_at, d.uninstalled_at
      FROM tenant_devices d
     WHERE NOT EXISTS (SELECT 1 FROM tenant_app_installs x WHERE x.tenant_id = d.tenant_id AND x.install_id = d.install_id)
    UNION ALL
    SELECT s.tenant_id, NULL, NULL, IF(s.logged_out_at IS NULL, 1, 0), s.first_seen_at, s.last_seen_at, s.last_seen_at,
           s.logged_out_at, NULL
      FROM tenant_app_seen s
     WHERE NOT EXISTS (SELECT 1 FROM tenant_devices y WHERE y.tenant_id = s.tenant_id AND y.uninstalled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM tenant_app_installs z WHERE z.tenant_id = s.tenant_id)
       AND s.last_seen_at > COALESCE((SELECT MAX(u.uninstalled_at) FROM tenant_devices u WHERE u.tenant_id = s.tenant_id), '1970-01-02')
)`;

module.exports = { record, signOut, clientInfo, isAppRequest, APP_DEVICES };
