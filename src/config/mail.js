const nodemailer = require("nodemailer");

/**
 * The transporter is rebuilt whenever the EMAIL_* settings change (for example saved from the Developer
 * console), so e-mail settings apply instantly without a restart. Every caller keeps using
 * `transporter.sendMail(...)` exactly as before – this export is a thin proxy to the current transporter.
 */
let current = null;
let signature = "";

const build = () => nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: process.env.EMAIL_PORT,
    secure: false,

    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    },

    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
});

const get = () => {
    const sig = [process.env.EMAIL_HOST, process.env.EMAIL_PORT, process.env.EMAIL_USER, process.env.EMAIL_PASS].join("|");
    if (!current || sig !== signature) {
        if (current && typeof current.close === "function") { try { current.close(); } catch (_) { /* ignore */ } }
        current = build();
        signature = sig;
    }
    return current;
};

module.exports = new Proxy({}, {
    get: (_target, prop) => {
        const t = get();
        const v = t[prop];
        return typeof v === "function" ? v.bind(t) : v;
    }
});
