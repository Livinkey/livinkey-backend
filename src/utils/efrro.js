/**
 * e-FRRO expiry rules in ONE place, so WhatsApp / SMS / e-mail / in-app / admin report all agree.
 *
 *   days  = DATEDIFF(efrro_till, today)   >0 days left | 0 expires today | <0 already expired
 *
 * Who gets reminded, and when (the daily job runs once a day):
 *   Tenant   : every day while 30..0 days are left, every day for the first 7 days after expiry,
 *              then once a week (every 7th day overdue) until the date is renewed in the admin panel.
 *   Admin app: at 30, 14, 7, 3, 1 and 0 days left, then 1, 3 and 7 days overdue, then every 7th day overdue.
 */

const WINDOW_DAYS = 30; // start reminding this many days before expiry

const toInt = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : NaN;
};

const isExpired = (days) => toInt(days) < 0;

/** "expires in 5 days" | "expires in 1 day" | "expires today" | "expired 1 day ago" | "expired 3 days ago" */
const when = (days) => {
    const d = toInt(days);
    if (Number.isNaN(d)) return "has an expiry date that could not be read";
    if (d > 1) return `expires in ${d} days`;
    if (d === 1) return "expires in 1 day";
    if (d === 0) return "expires today";
    const o = -d;
    return o === 1 ? "expired 1 day ago" : `expired ${o} days ago`;
};

/** Short label for tables: "5 days left" | "Today" | "3 days overdue" */
const shortLabel = (days) => {
    const d = toInt(days);
    if (Number.isNaN(d)) return "-";
    if (d > 1) return `${d} days left`;
    if (d === 1) return "1 day left";
    if (d === 0) return "Expires today";
    return -d === 1 ? "1 day overdue" : `${-d} days overdue`;
};

/** 'expired' | 'urgent' (<=7) | 'soon' (<=14) | 'upcoming' */
const level = (days) => {
    const d = toInt(days);
    if (d < 0) return "expired";
    if (d <= 7) return "urgent";
    if (d <= 14) return "soon";
    return "upcoming";
};

/** Should the TENANT be messaged on a day when `days` are left? */
const shouldRemindTenant = (days) => {
    const d = toInt(days);
    if (Number.isNaN(d)) return false;
    if (d >= 0) return d <= WINDOW_DAYS;
    const overdue = -d;
    return overdue <= 7 || overdue % 7 === 0;
};

/** Should the ADMINS get an in-app notification for this tenant today? */
const shouldNotifyAdminInApp = (days) => {
    const d = toInt(days);
    if (Number.isNaN(d)) return false;
    if (d >= 0) return [30, 14, 7, 3, 1, 0].includes(d);
    const overdue = -d;
    return overdue === 1 || overdue === 3 || overdue === 7 || overdue % 7 === 0;
};

/** Today's date (YYYY-MM-DD) in the business time zone - used in de-duplication keys. */
const todayKey = (now = new Date()) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" }).format(now);

/** Escape text that is placed inside e-mail HTML. */
const esc = (v) =>
    String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

module.exports = { WINDOW_DAYS, toInt, isExpired, when, shortLabel, level, shouldRemindTenant, shouldNotifyAdminInApp, todayKey, esc };
