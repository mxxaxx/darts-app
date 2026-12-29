/** Dartboard geometry. Board coordinates are millimetres from the bull, x right, y down, 20 at the top. */
export type Mat3 = Float64Array; // row-major 3x3
export interface Point { x: number; y: number }
export interface Score { segment: number; multiplier: 0 | 1 | 2 | 3 }

export const SEGMENTS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
export const R = { innerBull: 6.35, outerBull: 15.9, trebleIn: 99, trebleOut: 107, doubleIn: 162, doubleOut: 170, face: 225 };

export function mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return o;
}
export function inv(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return Float64Array.from([A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d], (v) => v / det);
}
export function apply(m: Mat3, x: number, y: number): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}
/** Pixel scaling: the same homography for an image resized by `s`. */
export function scaled(m: Mat3, s: number): Mat3 {
  const o = Float64Array.from(m);
  for (let k = 0; k < 6; k++) o[k] *= s;
  return o;
}

type RingEdges = { trebleIn: number; trebleOut: number; doubleIn: number; doubleOut: number };
export function scoreAt(x: number, y: number, g: RingEdges = R): Score {
  const r = Math.hypot(x, y);
  if (r <= R.innerBull) return { segment: 25, multiplier: 2 };
  if (r <= R.outerBull) return { segment: 25, multiplier: 1 };
  const k = Math.floor(((Math.atan2(x, -y) * 180) / Math.PI + 369) / 18) % 20;
  const segment = SEGMENTS[k];
  if (r > g.doubleOut) return { segment, multiplier: 0 };
  if (r >= g.doubleIn) return { segment, multiplier: 2 };
  if (r >= g.trebleIn && r <= g.trebleOut) return { segment, multiplier: 3 };
  return { segment, multiplier: 1 };
}

/** Chance that the true landing point lies in the same bed as (x, y), for a Gaussian error of `sigma` mm. */
export function bedCertainty(x: number, y: number, sigma: number, g: RingEdges = R): number {
  const s = scoreAt(x, y, g);
  let same = 0, total = 0;
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
    const w = Math.exp(-(i * i + j * j) / 4.5);
    const t = scoreAt(x + (i * sigma) / 1.5, y + (j * sigma) / 1.5, g);
    total += w;
    if (t.multiplier === s.multiplier && (t.segment === s.segment || s.multiplier === 0)) same += w;
  }
  return same / total;
}
