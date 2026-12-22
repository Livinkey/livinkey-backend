/**
 * Runs ONE e-FRRO read in its own process (see efrro.dates.service.js): OCR needs a few hundred MB,
 * which is handed back the moment this process exits, and a crash here can never take the API down.
 */
const { readEfrro } = require("./efrro.reader");

process.once("message", async ({ buffer, contentType, tenantName }) => {
    let reply;
    try {
        reply = { result: await readEfrro({ buffer: Buffer.from(buffer), contentType }, { tenantName }) };
    } catch (e) {
        reply = { error: e.message };
    }
    process.send(reply, () => process.exit(0));
});
