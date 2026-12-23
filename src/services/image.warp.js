/**
 * Cuts a four-cornered area out of an image and straightens it (perspective correction), then
 * optionally turns it in 90-degree steps. A plain rectangle is just a normal crop.
 */
const MAX_SIDE = 3200;

const solve = (A, b) => {
    const n = b.length;
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
        [A[c], A[p]] = [A[p], A[c]];
        [b[c], b[p]] = [b[p], b[c]];
        for (let r = c + 1; r < n; r++) {
            const f = A[r][c] / A[c][c];
            for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
            b[r] -= f * b[c];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = b[r];
        for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
        x[r] = s / A[r][r];
    }
    return x;
};

/** corners: [[x,y] x4] as fractions, TL TR BR BL. Throws a readable error when they are unusable. */
const validateCorners = (corners) => {
    const ok = Array.isArray(corners) && corners.length === 4 &&
        corners.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= -0.001 && v <= 1.001));
    if (!ok) throw new Error("Invalid crop area.");
    for (let i = 0; i < 4; i++) {
        const a = corners[i], b = corners[(i + 1) % 4], c = corners[(i + 2) % 4];
        if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) <= 1e-6) {
            throw new Error("The crop corners cross each other. Please adjust them.");
        }
    }
    return corners.map((p) => p.map((v) => Math.min(1, Math.max(0, v))));
};

/** src: {data,width,height} RGBA. Returns {data,width,height}. */
const warp = (src, corners, rotate = 0) => {
    const q = validateCorners(corners).map(([x, y]) => [x * src.width, y * src.height]);
    const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let W = Math.round(Math.max(len(q[0], q[1]), len(q[3], q[2])));
    let H = Math.round(Math.max(len(q[0], q[3]), len(q[1], q[2])));
    const scale = Math.min(1, MAX_SIDE / Math.max(W, H));
    W = Math.round(W * scale); H = Math.round(H * scale);
    if (W < 40 || H < 40) throw new Error("The crop area is too small.");

    // homography: output (u,v) -> source (x,y)
    const A = [], b = [];
    [[0, 0], [W, 0], [W, H], [0, H]].forEach(([u, v], i) => {
        const [x, y] = q[i];
        A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
        A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
    });
    const [a, bb, c, d, e, f, g, hh] = solve(A, b);

    const turns = ((Math.round((Number(rotate) || 0) / 90) % 4) + 4) % 4;
    const OW = turns % 2 ? H : W, OH = turns % 2 ? W : H;
    const out = new Uint8ClampedArray(OW * OH * 4);
    const s = src.data, sw = src.width, sh = src.height;

    for (let v = 0; v < H; v++) {
        for (let u = 0; u < W; u++) {
            const pu = u + 0.5, pv = v + 0.5, z = g * pu + hh * pv + 1;
            const x = Math.min(sw - 1, Math.max(0, (a * pu + bb * pv + c) / z - 0.5));
            const y = Math.min(sh - 1, Math.max(0, (d * pu + e * pv + f) / z - 0.5));
            const x0 = x | 0, y0 = y | 0, x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
            const fx = x - x0, fy = y - y0;
            const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
            const ox = turns === 0 ? u : turns === 1 ? H - 1 - v : turns === 2 ? W - 1 - u : v;
            const oy = turns === 0 ? v : turns === 1 ? u : turns === 2 ? H - 1 - v : W - 1 - u;
            const o = (oy * OW + ox) * 4;
            for (let k = 0; k < 4; k++) {
                out[o + k] = (s[i00 + k] * (1 - fx) + s[i10 + k] * fx) * (1 - fy) + (s[i01 + k] * (1 - fx) + s[i11 + k] * fx) * fy;
            }
        }
    }
    return { data: out, width: OW, height: OH };
};

module.exports = { warp, validateCorners };
