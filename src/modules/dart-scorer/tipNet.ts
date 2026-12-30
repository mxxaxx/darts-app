/**
 * Finds newly landed darts by comparing two flattened pictures of the board: before and after.
 * The network (dart-tips.onnx) was trained for this app on the DeepDarts photos, photos of four other boards (all CC BY 4.0, see README) and drawn 3D boards.
 */
import { apply, type Mat3, type Point } from './geometry.ts';
import { type Rgba } from './image.ts';

export const FLAT = 480; // flattened picture side, px
export const MM = 0.8; // mm per flattened pixel
export type Flat = Float32Array; // planar RGB, 3 x FLAT x FLAT, 0..1
export interface Tip { /** board position in mm */ x: number; y: number; score: number }
/** Runs dart-tips.onnx on a 1x6xFLATxFLAT tensor; returns 1x3x(FLAT/2)x(FLAT/2). */
export type RunTips = (input: Float32Array) => Promise<Float32Array>;

/** Runs dart-count.onnx on one picture, 1x3xFLATxFLAT: tips as above, and how likely 0, 1, 2 or 3 darts are (4 log-odds). */
export type RunBoard = (input: Float32Array) => Promise<{ tips: Float32Array; count: Float32Array }>;
export function chances(count: Float32Array): number[] {
  const top = Math.max(...count), e = Array.from(count, (v) => Math.exp(v - top)), sum = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / sum);
}

/** Look straight at the board: undo perspective so 1 px is MM millimetres and the bull is in the middle. */
export function flatten(im: Rgba, H: Mat3): Flat {
  const n = FLAT * FLAT, o = new Float32Array(3 * n), { width: w, height: h, data: d } = im;
  // Average several samples when the photo has more detail than the flattened picture.
  const a = apply(H, -100, 0), b = apply(H, 100, 0), dens = (Math.hypot(a.x - b.x, a.y - b.y) / 200) * MM, S = dens > 1.35 ? 2 : 1;
  const k = 1 / (255 * S * S);
  for (let y = 0, i = 0; y < FLAT; y++) for (let x = 0; x < FLAT; x++, i++) {
    let r = 0, g = 0, bl = 0;
    for (let s = 0; s < S * S; s++) {
      const X = (x - FLAT / 2 + (S === 2 ? (s & 1) * 0.5 - 0.25 : 0)) * MM, Y = (y - FLAT / 2 + (S === 2 ? (s >> 1) * 0.5 - 0.25 : 0)) * MM;
      const W = H[6] * X + H[7] * Y + H[8], u = (H[0] * X + H[1] * Y + H[2]) / W, v = (H[3] * X + H[4] * Y + H[5]) / W;
      const ux = u < 0 ? 0 : u > w - 1.001 ? w - 1.001 : u, vy = v < 0 ? 0 : v > h - 1.001 ? h - 1.001 : v;
      const ix = ux | 0, iy = vy | 0, fx = ux - ix, fy = vy - iy, p = (iy * w + ix) * 4, q = p + (iy < h - 1 ? w * 4 : 0), e = ix < w - 1 ? 4 : 0;
      const c0 = (1 - fx) * (1 - fy), c1 = fx * (1 - fy), c2 = (1 - fx) * fy, c3 = fx * fy;
      r += d[p] * c0 + d[p + e] * c1 + d[q] * c2 + d[q + e] * c3;
      g += d[p + 1] * c0 + d[p + e + 1] * c1 + d[q + 1] * c2 + d[q + e + 1] * c3;
      bl += d[p + 2] * c0 + d[p + e + 2] * c1 + d[q + 2] * c2 + d[q + e + 2] * c3;
    }
    o[i] = r * k; o[n + i] = g * k; o[2 * n + i] = bl * k;
  }
  return o;
}

/** Even out exposure changes between the two pictures, one gain per colour from the board's median ratio. */
export function matchExposure(before: Flat, after: Flat): Flat {
  const n = FLAT * FLAT, o = new Float32Array(before.length), gain = gains(before, after);
  for (let c = 0; c < 3; c++) { const g = gain[c]; for (let i = c * n; i < (c + 1) * n; i++) o[i] = Math.min(1, before[i] * g); }
  return o;
}
function gains(before: Flat, after: Flat): number[] {
  const n = FLAT * FLAT;
  return [0, 1, 2].map((c) => {
    const q: number[] = [];
    for (let i = c * n; i < (c + 1) * n; i += 37) if (before[i] > 0.12 && after[i] > 0.05 && before[i] < 0.97) q.push(after[i] / before[i]);
    q.sort((a, b) => a - b);
    return q.length > 50 ? Math.max(0.4, Math.min(2.5, q[q.length >> 1])) : 1;
  });
}

/** Share of the board that differs clearly between two flattened pictures. Averages 4x4 px, so grain and bristle do not count. */
export function changedSince(before: Flat, after: Flat, level = 0.09): number {
  // Runs on every camera frame, so exposure is evened out on the fly instead of in a copy.
  const n = FLAT * FLAT, a = before, b = after, [gr, gg, gb] = gains(before, after); let c = 0, t = 0;
  for (let y = 24; y < FLAT - 24; y += 4) for (let x = 24; x < FLAT - 24; x += 4) {
    let r = 0, g = 0, u = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const p = (y + j) * FLAT + x + i, ar = a[p] * gr, ag = a[n + p] * gg, ab = a[2 * n + p] * gb;
      r += (ar > 1 ? 1 : ar) - b[p]; g += (ag > 1 ? 1 : ag) - b[n + p]; u += (ab > 1 ? 1 : ab) - b[2 * n + p];
    }
    t++;
    if ((Math.abs(r) + Math.abs(g) + Math.abs(u)) / 48 > level) c++;
  }
  return c / t;
}

/**
 * The same share, but only for the parts of the board that a dart at one of these places could not cover.
 * Darts stick out of the board, so from the side one covers a long narrow strip that starts at its tip, in whichever direction.
 */
export function changedAway(before: Flat, after: Flat, darts: { x: number; y: number }[], level = 0.07, reach = 110, wide = 30): number {
  const n = FLAT * FLAT, [gr, gg, gb] = gains(before, after); let t = 0, far: number[] = [];
  for (let y = 24; y < FLAT - 24; y += 4) for (let x = 24; x < FLAT - 24; x += 4) {
    const X = (x + 2 - FLAT / 2) * MM, Y = (y + 2 - FLAT / 2) * MM;
    if (X * X + Y * Y > 175 * 175 || darts.some((d) => Math.hypot(d.x - X, d.y - Y) < reach)) continue;
    let r = 0, g = 0, u = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const p = (y + j) * FLAT + x + i;
      r += Math.min(1, before[p] * gr) - after[p]; g += Math.min(1, before[n + p] * gg) - after[n + p]; u += Math.min(1, before[2 * n + p] * gb) - after[2 * n + p];
    }
    t++; if ((Math.abs(r) + Math.abs(g) + Math.abs(u)) / 48 > level) far.push(X, Y);
  }
  for (const d of darts) {
    let left = far;
    for (let a = 0; a < 360 && far.length; a += 10) {
      const c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180), rest: number[] = [];
      for (let i = 0; i < far.length; i += 2) { const x = far[i] - d.x, y = far[i + 1] - d.y; if (x * c + y * s < 0 || Math.abs(y * c - x * s) > wide) rest.push(far[i], far[i + 1]); }
      if (rest.length < left.length) left = rest;
    }
    far = left;
  }
  return t ? far.length / 2 / t : 0;
}

/** The new picture, but with the old one kept wherever a point of `keep` is nearer than every point of `take`. */
export function patched(before: Flat, after: Flat, take: { x: number; y: number }[], keep: { x: number; y: number }[]): Flat {
  const old = matchExposure(before, after), o = after.slice(), n = FLAT * FLAT;
  for (let y = 0, i = 0; y < FLAT; y++) for (let x = 0; x < FLAT; x++, i++) {
    const X = (x - FLAT / 2) * MM, Y = (y - FLAT / 2) * MM, d = (l: { x: number; y: number }[]) => Math.min(...l.map((p) => (p.x - X) ** 2 + (p.y - Y) ** 2));
    if (d(keep) < d(take)) { o[i] = old[i]; o[n + i] = old[n + i]; o[2 * n + i] = old[2 * n + i]; }
  }
  return o;
}

/** How crisp the flattened board is: fine detail relative to coarse detail, so light level does not matter. */
export function sharpness(f: Flat): number {
  const n = FLAT * FLAT; let fine = 0, coarse = 0;
  for (let y = 48; y < FLAT - 48; y += 2) for (let x = 48; x < FLAT - 48; x += 2) {
    const p = n + y * FLAT + x;
    fine += Math.abs(f[p] - f[p + 1]) + Math.abs(f[p] - f[p + FLAT]); coarse += Math.abs(f[p] - f[p + 8]) + Math.abs(f[p] - f[p + 8 * FLAT]);
  }
  return fine / (coarse + 1e-6);
}

export function readTips(o: Float32Array, min = 0.12): Tip[] {
  const m = FLAT / 2, n = m * m, sig = (v: number) => 1 / (1 + Math.exp(-v)), out: Tip[] = [], t = Math.log(min / (1 - min));
  for (let y = 1; y < m - 1; y++) for (let x = 1; x < m - 1; x++) {
    const i = y * m + x, v = o[i];
    if (v < t || v < o[i - 1] || v < o[i + 1] || v < o[i - m] || v < o[i + m] || v < o[i - m - 1] || v < o[i - m + 1] || v < o[i + m - 1] || v < o[i + m + 1]) continue;
    const px = (x + 0.5 + o[n + i]) * 2 - 0.5, py = (y + 0.5 + o[2 * n + i]) * 2 - 0.5;
    out.push({ x: (px - FLAT / 2) * MM, y: (py - FLAT / 2) * MM, score: sig(v) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.filter((p, i) => !out.slice(0, i).some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 4));
}

export async function newTips(run: RunTips, before: Flat, after: Flat): Promise<Tip[]> {
  const x = new Float32Array(before.length * 2);
  x.set(matchExposure(before, after)); x.set(after, before.length);
  return readTips(await run(x));
}
export type { Point };
