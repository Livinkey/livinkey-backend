/**
 * Tiny in-memory response cache for PUBLIC, read-only JSON endpoints
 * (PG list, PG details, stats, site-config ...).
 *
 *  - Fresh hits are answered instantly with no database work.
 *  - Concurrent identical requests share ONE database run (no stampede after a cold start).
 *  - Any successful write (POST/PUT/PATCH/DELETE) anywhere in the API clears the cache,
 *    so admin changes show up immediately.
 *  - Browsers / CDNs may also cache briefly (Cache-Control + automatic ETag/304).
 */
const MAX_ENTRIES = 300;
const store = new Map();     // key -> { exp, status, body }
const pending = new Map();   // key -> [{ res, next }]

function clear() { store.clear(); }

function cacheJson({ ttlSeconds = 30, swrSeconds = 120 } = {}) {
    const cc = `public, max-age=${ttlSeconds}, stale-while-revalidate=${swrSeconds}`;
    return function responseCache(req, res, next) {
        if (req.method !== "GET") return next();
        const key = req.originalUrl;

        const hit = store.get(key);
        if (hit && hit.exp > Date.now()) {
            res.set("Cache-Control", cc);
            res.set("X-Cache", "HIT");
            return res.status(hit.status).json(hit.body);
        }

        // Someone is already loading this exact URL – wait for them instead of hitting the DB again.
        if (pending.has(key)) {
            pending.get(key).push({ res, next });
            return;
        }
        pending.set(key, []);

        const originalJson = res.json.bind(res);
        let settled = false;
        const flush = (ok, body, status) => {
            if (settled) return;
            settled = true;
            const waiters = pending.get(key) || [];
            pending.delete(key);
            for (const w of waiters) {
                if (ok) {
                    w.res.set("Cache-Control", cc);
                    w.res.set("X-Cache", "COALESCED");
                    w.res.status(status).json(body);
                } else {
                    w.next(); // original failed – let each waiter try on its own
                }
            }
        };

        res.json = (body) => {
            if (res.statusCode === 200 && body && body.success !== false) {
                if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value);
                store.set(key, { exp: Date.now() + ttlSeconds * 1000, status: 200, body });
                res.set("Cache-Control", cc);
                res.set("X-Cache", "MISS");
                flush(true, body, 200);
            } else {
                res.set("Cache-Control", "no-store");
                flush(false);
            }
            return originalJson(body);
        };
        res.on("close", () => flush(false)); // aborted / errored without json
        next();
    };
}

/** Clear the cache after any successful write request. Mount once, before the routes. */
const NOISY_WRITES = /(fcm-token|\/auth\/|notification|activity|chatbot|webhook|conversation|\/download-token|session-ended|\/l\/)/i;
function invalidateOnWrite(req, res, next) {
    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS" && !NOISY_WRITES.test(req.originalUrl)) {
        res.on("finish", () => { if (res.statusCode < 400) clear(); });
    }
    next();
}

module.exports = { cacheJson, invalidateOnWrite, clear };
