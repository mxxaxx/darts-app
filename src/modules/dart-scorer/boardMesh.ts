/**
 * The board mesh: one fixed grid of nodes (where wires cross rings, and points along both) that is carried
 * from picture to picture, so all pictures of a turn share the same millimetres.
 *
 *  - boardFinder.ts finds the board in a single picture. This file joins many pictures into one answer.
 *  - Each node remembers what the board looks like around it. A new picture is laid onto those memories, which
 *    works on blurred, shaded and half hidden pictures, where looking for sharp edges is pulled off by a millimetre.
 *  - Where the wires really are, relative to the memories, is averaged over the sharp pictures seen so far.
 *  - Every picture gets a verdict: usable, moving, blurry, blocked, or no board; and an expected error in mm.
 */
import { apply, inv, mul, scaled, scoreAt, SEGMENTS, type Mat3, type Point, type Score } from './geometry.ts';
import { fromCentre, patternScore, planes, refine, solve, voteCentres, STANDARD, type BoardFit, type Rings } from './boardFinder.ts';
import { downscale, type Rgba } from './image.ts';

export type Verdict = 'ok' | 'moving' | 'blurry' | 'blocked' | 'none';
export interface MeshFit extends BoardFit {
  verdict: Verdict;
  /** expected error of a board position, mm */ sigma: number;
  /** share of the visible nodes that look as remembered, 0-1 */ seen: number;
  /** how crisp the picture is next to the sharpest one so far, 1 = same */ crisp: number;
  /** how far the board slid since the last picture, share of its own radius */ slide: number;
}
export interface TipVote extends Score { /** chance that this bed is the right one */ p: number; /** mm to the nearest wire */ wire: number; x: number; y: number }

const D = Math.PI / 180, N = 9, IN = N - 2, SP = 1.6; // samples per side (one border for gradients), mm apart
const COARSE = 2.4; // the coarse pass spreads the same samples wider, to catch larger movements
interface Node { x: number; y: number; c: number; s: number }
/** Nodes are turned with their sector, so each one sees its wire upright. */
const NODES: Node[] = (() => {
  const o: Node[] = [], add = (deg: number, r: number) => o.push({ x: Math.sin(deg * D) * r, y: -Math.cos(deg * D) * r, c: Math.cos(deg * D), s: Math.sin(deg * D) });
  for (let k = 0; k < 20; k++) { for (const r of [48, 74, 103, 134, 166]) add(k * 18 + 9, r); for (const r of [103, 166]) add(k * 18, r); }
  for (let k = 0; k < 6; k++) add(k * 60, 14);
  return o;
})();
const M = NODES.length, SZ = N * N * 3;
/** The number ring, used only to tell the board's turn after it was lost. */
const RINGN = 180, RINGR = [184, 191, 198, 205, 212];

function grab(im: Rgba, H: Mat3, n: Node, sp: number, out: Float32Array, at: number): boolean {
  const { data: d, width: w, height: h } = im, half = (N - 1) / 2;
  for (let j = 0, q = at; j < N; j++) for (let i = 0; i < N; i++, q += 3) {
    const a = (i - half) * sp, b = (j - half) * sp, X = n.x + a * n.c - b * n.s, Y = n.y + a * n.s + b * n.c;
    const W = H[6] * X + H[7] * Y + H[8], u = (H[0] * X + H[1] * Y + H[2]) / W, v = (H[3] * X + H[4] * Y + H[5]) / W;
    if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) return false;
    const ix = u | 0, iy = v | 0, fx = u - ix, fy = v - iy, p = (iy * w + ix) * 4, r = p + w * 4;
    const c0 = (1 - fx) * (1 - fy), c1 = fx * (1 - fy), c2 = (1 - fx) * fy, c3 = fx * fy;
    out[q] = d[p] * c0 + d[p + 4] * c1 + d[r] * c2 + d[r + 4] * c3;
    out[q + 1] = d[p + 1] * c0 + d[p + 5] * c1 + d[r + 1] * c2 + d[r + 5] * c3;
    out[q + 2] = d[p + 2] * c0 + d[p + 6] * c1 + d[r + 2] * c2 + d[r + 6] * c3;
  }
  return true;
}
/** Remove light level (one offset per colour) and contrast (one gain), so shade, exposure and mild blur cancel. Returns the contrast. */
function even(a: Float32Array, at: number): number {
  let s = 0;
  for (let c = 0; c < 3; c++) {
    let m = 0; for (let i = at + c; i < at + SZ; i += 3) m += a[i];
    m /= N * N; for (let i = at + c; i < at + SZ; i += 3) { a[i] -= m; s += a[i] * a[i]; }
  }
  s = Math.sqrt(s); const k = 1 / (s + 25); for (let i = at; i < at + SZ; i++) a[i] *= k;
  return s;
}

interface Memory { t: Float32Array; on: Uint8Array; n: Uint16Array }
const blank = (): Memory => ({ t: new Float32Array(M * SZ), on: new Uint8Array(M), n: new Uint16Array(M) });
interface Laid { H: Mat3; ncc: Float32Array; cov: number[][] | null; seen: number; visible: number; px: Float32Array; res: number }

/** Lay a picture onto the remembered nodes: Gauss-Newton over the 8 freedoms of a plane seen by a camera. */
function lay(im: Rgba, H0: Mat3, mem: Memory, sp: number, iters: number): Laid {
  let H: Mat3 = Float64Array.from(H0), cov: number[][] | null = null, res = 1, visible = 0, seen = 0;
  const px = new Float32Array(M * SZ), ncc = new Float32Array(M);
  for (let it = 0; it <= iters; it++) {
    const A = Array.from({ length: 8 }, () => new Float64Array(8)), b = new Float64Array(8);
    visible = 0; seen = 0; let sw = 0, sr = 0;
    const last = it === iters;
    for (let m = 0; m < M; m++) {
      ncc[m] = -2;
      const at = m * SZ, nd = NODES[m];
      if (!mem.on[m] || !grab(im, H, nd, sp, px, at)) continue;
      visible++;
      even(px, at);
      let dot = 0, tt = 0, ii = 0;
      for (let i = at; i < at + SZ; i++) { const t = mem.t[i], v = px[i]; dot += t * v; tt += t * t; ii += v * v; }
      const c = dot / Math.sqrt(tt * ii + 1e-9); ncc[m] = c;
      if (c > 0.72) seen++;
      const w0 = Math.max(0, (c - 0.35) / 0.65); if (!w0) continue;
      const wm = w0 * w0, g = dot / (ii + 1e-9), lim = 2.6 * Math.sqrt(Math.max(1e-6, (tt * (1 - c * c)) / SZ)) + 0.012;
      for (let j = 1; j <= IN; j++) for (let i = 1; i <= IN; i++) {
        const la = (i - (N - 1) / 2) * sp, lb = (j - (N - 1) / 2) * sp, X = (nd.x + la * nd.c - lb * nd.s) / 100, Y = (nd.y + la * nd.s + lb * nd.c) / 100;
        for (let k = 0; k < 3; k++) {
          const p = at + (j * N + i) * 3 + k, e = mem.t[p] - g * px[p], u = e / lim; if (u > 1 || u < -1) continue;
          const w = wm * (1 - u * u) ** 2;
          // slope of the memory and the picture together, turned back to board axes
          const ga = (mem.t[p + 3] - mem.t[p - 3] + g * (px[p + 3] - px[p - 3])) / (4 * sp), gb = (mem.t[p + N * 3] - mem.t[p - N * 3] + g * (px[p + N * 3] - px[p - N * 3])) / (4 * sp);
          const gx = ga * nd.c - gb * nd.s, gy = ga * nd.s + gb * nd.c, z = gx * X + gy * Y;
          const J = [gx, gx * X, gx * Y, gy, gy * X, gy * Y, z * X, z * Y];
          sw += w; sr += w * e * e;
          for (let r = 0; r < 8; r++) { const wj = w * J[r]; b[r] += wj * e; const Ar = A[r]; for (let s = r; s < 8; s++) Ar[s] += wj * J[s]; }
        }
      }
    }
    const F = A.map((r, i) => Array.from(r, (_, j) => (i <= j ? A[i][j] : A[j][i])));
    for (let r = 0; r < 8; r++) F[r][r] = F[r][r] * 1.0005 + 1e-9;
    res = Math.sqrt(sr / (sw + 1e-9));
    if (visible < 12) break;
    if (last) { cov = F; break; }
    const d = solve(F, Array.from(b)); if (!d || d.some((v) => !Number.isFinite(v))) break;
    // mm shift at the rim, capped so that a bad step cannot run away
    const big = Math.hypot(d[0], d[3]) + 1.7 * Math.hypot(d[1], d[2], d[4], d[5]) + 2.9 * Math.hypot(d[6], d[7]), q = big > 6 ? 6 / big : 1;
    const e = d.map((v) => v * q);
    // X' = X + d(X), as a homography in mm
    const P = Float64Array.of(1 + e[1] / 100, e[2] / 100, e[0], e[4] / 100, 1 + e[5] / 100, e[3], -e[6] / 1e4, -e[7] / 1e4, 1);
    H = mul(H, P); const s8 = H[8]; for (let k = 0; k < 9; k++) H[k] /= s8;
    if (big < (sp > 2 ? 0.25 : 0.02) && it < iters - 1) it = iters - 1; // close enough: one last look
  }
  return { H, ncc, cov, seen: visible ? seen / visible : 0, visible, px, res };
}

interface Edge { r: number; ring: number; sx: number; sy: number; sign: number }
/** Every bed border: 5 places on each of the 80 ring pieces, and along both parts of all 20 wires. */
const BORDERS: Edge[] = (() => {
  const o: Edge[] = [];
  for (let k = 0; k < 20; k++) {
    const col = k % 2 ? -1 : 1; // red beds sit on the black sectors, 20 first
    for (const da of [-6, -3, 0, 3, 6]) { const a = (k * 18 + da) * D; for (let ring = 0; ring < 4; ring++) o.push({ r: 0, ring, sx: Math.sin(a), sy: -Math.cos(a), sign: ring % 2 ? -col : col }); }
    const a = (k * 18 + 9) * D;
    for (let r = 30; r <= 154; r += 6.2) if (r < 91 || r > 113) o.push({ r, ring: -1, sx: Math.sin(a), sy: -Math.cos(a), sign: k % 2 ? -1 : 1 });
  }
  return o;
})();
export interface Pinned { H: Mat3; rings: Rings; support: number; rms: number }
/**
 * Put the mesh on the borders of the beds in one picture, working in mm. A border is where the 3 mm on one side
 * differ most from the 3 mm on the other, so the thickness of the wire, its glint and blur do not pull it aside.
 */
export function pin(im: Rgba, H0: Mat3, rings0: Rings, reach: number[]): Pinned {
  const { data: d, width: w, height: h } = im, ST = 0.6, HW = 5;
  let H: Mat3 = Float64Array.from(H0, (v) => v / H0[8]), rad = [rings0.trebleIn, rings0.trebleOut, rings0.doubleIn, rings0.doubleOut], support = 0, rms = 9;
  const E = BORDERS.length, off = new Float64Array(E), str = new Float64Array(E), prof = new Float64Array(128), sum = new Float64Array(129);
  for (let it = 0; it < reach.length; it++) {
    const n = Math.ceil(reach[it] / ST), T = n + HW + 1; let shown = 0;
    for (let i = 0; i < E; i++) {
      const e = BORDERS[i], ring = e.ring >= 0, r = ring ? rad[e.ring] : e.r, X = e.sx * r, Y = e.sy * r;
      const nx = ring ? e.sx : -e.sy, ny = ring ? e.sy : e.sx, tx = ring ? -e.sy : e.sx, ty = ring ? e.sx : e.sy; // across, along
      off[i] = NaN; let bad = false;
      for (let t = -T; t <= T && !bad; t++) {
        let v = 0;
        for (let q = -1; q <= 1; q += 2) {
          const x = X + nx * t * ST + tx * q * 1.2, y = Y + ny * t * ST + ty * q * 1.2, W = H[6] * x + H[7] * y + H[8], u = (H[0] * x + H[1] * y + H[2]) / W, z = (H[3] * x + H[4] * y + H[5]) / W;
          if (!(u >= 0 && z >= 0 && u < w - 1 && z < h - 1)) { bad = true; break; }
          const ix = u | 0, iy = z | 0, fx = u - ix, fy = z - iy, p = (iy * w + ix) * 4, s = p + w * 4, c0 = (1 - fx) * (1 - fy), c1 = fx * (1 - fy), c2 = (1 - fx) * fy, c3 = fx * fy;
          const R = d[p] * c0 + d[p + 4] * c1 + d[s] * c2 + d[s + 4] * c3, G = d[p + 1] * c0 + d[p + 5] * c1 + d[s + 1] * c2 + d[s + 5] * c3;
          v += ring ? R - G : 0.3 * R + 0.6 * G + 0.1 * (d[p + 2] * c0 + d[p + 6] * c1 + d[s + 2] * c2 + d[s + 6] * c3);
        }
        prof[t + T] = v / 2;
      }
      if (bad) continue;
      shown++;
      sum[0] = 0; for (let t = 0; t <= 2 * T; t++) sum[t + 1] = sum[t] + prof[t];
      let bv = 0, bt = NaN, g0 = 0, g1 = 0, l = 0, rr = 0;
      const at = (t: number) => ((sum[t + T + 1 + HW] - sum[t + T + 1] - sum[t + T] + sum[t + T - HW]) / HW) * e.sign;
      for (let t = -n; t <= n; t++) {
        const g = at(t); g0 = g * (1 - (0.3 * Math.abs(t)) / (n + 1));
        if (g0 > bv && t > -n && t < n) { const a = at(t - 1), b = at(t + 1); if (g >= a && g >= b) { bv = g0; bt = t; l = a; rr = b; g1 = g; } }
      }
      if (bt !== bt) continue;
      const den = l - 2 * g1 + rr; if (den < 0) bt += (0.5 * (l - rr)) / den;
      off[i] = bt * ST; str[i] = g1;
    }
    // borders much fainter than usual for their kind are noise, or covered
    const mid = [0, 1].map((k) => { const v: number[] = []; for (let i = 0; i < E; i++) if (off[i] === off[i] && (BORDERS[i].ring >= 0) === !!k) v.push(str[i]); v.sort((a, b) => a - b); return v[v.length >> 1] ?? 0; });
    const ad: number[] = []; for (let i = 0; i < E; i++) { if (str[i] < 0.3 * mid[BORDERS[i].ring >= 0 ? 1 : 0] || str[i] < 3) off[i] = NaN; if (off[i] === off[i]) ad.push(Math.abs(off[i])); }
    if (ad.length < 80) return { H, rings: { trebleIn: rad[0], trebleOut: rad[1], doubleIn: rad[2], doubleOut: rad[3] }, support: 0, rms: 9 };
    ad.sort((a, b) => a - b); const cut = Math.max(2.4, 4 * ad[ad.length >> 1]);
    // 8 freedoms of the plane, 3 ring radii next to the outer one
    const A = Array.from({ length: 11 }, () => new Array(11).fill(0)), b = new Array(11).fill(0); let sq = 0, inl = 0;
    for (let i = 0; i < E; i++) {
      const o = off[i]; if (o !== o) continue; const u = o / cut; if (u > 1 || u < -1) continue;
      const e = BORDERS[i], ring = e.ring >= 0, r = ring ? rad[e.ring] : e.r, X = (e.sx * r) / 100, Y = (e.sy * r) / 100, nx = ring ? e.sx : -e.sy, ny = ring ? e.sy : e.sx, z = nx * X + ny * Y;
      const J = [nx, nx * X, nx * Y, ny, ny * X, ny * Y, z * X, z * Y, 0, 0, 0]; if (ring && e.ring < 3) J[8 + e.ring] = 1;
      const wt = (1 - u * u) ** 2; if (Math.abs(o) < 2) { inl++; sq += o * o; }
      for (let p = 0; p < 11; p++) if (J[p]) { b[p] += wt * J[p] * o; for (let q = 0; q < 11; q++) A[p][q] += wt * J[p] * J[q]; }
    }
    support = shown > 200 ? inl / shown : 0; rms = inl ? Math.sqrt(sq / inl) : 9;
    for (let p = 0; p < 11; p++) A[p][p] = A[p][p] * 1.0001 + (p > 7 ? 4 : 0);
    const x = solve(A, b); if (!x || x.some((v) => !Number.isFinite(v))) break;
    H = mul(H, Float64Array.of(1 + x[1] / 100, x[2] / 100, x[0], x[4] / 100, 1 + x[5] / 100, x[3], -x[6] / 1e4, -x[7] / 1e4, 1)); { const s = H[8]; for (let k = 0; k < 9; k++) H[k] /= s; }
    if (it) { const std = [STANDARD.trebleIn, STANDARD.trebleOut, STANDARD.doubleIn]; for (let k = 0; k < 3; k++) rad[k] = Math.max(std[k] - 7, Math.min(std[k] + 7, rad[k] + x[8 + k])); }
  }
  return { H, rings: { trebleIn: rad[0], trebleOut: rad[1], doubleIn: rad[2], doubleOut: rad[3] }, support, rms };
}

/** Look for a board with nothing known. Every likely middle is tried until one explains the wires as well as the colours. */
export function locate(im: Rgba): Pinned | null {
  const sm = downscale(im, 480), P = planes(sm.im); let best: Pinned | null = null;
  for (const c of voteCentres(P)) {
    const f = fromCentre(P, c); if (!f || f.score < 0.2) continue;
    const a = refine(P, f.H, 6), H = a.support > 0.3 ? a.H : f.H;
    const p = pin(im, scaled(H, 1 / sm.scale), STANDARD, [7, 5, 4, 3, 2.5, 2.5]);
    if (p.support > (best?.support ?? 0.55) && patternScore(P, scaled(p.H, sm.scale)) > 0.5) best = p;
    if (best && best.support > 0.8) break;
  }
  return best && { ...best, H: righted(best.H, im) };
}

/**
 * The colours repeat every second sector, so ten turns of the board look right. Take the one with the 20 at the top for a
 * phone that is not rolled. Straight up on the board and the picture's sideways direction are then at right angles in space.
 * That holds from any side, while the 20's place in the picture swings by more than a sector in a steep view.
 */
export function righted(H: Mat3, im: { width: number; height: number }): Mat3 {
  let best = H, least = 9;
  for (let k = 0; k < 10; k++) {
    const T = turned(H, k * 36), s = T[8] > 0 ? -1 : 1; // straight up on the board is minus its second column
    const x = s * (T[1] - (im.width / 2) * T[7]), y = s * (T[4] - (im.height / 2) * T[7]), a = Math.abs(Math.atan2(x, -y));
    if (a < least) { least = a; best = T; }
  }
  return best;
}

/** Expected error in mm over the board from the fit's own curvature. */
function expected(l: Laid): number {
  if (!l.cov) return 9;
  const C: number[][] = []; // inverse, column by column
  for (let i = 0; i < 8; i++) { const c = solve(l.cov, Array.from({ length: 8 }, (_, j) => (i === j ? 1 : 0))); if (!c) return 9; C.push(c); }
  let s = 0, n = 0;
  for (let a = 0; a < 360; a += 45) for (const r of [0.9, 1.66]) {
    const X = Math.sin(a * D) * r, Y = -Math.cos(a * D) * r, jx = [1, X, Y, 0, 0, 0, X * X, X * Y], jy = [0, 0, 0, 1, X, Y, X * Y, Y * Y];
    for (const j of [jx, jy]) for (let p = 0; p < 8; p++) for (let q = 0; q < 8; q++) s += j[p] * C[p][q] * j[q];
    n++;
  }
  return Math.sqrt(s / n) * l.res;
}
const size = (H: Mat3): number => { const c = apply(H, 0, 0); let r = 0; for (let k = 0; k < 8; k++) { const p = apply(H, Math.cos(k * 45 * D) * 170, Math.sin(k * 45 * D) * 170); r += Math.hypot(p.x - c.x, p.y - c.y) / 8; } return r; };
const turned = (H: Mat3, deg: number): Mat3 => { const c = Math.cos(deg * D), s = Math.sin(deg * D); return mul(H, Float64Array.of(c, -s, 0, s, c, 0, 0, 0, 1)); };

export class BoardMesh {
  private fine = blank(); private wide = blank();
  private H: Mat3 | null = null; // last pose, in the memory's own frame, px of a picture `w` wide
  private w = 0;
  private C: Mat3 = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1); private cn = 0; // memory frame -> true mm
  private rings: Rings = STANDARD;
  private best = new Map<number, number>(); private centre: Point | null = null;
  private numbers: Float32Array | null = null;
  private age = 0; private widest = 0;
  /** Forget the board, for a new board or phone place. */
  reset(): void { this.fine = blank(); this.wide = blank(); this.H = null; this.C = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1); this.cn = 0; this.best.clear(); this.centre = null; this.numbers = null; this.rings = STANDARD; this.age = 0; this.widest = 0; }
  /** The camera zoomed or jumped: the board is the same, its place in the picture is not. */
  jump(): void { this.H = null; this.centre = null; }
  get known(): boolean { return this.widest > 0; }

  /** Lay one picture. Any size works; H in the answer maps true mm to pixels of this picture. */
  see(im: Rgba): MeshFit | null {
    const none = () => { this.H = null; this.centre = null; return null; };
    let l: Laid | null = null, jumped = false;
    if (this.H && this.widest) {
      const k = im.width / this.w, H = Float64Array.from(this.H); for (let i = 0; i < 6; i++) H[i] *= k;
      l = lay(im, lay(im, H, this.wide, COARSE, 5).H, this.fine, SP, 5);
      if (!this.good(l)) l = null;
    }
    if (!l) {
      const f = locate(im); if (!f) return none();
      jumped = true;
      if (this.widest) {
        const H = mul(f.H, inv(this.C));
        l = lay(im, lay(im, this.upright(im, H), this.wide, COARSE, 5).H, this.fine, SP, 5);
        if (!this.good(l)) { // not the board we remember: start again, but only on a convincing picture
          if (f.support < 0.7) return none();
          this.reset(); l = null;
        }
      }
      if (!l) { if (f.support < 0.7) return none(); this.learnAll(im, f); l = lay(im, f.H, this.fine, SP, 1); }
    }
    this.H = l.H; this.w = im.width; this.age++;
    const H = mul(l.H, this.C); { const s = H[8]; for (let i = 0; i < 9; i++) H[i] /= s; }
    const crispNow = this.crisp(im, l), r = size(H), c = apply(H, 0, 0), at = { x: c.x / im.width, y: c.y / im.width };
    const slide = jumped || !this.centre ? 0 : Math.hypot(at.x - this.centre.x, at.y - this.centre.y) / (r / im.width);
    this.centre = at;
    const top = Math.max((this.best.get(im.width) ?? 0) * 0.995, crispNow); this.best.set(im.width, top);
    const crisp = crispNow / top, sigma = expected(l) * 3 + 0.5 + (l.seen < 0.6 ? 0.4 : 0);
    const verdict: Verdict = l.seen < 0.55 ? 'blocked' : slide > 0.05 ? 'moving' : crisp < 0.6 ? 'blurry' : 'ok';
    if (verdict === 'ok') this.learn(im, l, crisp);
    return { H, rings: this.rings, support: l.seen, rms: l.res, verdict, sigma, seen: l.seen, crisp, slide };
  }
  private good(l: Laid): boolean {
    if (l.visible < 40 || l.seen < 0.3) return false;
    let n = 0; const side = [0, 0, 0, 0]; // agreement must come from more than one corner of the board
    for (let m = 0; m < M; m++) if (l.ncc[m] > 0.72) { n++; side[(NODES[m].x > 0 ? 1 : 0) + (NODES[m].y > 0 ? 2 : 0)]++; }
    return n >= 24 && side.filter((v) => v > 4).length >= 2;
  }
  /** Colours repeat every second sector; the remembered number ring says which of the ten turns is right. */
  private upright(im: Rgba, H: Mat3): Mat3 {
    if (!this.numbers) return H;
    let best = H, bs = -2;
    for (let k = 0; k < 10; k++) {
      const T = turned(H, k * 36), v = this.readNumbers(im, T); if (!v) return H;
      let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * this.numbers[i];
      if (k === 0) s += 0.06;
      if (s > bs) { bs = s; best = T; }
    }
    return best;
  }
  private readNumbers(im: Rgba, H: Mat3): Float32Array | null {
    const o = new Float32Array(RINGN * RINGR.length); let out = 0;
    RINGR.forEach((r, q) => {
      let m = 0;
      for (let i = 0; i < RINGN; i++) { const a = ((i * 360) / RINGN) * D, p = apply(H, Math.sin(a) * r, -Math.cos(a) * r), x = Math.round(p.x), y = Math.round(p.y); let v = 0; if (x >= 0 && y >= 0 && x < im.width && y < im.height) v = im.data[(y * im.width + x) * 4 + 1]; else out++; o[q * RINGN + i] = v; m += v; }
      for (let i = 0; i < RINGN; i++) o[q * RINGN + i] -= m / RINGN;
    });
    if (out > o.length * 0.3) return null;
    let n = 0; for (const v of o) n += v * v; n = 1 / Math.sqrt(n + 1); for (let i = 0; i < o.length; i++) o[i] *= n;
    return o;
  }
  private crisp(im: Rgba, l: Laid): number {
    // steepest step across each wire next to the whole contrast there; the middle node decides
    const v: number[] = [], step = 0.8, k = 9, d = im.data, w = im.width;
    for (let m = 0; m < M - 6; m++) {
      if (l.ncc[m] < 0.6 || m % 7 > 4) continue;
      const n = NODES[m]; let lo = 1e9, hi = -1e9, st = 0, p0 = NaN;
      for (let i = -k; i <= k; i++) {
        const r = Math.hypot(n.x, n.y), off = r + (m % 7 === 2 || m % 7 === 4 ? -12 : 0), X = (n.x / r) * off + n.c * i * step, Y = (n.y / r) * off + n.s * i * step, q = apply(l.H, X, Y);
        if (!(q.x >= 0 && q.y >= 0 && q.x < w - 1 && q.y < im.height - 1)) { p0 = NaN; continue; }
        const ix = q.x | 0, iy = q.y | 0, fx = q.x - ix, fy = q.y - iy, z = (iy * w + ix) * 4 + 1, t = (d[z] * (1 - fx) + d[z + 4] * fx) * (1 - fy) + (d[z + w * 4] * (1 - fx) + d[z + w * 4 + 4] * fx) * fy;
        if (p0 === p0) st = Math.max(st, Math.abs(t - p0)); p0 = t; lo = Math.min(lo, t); hi = Math.max(hi, t);
      }
      if (hi - lo > 25) v.push(st / (hi - lo));
    }
    v.sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0.01;
  }
  private learnAll(im: Rgba, f: Pinned): void {
    this.rings = f.rings; this.cn = 1; this.widest = im.width;
    for (const [mem, sp] of [[this.fine, SP], [this.wide, COARSE]] as const) for (let m = 0; m < M; m++) if (grab(im, f.H, NODES[m], sp, mem.t, m * SZ)) { even(mem.t, m * SZ); mem.on[m] = 1; mem.n[m] = 1; }
    this.numbers = this.readNumbers(im, f.H);
  }
  /** Good pictures sharpen the memories, and say where the wires truly are. */
  private learn(im: Rgba, l: Laid, crisp: number): void {
    if (crisp < 0.85 || l.seen < 0.75) return;
    if (im.width > this.widest) this.cn = 0; // start the averages again from the better picture
    if (im.width < this.widest) return; // small pictures are for following, large ones for learning
    this.widest = im.width;
    const tmp = new Float32Array(SZ);
    for (const [mem, sp] of [[this.fine, SP], [this.wide, COARSE]] as const) for (let m = 0; m < M; m++) {
      if (mem.on[m] && l.ncc[m] < 0.8) continue;
      if (!grab(im, l.H, NODES[m], sp, tmp, 0)) continue;
      even(tmp, 0);
      const n = Math.min(24, ++mem.n[m]), k = mem.on[m] ? 1 / n : 1, at = m * SZ; mem.on[m] = 1;
      for (let i = 0; i < SZ; i++) mem.t[at + i] += (tmp[i] - mem.t[at + i]) * k;
    }
    // edges are only looked up on some pictures: often at first, then now and then
    if (this.cn > 10 && this.age % 12) return;
    const H = mul(l.H, this.C), f = pin(im, H, this.rings, [3, 2.5, 2.5]);
    if (f.support < 0.75) return;
    const E = mul(inv(l.H), f.H), s = E[8], n = Math.min(40, ++this.cn), k = 1 / n;
    for (let i = 0; i < 9; i++) this.C[i] += (E[i] / s - this.C[i]) * k;
    const q = this.rings, r = f.rings; this.rings = { trebleIn: q.trebleIn + (r.trebleIn - q.trebleIn) * k, trebleOut: q.trebleOut + (r.trebleOut - q.trebleOut) * k, doubleIn: q.doubleIn + (r.doubleIn - q.doubleIn) * k, doubleOut: q.doubleOut + (r.doubleOut - q.doubleOut) * k };
    if (!this.numbers) this.numbers = this.readNumbers(im, l.H);
  }
}

/**
 * Depth from ordinary pictures: with the board's plane known, two views say how far the camera itself moved around it.
 * Returns how many mm a dart's flight, `up` mm off the board, slides over the board between view A and view B.
 * Tips stay put whatever this says, so above about 8 mm a change on the board may just be an old dart seen from a new side.
 * The lens is taken as a phone's normal one (`f` = focal length as a share of the picture's longer side).
 */
export function flightShift(A: Mat3, B: Mat3, im: { width: number; height: number }, up = 110, f = 0.85): number {
  const F = f * Math.max(im.width, im.height), lean = (H: Mat3): Point => {
    const u = (k: number) => [(H[k] - (im.width / 2) * H[6 + k]) / F, (H[3 + k] - (im.height / 2) * H[6 + k]) / F, H[6 + k]], a = u(0), b = u(1), t = u(2), n = (Math.hypot(...a) + Math.hypot(...b)) / 2;
    const c = [(a[1] * b[2] - a[2] * b[1]) / n, (a[2] * b[0] - a[0] * b[2]) / n, (a[0] * b[1] - a[1] * b[0]) / n]; // out of the board, same scale
    const s = c[2] * t[2] > 0 ? -up : up, p = [t[0] + c[0] * s, t[1] + c[1] * s, t[2] + c[2] * s];
    return apply(inv(H), (F * p[0]) / p[2] + im.width / 2, (F * p[1]) / p[2] + im.height / 2);
  }, p = lean(A), q = lean(B);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/** Which bed a tip is in, how sure that is given `sigma` mm of doubt, and how close the nearest wire is. */
export function voteFor(x: number, y: number, sigma: number, g: Rings = STANDARD): TipVote {
  const s = scoreAt(x, y, g), r = Math.hypot(x, y), a = ((Math.atan2(x, -y) / D + 369) % 18) / 18;
  let wire = Math.min(...[6.35, 15.9, g.trebleIn, g.trebleOut, g.doubleIn, g.doubleOut].map((q) => Math.abs(r - q)));
  if (r > 15.9 && r < g.doubleOut) wire = Math.min(wire, r * Math.sin(Math.min(a, 1 - a) * 18 * D));
  let same = 0, all = 0;
  for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
    const w = Math.exp(-(i * i + j * j) / 4.5), t = scoreAt(x + (i * sigma) / 1.5, y + (j * sigma) / 1.5, g);
    all += w; if (t.multiplier === s.multiplier && (t.segment === s.segment || !s.multiplier)) same += w;
  }
  return { ...s, p: same / all, wire, x, y };
}
export { SEGMENTS, patternScore };
