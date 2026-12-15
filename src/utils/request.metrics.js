/** Cheap request counters for the Developer console (kept in memory, reset on restart). */
const startedAt = Date.now();
let total = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0;
const recentErrors = [];            // last 50 server errors
const minutes = new Map();          // minuteStartMs -> { n, err, ms }
const SLOW_MS = 3000;
const slow = [];                    // last 30 slow requests

const middleware = (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on("finish", () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        total++;
        const c = res.statusCode;
        if (c >= 500) s5++; else if (c >= 400) s4++; else if (c >= 300) s3++; else s2++;
        const path = String(req.originalUrl || req.url).split("?")[0];
        if (c >= 500) { recentErrors.push({ t: Date.now(), method: req.method, path, status: c }); if (recentErrors.length > 50) recentErrors.shift(); }
        if (ms >= SLOW_MS && path !== "/health") { slow.push({ t: Date.now(), method: req.method, path, ms: Math.round(ms) }); if (slow.length > 30) slow.shift(); }
        const key = Math.floor(Date.now() / 60000) * 60000;
        const m = minutes.get(key) || { n: 0, err: 0, ms: 0 };
        m.n++; m.ms += ms; if (c >= 500) m.err++;
        minutes.set(key, m);
        if (minutes.size > 65) minutes.delete(minutes.keys().next().value);
    });
    next();
};

const snapshot = () => {
    const series = [...minutes.entries()].sort((a, b) => a[0] - b[0]).slice(-30)
        .map(([t, m]) => ({ t, requests: m.n, errors: m.err, avg_ms: m.n ? Math.round(m.ms / m.n) : 0 }));
    return {
        since: startedAt, total, status: { "2xx": s2, "3xx": s3, "4xx": s4, "5xx": s5 },
        recent_errors: recentErrors.slice().reverse(), slow: slow.slice().reverse(), per_minute: series
    };
};

module.exports = { middleware, snapshot };
