/**
 * Central place for every public URL used in emails, WhatsApp messages and
 * payment callbacks, so a link is never built from the wrong base.
 *
 *  API_URL          - the public API (what the mobile app and admin panel call)
 *  WEBSITE_URL      - public marketing website
 *  ADMIN_URL        - admin console
 *  APP_DOWNLOAD_URL - ONE link for "get the app": the website's /app.html page, which sends iPhone/iPad
 *                     users to the App Store and Android users to Google Play (and shows both on a computer).
 *                     Use this (or appDownloadLink) in every message - never a single-store link.
 *  PLAY_STORE_URL / IOS_STORE_URL - the store pages themselves (only for code that already knows the device)
 *  APP_STORE_URL    - kept for older code; it now points to APP_DOWNLOAD_URL so nothing can send an
 *                     Android-only link by accident. (The old APP_STORE_URL env value, which held the
 *                     Play Store link, is still honoured as PLAY_STORE_URL.)
 */
const trim = (v) => String(v || "").replace(/\/+$/, "");

const API_URL = trim(process.env.PUBLIC_API_URL) || "https://api.livinkey.com";
const WEBSITE_URL = trim(process.env.WEBSITE_URL) || "https://livinkey.com";
const ADMIN_URL = trim(process.env.ADMIN_URL) || "https://admin.livinkey.com";

const legacy = trim(process.env.APP_STORE_URL);
const PLAY_STORE_URL = trim(process.env.PLAY_STORE_URL) || (/play\.google\.com/i.test(legacy) ? legacy : "") || "https://play.google.com/store/apps/details?id=com.livinkey.app";
const IOS_STORE_URL = trim(process.env.IOS_STORE_URL) || (/apps\.apple\.com/i.test(legacy) ? legacy : "") || "https://apps.apple.com/in/app/livinkey/id6843593806";
const APP_DOWNLOAD_URL = trim(process.env.APP_DOWNLOAD_URL) || `${WEBSITE_URL}/app.html`;
const APP_STORE_URL = APP_DOWNLOAD_URL;

/**
 * The device-aware download link, tagged so installs can be attributed (app.html turns these into the
 * Play install-referrer): medium = channel (message | email | whatsapp ...), campaign = which message.
 */
const appDownloadLink = (campaign = "app_launch", medium = "message") =>
    `${APP_DOWNLOAD_URL}${APP_DOWNLOAD_URL.includes("?") ? "&" : "?"}m=${encodeURIComponent(medium)}&c=${encodeURIComponent(campaign)}`;

module.exports = { API_URL, WEBSITE_URL, ADMIN_URL, APP_STORE_URL, APP_DOWNLOAD_URL, PLAY_STORE_URL, IOS_STORE_URL, appDownloadLink };
