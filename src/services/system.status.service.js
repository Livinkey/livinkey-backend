/**
 * Facts for the Developer console: server, database, integrations, jobs, traffic.
 * `overview()` is cheap and safe to poll. `deepChecks()` really talks to the outside services
 * (Bigtos, SMTP, Cloudinary, database) and is run on demand.
 */
const os = require("os");
const db = require("../config/db");
const metrics = require("../utils/request.metrics");
const jobs = require("./jobs.registry");

const bootedAt = Date.now();
const mb = (n) => Math.round((n / 1048576) * 10) / 10;
const isSet = (k) => { const v = String(process.env[k] || "").trim(); return !!v && !/^(your|paste|enter)/i.test(v) && !/your_|changeme|xxxx/i.test(v); };

const pkgVersion = () => { try { return require("../../package.json").version; } catch (_) { return null; } };
const commit = () => process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || process.env.SOURCE_VERSION || process.env.VERCEL_GIT_COMMIT_SHA || null;

const processInfo = () => {
    const m = process.memoryUsage();
    return {
        node: process.version, pid: process.pid, platform: `${os.platform()} ${os.release()}`, env: process.env.NODE_ENV || "development",
        uptime_s: Math.round(process.uptime()), started_at: bootedAt, app_version: pkgVersion(), commit: commit() && String(commit()).slice(0, 10),
        memory: { rss_mb: mb(m.rss), heap_used_mb: mb(m.heapUsed), heap_total_mb: mb(m.heapTotal), system_free_mb: mb(os.freemem()), system_total_mb: mb(os.totalmem()) },
        cpu: { cores: os.cpus().length, load_1m: Math.round(os.loadavg()[0] * 100) / 100, load_5m: Math.round(os.loadavg()[1] * 100) / 100 },
        timezone: process.env.APP_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
        server_time: Date.now()
    };
};

const dbInfo = async () => {
    const out = { ok: false };
    try {
        const t0 = Date.now();
        await db.query("SELECT 1");
        out.ok = true; out.latency_ms = Date.now() - t0;
        const [[v]] = await db.query("SELECT VERSION() AS v");
        out.version = v.v;
        const [[sz]] = await db.query(`SELECT COUNT(*) AS tables_count, ROUND(SUM(data_length + index_length)/1048576, 1) AS size_mb FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`);
        out.tables = Number(sz.tables_count); out.size_mb = Number(sz.size_mb || 0);
        try { const [st] = await db.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Slow_queries')"); st.forEach((r) => { out[String(r.Variable_name).toLowerCase()] = Number(r.Value); }); } catch (_) { /* no privilege */ }
        const p = db.pool;
        if (p) out.pool = { limit: p.config && p.config.connectionLimit, open: p._allConnections ? p._allConnections.length : null, free: p._freeConnections ? p._freeConnections.length : null, waiting: p._connectionQueue ? p._connectionQueue.length : null };
    } catch (e) { out.error = e.message; }
    return out;
};

const integrations = () => {
    let fcmJson = false;
    try { fcmJson = !!JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "null"); } catch (_) { fcmJson = false; }
    const bigtos = require("./bigtos.client");
    return [
        { id: "whatsapp", name: "WhatsApp (Bigtos)", configured: bigtos.isWhatsAppConfigured(), detail: bigtos.isWhatsAppConfigured() ? `${bigtos.baseUrl()}` : "BIGTOS_API_KEY missing" },
        { id: "sms", name: "SMS", configured: bigtos.isSmsConfigured(), detail: bigtos.isSmsConfigured() ? "endpoint set" : "BIGTOS_SMS_ENDPOINT empty – SMS is skipped" },
        { id: "email", name: "E-mail (SMTP)", configured: isSet("EMAIL_HOST") && isSet("EMAIL_USER") && isSet("EMAIL_PASS"), detail: process.env.EMAIL_HOST ? `${process.env.EMAIL_HOST}:${process.env.EMAIL_PORT || ""} as ${process.env.EMAIL_USER || "?"}` : "EMAIL_HOST missing" },
        { id: "cloudinary", name: "Cloudinary (files)", configured: isSet("CLOUDINARY_CLOUD_NAME") && isSet("CLOUDINARY_API_KEY") && isSet("CLOUDINARY_API_SECRET"), detail: process.env.CLOUDINARY_CLOUD_NAME || "not set" },
        { id: "push", name: "Push notifications (FCM)", configured: String(process.env.ENABLE_PUSH_NOTIFICATIONS) === "true" && fcmJson, detail: fcmJson ? "service account OK" : "service account JSON missing/invalid" },
        { id: "upi", name: "UPI merchant id", configured: isSet("MERCHANT_UPI_ID") && !/merchant@upi/i.test(process.env.MERCHANT_UPI_ID || ""), detail: process.env.MERCHANT_UPI_ID || "not set" },
        { id: "razorpay", name: "Razorpay", configured: isSet("RAZORPAY_KEY_ID") && isSet("RAZORPAY_KEY_SECRET"), detail: "" },
        { id: "cashfree", name: "Cashfree", configured: isSet("CASHFREE_APP_ID") && isSet("CASHFREE_SECRET_KEY"), detail: process.env.CASHFREE_ENVIRONMENT || "" },
        { id: "payu", name: "PayU", configured: isSet("PAYU_MERCHANT_KEY") && isSet("PAYU_MERCHANT_SALT"), detail: process.env.PAYU_ENVIRONMENT || "" },
        { id: "twilio", name: "Twilio (legacy)", configured: isSet("TWILIO_ACCOUNT_SID") && isSet("TWILIO_AUTH_TOKEN"), detail: "" }
    ];
};

const overview = async () => ({
    process: processInfo(),
    database: await dbInfo(),
    integrations: integrations(),
    jobs: jobs.list(),
    traffic: metrics.snapshot()
});

// --------------------------------------------------------------------- live probes
const timed = async (fn) => { const t0 = Date.now(); try { const detail = await fn(); return { ok: true, ms: Date.now() - t0, detail: detail || "OK" }; } catch (e) { return { ok: false, ms: Date.now() - t0, detail: String(e && e.message || e).slice(0, 300) }; } };

const deepChecks = async () => {
    const bigtos = require("./bigtos.client");
    const checks = {};
    checks.database = await timed(async () => { await db.query("SELECT 1"); return "query OK"; });
    checks.whatsapp = bigtos.isWhatsAppConfigured()
        ? await timed(async () => { const r = await bigtos.getWithKey("status"); return typeof r === "string" ? r.slice(0, 160) : JSON.stringify(r).slice(0, 240); })
        : { ok: false, ms: 0, detail: "BIGTOS_API_KEY not set" };
    checks.email = isSet("EMAIL_HOST")
        ? await timed(async () => { await require("../config/mail").verify(); return "SMTP login OK"; })
        : { ok: false, ms: 0, detail: "EMAIL_HOST not set" };
    checks.cloudinary = isSet("CLOUDINARY_CLOUD_NAME")
        ? await timed(async () => { const r = await require("../config/cloudinary").api.ping(); return r && r.status ? `status: ${r.status}` : "ping OK"; })
        : { ok: false, ms: 0, detail: "Cloudinary not configured" };
    return checks;
};

module.exports = { overview, deepChecks, processInfo, dbInfo, integrations };
