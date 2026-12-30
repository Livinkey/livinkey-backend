/** Tidies a typed city name: trims, collapses spaces and capitalises words ("new  delhi" -> "New Delhi"). */
const cleanCity = (value) => {
    const text = String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!text) return null;
    return text.split(" ")
        .map((w) => (w === w.toLowerCase() || w === w.toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w))
        .join(" ");
};

module.exports = { cleanCity };
