/**
 * Festival / seasonal themes - the single source of truth for BOTH the public website and the mobile app.
 *
 *  - The Developer console lists these; the developer picks one for the website and (same or different) for the app.
 *  - The public APIs (/api/public/site-config and /api/public/app-config) send the chosen theme's definition, so the
 *    website (js/festival.js + css/festival.css) and the app (SeasonalOverlay) draw any festival from this data.
 *    Changing a colour or greeting here only needs a backend restart - no website or app release.
 *  - Launcher icons are the one thing that must ship inside the app build (one icon per theme id, see
 *    livinkey-app/tools/generate_seasonal_icons.py).
 *
 * Palette (used on the website as CSS variables, in the app as the colour scheme):
 *   a     accent      light / mid tone, dark text is readable on it (buttons, highlights)
 *   d     deep        dark tone, readable as text on `paper`, white text readable on it (links, hover, headings accent)
 *   paper page background tint      alt  alternate section background
 *   ink   main text                 soft secondary text
 * particles.type : snow | petals | sparkle | confetti | hearts | leaves | embers | powder | kites | lanterns
 * decor.type     : bunting | marigold | lights | lanterns | crescents | hearts   (hangs under the header / top of the app)
 * dates          : approximate dates (movable festivals follow the lunar calendar / moon sighting - confirm before use)
 *
 * "winter" and "christmas" keep their original hand-built website designs (native: true); they are listed here so the
 * console, the icons and the app know about them.
 */

const f = (id, label, group, emoji, greeting, pal, particles, decor, dates, blurb) => ({ id, label, group, emoji, greeting, pal, particles, decor, dates, blurb, native: false });

const FESTIVALS = [
    // ------------------------------------------------------------------ the two original designs
    { id: "winter", label: "Winter", group: "Season", emoji: "❄️", greeting: "Stay warm this winter from all of us at Livinkey", native: true, dates: {}, blurb: "Icy blue look with falling snow." },
    { id: "christmas", label: "Christmas / New Year", group: "Global", emoji: "🎄", greeting: "Merry Christmas & Happy New Year from Livinkey!", native: true, dates: { 2026: "12-25", 2027: "12-25" }, blurb: "Pine, cranberry and gold with garland, lights and snow." },

    // ------------------------------------------------------------------ festivals (in calendar order)
    f("newyear", "New Year", "Global", "🎆", "Happy New Year! Wishing you a bright and joyful year ahead",
        { a: "#F2C14E", d: "#7A5200", paper: "#FBF9F3", alt: "#F3EEDF", ink: "#14110A", soft: "#4A4231" },
        { type: "confetti", colors: ["#F2C14E", "#E4572E", "#2E86AB", "#B83280", "#3DBB5B"] },
        { type: "lights", colors: ["#F2C14E", "#E4572E", "#2E86AB", "#B83280"] },
        { 2026: "01-01", 2027: "01-01" }, "Gold and confetti with fairy lights."),
    f("lohri", "Lohri", "India", "🔥", "Happy Lohri! Warmth, joy and good harvest to you and your family",
        { a: "#F28C28", d: "#A23E00", paper: "#FFF8F0", alt: "#FCEBD9", ink: "#2B1408", soft: "#5C3A24" },
        { type: "embers", colors: ["#FF7A1A", "#FFB703", "#E63946"] },
        { type: "bunting", colors: ["#F28C28", "#E63946", "#FFB703", "#7B2CBF"] },
        { 2026: "01-13", 2027: "01-13" }, "Bonfire embers and phulkari-coloured bunting."),
    f("sankranti", "Makar Sankranti / Pongal", "India", "🪁", "Happy Makar Sankranti & Pongal! May your year soar high",
        { a: "#35B4F0", d: "#0B6FA8", paper: "#F5FBFF", alt: "#E3F3FC", ink: "#0D2233", soft: "#3D586B" },
        { type: "kites", colors: ["#FF5252", "#FFC107", "#7C4DFF", "#00C853", "#FF6F00"] },
        { type: "bunting", colors: ["#FFC107", "#FF5252", "#7C4DFF", "#00C853"] },
        { 2026: "01-14", 2027: "01-14" }, "Colourful kites drifting across a sky-blue page."),
    f("republic", "Republic Day", "India", "🇮🇳", "Happy Republic Day! Jai Hind",
        { a: "#FF9933", d: "#0D6B06", paper: "#FFFDF8", alt: "#FFF1DE", ink: "#0B1F44", soft: "#3A4A6B" },
        { type: "confetti", colors: ["#FF9933", "#138808", "#0B3D91"] },
        { type: "bunting", colors: ["#FF9933", "#FFFFFF", "#138808"] },
        { 2026: "01-26", 2027: "01-26" }, "Saffron, white and green bunting."),
    f("valentine", "Valentine's Day", "Global", "💖", "Happy Valentine's Day! Spread the love",
        { a: "#FF7A9C", d: "#B0123F", paper: "#FFF7F9", alt: "#FFE6EC", ink: "#2B0A14", soft: "#6B3345" },
        { type: "hearts", colors: ["#FF5C85", "#FF8FAB", "#E63946"] },
        { type: "hearts", colors: ["#FF5C85", "#FF8FAB", "#E63946", "#FFB3C7"] },
        { 2026: "02-14", 2027: "02-14" }, "Floating hearts and a heart garland."),
    f("shivratri", "Maha Shivratri", "India", "🔱", "Har Har Mahadev! Wishing you a blessed Maha Shivratri",
        { a: "#8FA8FF", d: "#2D3A9E", paper: "#F6F7FF", alt: "#E7EAFB", ink: "#0E1233", soft: "#424A7A" },
        { type: "sparkle", colors: ["#6F86F5", "#B39DFF", "#FFD166"] },
        { type: "crescents", colors: ["#B8C4FF", "#FFD166"] },
        { 2026: "02-15", 2027: "03-06" }, "Moonlit indigo with twinkling stars."),
    f("ramadan", "Ramadan", "Islamic", "🌙", "Ramadan Mubarak! Wishing you peace and blessings",
        { a: "#3FBF8F", d: "#0B6B4F", paper: "#F6FCF9", alt: "#E2F4EC", ink: "#07261C", soft: "#36594D" },
        { type: "sparkle", colors: ["#E0A91E", "#2FA37E", "#F2D16B"] },
        { type: "lanterns", colors: ["#E0A91E", "#2FA37E", "#F2D16B"] },
        { 2026: "02-19", 2027: "02-08" }, "Emerald and gold with hanging lanterns."),
    f("holi", "Holi", "India", "🎨", "Happy Holi! May your life be full of colour",
        { a: "#FF5FB0", d: "#A3106B", paper: "#FFFAFD", alt: "#FDEBF6", ink: "#2A0A22", soft: "#6A3A5C" },
        { type: "powder", colors: ["#FF2E93", "#FFD60A", "#00B4D8", "#7CDB3F", "#9B5DE5", "#FF7A00"] },
        { type: "bunting", colors: ["#FF2E93", "#FFD60A", "#00B4D8", "#7CDB3F", "#9B5DE5"] },
        { 2026: "03-04", 2027: "03-22" }, "Drifting colour powder and bright bunting."),
    f("eid", "Eid", "Islamic", "🕌", "Eid Mubarak! Wishing you joy, peace and happiness",
        { a: "#E9B949", d: "#5A3DA0", paper: "#FBF9FF", alt: "#EFEAFB", ink: "#1B1033", soft: "#4D4270" },
        { type: "sparkle", colors: ["#E9B949", "#8A6FE0", "#F7E3A1"] },
        { type: "crescents", colors: ["#E9B949", "#8A6FE0"] },
        { 2026: "03-21", 2027: "03-10" }, "Gold and violet with hanging crescents and stars."),
    f("easter", "Easter", "Global", "🐣", "Happy Easter! Wishing you a season of new beginnings",
        { a: "#C3A6F5", d: "#6B3FB5", paper: "#FDFBFF", alt: "#F2ECFC", ink: "#231638", soft: "#54456E" },
        { type: "petals", colors: ["#FFB3C7", "#B8E0D2", "#FFE29A", "#C7B8F5"] },
        { type: "bunting", colors: ["#FFB3C7", "#B8E0D2", "#FFE29A", "#C7B8F5"] },
        { 2026: "04-05", 2027: "03-28" }, "Soft pastels and drifting petals."),
    f("baisakhi", "Baisakhi", "India", "🌾", "Happy Baisakhi! Wishing you a golden harvest and happiness",
        { a: "#F6B21B", d: "#8F5B00", paper: "#FFFBF0", alt: "#FBF0D0", ink: "#2B2005", soft: "#5E4B1D" },
        { type: "petals", colors: ["#F6B21B", "#E8871E", "#FFD76A"] },
        { type: "bunting", colors: ["#F6B21B", "#E8871E", "#2F6DB5", "#D62839"] },
        { 2026: "04-14", 2027: "04-14" }, "Golden harvest tones."),
    f("independence", "Independence Day", "India", "🇮🇳", "Happy Independence Day! Jai Hind",
        { a: "#3DBB5B", d: "#0D6B06", paper: "#F8FFF7", alt: "#E4F6E1", ink: "#0B1F44", soft: "#3A4A6B" },
        { type: "confetti", colors: ["#FF9933", "#138808", "#0B3D91", "#FFFFFF"] },
        { type: "bunting", colors: ["#FF9933", "#FFFFFF", "#138808"] },
        { 2026: "08-15", 2027: "08-15" }, "Tricolour bunting and confetti."),
    f("rakhi", "Raksha Bandhan", "India", "🧵", "Happy Raksha Bandhan! Celebrating the bond of love",
        { a: "#F2506E", d: "#A81D3D", paper: "#FFF8F6", alt: "#FDE9E5", ink: "#2B0F14", soft: "#6A3A40" },
        { type: "petals", colors: ["#F2506E", "#F5B642", "#FF8A5B"] },
        { type: "marigold", colors: ["#F5B642", "#F2506E", "#FF8A5B"] },
        { 2026: "08-28", 2027: "08-17" }, "Rose and gold with a flower garland."),
    f("onam", "Onam", "India", "🌼", "Happy Onam! Wishing you prosperity and joy",
        { a: "#F2B705", d: "#1E7A3A", paper: "#FFFCF2", alt: "#F6F0D5", ink: "#17250F", soft: "#46583A" },
        { type: "petals", colors: ["#F2B705", "#E8590C", "#7CC242", "#FF8FAB"] },
        { type: "marigold", colors: ["#F2B705", "#E8590C", "#7CC242"] },
        { 2026: "08-26", 2027: "09-12" }, "Pookalam flower colours."),
    f("janmashtami", "Janmashtami", "India", "🦚", "Happy Janmashtami! Jai Shri Krishna",
        { a: "#3FB6C8", d: "#145A8C", paper: "#F4FAFD", alt: "#E1F1F7", ink: "#0A2233", soft: "#3A5668" },
        { type: "sparkle", colors: ["#3FB6C8", "#F2C14E", "#2E5BFF"] },
        { type: "lights", colors: ["#F2C14E", "#3FB6C8", "#2E5BFF"] },
        { 2026: "09-04", 2027: "08-25" }, "Peacock blue and gold."),
    f("ganesh", "Ganesh Chaturthi", "India", "🕉️", "Ganpati Bappa Morya! Happy Ganesh Chaturthi",
        { a: "#FF8A3D", d: "#B23A00", paper: "#FFF8F2", alt: "#FDE9D8", ink: "#2E1306", soft: "#644125" },
        { type: "petals", colors: ["#FF8A3D", "#FFC83D", "#E63946"] },
        { type: "marigold", colors: ["#FF8A3D", "#FFC83D", "#E63946"] },
        { 2026: "09-14", 2027: "09-04" }, "Marigold garland and saffron petals."),
    f("navratri", "Navratri / Durga Puja", "India", "💃", "Happy Navratri! May the nine nights bring you joy",
        { a: "#F04E98", d: "#A10E5B", paper: "#FFF8FB", alt: "#FDE8F3", ink: "#2A0A1D", soft: "#653552" },
        { type: "confetti", colors: ["#F04E98", "#FF9F1C", "#7B2CBF", "#2EC4B6", "#FFD60A"] },
        { type: "bunting", colors: ["#F04E98", "#FF9F1C", "#7B2CBF", "#2EC4B6", "#FFD60A"] },
        { 2026: "10-11", 2027: "10-01" }, "Garba colours - magenta, orange, violet and teal."),
    f("dussehra", "Dussehra", "India", "🏹", "Happy Dussehra! May good always triumph",
        { a: "#FF7A1A", d: "#A33A00", paper: "#FFF8F0", alt: "#FDE8D2", ink: "#2A1005", soft: "#5E3A20" },
        { type: "embers", colors: ["#FF7A1A", "#FFC300", "#E63946"] },
        { type: "bunting", colors: ["#FF7A1A", "#E63946", "#FFC300"] },
        { 2026: "10-20", 2027: "10-10" }, "Fiery orange with glowing embers."),
    f("halloween", "Halloween", "Global", "🎃", "Happy Halloween! Have a spooky good time",
        { a: "#FF8A1F", d: "#5B2A86", paper: "#FFF9F2", alt: "#F4E9F7", ink: "#1C0F24", soft: "#4D3A59" },
        { type: "leaves", colors: ["#FF8A1F", "#7B2CBF", "#C2410C"] },
        { type: "bunting", colors: ["#FF8A1F", "#7B2CBF", "#1C0F24"] },
        { 2026: "10-31", 2027: "10-31" }, "Orange and purple."),
    f("diwali", "Diwali", "India", "🪔", "Happy Diwali! May your home glow with joy and light",
        { a: "#F7A81B", d: "#9A3B00", paper: "#FFFAF0", alt: "#FCEBC8", ink: "#2B1405", soft: "#603A1C" },
        { type: "embers", colors: ["#FFB300", "#FF6D00", "#FFD54F"] },
        { type: "lights", colors: ["#FFC107", "#FF7043", "#E91E63", "#7E57C2"] },
        { 2026: "11-08", 2027: "10-29" }, "Golden diya glow, sparks and string lights."),
    f("gurpurab", "Gurpurab (Guru Nanak Jayanti)", "India", "🙏", "Happy Gurpurab! Waheguru Ji Ka Khalsa, Waheguru Ji Ki Fateh",
        { a: "#F5A524", d: "#1D4F91", paper: "#FFFCF5", alt: "#FBF0DA", ink: "#0C1B38", soft: "#3B4A6B" },
        { type: "sparkle", colors: ["#F5A524", "#1D4F91", "#F7D774"] },
        { type: "bunting", colors: ["#F5A524", "#1D4F91"] },
        { 2026: "11-24", 2027: "11-14" }, "Saffron and blue, like the Nishan Sahib."),
];

const BY_ID = Object.fromEntries(FESTIVALS.map((t) => [t.id, t]));
const IDS = FESTIVALS.map((t) => t.id);

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, t) => { const A = hex2rgb(a), B = hex2rgb(b); return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join(""); };

/** What the clients receive. Native themes (winter / christmas) carry no palette: clients keep their own design. */
const publicDef = (id) => {
    const t = BY_ID[id];
    if (!t) return null;
    const base = { id: t.id, label: t.label, emoji: t.emoji, greeting: t.greeting, native: !!t.native };
    if (t.native) return base;
    return {
        ...base,
        pal: { ...t.pal, dark: mixHex(t.pal.d, "#000000", 0.9), darkAlt: mixHex(t.pal.d, "#000000", 0.82) }, // dark tints for the app
        particles: t.particles,
        decor: t.decor,
    };
};

/** Everything the developer console needs to draw its pickers (no palette needed beyond the swatch colours). */
const consoleList = () => FESTIVALS.map((t) => ({
    id: t.id, label: t.label, group: t.group, emoji: t.emoji, blurb: t.blurb, native: !!t.native, dates: t.dates || {},
    swatch: t.native ? (t.id === "winter" ? ["#7DBBEA", "#256BA6"] : ["#C8312B", "#1F5A38"]) : [t.pal.a, t.pal.d],
}));

module.exports = { FESTIVALS, IDS, BY_ID, publicDef, consoleList, mixHex };
