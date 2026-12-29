/**
 * Looks for whatever breaks the pattern of the board: covered beds, broken wires, broken rings. Plain arithmetic, no network.
 *
 * A dartboard repeats itself: with the mesh fitted, every spot has nine twins at the same distance from the bull that
 * should look the same (red or green, light or dark, wire or bristle). A spot that differs from its twins is irregular,
 * so no picture of the empty board is needed. Slow changes of light over the board are evened out first.
 */
import { FLAT, MM, type Flat } from './tipNet.ts';

const NA = 720, PH = NA / 10, R0 = 18, DR = 1.6, NR = 101; // half a degree by 1.6 mm, from the bull's edge to just past the doubles
const BANDS = 8, PER = Math.ceil(NR / BANDS), HALF = NA / 20; // light is evened out per bed-wide block
const G = 180, GM = 2; // blobs are found on a grid of 2 mm
const SX = new Float32Array(NA), SY = new Float32Array(NA);
for (let a = 0; a < NA; a++) { SX[a] = Math.sin(((a + 0.5) * 2 * Math.PI) / NA); SY[a] = -Math.cos(((a + 0.5) * 2 * Math.PI) / NA); }
/** which polar cell each grid cell looks at, or -1 */
const LOOK = new Int32Array(G * G).fill(-1);
for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
  const x = (i + 0.5 - G / 2) * GM, y = (j + 0.5 - G / 2) * GM, r = Math.hypot(x, y), q = Math.round((r - R0) / DR); if (q < 0 || q >= NR) continue;
  LOOK[j * G + i] = q * NA + (Math.floor((Math.atan2(x, -y) / (2 * Math.PI) + 1) * NA) % NA);
}

export interface Board { /** 0-1 per polar cell: how unlike its twins */ odd: Float32Array; /** evened colours, 3 per cell */ v: Float32Array }
const mid = new Float32Array(10);
function median10(): number { for (let i = 1; i < 10; i++) { const v = mid[i]; let j = i - 1; while (j >= 0 && mid[j] > v) { mid[j + 1] = mid[j]; j--; } mid[j + 1] = v; } return (mid[4] + mid[5]) / 2; }

/** Compare every spot with its twins. One picture is enough. */
export function study(f: Flat): Board {
  const n = FLAT * FLAT, v = new Float32Array(NA * NR * 3), e = new Float32Array(PH * NR * 3), sp = new Float32Array(PH * NR), odd = new Float32Array(NA * NR);
  for (let r = 0, k = 0; r < NR; r++) { const R = (R0 + r * DR) / MM; for (let a = 0; a < NA; a++) {
    const x = SX[a] * R + FLAT / 2 - 0.5, y = SY[a] * R + FLAT / 2 - 0.5, ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, p = iy * FLAT + ix;
    const c0 = (1 - fx) * (1 - fy), c1 = fx * (1 - fy), c2 = (1 - fx) * fy, c3 = fx * fy;
    for (let c = 0; c < 3; c++, k++) { const q = p + c * n; v[k] = f[q] * c0 + f[q + 1] * c1 + f[q + FLAT] * c2 + f[q + FLAT + 1] * c3; }
  } }
  const twins = () => { for (let r = 0; r < NR; r++) for (let p = 0; p < PH; p++) for (let c = 0; c < 3; c++) { for (let t = 0; t < 10; t++) mid[t] = v[(r * NA + p + t * PH) * 3 + c]; e[(r * PH + p) * 3 + c] = median10(); } };
  // light: two rounds of comparing whole beds with their twins' beds
  const gain = new Float32Array(BANDS * 20), q: number[] = [];
  for (let round = 0; round < 2; round++) {
    twins();
    for (let b = 0; b < BANDS; b++) for (let s = 0; s < 20; s++) {
      q.length = 0;
      for (let r = b * PER; r < Math.min(NR, (b + 1) * PER); r += 2) for (let i = 1; i < HALF; i += 2) {
        const a = (s * HALF + i + NA - HALF / 2) % NA, k = r * NA + a, z = (r * PH + (a % PH)) * 3, ex = e[z] + e[z + 1] + e[z + 2]; q.push((v[k * 3] + v[k * 3 + 1] + v[k * 3 + 2] + 0.12) / (ex + 0.12));
      }
      q.sort((x, y) => x - y); gain[b * 20 + s] = Math.max(0.35, Math.min(2.8, q[q.length >> 1]));
    }
    for (let r = 0; r < NR; r++) { const fb = Math.max(0, Math.min(BANDS - 1.001, r / PER - 0.5)), b0 = fb | 0, tb = fb - b0; for (let a = 0; a < NA; a++) {
      const fs = a / HALF, s0 = Math.floor(fs) % 20, ts = fs - Math.floor(fs), s1 = (s0 + 1) % 20; // sector 0 is centred on the top
      const g = (gain[b0 * 20 + s0] * (1 - ts) + gain[b0 * 20 + s1] * ts) * (1 - tb) + (gain[(b0 + 1) * 20 + s0] * (1 - ts) + gain[(b0 + 1) * 20 + s1] * ts) * tb, k = (r * NA + a) * 3;
      v[k] /= g; v[k + 1] /= g; v[k + 2] /= g;
    } }
  }
  twins();
  const all: number[] = [];
  const far = (k: number, z: number) => Math.abs(v[k] - e[z]) + Math.abs(v[k + 1] - e[z + 1]) + Math.abs(v[k + 2] - e[z + 2]);
  for (let r = 0; r < NR; r++) for (let p = 0; p < PH; p++) { for (let t = 0; t < 10; t++) mid[t] = far((r * NA + p + t * PH) * 3, (r * PH + p) * 3); const s = median10(); sp[r * PH + p] = s; if (!((r + p) % 7)) all.push(s); }
  all.sort((x, y) => x - y); const grain = all[all.length >> 1]; // this picture's own noise and bristle
  for (let r = 0; r < NR; r++) for (let a = 0; a < NA; a++) { const p = r * PH + (a % PH), s = 0.06 + 0.8 * grain + 1.6 * Math.max(sp[p], sp[r * PH + ((a + 1) % PH)], sp[r * PH + ((a + PH - 1) % PH)]); odd[r * NA + a] = Math.max(0, Math.min(1, (far((r * NA + a) * 3, p * 3) / s - 1) / 1.2)); }
  return { odd, v };
}

export interface Irregular { /** the end that seems to touch the board, mm */ x: number; y: number; /** the other end */ x2: number; y2: number; /** mm2 */ size: number; length: number; width: number; /** 0-1, long and thin */ line: number; /** 0-1 */ strength: number; cells: Int32Array }

/** Grid of what is irregular in `b`; with `before`, only what was not there and really changed. */
export function mapOf(b: Board, before?: Board): Float32Array {
  const o = new Float32Array(G * G);
  let old: Float32Array | null = null;
  if (before) { // spots that were irregular already, widened by 4 mm so a slightly shifted old dart is still old
    const t = new Float32Array(G * G); for (let i = 0; i < t.length; i++) if (LOOK[i] >= 0) t[i] = before.odd[LOOK[i]];
    old = new Float32Array(G * G);
    for (let y = 2; y < G - 2; y++) for (let x = 2; x < G - 2; x++) { let m = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) m = Math.max(m, t[(y + j) * G + x + i]); old[y * G + x] = m; }
  }
  for (let i = 0; i < o.length; i++) {
    const k = LOOK[i]; if (k < 0) continue; let u = b.odd[k];
    if (u && before && old) { const z = k * 3, d = Math.abs(b.v[z] - before.v[z]) + Math.abs(b.v[z + 1] - before.v[z + 1]) + Math.abs(b.v[z + 2] - before.v[z + 2]); u *= Math.max(0, Math.min(1, (d - 0.12) / 0.2)) * (1 - 0.8 * old[i]); }
    o[i] = u;
  }
  return o;
}

/** Join irregular spots into things, longest first. */
export function things(m: Float32Array, min = 60): Irregular[] {
  const on = new Uint8Array(G * G), id = new Int32Array(G * G).fill(-1), out: Irregular[] = [];
  for (let y = 1; y < G - 1; y++) for (let x = 1; x < G - 1; x++) { const p = y * G + x; let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += m[p + j * G + i]; if (s > 2.6 && (m[p] > 0.3 || s > 4)) on[p] = 1; }
  const st: number[] = [];
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || id[s] >= 0) continue;
    const cells: number[] = []; st.push(s); id[s] = s;
    while (st.length) { const p = st.pop()!; cells.push(p); for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const q = p + j * G + i; if (q >= 0 && q < on.length && on[q] && id[q] < 0) { id[q] = s; st.push(q); } } }
    if (cells.length * GM * GM < min) continue;
    let cx = 0, cy = 0, w = 0; for (const p of cells) { cx += p % G; cy += (p / G) | 0; w += m[p]; } cx /= cells.length; cy /= cells.length;
    let xx = 0, xy = 0, yy = 0; for (const p of cells) { const a = (p % G) - cx, b = ((p / G) | 0) - cy; xx += a * a; xy += a * b; yy += b * b; }
    const th = 0.5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(th), d = Math.sin(th); let lo = 1e9, hi = -1e9;
    for (const p of cells) { const t = ((p % G) - cx) * c + (((p / G) | 0) - cy) * d; if (t < lo) lo = t; if (t > hi) hi = t; }
    // the thin end of a dart is the point, the wide end is the flight
    const L = hi - lo + 1, e = [{ n: 0, s: 0, x: 0, y: 0, k: 0 }, { n: 0, s: 0, x: 0, y: 0, k: 0 }];
    for (const p of cells) { const a = (p % G) - cx, b = ((p / G) | 0) - cy, t = a * c + b * d, u = Math.abs(-a * d + b * c), near = t - lo < L * 0.35 ? 0 : hi - t < L * 0.35 ? 1 : -1; if (near < 0) continue; const E = e[near]; E.n++; E.s += u; if ((near ? hi - t : t - lo) < 2) { E.x += p % G; E.y += (p / G) | 0; E.k++; } }
    const wide = e.map((q) => q.n / L), tip = wide[0] <= wide[1] ? 0 : 1, at = (q: number) => ({ x: (e[q].x / e[q].k + 0.5 - G / 2) * GM, y: (e[q].y / e[q].k + 0.5 - G / 2) * GM }), A = at(tip), B = at(1 - tip);
    const len = L * GM, wd = (cells.length * GM * GM) / len;
    out.push({ x: A.x, y: A.y, x2: B.x, y2: B.y, size: cells.length * GM * GM, length: len, width: wd, line: Math.max(0, Math.min(1, 1 - wd / len)), strength: w / cells.length, cells: Int32Array.from(cells) });
  }
  return out.sort((a, b) => b.length * b.strength - a.length * a.strength);
}
/** Things breaking the pattern in one picture, with no picture from before. Stains and worn beds show up here too. */
export function irregularNow(b: Board): Irregular[] { return things(mapOf(b), 40).filter((t) => t.width >= 4 && t.size * t.strength > 60); }
export { G, GM };

export interface IrregularVote { /** chance that a dart landed here */ p: number; /** mm2 newly covered by the thing this point belongs to */ newArea: number; /** 0-1, the point is at one end of it */ atEnd: number; /** mm2 newly covered elsewhere on the board */ away: number; /** mm from the point to the thing */ gap: number; /** false when so much changed (a person, glare) that p says nothing */ usable: boolean }
export interface Change { map: Float32Array; things: Irregular[]; total: number; /** what was there before and is not now */ gone: Irregular[] }
/** What broke the board's pattern between two pictures. Do this once per pair, then ask voteAt for each candidate. */
export function change(before: Board, after: Board): Change {
  // thinner than 3 mm is a wire that moved by a hair
  const solid = (m: Float32Array) => things(m, 24).filter((q) => q.width >= 3 && q.size * q.strength > 26), map = mapOf(after, before), t = solid(map);
  return { gone: solid(mapOf(before, after)), map, things: t, total: t.reduce((s, q) => s + q.size * q.strength, 0) };
}
/** Weights fitted on photos; each input is a plain measurement. */
export const WEIGHTS = { bias: -0.21, inputs: [0.0, -1.42, 1.7, -3.16, -1.71, 1.44, -0.97, -1.29, 0.0] };
export function measure(x: number, y: number, c: Change): { f: number[]; gap: number; area: number; atEnd: number; away: number } {
  const cx = x / GM + G / 2 - 0.5, cy = y / GM + G / 2 - 0.5; let gap = 60, area = 0, away = 0, sx = 0, sy = 0, n = 0;
  for (const t of c.things) {
    let d = 1e9, q = 0;
    for (const p of t.cells) { const a = (p % G) - cx, b = ((p / G) | 0) - cy, h = Math.hypot(a, b); d = Math.min(d, h); if (h * GM < 75) { q++; if (h > 1) { sx += a / h; sy += b / h; n++; } } } // a dart may show in pieces
    gap = Math.min(gap, d * GM); area += q * GM * GM * t.strength; away += (t.cells.length - q) * GM * GM * t.strength;
  }
  // a dart seen from a new angle appears here and vanishes right beside it; a new dart only appears
  let gone = 0; for (const t of c.gone) for (const p of t.cells) if (Math.hypot((p % G) - cx, ((p / G) | 0) - cy) * GM < 75) gone += GM * GM * t.strength;
  const atEnd = n ? Math.hypot(sx, sy) / n : 0; // seen from its point a dart lies to one side; seen from its middle it is all around
  return { f: [Math.min(1, Math.max(0, gap - 4) / 16), Math.min(1, Math.max(0, gap - 20) / 30), Math.min(1, area / 150), Math.min(1, area / 600), Math.min(3, area / 1500), atEnd * Math.min(1, area / 60), Math.min(3, away / 500), Math.min(1, gone / 150), Math.min(1, gone / (area + 40))], gap, area, atEnd, away };
}
export function voteAt(x: number, y: number, c: Change): IrregularVote {
  const m = measure(x, y, c), z = WEIGHTS.bias + m.f.reduce((s, v, i) => s + v * (WEIGHTS.inputs[i] ?? 0), 0);
  return { p: 1 / (1 + Math.exp(-z)), newArea: m.area, atEnd: m.atEnd, away: m.away, gap: m.gap, usable: c.total < 1200 };
}
