/**
 * The number that SENDS system WhatsApp messages is not read by anyone.
 * Every outgoing message says so and points people to the management number.
 */
const supportNumber = () => String(process.env.SUPPORT_WHATSAPP_NUMBER || "+91 9878383497").trim();
const digits = () => supportNumber().replace(/\D/g, "");
// The WhatsApp gateway drops the "+" sign, so messages show a tap-to-chat link instead of "+91 ...".
const chatLink = () => `https://wa.me/${digits()}`;

const noReplyNote = () =>
    `⚠️ *Please do not reply to this number.* It only sends automated messages and is not monitored. ` +
    `To reply or get help, message Livinkey here: ${chatLink()}`;

const autoReplyText = () =>
    `Thank you for your message. Please note that this is an automated number and replies here are not read.\n\n` +
    `Kindly send your message to Livinkey management so that we can help you:\n${chatLink()}`;

const withNoReply = (text) =>
    String(text || "").includes(chatLink()) ? text : `${text}\n\n${noReplyNote()}`;

/** The same notice inside the approved "custom" template ({{2}} = body, no line breaks allowed). */
const withNoReplyTemplate = (template) => {
    if (!template) return template;
    const note = ` | Do not reply to this number. Reply to Livinkey here: ${chatLink()}`;
    const add = (t) => (t.envKey === "BIGTOS_CUSTOM_TEMPLATE" && t.variables?.[2]
        ? { ...t, variables: { ...t.variables, 2: String(t.variables[2]).slice(0, 900 - note.length) + note } }
        : t);
    const out = add(template);
    return out.alternatives ? { ...out, alternatives: out.alternatives.map(add) } : out;
};

module.exports = { supportNumber, noReplyNote, autoReplyText, withNoReply, withNoReplyTemplate };
