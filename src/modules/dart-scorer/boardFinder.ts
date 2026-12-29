/**
 * Finds a standard bristle board in one picture, from any reasonable angle, with nothing calibrated.
 *
 *  1. The 20 wires all point at the bull, so strong edges vote along their own direction and the votes
 *     pile up at the bull. This stays true under perspective.
 *  2. Along rays from there, the red/green signal gives candidate ring edges; RANSAC fits the double ring's ellipse.
 *  3. An ellipse plus the image of its centre fixes the homography up to a turn; the colour pattern fixes the turn.
 *  4. The homography is refined on every wire and ring edge to well under a pixel.
 */
import { apply, inv, mul, R, scaled, type Mat3, type Point } from './geometry.ts';
import { blur3, downscale, luma, opponent, sample, type Rgba } from './image.ts';

/** Ring edges of this particular board in mm, on a scale where the double's outer edge is 170. */
export interface Rings { trebleIn: number; trebleOut: number; doubleIn: number; doubleOut: number }
export const STANDARD: Rings = { trebleIn: R.trebleIn, trebleOut: R.trebleOut, doubleIn: R.doubleIn, doubleOut: R.doubleOut };
const RING_KEYS = ['trebleIn', 'trebleOut', 'doubleIn', 'doubleOut'] as const;
export interface BoardFit { H: Mat3; rings: Rings; /** share of expected edges found, 0-1 */ support: number; /** rms edge error, px */ rms: number }
interface Planes { L: Float32Array; C: Float32Array; w: number; h: number }

const D = Math.PI / 180;
export function planes(im: Rgba): Planes {
  const { width: w, height: h } = im;
  return { L: blur3(luma(im), w, h), C: blur3(opponent(im), w, h), w, h };
}

export function voteCentres(P: Planes): Point[] {
  const { L, w, h } = P, step = 2, aw = Math.ceil(w / step), ah = Math.ceil(h / step);
  const acc = new Float32Array(aw * ah), mags: number[] = [];
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    gx[p] = L[p + 1] - L[p - 1]; gy[p] = L[p + w] - L[p - w];
    if (!((x + y) & 3)) mags.push(Math.hypot(gx[p], gy[p]));
  }
  mags.sort((a, b) => a - b);
  const th = Math.max(6, mags[Math.floor(mags.length * 0.85)] || 0), reach = Math.max(w, h) * 0.45;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, m = Math.hypot(gx[p], gy[p]);
    if (m < th) continue;
    const tx = -gy[p] / m, ty = gx[p] / m; // along the edge
    for (let t = -reach; t <= reach; t += step) {
      if (t > -5 && t < 5) continue;
      const ax = ((x + tx * t) / step) | 0, ay = ((y + ty * t) / step) | 0;
      if (ax >= 0 && ay >= 0 && ax < aw && ay < ah) acc[ay * aw + ax] += 1;
    }
  }
  const sm = blur3(blur3(acc, aw, ah), aw, ah), out: { x: number; y: number; v: number }[] = [];
  // Subtract the local average, so long straight background edges do not look like a crossing point.
  const k = 10, integ = new Float64Array((aw + 1) * (ah + 1));
  for (let y = 0; y < ah; y++) { let s = 0; for (let x = 0; x < aw; x++) { s += sm[y * aw + x]; integ[(y + 1) * (aw + 1) + x + 1] = integ[y * (aw + 1) + x + 1] + s; } }
  const v = new Float32Array(aw * ah);
  for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
    const x0 = Math.max(0, x - k), x1 = Math.min(aw, x + k + 1), y0 = Math.max(0, y - k), y1 = Math.min(ah, y + k + 1);
    const s = integ[y1 * (aw + 1) + x1] - integ[y0 * (aw + 1) + x1] - integ[y1 * (aw + 1) + x0] + integ[y0 * (aw + 1) + x0];
    v[y * aw + x] = sm[y * aw + x] - s / ((x1 - x0) * (y1 - y0));
  }
  for (let n = 0; n < 6; n++) {
    let b = 0;
    for (let i = 1; i < v.length; i++) if (v[i] > v[b]) b = i;
    const bx = b % aw, by = (b / aw) | 0;
    out.push({ x: bx * step + 1, y: by * step + 1, v: v[b] });
    for (let y = Math.max(0, by - 8); y < Math.min(ah, by + 9); y++) for (let x = Math.max(0, bx - 8); x < Math.min(aw, bx + 9); x++) v[y * aw + x] = -1e9;
  }
  return out;
}

/** Solve a small symmetric system by Gaussian elimination with pivoting. */
export function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Affine map taking the unit circle to the least-squares conic through `pts` (relative to `o`), or null. */
function fitCircleMap(pts: Point[], o: Point, s: number): Mat3 | null {
  const A = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]), b = [0, 0, 0, 0, 0];
  for (const p of pts) {
    const x = (p.x - o.x) / s, y = (p.y - o.y) / s, row = [x * x, x * y, y * y, x, y];
    for (let i = 0; i < 5; i++) { b[i] += row[i]; for (let j = 0; j < 5; j++) A[i][j] += row[i] * row[j]; }
  }
  const q = solve(A, b);
  if (!q) return null;
  const [a, bb, c, d, e] = q, det = 4 * a * c - bb * bb;
  if (det <= 0) return null;
  const cx = (bb * e - 2 * c * d) / det, cy = (bb * d - 2 * a * e) / det;
  const k = 1 + a * cx * cx + bb * cx * cy + c * cy * cy;
  const qa = a / k, qb = bb / 2 / k, qc = c / k;
  if (qa <= 0 || qa * qc - qb * qb <= 0) return null;
  // Q = LLᵀ, and x = L⁻ᵀ u maps |u| = 1 onto the ellipse.
  const l1 = Math.sqrt(qa), l2 = qb / l1, l3 = Math.sqrt(qc - l2 * l2);
  return Float64Array.of(s / l1, (-s * l2) / (l1 * l3), cx * s + o.x, 0, s / l3, cy * s + o.y, 0, 0, 1);
}

/** Projective map of the unit disc to itself that sends the origin to (vx, vy). */
function discShift(vx: number, vy: number): Mat3 {
  const v2 = vx * vx + vy * vy;
  if (v2 < 1e-12) return Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
  const g = 1 / Math.sqrt(1 - v2), k = (g - 1) / v2;
  return Float64Array.of(1 + k * vx * vx, k * vx * vy, g * vx, k * vx * vy, 1 + k * vy * vy, g * vy, g * vx, g * vy, g);
}

/** Agreement of the picture with the board's colours under H, about -1..1. */
function patternScore(P: Planes, H: Mat3): number {
  let c = 0, n = 0, sW = 0, sB = 0, nW = 0, nB = 0;
  for (let k = 0; k < 20; k++) for (const da of [-5, 0, 5]) {
    const a = (k * 18 + da) * D, sx = Math.sin(a), sy = -Math.cos(a), sign = k % 2 ? -1 : 1;
    for (const r of [103, 166]) {
      const p = apply(H, sx * r, sy * r), v = sample(P.C, P.w, P.h, p.x, p.y);
      n++;
      if (v === v) c += Math.max(-1, Math.min(1, (v * sign) / 45));
    }
    for (const r of [50, 75, 125, 145]) {
      const p = apply(H, sx * r, sy * r), v = sample(P.L, P.w, P.h, p.x, p.y);
      if (v === v) { if (k % 2) { sW += v; nW++; } else { sB += v; nB++; } }
    }
  }
  const w = sW / (nW || 1), b = sB / (nB || 1);
  return 0.7 * (c / n) + 0.3 * Math.max(-1, Math.min(1, (w - b) / (0.35 * (w + b) + 8)));
}

/** Typical brightness gap between light and dark beds, and colour gap between red and green ones. */
export function contrast(P: Planes, H: Mat3): { L: number; C: number; white: number; black: number } {
  const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1] ?? 0, w: number[] = [], b: number[] = [], r: number[] = [], g: number[] = [];
  for (let k = 0; k < 20; k++) for (const da of [-4, 0, 4]) {
    const a = (k * 18 + da) * D, sx = Math.sin(a), sy = -Math.cos(a);
    for (const q of [60, 80, 125, 145]) { const p = apply(H, sx * q, sy * q), v = sample(P.L, P.w, P.h, p.x, p.y); if (v === v) (k % 2 ? w : b).push(v); }
    for (const q of [103, 166]) { const p = apply(H, sx * q, sy * q), v = sample(P.C, P.w, P.h, p.x, p.y); if (v === v) (k % 2 ? g : r).push(v); }
  }
  const white = med(w), black = med(b);
  return { L: Math.max(0, white - black), C: Math.max(0, med(r) - med(g)), white, black };
}

let seed = 1;
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

/** Fit the rings around a possible bull. A bright surround spoils the idea of "coloured" for the whole picture, so look closer in too. */
export function fromCentre(P: Planes, c: Point): { H: Mat3; score: number } | null {
  let best: { H: Mat3; score: number } | null = null;
  for (const part of [0.45, 0.25, 0.14]) {
    const f = ringsAround(P, c, Math.min(P.w, P.h) * part);
    if (f && (!best || f.score > best.score)) best = f;
    if (best && best.score > 0.7) break;
  }
  return best;
}
function ringsAround(P: Planes, c: Point, near: number): { H: Mat3; score: number } | null {
  const N = 90, rays: Point[][] = [], rmax = Math.hypot(P.w, P.h);
  // Cream bristle and warm light read as slightly red, so "coloured" is relative to the strongest beds nearby.
  const reds: number[] = [], greens: number[] = [];
  for (let k = 0; k < N; k++) for (let r = 8; r < near; r += 2) {
    const v = sample(P.C, P.w, P.h, c.x + r * Math.cos((k / N) * 2 * Math.PI), c.y + r * Math.sin((k / N) * 2 * Math.PI));
    if (v === v) { reds.push(Math.max(0, v)); greens.push(Math.max(0, -v)); }
  }
  const top = (a: number[], q: number) => a.sort((x, y) => x - y)[Math.floor(a.length * q)] || 0;
  const red = top(reds, 0.97), green = top(greens, 0.97), lim = (t: number) => [Math.max(20, t * 0.55), Math.max(14, t * 0.42)];
  const [redOn, redOff] = lim(red), [greenOn, greenOff] = lim(green);
  for (let k = 0; k < N; k++) {
    const a = (k / N) * 2 * Math.PI, dx = Math.cos(a), dy = Math.sin(a), pts: Point[] = [];
    let on = false;
    for (let r = 5; r < rmax; r += 0.75) {
      const v = sample(P.C, P.w, P.h, c.x + dx * r, c.y + dy * r);
      if (v !== v) break;
      const now: boolean = v > 0 ? v > (on ? redOff : redOn) : -v > (on ? greenOff : greenOn);
      if (on && !now) pts.push({ x: c.x + dx * r, y: c.y + dy * r });
      on = now;
    }
    rays.push(pts);
  }
  const full = rays.map((_, i) => i).filter((i) => rays[i].length);
  if (full.length < 12) return null;
  let best: { H: Mat3; score: number } | null = null;
  const tryEllipse = (A: Mat3) => {
    const v = apply(inv(A), c.x, c.y);
    if (v.x * v.x + v.y * v.y > 0.12) return;
    const B = mul(A, discShift(v.x, v.y));
    // The fitted ring may be the double's or the treble's outer edge.
    for (const ring of [R.doubleOut, R.trebleOut]) for (let t = -27; t <= 27; t += 3) {
      const cs = Math.cos(t * D) / ring, sn = Math.sin(t * D) / ring;
      const H = mul(B, Float64Array.of(cs, -sn, 0, sn, cs, 0, 0, 0, 1)), s = patternScore(P, H) - Math.abs(t) * 0.002;
      if (!best || s > best.score) best = { H, score: s };
    }
  };
  // Link edge points on neighbouring rays into arcs, so each sample comes from a single ring.
  interface Node { p: Point; k: number; r: number; id: number }
  const nodes: Node[][] = rays.map((ps, k) => ps.map((p) => ({ p, k, r: Math.hypot(p.x - c.x, p.y - c.y), id: -1 }))), arcs: Node[][] = [];
  for (let k = 0; k < N; k++) for (const s0 of nodes[k]) {
    if (s0.id >= 0) continue;
    const arc = [s0]; s0.id = arcs.length;
    let cur = s0, trend = 0;
    for (let q = 1, gap = 0; q < N && gap < 9; q++) {
      let b: Node | null = null, bd = 0.035 + 0.008 * gap;
      for (const t of nodes[(k + q) % N]) { const e = Math.abs(t.r / cur.r - 1 - trend * (gap + 1)); if (t.id < 0 && e < bd) { bd = e; b = t; } }
      if (!b) { gap++; continue; }
      trend = 0.7 * trend + 0.3 * Math.max(-0.05, Math.min(0.05, (b.r / cur.r - 1) / (gap + 1)));
      gap = 0; b.id = s0.id; arc.push(b); cur = b;
    }
    arcs.push(arc);
  }
  const good = arcs.filter((a) => a.length >= 14).sort((a, b) => b.length - a.length).slice(0, 6);
  if (!good.length) return null;
  const seen: { A: Mat3; n: number; arc: number }[] = [];
  for (let it = 0; it < 150; it++) {
    const arc = good[it % good.length], start = rnd() * arc.length, pts: Point[] = [];
    for (let j = 0; j < 6; j++) pts.push(arc[Math.floor(start + ((j + rnd() * 0.7) * arc.length) / 6) % arc.length].p);
    const s = Math.hypot(pts[0].x - c.x, pts[0].y - c.y) || 1, A = fitCircleMap(pts, c, s);
    if (!A) continue;
    const Ai = inv(A), size = Math.sqrt(Math.abs(A[0] * A[4]));
    if (size < 15 || size > rmax * 0.6) continue;
    const inl: Point[] = [];
    for (const i of full) for (const p of rays[i]) {
      const u = apply(Ai, p.x, p.y);
      if (Math.abs(Math.hypot(u.x, u.y) - 1) * size < 2.2) { inl.push(p); break; }
    }
    if (inl.length > 14) seen.push({ A: fitCircleMap(inl, c, size) ?? A, n: inl.length, arc: it % good.length });
  }
  seen.sort((a, b) => b.n - a.n);
  for (let g = 0; g < good.length; g++) for (const s of seen.filter((q) => q.arc === g).slice(0, 3)) tryEllipse(s.A);
  return best;
}

interface EdgeSpec { x: number; y: number; nx: number; ny: number; kind: 0 | 1; sign: number; ring: number }
/** Every edge used for refinement: position and normal in mm, which plane it shows in, and its expected sign. */
const EDGES: EdgeSpec[] = (() => {
  const out: EdgeSpec[] = [];
  for (let k = 0; k < 20; k++) {
    const col = k % 2 ? -1 : 1; // red beds sit on the black sectors, 20 first
    for (const da of [-6, -3, 0, 3, 6]) {
      const a = (k * 18 + da) * D, s = Math.sin(a), c = -Math.cos(a);
      for (let ring = 0; ring < 4; ring++)
        out.push({ x: s, y: c, nx: s, ny: c, kind: 1, sign: ring % 2 ? -col : col, ring }); // unit vector, scaled by the ring's radius
    }
    const a = (k * 18 + 9) * D, s = Math.sin(a), c = -Math.cos(a);
    for (let r = 28; r < 160; r += 6) {
      if (r > 92 && r < 113) continue;
      out.push({ x: s * r, y: c * r, nx: -c, ny: s, kind: 0, sign: k % 2 ? -1 : 1, ring: -1 });
    }
  }
  return out;
})();

/** Refine H on the picture's wires and rings. `reach` is the first search distance in pixels. */
export function refine(P: Planes, H0: Mat3, reach: number, iters = 7, rings0: Rings = STANDARD): BoardFit {
  let rad4 = RING_KEYS.map((k) => rings0[k]);
  const rings = (): Rings => ({ trebleIn: rad4[0], trebleOut: rad4[1], doubleIn: rad4[2], doubleOut: rad4[3] });
  let H = Float64Array.from(H0, (v) => v / H0[8]), support = 0, rms = 99;
  const con = contrast(P, H), minL = Math.max(1.2, Math.min(6, con.L * 0.09)), minC = Math.max(4, Math.min(12, con.C * 0.09));
  for (let it = 0; it < iters; it++) {
    const rad = Math.max(1.6, reach * Math.pow(0.62, it)), JJ = Array.from({ length: 8 }, () => new Array(8).fill(0)), Jr = new Array(8).fill(0);
    let found = 0, total = 0, sq = 0;
    const obs: { d: number; px: number; py: number; nx: number; ny: number; x: number; y: number; ring: number; mm: number }[] = [];
    for (const e of EDGES) {
      const R0 = e.ring >= 0 ? rad4[e.ring] : 1, ex = e.x * R0, ey = e.y * R0;
      const p = apply(H, ex, ey), q = apply(H, ex + e.nx * 2, ey + e.ny * 2);
      let nx = q.x - p.x, ny = q.y - p.y; const m = Math.hypot(nx, ny) || 1; nx /= m; ny /= m;
      total++;
      const pl = e.kind ? P.C : P.L, bed = (m / 2) * 8;
      const lim = e.kind ? Math.min(rad, Math.max(1.6, bed * 0.8)) : rad;
      // Strongest gradient of the right sign along the normal, preferring nearby ones.
      const step = 0.5, n = Math.ceil(lim / step);
      let bv = e.kind ? minC : minL, bt = NaN, prev = NaN, bl = 0, br = 0;
      let g0 = NaN, g1 = NaN;
      for (let i = -n - 1; i <= n + 1; i++) {
        const t = i * step, a = sample(pl, P.w, P.h, p.x + nx * (t - 1), p.y + ny * (t - 1)), b = sample(pl, P.w, P.h, p.x + nx * (t + 1), p.y + ny * (t + 1));
        const g2 = (b - a) * e.sign;
        if (g1 === g1 && g0 === g0 && g2 === g2 && g1 >= g0 && g1 > g2) {
          const v = g1 * (1 - 0.35 * Math.abs(t - step) / lim);
          if (v > bv) { bv = v; bt = t - step; bl = g0; br = g2; prev = g1; }
        }
        g0 = g1; g1 = g2;
      }
      if (bt !== bt) continue;
      const den = bl - 2 * prev + br;
      if (den < 0) bt += (step * 0.5 * (bl - br)) / den;
      found++;
      obs.push({ d: bt, px: p.x, py: p.y, nx, ny, x: ex, y: ey, ring: e.ring, mm: m / 2 });
    }
    if (found < 60) return { H, rings: rings(), support: found / total, rms: 99 };
    const ad = obs.map((o) => Math.abs(o.d)).sort((a, b) => a - b), sig = Math.max(0.35, ad[ad.length >> 1] * 1.5);
    let inl = 0;
    for (const o of obs) {
      const u = o.d / (2.5 * sig), w = u * u < 1 ? (1 - u * u) ** 2 : 0;
      if (!w) continue;
      if (Math.abs(o.d) < 1.6) { inl++; sq += o.d * o.d; }
      const { x, y } = o, W = H[6] * x + H[7] * y + 1;
      const a = o.nx / W, b = o.ny / W, c = -(o.nx * o.px + o.ny * o.py) / W;
      const j = [a * x, a * y, a, b * x, b * y, b, c * x, c * y];
      for (let r = 0; r < 8; r++) { Jr[r] += w * j[r] * o.d; for (let s = 0; s < 8; s++) JJ[r][s] += w * j[r] * j[s]; }
    }
    support = inl / total; rms = inl ? Math.sqrt(sq / inl) : 99;
    for (let r = 0; r < 8; r++) JJ[r][r] *= 1.0001;
    const dlt = solve(JJ, Jr);
    if (!dlt || dlt.some((v) => !Number.isFinite(v))) break;
    H = Float64Array.from(H); for (let r = 0; r < 8; r++) H[r] += dlt[r];
    // Once the fit is close, let the ring edges move to where this board really has them.
    if (it >= 2 && rad < 5) {
      const off = [0, 1, 2, 3].map((r) => {
        const v = obs.filter((o) => o.ring === r).map((o) => (o.d / o.mm)).sort((a, b) => a - b);
        return v.length > 25 ? Math.max(-1.5, Math.min(1.5, v[v.length >> 1])) : 0;
      });
      const next = rad4.map((v, i) => v + 0.7 * (off[i] - off[3])), std = RING_KEYS.map((k) => STANDARD[k]);
      if (next.every((v, i) => Math.abs(v - std[i]) < 6)) rad4 = next;
    }
  }
  return { H, rings: rings(), support, rms };
}

/** Full search. `im` may be any size; H maps board mm to pixels of `im`. */
export function findBoard(im: Rgba, P: Planes = planes(im)): BoardFit | null {
  const small = downscale(im, 480), Ps = small.scale === 1 ? P : planes(small.im);
  let best: { H: Mat3; score: number } | null = null;
  for (const c of voteCentres(Ps)) {
    const r = fromCentre(Ps, c);
    if (r && (!best || r.score > best.score)) best = r;
    if (best && best.score > 0.7) break;
  }
  if (!best || best.score < 0.25) return null;
  const coarse = refine(Ps, best.H, 6);
  const fit = small.scale === 1 ? coarse : refine(P, scaled(coarse.H, 1 / small.scale), 4 / small.scale, 7, coarse.rings);
  return fit.support > 0.3 && patternScore(P, fit.H) > 0.3 ? fit : null;
}
export { patternScore };
