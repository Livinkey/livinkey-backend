/**
 * The single definition of a person's app status. The user list, tenant list, tenant profile and the
 * adoption figures all come from here, so they can never disagree.
 *
 *   active      has the app, signed in, used in the last INACTIVE_DAYS days
 *   logged_out  has the app, signed out on every phone
 *   inactive    has the app (as far as we know) but nothing heard for INACTIVE_DAYS days
 *   removed     every known phone stopped accepting notifications ("likely uninstalled")
 *   not_seen    never signed in from the app
 */
const db = require("../config/db");
const { APP_DEVICES } = require("./app.presence.service");

const INACTIVE_DAYS = 30;
const STATUSES = ["active", "logged_out", "inactive", "removed", "not_seen"];
const HAS_APP = ["active", "logged_out", "inactive"];

// Times are read as epoch seconds: the database converts them in the same session time zone NOW() wrote
// them in, so the panel is right even when the database and the API server use different zones.
const iso = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null);
const newest = (a, b) => b.seen - a.seen;

/** rows: one per phone {device_type, app_version, is_active, seen, gone}; heartbeat: epoch seconds or null. */
const summarize = (rows = [], heartbeat = null, now = Date.now()) => {
    const all = rows.map((r) => ({ ...r, seen: Number(r.seen) || 0, gone: Number(r.gone) || 0 })).sort(newest);
    const live = all.filter((r) => !r.gone);
    const installed = live.length > 0;
    const loggedIn = live.some((r) => Number(r.is_active) === 1);
    // The heartbeat is newer than a phone's own time when an older build stops re-registering.
    const lastActive = Math.max(0, Number(heartbeat) || 0, ...all.map((r) => r.seen));

    let status = "not_seen";
    if (installed) {
        if (now / 1000 - lastActive > INACTIVE_DAYS * 86400) status = "inactive";
        else status = loggedIn ? "active" : "logged_out";
    } else if (all.length) status = "removed";

    const pool = installed ? live : all;
    const typed = pool.filter((r) => r.device_type);
    return {
        status,
        installed,
        logged_in: loggedIn,
        uninstalled: status === "removed",
        last_app_activity: iso(lastActive),
        platform: typed.length ? typed[0].device_type : null,
        platforms: [...new Set(live.map((r) => r.device_type).filter(Boolean))].sort().join(","),
        app_version: installed ? (live.find((r) => r.app_version) || {}).app_version || null : null,
        devices: all.map((r) => ({
            platform: r.device_type || null,
            app_version: r.app_version || null,
            state: r.gone ? "removed" : (Number(r.is_active) === 1 ? "logged_in" : "logged_out"),
            last_seen_at: iso(r.seen)
        }))
    };
};

/** Map of user id -> summary, for everyone or for the given ids. Ids with no record are simply absent. */
const load = async (ids = null) => {
    if (ids && !ids.length) return new Map();
    const where = ids ? "WHERE tenant_id IN (?)" : "";
    const params = ids ? [ids] : [];
    const [[rows], [beats]] = await Promise.all([
        db.query(`SELECT tenant_id, device_type, app_version, is_active,
                         UNIX_TIMESTAMP(COALESCE(last_opened_at, last_seen_at, created_at)) AS seen,
                         UNIX_TIMESTAMP(uninstalled_at) AS gone
                    FROM ${APP_DEVICES} d ${where}`, params),
        db.query(`SELECT tenant_id, UNIX_TIMESTAMP(last_seen_at) AS seen FROM tenant_app_seen ${where}`, params)
    ]);
    const phones = new Map();
    for (const r of rows) {
        if (!phones.has(r.tenant_id)) phones.set(r.tenant_id, []);
        phones.get(r.tenant_id).push(r);
    }
    const heartbeat = new Map(beats.map((b) => [b.tenant_id, b.seen]));
    return new Map([...phones].map(([id, list]) => [id, summarize(list, heartbeat.get(id))]));
};

const of = (map, id) => map.get(id) || summarize();

/** Which statuses a filter value from the panel stands for (null = no filter). */
const matching = (value) => {
    if (value === "installed") return HAS_APP;
    if (value === "not_installed") return ["removed", "not_seen"];
    return STATUSES.includes(value) ? [value] : null;
};

/** Ids of tenants and guests matching a filter value, or null when there is nothing to filter. */
const idsFor = async (value) => {
    const wanted = matching(value);
    if (!wanted) return null;
    const [people] = await db.query(`SELECT id FROM tenants WHERE role IN ('tenant','guest')`);
    const map = await load();
    return people.map((p) => p.id).filter((id) => wanted.includes(of(map, id).status));
};

/** Figures for the adoption cards. `people`: active accounts [{id, pg_id}], `pgs`: [{id, name}]. */
const adoption = (people, pgs, map) => {
    const breakdown = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    const platforms = new Map(), versions = new Map(), perPg = new Map(pgs.map((p) => [p.id, { id: p.id, name: p.name, total_users: 0, installed_users: 0 }]));
    let installed = 0;
    for (const person of people) {
        const s = of(map, person.id);
        breakdown[s.status]++;
        const pg = perPg.get(person.pg_id);
        if (pg) { pg.total_users++; if (s.installed) pg.installed_users++; }
        if (!s.installed) continue;
        installed++;
        // Each person counts once per phone type, on the version of their most recently used phone of that type,
        // so a reinstall or a replaced phone never shows one person on two versions.
        const counted = new Set();
        for (const d of s.devices) {
            if (d.state === "removed" || counted.has(d.platform)) continue;
            if (!d.platform && s.platforms) continue;
            counted.add(d.platform);
            platforms.set(d.platform, (platforms.get(d.platform) || 0) + 1);
            const version = (d.app_version || "").trim() || "unknown";
            const key = `${d.platform}|${version}`;
            const row = versions.get(key) || { platform: d.platform, version, users: 0, last_seen: null };
            row.users++;
            if (!row.last_seen || d.last_seen_at > row.last_seen) row.last_seen = d.last_seen_at;
            versions.set(key, row);
        }
    }
    return {
        app_adoption: { total_tenants: people.length, installed_tenants: installed },
        status_breakdown: breakdown,
        platforms: [...platforms].map(([platform, users]) => ({ platform, users })),
        versions: [...versions.values()].sort((a, b) => b.users - a.users || String(b.last_seen).localeCompare(String(a.last_seen))).slice(0, 20),
        per_pg: [...perPg.values()]
    };
};

module.exports = { INACTIVE_DAYS, STATUSES, summarize, load, of, matching, idsFor, adoption };
