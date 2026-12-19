const db = require("../config/db");

const KEYS = {
  ENABLED: "manual_stats_enabled",
  PROPERTIES: "manual_properties_count",
  TENANTS: "manual_happy_tenants_count",
};

async function getAllSettings() {
  const [rows] = await db.execute(
    `SELECT setting_key, setting_value FROM site_settings
     WHERE setting_key IN (?, ?, ?)`,
    [KEYS.ENABLED, KEYS.PROPERTIES, KEYS.TENANTS]
  );
  const map = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;

  const enabled = map[KEYS.ENABLED] === "1" || map[KEYS.ENABLED] === "true";
  const manualProperties = parseInt(map[KEYS.PROPERTIES] || "0", 10) || 0;
  const manualTenants = parseInt(map[KEYS.TENANTS] || "0", 10) || 0;

  return {
    manual_stats_enabled: enabled,
    manual_properties_count: manualProperties,
    manual_happy_tenants_count: manualTenants,
  };
}

async function upsertSetting(key, value) {
  await db.execute(
    `INSERT INTO site_settings (setting_key, setting_value)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [key, String(value)]
  );
}

async function updateManualStats({ manual_stats_enabled, manual_properties_count, manual_happy_tenants_count }) {
  if (typeof manual_stats_enabled !== "undefined") {
    await upsertSetting(KEYS.ENABLED, manual_stats_enabled ? "1" : "0");
  }
  if (typeof manual_properties_count !== "undefined") {
    const n = Math.max(0, parseInt(manual_properties_count, 10) || 0);
    await upsertSetting(KEYS.PROPERTIES, String(n));
  }
  if (typeof manual_happy_tenants_count !== "undefined") {
    const n = Math.max(0, parseInt(manual_happy_tenants_count, 10) || 0);
    await upsertSetting(KEYS.TENANTS, String(n));
  }
  return getAllSettings();
}

// ============================================================
// Website control settings (public site configuration)
// ============================================================
const WEBSITE_FIELDS = {
  site_name:            { type: "string",  max: 80 },
  site_tagline:         { type: "string",  max: 200 },
  contact_phone:        { type: "string",  max: 30 },
  contact_whatsapp:     { type: "string",  max: 20 },
  contact_email:        { type: "email",   max: 150 },
  contact_address:      { type: "string",  max: 300 },
  social_instagram:     { type: "url",     max: 300 },
  social_facebook:      { type: "url",     max: 300 },
  announcement_enabled: { type: "bool" },
  announcement_text:    { type: "string",  max: 300 },
  announcement_link:    { type: "url",     max: 300 },
  announcement_type:    { type: "enum",    values: ["info", "success", "warning", "danger"] },
  maintenance_mode:     { type: "bool" },
  maintenance_message:  { type: "string",  max: 400 },
  show_chatbot:         { type: "bool" },
  show_reviews:         { type: "bool" },
  show_stats:           { type: "bool" },
};

const WEBSITE_KEYS = Object.keys(WEBSITE_FIELDS);
const BOOL_KEYS = WEBSITE_KEYS.filter(k => WEBSITE_FIELDS[k].type === "bool");

function normalise(map) {
  const out = {};
  for (const k of WEBSITE_KEYS) {
    const raw = map[k];
    if (BOOL_KEYS.includes(k)) out[k] = raw === "1" || raw === "true";
    else out[k] = raw == null ? "" : String(raw);
  }
  return out;
}

async function getWebsiteSettings() {
  const placeholders = WEBSITE_KEYS.map(() => "?").join(",");
  const [rows] = await db.execute(
    `SELECT setting_key, setting_value, updated_at, updated_by FROM site_settings
     WHERE setting_key IN (${placeholders})`,
    WEBSITE_KEYS
  );
  const map = {};
  let lastUpdated = null, lastBy = null;
  for (const r of rows) {
    map[r.setting_key] = r.setting_value;
    if (!lastUpdated || new Date(r.updated_at) > new Date(lastUpdated)) {
      lastUpdated = r.updated_at; lastBy = r.updated_by;
    }
  }
  return { settings: normalise(map), updated_at: lastUpdated, updated_by: lastBy };
}

/** Validate + coerce an incoming patch. Returns { values, errors }. */
function validateWebsitePatch(body = {}) {
  const values = {};
  const errors = {};
  for (const [key, spec] of Object.entries(WEBSITE_FIELDS)) {
    if (typeof body[key] === "undefined") continue;
    let v = body[key];
    if (spec.type === "bool") {
      values[key] = (v === true || v === "1" || v === 1 || v === "true") ? "1" : "0";
      continue;
    }
    v = String(v ?? "").trim();
    if (spec.max && v.length > spec.max) { errors[key] = `Must be ${spec.max} characters or fewer`; continue; }
    if (spec.type === "email" && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { errors[key] = "Enter a valid email address"; continue; }
    if (spec.type === "url" && v && !/^https?:\/\/[^\s]+$/i.test(v)) { errors[key] = "Must start with http:// or https://"; continue; }
    if (spec.type === "enum" && !spec.values.includes(v)) { errors[key] = `Must be one of: ${spec.values.join(", ")}`; continue; }
    values[key] = v;
  }
  return { values, errors };
}

async function updateWebsiteSettings(values, updatedBy = null) {
  for (const [key, value] of Object.entries(values)) {
    await db.execute(
      `INSERT INTO site_settings (setting_key, setting_value, updated_by)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
      [key, String(value), updatedBy]
    );
  }
  invalidatePublicCache();
  return getWebsiteSettings();
}

// ============================================================
// Website theme (developer-only; deliberately NOT part of WEBSITE_FIELDS,
// so the normal "Website control" save can never change it)
// ============================================================
const THEME_KEY = "site_theme";           // "normal" | "winter" | "christmas"
const SNOW_KEY  = "site_theme_snow";      // "off" | "light" | "normal" | "heavy"
const Festivals = require("../config/festival.themes");
const THEMES = ["normal", ...Festivals.IDS];   // normal + winter + christmas + every festival in config/festival.themes.js
const SNOW_LEVELS = ["off", "light", "normal", "heavy"];

async function getTheme() {
  const [rows] = await db.execute(
    `SELECT setting_key, setting_value, updated_at, updated_by FROM site_settings WHERE setting_key IN (?, ?)`,
    [THEME_KEY, SNOW_KEY]
  );
  const map = {}; let at = null, by = null;
  for (const r of rows) {
    map[r.setting_key] = r.setting_value;
    if (!at || new Date(r.updated_at) > new Date(at)) { at = r.updated_at; by = r.updated_by; }
  }
  return {
    theme: THEMES.includes(map[THEME_KEY]) ? map[THEME_KEY] : "normal",
    snow: SNOW_LEVELS.includes(map[SNOW_KEY]) ? map[SNOW_KEY] : "normal",
    updated_at: at,
    updated_by: by,
  };
}

async function setTheme({ theme, snow }, updatedBy = null) {
  const put = (key, value) => db.execute(
    `INSERT INTO site_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
    [key, String(value), updatedBy]
  );
  if (typeof theme !== "undefined") {
    if (!THEMES.includes(theme)) throw Object.assign(new Error("theme must be one of: " + THEMES.join(", ")), { status: 400 });
    await put(THEME_KEY, theme);
  }
  if (typeof snow !== "undefined") {
    if (!SNOW_LEVELS.includes(snow)) throw Object.assign(new Error("snow must be one of: " + SNOW_LEVELS.join(", ")), { status: 400 });
    await put(SNOW_KEY, snow);
  }
  invalidatePublicCache();
  invalidateAppCache();
  return getTheme();
}

// ============================================================
// Mobile app theme + app icon (developer-only, like the website theme)
//   app_theme_mode : "same" (follow the website theme) | "manual"
//   app_theme      : used when mode = manual
//   app_theme_snow : snow level when mode = manual
//   app_icon       : launcher icon the app switches to (icons are bundled inside the app build)
//   app_theme_message : optional greeting shown once in the app (max 80 chars)
// ============================================================
const APP_MODE_KEY = "app_theme_mode", APP_THEME_KEY = "app_theme", APP_SNOW_KEY = "app_theme_snow", APP_ICON_KEY = "app_icon", APP_MSG_KEY = "app_theme_message";
const APP_MODES = ["same", "manual"];
// "default" = the normal icon, "auto" = the icon that matches the current theme (falls back to default), or any theme id.
// One icon per theme id is bundled in the app build (tools/generate_seasonal_icons.py).
const APP_ICONS = ["default", "auto", ...Festivals.IDS];
const APP_KEYS = [APP_MODE_KEY, APP_THEME_KEY, APP_SNOW_KEY, APP_ICON_KEY, APP_MSG_KEY];
const djb2 = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const greetingFor = (theme) => (Festivals.BY_ID[theme] && Festivals.BY_ID[theme].greeting) || "";

async function getAppTheme() {
  const [rows] = await db.execute(
    `SELECT setting_key, setting_value, updated_at, updated_by FROM site_settings WHERE setting_key IN (?, ?, ?, ?, ?)`, APP_KEYS);
  const map = {}; let at = null, by = null;
  for (const r of rows) {
    map[r.setting_key] = r.setting_value;
    if (!at || new Date(r.updated_at) > new Date(at)) { at = r.updated_at; by = r.updated_by; }
  }
  return {
    mode: APP_MODES.includes(map[APP_MODE_KEY]) ? map[APP_MODE_KEY] : "same",
    theme: THEMES.includes(map[APP_THEME_KEY]) ? map[APP_THEME_KEY] : "normal",
    snow: SNOW_LEVELS.includes(map[APP_SNOW_KEY]) ? map[APP_SNOW_KEY] : "normal",
    icon: APP_ICONS.includes(map[APP_ICON_KEY]) ? map[APP_ICON_KEY] : "default",
    message: map[APP_MSG_KEY] == null ? "" : String(map[APP_MSG_KEY]),
    updated_at: at, updated_by: by,
  };
}

async function setAppTheme({ mode, theme, snow, icon, message }, updatedBy = null) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  const put = (key, value) => db.execute(
    `INSERT INTO site_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`, [key, String(value), updatedBy]);
  if (typeof mode !== "undefined") { if (!APP_MODES.includes(mode)) throw bad("mode must be one of: " + APP_MODES.join(", ")); await put(APP_MODE_KEY, mode); }
  if (typeof theme !== "undefined") { if (!THEMES.includes(theme)) throw bad("theme must be one of: " + THEMES.join(", ")); await put(APP_THEME_KEY, theme); }
  if (typeof snow !== "undefined") { if (!SNOW_LEVELS.includes(snow)) throw bad("snow must be one of: " + SNOW_LEVELS.join(", ")); await put(APP_SNOW_KEY, snow); }
  if (typeof icon !== "undefined") { if (!APP_ICONS.includes(icon)) throw bad("icon must be one of: " + APP_ICONS.join(", ")); await put(APP_ICON_KEY, icon); }
  if (typeof message !== "undefined") { const m = String(message ?? "").trim(); if (m.length > 80) throw bad("The greeting must be 80 characters or fewer."); await put(APP_MSG_KEY, m); }
  invalidateAppCache();
  return getAppTheme();
}

let _appCache = { at: 0, data: null };
function invalidateAppCache() { _appCache = { at: 0, data: null }; }

/** What the mobile app downloads. Cached 15 s in memory; cleared on every save (app or website theme). Fails open to "normal". */
async function getPublicAppConfig(baseUrl = "") {
  if (_appCache.data && Date.now() - _appCache.at < 15000) return _appCache.data;
  const a = await getAppTheme();
  let theme = a.theme, snow = a.snow;
  if (a.mode === "same") { const w = await getTheme(); theme = w.theme; snow = w.snow; }
  const assets = baseUrl ? { garland: `${baseUrl}/garland.png`, frost: `${baseUrl}/frost.png` } : {};
  // "auto" -> the icon of the current theme; the app only ever receives a concrete icon name
  const icon = a.icon === "auto" ? (theme !== "normal" ? theme : "default") : a.icon;
  const data = {
    theme, snow, icon, mode: a.mode,
    def: Festivals.publicDef(theme),   // palette / particles / decoration for festival themes (null for normal)
    banner: { text: a.message || greetingFor(theme) },
    assets,
    version: String(a.updated_at ? new Date(a.updated_at).getTime() : 0) + "-" + theme + "-" + snow + "-" + icon + "-" + djb2(JSON.stringify(Festivals.publicDef(theme) || "") + (a.message || "")),
    server_time: Date.now(),
  };
  _appCache = { at: Date.now(), data };
  return data;
}

// Tiny in-memory cache so the public site never hammers the database.
let _publicCache = { at: 0, data: null };
function invalidatePublicCache() { _publicCache = { at: 0, data: null }; }

async function getPublicConfig() {
  if (_publicCache.data && Date.now() - _publicCache.at < 15000) return _publicCache.data;
  const { settings } = await getWebsiteSettings();
  let themeCfg = { theme: "normal", snow: "normal" };
  try { const t = await getTheme(); themeCfg = { theme: t.theme, snow: t.snow }; } catch (_) { /* fail open: normal theme */ }
  const data = {
    theme: themeCfg.theme,
    theme_snow: themeCfg.snow,
    theme_def: Festivals.publicDef(themeCfg.theme),   // palette + effects for festival themes (the website draws them generically)
    site_name: settings.site_name,
    site_tagline: settings.site_tagline,
    contact: {
      phone: settings.contact_phone,
      whatsapp: settings.contact_whatsapp,
      email: settings.contact_email,
      address: settings.contact_address,
    },
    social: { instagram: settings.social_instagram, facebook: settings.social_facebook },
    announcement: {
      enabled: settings.announcement_enabled && !!settings.announcement_text,
      text: settings.announcement_text,
      link: settings.announcement_link,
      type: settings.announcement_type || "info",
    },
    maintenance: { enabled: settings.maintenance_mode, message: settings.maintenance_message },
    features: {
      chatbot: settings.show_chatbot,
      reviews: settings.show_reviews,
      stats: settings.show_stats,
    },
  };
  _publicCache = { at: Date.now(), data };
  return data;
}

module.exports = {
  KEYS,
  WEBSITE_FIELDS,
  getAllSettings,
  updateManualStats,
  getWebsiteSettings,
  validateWebsitePatch,
  updateWebsiteSettings,
  getPublicConfig,
  invalidatePublicCache,
  getTheme,
  setTheme,
  THEMES,
  SNOW_LEVELS,
  getAppTheme,
  setAppTheme,
  getPublicAppConfig,
  invalidateAppCache,
  APP_ICONS,
  APP_MODES,
};
