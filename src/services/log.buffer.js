/**
 * In-memory ring buffer of the last server log lines, so the Developer console can show them
 * without opening the hosting dashboard. Nothing is written to disk. Lines are also passed on
 * to the normal console / stdout exactly as before.
 */
const util = require("util");

const MAX = parseInt(process.env.LOG_BUFFER_LINES, 10) || 3000;
const lines = [];
let seq = 0;
let installed = false;

const redact = (s) => String(s)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[redacted]")
    .replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, "$1[redacted]");

const push = (level, text) => {
    const msg = redact(text);
    lines.push({ id: ++seq, t: Date.now(), level, msg: msg.length > 4000 ? msg.slice(0, 4000) + " …" : msg });
    if (lines.length > MAX) lines.splice(0, lines.length - MAX);
};

const install = () => {
    if (installed) return;
    installed = true;
    for (const [method, level] of [["log", "info"], ["info", "info"], ["warn", "warn"], ["error", "error"], ["debug", "debug"]]) {
        const original = console[method].bind(console);
        console[method] = (...args) => {
            try { push(level, util.format(...args)); } catch (_) { /* never break logging */ }
            original(...args);
        };
    }
};

/** Used by morgan (HTTP access log) so request lines are captured too. */
const httpStream = { write: (chunk) => { process.stdout.write(chunk); try { push("http", String(chunk).trim()); } catch (_) {} } };

const query = ({ since = 0, level = "", q = "", limit = 300 } = {}) => {
    const needle = String(q || "").toLowerCase();
    const levels = level ? String(level).split(",") : null;
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const l = lines[i];
        if (l.id <= since) break;
        if (levels && !levels.includes(l.level)) continue;
        if (needle && !l.msg.toLowerCase().includes(needle)) continue;
        out.push(l);
    }
    return out.reverse();
};

const clear = () => { lines.length = 0; };
const lastId = () => seq;

module.exports = { install, push, httpStream, query, clear, lastId };
