/**
 * PG city (idempotent, runs automatically). Adds pgs.city as an optional column.
 * Existing PGs are NOT filled in: an admin chooses each PG's city in PG Management.
 */
const db = require("./db");

let ready = null;

const ensurePgCitySchema = () => {
    if (!ready) {
        ready = (async () => {
            const [rows] = await db.query(
                `SELECT COUNT(*) AS c FROM information_schema.columns
                  WHERE table_schema = DATABASE() AND table_name = 'pgs' AND column_name = 'city'`
            );
            if (!Number(rows[0].c)) {
                try { await db.query(`ALTER TABLE pgs ADD COLUMN city VARCHAR(80) NULL AFTER location`); }
                catch (e) { if (e.code !== "ER_DUP_FIELDNAME") throw e; }
            }
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
};

module.exports = ensurePgCitySchema;
