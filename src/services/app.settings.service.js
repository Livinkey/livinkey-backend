/**
 * Operational settings that the Super Admin can change from Settings -> Operations:
 *
 *   1. Cleaning limit  - max "Cleaning" requests per service date (default 3). Every other
 *                        maintenance type (Electrician, Plumber ...) has NO limit.
 *   2. Admin message switches - per admin, per message type (e.g. "new maintenance request" on
 *                        WhatsApp/SMS/e-mail). In-app bell notifications are NOT affected.
 *
 * Security messages (welcome / login details, password reset, OTP) are intentionally NOT switchable.
 */
const db = require("../config/db");

const CLEANING_LIMIT_KEY = "maintenance_cleaning_limit";
const DEFAULT_CLEANING_LIMIT = 3;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

/** Message types a Super Admin can switch on/off for his own number / e-mail. */
const ADMIN_MESSAGE_TYPES = [
    { key: "maintenance_new", label: "New maintenance request", description: "When a tenant raises a new maintenance request.", group: "Maintenance" },
    { key: "maintenance_completed", label: "Maintenance marked completed", description: "When a tenant marks a maintenance request as completed.", group: "Maintenance" },
    { key: "tenant_stay_expiry", label: "Tenant stay ending soon", description: "One-month-before reminder when a tenant's agreed stay ends.", group: "Tenants" },
    { key: "efrro_expiry", label: "e-FRRO expiry report", description: "Daily report of tenants whose e-FRRO is about to expire.", group: "Tenants" },
];
const TYPE_KEYS = ADMIN_MESSAGE_TYPES.map((t) => t.key);

/* ------------------------------------------------------------------ cleaning limit */

let limitCache = { at: 0, value: DEFAULT_CLEANING_LIMIT };

const clampLimit = (n) => Math.min(Math.max(parseInt(n, 10) || DEFAULT_CLEANING_LIMIT, MIN_LIMIT), MAX_LIMIT);

const getCleaningLimit = async () => {
    if (Date.now() - limitCache.at < 5000) return limitCache.value;
    let value = DEFAULT_CLEANING_LIMIT;
    try {
        const [rows] = await db.execute("SELECT setting_value FROM site_settings WHERE setting_key = ? LIMIT 1", [CLEANING_LIMIT_KEY]);
        if (rows.length && rows[0].setting_value != null && String(rows[0].setting_value).trim() !== "") value = clampLimit(rows[0].setting_value);
        else if (process.env.MAINTENANCE_SLOT_LIMIT) value = clampLimit(process.env.MAINTENANCE_SLOT_LIMIT); // legacy env value is only a fallback
    } catch (e) {
        console.error("getCleaningLimit:", e.message);
    }
    limitCache = { at: Date.now(), value };
    return value;
};

const setCleaningLimit = async (n, updatedBy = null) => {
    const v = Number(n);
    if (!Number.isInteger(v) || v < MIN_LIMIT || v > MAX_LIMIT) {
        const e = new Error(`Cleaning limit must be a whole number between ${MIN_LIMIT} and ${MAX_LIMIT}.`);
        e.status = 400;
        throw e;
    }
    await db.execute(
        `INSERT INTO site_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
        [CLEANING_LIMIT_KEY, String(v), updatedBy]
    );
    limitCache = { at: Date.now(), value: v };
    return v;
};

/* ------------------------------------------------------------------ admin message switches */

/** { key: boolean } for one admin. Everything is ON unless the admin switched it off. */
const getAdminMessagePrefs = async (adminId) => {
    const out = {};
    TYPE_KEYS.forEach((k) => { out[k] = true; });
    try {
        const [rows] = await db.execute("SELECT notif_type, enabled FROM admin_notification_prefs WHERE admin_id = ?", [adminId]);
        rows.forEach((r) => { if (r.notif_type in out) out[r.notif_type] = Number(r.enabled) === 1; });
    } catch (e) {
        console.error("getAdminMessagePrefs:", e.message); // fail open: never lose an alert because of a settings problem
    }
    return out;
};

const setAdminMessagePrefs = async (adminId, patch = {}) => {
    const entries = Object.entries(patch).filter(([k]) => TYPE_KEYS.includes(k));
    for (const [k, v] of entries) {
        const on = v === true || v === 1 || v === "1" || v === "true";
        await db.execute(
            `INSERT INTO admin_notification_prefs (admin_id, notif_type, enabled) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)`,
            [adminId, k, on ? 1 : 0]
        );
    }
    return getAdminMessagePrefs(adminId);
};

/** Should this admin receive WhatsApp/SMS/e-mail messages of this type? Defaults to yes. */
const isAdminMessageEnabled = async (adminId, type) => {
    if (!adminId || !TYPE_KEYS.includes(type)) return true;
    try {
        const [rows] = await db.execute("SELECT enabled FROM admin_notification_prefs WHERE admin_id = ? AND notif_type = ? LIMIT 1", [adminId, type]);
        return rows.length ? Number(rows[0].enabled) === 1 : true;
    } catch (e) {
        return true;
    }
};

module.exports = {
    ADMIN_MESSAGE_TYPES, DEFAULT_CLEANING_LIMIT, MIN_LIMIT, MAX_LIMIT,
    getCleaningLimit, setCleaningLimit,
    getAdminMessagePrefs, setAdminMessagePrefs, isAdminMessageEnabled,
};
