/**
 * Delivery verifier – turns "Bigtos accepted it" into "it was delivered, or we escalate once".
 *
 * Every WhatsApp message that has something left to try (another number / e-mail) is parked in
 * message_deliveries with an encrypted copy of the remaining steps. This worker looks at those rows a short
 * time after sending and asks Bigtos' History API what happened (ONE call serves all due rows):
 *   ok       -> mark delivered, remember the number as a real WhatsApp, wipe the parked payload. Nothing else is sent.
 *   failed   -> send on ONCE: the tenant's other number, then e-mail (and remember "not on WhatsApp" if that was the reason).
 *   pending  -> wait.
 *   unknown  -> wait until BIGTOS_VERIFY_GIVEUP_SEC, then MESSAGING_UNVERIFIED_ACTION decides:
 *                 email_critical (default) e-mail only critical messages (OTP / credentials) that could not be confirmed
 *                 none                     leave the message as "sent"; e-mail is NOT used unless delivery is proven failed
 *                 email_all                e-mail everything that could not be confirmed (old, noisy behaviour)
 */
const db = require("../config/db");
const Delivery = require("../models/message.delivery.model");
const Message = require("../models/message.model");
const secretBox = require("../utils/secret.box");
const bigtos = require("./bigtos.client");
const history = require("./bigtos.history");
const routing = require("./whatsapp.routing");

const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
const delaySec = () => num(process.env.BIGTOS_VERIFY_DELAY_SEC, 30);
const giveUpSec = () => num(process.env.BIGTOS_VERIFY_GIVEUP_SEC, 240);
// Default "email_critical": a login/password/OTP message whose delivery could not be confirmed is also e-mailed.
const unverifiedAction = () => String(process.env.MESSAGING_UNVERIFIED_ACTION || "email_critical").toLowerCase();

let running = false;

const closeWithoutEscalation = async (d, status) => {
    await Delivery.update(d.id, { pending_chain: null, ...(status ? { status } : {}) });
};

const processRow = async (d) => {
    const messaging = require("./messaging.service"); // lazy: messaging.service does not depend on this file
    const sealed = secretBox.open(d.pending_chain);
    const v = sealed?.verify;
    if (!sealed || !v?.to) return closeWithoutEscalation(d); // nothing we can verify – drop the parked payload

    const ageSec = (Date.now() - new Date(d.updated_at).getTime()) / 1000;
    const res = await history.check({ to: v.to, text: v.text, id: d.external_id, sentAt: v.sentAt });

    if (res.state === "ok") {
        await closeWithoutEscalation(d, "delivered");
        if (d.message_id) await Message.advanceStatus(d.message_id, "delivered").catch(() => {});
        if (d.forward_id) await require("../models/maintenance.forward.model").advance(d.forward_id, "delivered").catch(() => {});
        routing.markVerified(v.to).catch(() => {});
        return;
    }
    if (res.state === "failed") {
        if (res.notOnWhatsApp) routing.markBad(v.to, "History: not on WhatsApp").catch(() => {});
        return messaging.continueAfterFailure(d, { errorMessage: "Bigtos history reports the WhatsApp message as failed" });
    }
    const giveUp = sealed.payload?.type === "otp" ? Math.min(giveUpSec(), 60) : giveUpSec(); // an OTP e-mail is useless after its 5 minutes
    if (ageSec < giveUp) return; // pending or not visible in History yet – look again next round

    // Could not confirm either way.
    console.warn(`[verifier] delivery ${d.id}: History could not confirm the WhatsApp message to ${String(v.to).slice(0, 4)}…${String(v.to).slice(-3)} after ${Math.round(ageSec)}s (action: ${unverifiedAction()}). rows read: ${res.rowCount ?? "?"}${res.error ? `, error: ${res.error}` : ""}`);
    const action = unverifiedAction();
    if (action === "email_all" || (action === "email_critical" && v.critical)) {
        return messaging.continueAfterFailure(d, { errorMessage: "Delivery could not be confirmed", emailOnly: true });
    }
    return closeWithoutEscalation(d); // stays "sent"; nothing more is sent
};

const run = async () => {
    if (running || !bigtos.isVerificationEnabled()) return 0;
    running = true;
    let n = 0;
    try {
        const [rows] = await db.execute(
            `SELECT * FROM message_deliveries
              WHERE channel = 'whatsapp' AND status IN ('sent','queued') AND pending_chain IS NOT NULL
                AND updated_at <= DATE_SUB(NOW(), INTERVAL ? SECOND)
                AND updated_at >  DATE_SUB(NOW(), INTERVAL 1 DAY)
              ORDER BY id LIMIT 50`, [delaySec()]);
        for (const d of rows) {
            try { await processRow(d); n++; }
            catch (e) { console.error("[verifier] delivery", d.id, "failed:", e.message); }
        }
    } catch (e) {
        console.error("[verifier] run failed:", e.message);
    } finally { running = false; }
    return n;
};

/** Start the background loop (every BIGTOS_VERIFY_POLL_SEC, default 15 s). Safe to run on several instances: claims are atomic. */
const start = () => {
    if (!bigtos.isVerificationEnabled()) { console.log("📨 Delivery verification is OFF (BIGTOS_VERIFY_DELIVERY=false or no API key)."); return; }
    setInterval(() => { run().catch(() => {}); }, num(process.env.BIGTOS_VERIFY_POLL_SEC, 15) * 1000).unref();
    console.log(`📨 Delivery verifier running (checks WhatsApp deliveries ${delaySec()}s after sending)`);
};

module.exports = { start, run, processRow };
