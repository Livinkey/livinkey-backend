/**
 * Wraps node-cron so the Developer console can show every scheduled job with its last run, duration
 * and result. Call instrument(cron) once, before the jobs are scheduled (server.js does this).
 */
const NAMES = {
    "0 0 * * *": "Delayed payments (midnight)",
    "0 9 * * *": "e-FRRO reminders to tenants",
    "0 10 * * *": "e-FRRO in-app notifications",
    "0 11 * * *": "Overdue payment notifications",
    "15 9 * * *": "Tenant stay expiry reminders",
    "30 9 * * *": "Document reminders",
    "0 8 * * *": "Payment reminders",
    "*/10 * * * *": "Maintenance completion reminders",
    "20 * * * *": "Story clean-up",
    "45 3 * * *": "Old notification purge",
    "30 3 * * *": "Smart-link purge",
    "15 */6 * * *": "App install probe (FCM)"
};
const jobs = new Map();

const instrument = (cron) => {
    const original = cron.schedule.bind(cron);
    cron.schedule = (expr, fn, opts) => {
        const rec = { expr, name: NAMES[expr] || expr, timezone: (opts && opts.timezone) || "server", runs: 0, last_run: null, last_ms: null, last_error: null };
        jobs.set(expr, rec);
        return original(expr, async (...args) => {
            const t0 = Date.now();
            rec.runs++; rec.last_run = t0;
            try { await fn(...args); rec.last_error = null; }
            catch (e) { rec.last_error = String(e && e.message || e).slice(0, 300); throw e; }
            finally { rec.last_ms = Date.now() - t0; }
        }, opts);
    };
};

const list = () => [...jobs.values()];
module.exports = { instrument, list };
