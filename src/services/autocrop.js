/**
 * Finds the edges of a photographed document. Pure JavaScript on raw RGBA pixels (no OpenCV).
 *
 * It is deliberately cautious: a wrong automatic crop can hide information, so whenever the picture
 * is ambiguous it returns { corners: null, reason } and the photo is left exactly as uploaded.
 * The admin can always crop by hand.
 *
 * Corners are returned as fractions of the image (0..1), ordered TL, TR, BR, BL.
 */
const WORK = 600;           // detection runs on a copy whose longest side is this
const MARGIN = 0.006;       // extra breathing room added around the detected edges

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Luma plus boosted chroma: separates coloured cards from grey / white tables better than raw RGB. */
const toColor = (d, n) => {
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        out[i * 3] = y * 0.8;
        out[i * 3 + 1] = (b - y) * 0.9;
        out[i * 3 + 2] = (r - y) * 0.9;
    }
    return out;
};

const blur = (src, w, h) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
        let s = 0, k = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s += src[(yy * w + xx) * 3 + c]; k++; }
        }
        out[(y * w + x) * 3 + c] = s / k;
    }
    return out;
};

/** k-means over the outer ring of the photo = the colours of the table / floor / bed behind it. */
const backgroundModel = (col, w, h) => {
    const ring = Math.max(3, Math.round(Math.min(w, h) * 0.025));
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x < ring || y < ring || x >= w - ring || y >= h - ring) {
            if ((x + y) % 2 === 0) { const i = (y * w + x) * 3; pts.push([col[i], col[i + 1], col[i + 2]]); }
        }
    }
    const sorted = [...pts].sort((a, b) => a[0] - b[0]);
    let centers = [0.1, 0.37, 0.63, 0.9].map((q) => sorted[Math.floor(q * (sorted.length - 1))].slice());
    for (let it = 0; it < 8; it++) {
        const sum = centers.map(() => [0, 0, 0, 0]);
        for (const p of pts) {
            let best = 0, bd = Infinity;
            centers.forEach((c, k) => { const d = dist(p, c); if (d < bd) { bd = d; best = k; } });
            const s = sum[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
        }
        centers = centers.map((c, k) => (sum[k][3] ? [sum[k][0] / sum[k][3], sum[k][1] / sum[k][3], sum[k][2] / sum[k][3]] : c));
    }
    const spread = pts.map((p) => Math.min(...centers.map((c) => dist(p, c)))).sort((a, b) => a - b);
    return { centers, noise: spread[Math.floor(spread.length * 0.97)] };
};

const morph = (mask, w, h, r, grow) => {
    // separable max / min filter
    const pass = (src, horizontal) => {
        const out = new Uint8Array(src.length);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let v = grow ? 0 : 1;
            for (let d = -r; d <= r; d++) {
                const xx = horizontal ? Math.min(w - 1, Math.max(0, x + d)) : x;
                const yy = horizontal ? y : Math.min(h - 1, Math.max(0, y + d));
                if (grow ? src[yy * w + xx] : !src[yy * w + xx]) { v = grow ? 1 : 0; break; }
            }
            out[y * w + x] = v;
        }
        return out;
    };
    return pass(pass(mask, true), false);
};

/** Anything enclosed by foreground is foreground too (white areas inside a card). */
const fillHoles = (mask, w, h) => {
    const outside = new Uint8Array(w * h), stack = [];
    const push = (i) => { if (!mask[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i / w) | 0;
        if (x > 0) push(i - 1);
        if (x < w - 1) push(i + 1);
        if (y > 0) push(i - w);
        if (y < h - 1) push(i + w);
    }
    return Uint8Array.from(outside, (o) => (o ? 0 : 1));
};

const components = (mask, w, h) => {
    const label = new Int32Array(w * h), sizes = [0];
    for (let s = 0; s < w * h; s++) {
        if (!mask[s] || label[s]) continue;
        const id = sizes.length, stack = [s];
        label[s] = id;
        let n = 0;
        while (stack.length) {
            const i = stack.pop(), x = i % w, y = (i / w) | 0;
            n++;
            for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
                if (j >= 0 && mask[j] && !label[j]) { label[j] = id; stack.push(j); }
            }
        }
        sizes.push(n);
    }
    return { label, sizes };
};

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

const convexHull = (pts) => {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list) => {
        const out = [];
        for (const p of list) {
            while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
            out.push(p);
        }
        out.pop();
        return out;
    };
    return half(pts).concat(half([...pts].reverse()));
};

const lineMeet = (a, b, c, d) => {
    const den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
    if (Math.abs(den) < 1e-9) return null;
    const t = ((a[0] - c[0]) * (c[1] - d[1]) - (a[1] - c[1]) * (c[0] - d[0])) / den;
    return { p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], t };
};

/** Reduce the hull to 4 sides by dropping, one at a time, the side that costs the least extra area. */
const toQuad = (hull) => {
    const pts = hull.slice();
    while (pts.length > 4) {
        const n = pts.length;
        let best = null;
        for (let i = 0; i < n; i++) {
            const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n], d = pts[(i + 2) % n];
            const m = lineMeet(a, b, d, c);
            if (!m || m.t < 1) continue; // neighbours must meet beyond the removed side
            const area = Math.abs(cross(b, c, m.p)) / 2;
            if (!best || area < best.area) best = { area, i, p: m.p };
        }
        if (!best) return null;
        pts[best.i] = best.p;
        pts.splice((best.i + 1) % n, 1);
    }
    return pts.length === 4 ? pts : null;
};

const polyArea = (q) => q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0) / 2;

/** TL, TR, BR, BL (clockwise on screen). */
const orderQuad = (q) => {
    const pts = polyArea(q) < 0 ? q.slice().reverse() : q.slice();
    let start = 0;
    pts.forEach((p, i) => { if (p[0] + p[1] < pts[start][0] + pts[start][1]) start = i; });
    return [0, 1, 2, 3].map((k) => pts[(start + k) % 4]);
};

const angleAt = (a, b, c) => {
    const u = [a[0] - b[0], a[1] - b[1]], v = [c[0] - b[0], c[1] - b[1]];
    return (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1)))) * 180) / Math.PI;
};

const inQuad = (q, x, y) => q.every((a, i) => cross(a, q[(i + 1) % 4], [x, y]) >= 0);

const no = (reason) => ({ corners: null, reason });

/** @param {{data: Uint8Array|Uint8ClampedArray, width: number, height: number}} img already downscaled to <= WORK */
const detectDocument = ({ data, width: w, height: h }) => {
    if (w < 80 || h < 80) return no("The picture is too small to detect edges.");
    const col = blur(toColor(data, w * h), w, h);
    const at = (x, y) => { const i = (y * w + x) * 3; return [col[i], col[i + 1], col[i + 2]]; };
    const bg = backgroundModel(col, w, h);
    const limit = Math.max(16, bg.noise * 1.35);

    const raw = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const p = [col[i * 3], col[i * 3 + 1], col[i * 3 + 2]];
        raw[i] = bg.centers.every((c) => dist(p, c) > limit) ? 1 : 0;
    }
    let mask = morph(morph(raw, w, h, 3, true), w, h, 3, false); // close
    mask = fillHoles(mask, w, h);
    mask = morph(morph(mask, w, h, 2, false), w, h, 2, true);    // open

    const { label, sizes } = components(mask, w, h);
    if (sizes.length < 2) return no("No clear document edge was found.");
    let big = 1;
    for (let i = 2; i < sizes.length; i++) if (sizes[i] > sizes[big]) big = i;
    if (sizes[big] < w * h * 0.1) return no("No clear document edge was found.");
    if (sizes.some((s, i) => i > 0 && i !== big && s > sizes[big] * 0.12)) return no("There is more than one item in the picture.");

    const boundary = [];
    for (let y = 0; y < h; y++) {
        let first = -1, last = -1;
        for (let x = 0; x < w; x++) if (label[y * w + x] === big) { if (first < 0) first = x; last = x; }
        if (first >= 0) boundary.push([first, y], [first, y + 1], [last + 1, y], [last + 1, y + 1]);
    }
    let quad = toQuad(convexHull(boundary));
    if (!quad) return no("The shape in the picture is not a rectangle.");
    quad = orderQuad(quad);

    const area = polyArea(quad);
    if (sizes[big] / area < 0.93) return no("The shape in the picture is not a clean rectangle.");
    if (area > w * h * 0.9) return no("The document already fills the picture.");
    for (let i = 0; i < 4; i++) {
        const ang = angleAt(quad[(i + 3) % 4], quad[i], quad[(i + 1) % 4]);
        if (ang < 62 || ang > 118) return no("The detected corners are too skewed to trust.");
        const p = quad[i];
        if (p[0] < -w * 0.02 || p[1] < -h * 0.02 || p[0] > w * 1.02 || p[1] > h * 1.02) return no("A corner of the document is outside the picture.");
    }
    const touching = [(p) => p[0] <= 2, (p) => p[1] <= 2, (p) => p[0] >= w - 3, (p) => p[1] >= h - 3]
        .filter((f) => quad.some(f)).length;
    if (touching > 1) return no("The document runs off the edge of the picture.");

    // Every side has to be a real edge: background just outside, something else just inside.
    for (let i = 0; i < 4; i++) {
        const a = quad[i], b = quad[(i + 1) % 4];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const nx = (b[1] - a[1]) / len, ny = -(b[0] - a[0]) / len; // outward
        let good = 0, total = 0;
        for (let t = 0.08; t <= 0.921; t += 0.02) {
            const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
            const ix = Math.round(x - nx * 5), iy = Math.round(y - ny * 5), ox = Math.round(x + nx * 5), oy = Math.round(y + ny * 5);
            if (ix < 0 || iy < 0 || ix >= w || iy >= h || ox < 0 || oy < 0 || ox >= w || oy >= h) continue;
            total++;
            const outsideIsBg = bg.centers.some((c) => dist(at(ox, oy), c) <= limit);
            if (outsideIsBg && dist(at(ix, iy), at(ox, oy)) > limit * 0.75) good++;
        }
        if (total < 10 || good / total < 0.8) return no("One side of the document has no clear edge.");
    }

    // Nothing that looks like content may be left outside the crop.
    const centre = quad.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
    const grown = quad.map((p) => [centre[0] + (p[0] - centre[0]) * 1.05, centre[1] + (p[1] - centre[1]) * 1.05]);
    let outside = 0, content = 0, sharp = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        if (inQuad(grown, x, y)) continue;
        outside++;
        if (raw[y * w + x]) content++;
        const l = (xx, yy) => col[(yy * w + xx) * 3];
        if (Math.abs(l(x + 1, y) - l(x - 1, y)) + Math.abs(l(x, y + 1) - l(x, y - 1)) > 45) sharp++;
    }
    if (outside > 200) {
        if (content / outside > 0.04) return no("There is something else around the document.");
        // On a plain background, sharp strokes outside the box are usually printed text.
        if (bg.noise < 8 && sharp / outside > 0.002) return no("There may be text outside the detected area.");
    }

    const pad = Math.max(w, h) * MARGIN;
    const corners = quad.map((p) => {
        const dx = p[0] - centre[0], dy = p[1] - centre[1];
        const x = p[0] + Math.sign(dx) * pad, y = p[1] + Math.sign(dy) * pad;
        return [Math.min(1, Math.max(0, x / w)), Math.min(1, Math.max(0, y / h))];
    });
    return { corners, reason: null };
};

module.exports = { detectDocument, orderQuad, WORK };
