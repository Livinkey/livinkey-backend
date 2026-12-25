/**
 * Every setting the server reads from its environment, explained for the Developer console.
 *
 * apply:
 *   "live"       – takes effect the moment it is saved.
 *   "restart"    – saved now, but the server only reads it at start-up: use "Restart server" afterwards.
 *   "bootstrap"  – needed BEFORE the database is reachable (database login, port ...). Shown read-only:
 *                  change these in the hosting dashboard / the server's .env file.
 *
 * type: text | secret | number | bool | select | url | json
 * danger: true -> the UI asks for an extra confirmation before saving.
 */
const G = {
    core: "Server & database", sec: "Security & login", url: "Public links", mail: "E-mail", media: "Images & files (Cloudinary)",
    push: "Push notifications (Firebase)", pay: "Payments", wa: "WhatsApp & SMS (Bigtos)", msg: "Message delivery rules",
    twilio: "Twilio (legacy)", misc: "Behaviour & limits", dev: "Developer"
};

const E = (key, group, label, desc, o = {}) => ({ key, group, label, desc, type: "text", secret: false, apply: "live", ...o });

const CATALOG = [
    // ---------------- Server & database
    E("NODE_ENV", G.core, "Environment mode", "\"production\" turns on stricter CORS, quieter logs and secure defaults. Use \"development\" only on a local machine.", { type: "select", options: ["production", "development"], apply: "bootstrap" }),
    E("PORT", G.core, "HTTP port", "Port the API listens on. Hosting platforms (Render, Railway…) normally set this for you.", { type: "number", apply: "bootstrap" }),
    E("DB_HOST", G.core, "Database host", "Address of the MySQL / MariaDB server.", { apply: "bootstrap" }),
    E("DB_PORT", G.core, "Database port", "MySQL port, usually 3306.", { type: "number", apply: "bootstrap" }),
    E("DB_NAME", G.core, "Database name", "Name of the schema that holds Livinkey data.", { apply: "bootstrap" }),
    E("DB_USER", G.core, "Database user", "MySQL account the API connects with.", { apply: "bootstrap" }),
    E("DB_PASSWORD", G.core, "Database password", "Password of the MySQL account. Needed before the database is reachable, so it can only be changed on the server.", { type: "secret", secret: true, apply: "bootstrap" }),
    E("DB_POOL_LIMIT", G.core, "Database pool size", "Maximum simultaneous database connections. Keep it below the limit of your MySQL plan.", { type: "number", apply: "bootstrap" }),
    E("DB_LEAK_TIMEOUT_MS", G.core, "Connection-leak timeout (ms)", "A connection held longer than this is reported in the log as a possible leak. Default 60000.", { type: "number", apply: "restart" }),
    E("KEEP_WARM", G.core, "Keep server awake", "true = the server pings itself so free hosting plans do not put it to sleep. Not needed on paid always-on plans.", { type: "bool", apply: "restart" }),
    E("RENDER_EXTERNAL_URL", G.core, "Render external URL", "Set automatically by Render. Used by the keep-awake ping.", { type: "url", apply: "restart" }),
    E("CORS_ORIGINS", G.core, "Allowed web origins (CORS)", "Comma-separated list of website addresses that may call this API from a browser, e.g. https://admin.livinkey.com,https://livinkey.com.", { apply: "restart" }),
    E("LOG_BUFFER_LINES", G.core, "Log lines kept in memory", "How many recent log lines the Logs tab keeps. Default 3000.", { type: "number", apply: "restart" }),

    // ---------------- Security
    E("JWT_SECRET", G.sec, "Login signing secret", "Secret used to sign every login token and download link. CHANGING IT SIGNS EVERYONE OUT (admins, tenants, guests) and invalidates open receipt/download links. Use 32+ random characters.", { type: "secret", secret: true, danger: true }),
    E("JWT_EXPIRES_IN", G.sec, "Login lifetime", "How long a login stays valid, e.g. 7d, 30d, 12h. Applies to logins made after the change.", { example: "30d" }),
    E("RECEIPT_LINK_DAYS", G.sec, "Receipt link validity (days)", "How many days a shared receipt download link keeps working.", { type: "number" }),
    E("LINK_TTL_HOURS", G.sec, "Smart-link validity (hours)", "How long the short links sent in WhatsApp messages (api.livinkey.com/l/…) stay valid.", { type: "number" }),
    E("DEVELOPER_BOOTSTRAP_EMAIL", G.sec, "First developer e-mail", "Only used while NO developer exists: the admin account with this e-mail becomes the Developer at start-up. Remove it afterwards.", { apply: "restart" }),

    // ---------------- Public links
    E("PUBLIC_API_URL", G.url, "Public API address", "Base address of this API as the outside world sees it. Used to build smart links and webhook addresses.", { type: "url", example: "https://api.livinkey.com", apply: "restart" }),
    E("WEBSITE_URL", G.url, "Website address", "Public Livinkey website, used in messages and e-mails.", { type: "url", apply: "restart" }),
    E("ADMIN_URL", G.url, "Admin panel address", "Where admins log in. Used in welcome and password-reset messages.", { type: "url", apply: "restart" }),
    E("APP_DOWNLOAD_URL", G.url, "App download link (all devices)", "The ONE link sent in welcome, password-reset and bill messages. Leave empty to use your website's /app.html page, which opens the App Store on iPhone/iPad and Google Play on Android.", { type: "url", example: "https://livinkey.com/app.html", apply: "restart" }),
    E("PLAY_STORE_URL", G.url, "Google Play link", "Android store page (also the fallback when the app is missing). Falls back to the old APP_STORE_URL value.", { type: "url", apply: "restart" }),
    E("IOS_STORE_URL", G.url, "App Store link", "iPhone / iPad store page, used when the app is not installed.", { type: "url", apply: "restart" }),
    E("APP_STORE_URL", G.url, "Google Play link (old name)", "Kept for compatibility: now only used as the Google Play link. Messages use the all-devices link above.", { type: "url", apply: "restart" }),

    // ---------------- E-mail
    E("EMAIL_HOST", G.mail, "SMTP host", "Mail server address, e.g. smtp.gmail.com or smtp.zoho.com."),
    E("EMAIL_PORT", G.mail, "SMTP port", "587 (STARTTLS) is the usual value, 465 for SSL.", { type: "number" }),
    E("EMAIL_USER", G.mail, "SMTP user / sender", "Login of the mailbox, also shown as the sender address."),
    E("EMAIL_PASS", G.mail, "SMTP password", "Password or app-password of the mailbox. For Gmail create an \"App password\".", { type: "secret", secret: true }),

    // ---------------- Cloudinary
    E("CLOUDINARY_CLOUD_NAME", G.media, "Cloud name", "Name of your Cloudinary account (top of the Cloudinary dashboard)."),
    E("CLOUDINARY_API_KEY", G.media, "API key", "Cloudinary API key.", { type: "secret", secret: true }),
    E("CLOUDINARY_API_SECRET", G.media, "API secret", "Cloudinary API secret.", { type: "secret", secret: true }),

    // ---------------- Firebase
    E("ENABLE_PUSH_NOTIFICATIONS", G.push, "Push notifications on", "true = send push notifications to the tenant app. Needs the Firebase service account below.", { type: "bool", apply: "restart" }),
    E("FIREBASE_SERVICE_ACCOUNT_JSON", G.push, "Firebase service account (JSON)", "The full JSON key file of your Firebase service account, pasted as one value.", { type: "json", secret: true, apply: "restart" }),
    E("FIREBASE_PROJECT_ID", G.push, "Firebase project id", "Only shown in the status page; the real project comes from the JSON above.", { apply: "restart" }),

    // ---------------- Payments
    E("ENABLE_PAYMENT_GATEWAY", G.pay, "Online payments on", "true = tenants can pay rent through a gateway. false = manual / UPI only.", { type: "bool" }),
    E("MERCHANT_UPI_ID", G.pay, "UPI id that receives rent", "The UPI id (VPA) money is paid to, e.g. happyliving@okhdfc.", { apply: "restart" }),
    E("MERCHANT_NAME", G.pay, "Merchant name", "Business name shown in UPI apps when a tenant pays.", { apply: "restart" }),
    E("MERCHANT_CODE", G.pay, "Merchant category code", "4-digit UPI merchant code (optional).", { apply: "restart" }),
    E("RAZORPAY_KEY_ID", G.pay, "Razorpay key id", "From the Razorpay dashboard → API keys.", { apply: "restart" }),
    E("RAZORPAY_KEY_SECRET", G.pay, "Razorpay key secret", "Razorpay API secret.", { type: "secret", secret: true, apply: "restart" }),
    E("RAZORPAY_WEBHOOK_SECRET", G.pay, "Razorpay webhook secret", "Secret you set on the Razorpay webhook; used to verify payment confirmations.", { type: "secret", secret: true, apply: "restart" }),
    E("CASHFREE_APP_ID", G.pay, "Cashfree app id", "Cashfree client id.", { apply: "restart" }),
    E("CASHFREE_SECRET_KEY", G.pay, "Cashfree secret", "Cashfree client secret.", { type: "secret", secret: true, apply: "restart" }),
    E("CASHFREE_ENVIRONMENT", G.pay, "Cashfree mode", "TEST for sandbox, PRODUCTION for real money.", { type: "select", options: ["TEST", "PRODUCTION"], apply: "restart" }),
    E("PAYU_MERCHANT_KEY", G.pay, "PayU key", "PayU merchant key.", { apply: "restart" }),
    E("PAYU_MERCHANT_SALT", G.pay, "PayU salt", "PayU merchant salt.", { type: "secret", secret: true, apply: "restart" }),
    E("PAYU_ENVIRONMENT", G.pay, "PayU mode", "TEST for sandbox, PRODUCTION for real money.", { type: "select", options: ["TEST", "PRODUCTION"], apply: "restart" }),

    // ---------------- Bigtos
    E("BIGTOS_API_KEY", G.wa, "Bigtos API key", "Key from the Bigtos dashboard. Without it no WhatsApp message can be sent.", { type: "secret", secret: true }),
    E("BIGTOS_BASE_URL", G.wa, "Bigtos API address", "Leave empty for the default https://www.cp.bigtos.com/api/v1.", { type: "url" }),
    E("BIGTOS_SMS_ENDPOINT", G.wa, "SMS endpoint", "Address of Bigtos' SMS API. Empty = SMS is not used (WhatsApp → e-mail only).", { type: "url" }),
    E("BIGTOS_TIMEOUT_MS", G.wa, "Request timeout (ms)", "How long to wait for Bigtos before giving up. Default 30000.", { type: "number" }),
    E("BIGTOS_USER_AGENT", G.wa, "Request identity", "User-Agent header sent to Bigtos. Change only if Bigtos blocks the default."),
    E("BIGTOS_TEMPLATE_LANGUAGE", G.wa, "Template language", "Language code of approved WhatsApp templates (e.g. en, hindi)."),
    E("BIGTOS_OTP_PURPOSE_VAR", G.wa, "OTP template purpose variable", "Name of the extra variable your OTP template expects, if any."),
    E("BIGTOS_WEBHOOK_SECRET", G.wa, "Incoming-webhook secret", "The token that must appear in the webhook address you gave Bigtos (…/bigtos/whatsapp?token=…).", { type: "secret", secret: true }),
    E("BIGTOS_VALIDATE_WEBHOOK", G.wa, "Check webhook secret", "true (recommended) = reject incoming WhatsApp webhooks that do not carry the secret.", { type: "bool" }),
    E("BIGTOS_WEBHOOK_DEBUG", G.wa, "Webhook debug log", "true = log every incoming webhook in detail. Turn off again afterwards.", { type: "bool" }),
    E("BIGTOS_MEDIA_HOSTS", G.wa, "Allowed media hosts", "Comma-separated hosts the chat may download WhatsApp images/files from."),
    E("BIGTOS_VERIFY_DELIVERY", G.wa, "Confirm delivery via History", "true (recommended) = after sending, read Bigtos' History to find out if WhatsApp really delivered, and fall back if not.", { type: "bool" }),
    E("BIGTOS_VERIFY_DELAY_SEC", G.wa, "First delivery check after (s)", "Seconds to wait before the first History check. Default 30.", { type: "number" }),
    E("BIGTOS_VERIFY_GIVEUP_SEC", G.wa, "Stop checking after (s)", "After this long without a result the message is handled per the 'cannot confirm' rule. Default 240.", { type: "number" }),
    E("BIGTOS_VERIFY_POLL_SEC", G.wa, "Check interval (s)", "How often pending messages are re-checked.", { type: "number", apply: "restart" }),
    E("BIGTOS_HISTORY_TZ_OFFSET_MIN", G.wa, "History time-zone offset (min)", "Minutes ahead of UTC that Bigtos shows its History times in (India = 330). Fix if delivery matching fails.", { type: "number" }),
    E("DEFAULT_COUNTRY_CODE", G.wa, "Default country code", "Added to phone numbers typed without a country code, e.g. +91.", { example: "+91" }),
    E("WHATSAPP_AUTO_REPLY", G.wa, "Auto-reply to first message", "true = answer a tenant's first WhatsApp message automatically.", { type: "bool" }),
    E("SUPPORT_WHATSAPP_NUMBER", G.wa, "Management WhatsApp number", "Shown in every \"do not reply to this number\" notice. Default +91 9878383497."),

    // ---------------- Message rules
    E("MESSAGING_CHANNELS", G.msg, "Channel order", "Order messages are tried in, e.g. whatsapp,sms,email.", { example: "whatsapp,sms,email" }),
    E("MESSAGING_CREDENTIALS_MODE", G.msg, "Login-details delivery", "fallback = ONE channel first, others only if it fails. everywhere = every number AND e-mail at once.", { type: "select", options: ["fallback", "everywhere"] }),
    E("MESSAGING_UNVERIFIED_ACTION", G.msg, "When delivery cannot be confirmed", "email_critical = also e-mail OTP/login details. none = do nothing. email_all = e-mail everything unconfirmed.", { type: "select", options: ["email_critical", "none", "email_all"] }),
    E("WA_BAD_NUMBER_TTL_DAYS", G.msg, "Remember 'not on WhatsApp' (days)", "A number reported as not on WhatsApp is skipped for this many days. Default 7.", { type: "number" }),

    // ---------------- Twilio
    E("TWILIO_ACCOUNT_SID", G.twilio, "Account SID", "Twilio account id. Only needed if Twilio is still used.", { apply: "restart" }),
    E("TWILIO_AUTH_TOKEN", G.twilio, "Auth token", "Twilio auth token.", { type: "secret", secret: true, apply: "restart" }),
    E("TWILIO_SMS_FROM", G.twilio, "SMS sender number", "Twilio number SMS are sent from.", { apply: "restart" }),
    E("TWILIO_WHATSAPP_FROM", G.twilio, "WhatsApp sender", "e.g. whatsapp:+14155238886.", { apply: "restart" }),
    E("TWILIO_MESSAGING_SERVICE_SID", G.twilio, "Messaging service SID", "Optional Twilio messaging service for SMS.", { apply: "restart" }),
    E("TWILIO_WHATSAPP_MESSAGING_SERVICE_SID", G.twilio, "WhatsApp messaging service SID", "Optional Twilio messaging service for WhatsApp.", { apply: "restart" }),
    E("TWILIO_STATUS_CALLBACK_URL", G.twilio, "Status callback address", "Where Twilio reports delivery status.", { type: "url", apply: "restart" }),
    E("TWILIO_VALIDATE_WEBHOOK", G.twilio, "Validate Twilio signature", "true (recommended) = reject Twilio webhooks with a wrong signature.", { type: "bool", apply: "restart" }),

    // ---------------- Misc
    E("APP_TIMEZONE", G.misc, "Business time zone", "Time zone used for schedules, slots and reminders, e.g. Asia/Kolkata.", { example: "Asia/Kolkata", apply: "restart" }),
    E("MAINTENANCE_SLOT_LIMIT", G.misc, "Repair slots per hour", "How many maintenance bookings are allowed in the same time slot.", { type: "number" }),
    E("MAINTENANCE_SLOT_SCOPE", G.misc, "Slot limit applies to", "global = one limit for the whole business, pg = separately for each PG.", { type: "select", options: ["global", "pg"] }),
    E("STORY_HOURS", G.misc, "Story lifetime (hours)", "How long a story stays visible in the tenant app. Default 24.", { type: "number", apply: "restart" }),
    E("TENANT_NOTIFICATION_RETENTION_DAYS", G.misc, "Keep notifications (days)", "In-app notifications older than this are deleted nightly. Default 30.", { type: "number", apply: "restart" }),
];

/** Variables that can never be edited or created from the UI (they would break or endanger the server). */
const FORBIDDEN = new Set([
    "PATH", "HOME", "USER", "SHELL", "PWD", "NODE_OPTIONS", "NODE_PATH", "NODE_TLS_REJECT_UNAUTHORIZED",
    "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_EXTRA_CA_CERTS", "ENV_STORE_KEY", "UV_THREADPOOL_SIZE"
]);

const byKey = new Map(CATALOG.map((c) => [c.key, c]));
const groups = [...new Set(CATALOG.map((c) => c.group))];

module.exports = { CATALOG, FORBIDDEN, byKey, groups, GROUPS: G };
