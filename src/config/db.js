const mysql = require("mysql2/promise");

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    waitForConnections: true,
    connectionLimit: parseInt(process.env.DB_POOL_LIMIT, 10) || 15,
    // Keep a few connections warm so the first request after a quiet period
    // does not pay for a new TCP + MySQL handshake.
    maxIdle: parseInt(process.env.DB_POOL_LIMIT, 10) || 15,
    idleTimeout: 5 * 60 * 1000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    connectTimeout: 15000,
    queueLimit: 0
});

// ---------------------------------------------------------------------------
// Safety net against leaked connections.
// Many handlers call getConnection() and only release() on the happy path. One
// failed request then permanently removes a connection from the pool and, after
// a handful of errors, EVERY request hangs. We make release() idempotent and
// force-release anything held for too long (and say where it came from).
// ---------------------------------------------------------------------------
const LEAK_MS = parseInt(process.env.DB_LEAK_TIMEOUT_MS, 10) || 60 * 1000;
const originalGetConnection = pool.getConnection.bind(pool);

pool.getConnection = async function getConnection() {
    const conn = await originalGetConnection();
    const origin = new Error("connection acquired here").stack.split("\n").slice(2, 5).join("\n");
    const originalRelease = conn.release.bind(conn);
    let released = false;
    const timer = setTimeout(() => {
        if (released) return;
        console.error(`⚠️  DB connection held > ${LEAK_MS / 1000}s – force releasing.\n${origin}`);
        released = true;
        try { originalRelease(); } catch (_) { /* ignore */ }
    }, LEAK_MS);
    timer.unref();
    conn.release = () => {
        if (released) return;
        released = true;
        clearTimeout(timer);
        originalRelease();
    };
    return conn;
};

module.exports = pool;
