/**
 * Hears a dart landing. Sound in (16 kHz, mono), "that was a hit" out, about a quarter of a second after the bang.
 *
 * A jump in loudness starts a check: the 0.28 s around it become a small picture of pitch over time, and a tiny network
 * (6,000 weights, in hitWeights.ts) says how much it is like a dart going into a board. Runs without onnx, well under 1 ms.
 * It also takes some knocks and dropped things for a dart, so a hit is only a reason to look harder, never a score.
 */
import { WEIGHTS } from './hitWeights.ts';

const RATE = 16000, HOP = 160, N = 512, MEL = 32, PRE = 5, POST = 23, KEEP = 64;
/** Log-odds from which a bang counts as a dart: about 9 in 10 darts, and 1 in 10 other bangs. */
export const HIT = 0;

const HANN = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const BANK: [number, number][][] = (() => {
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700), lo = mel(120), hi = mel(7500);
  const p = Array.from({ length: MEL + 2 }, (_, i) => 700 * (10 ** ((lo + ((hi - lo) * i) / (MEL + 1)) / 2595) - 1));
  return Array.from({ length: MEL }, (_, i) => {
    const [a, b, c] = [p[i], p[i + 1], p[i + 2]], w: [number, number][] = [];
    for (let k = 0; k <= N / 2; k++) { const f = (k * RATE) / N, v = Math.min((f - a) / (b - a), (c - f) / (c - b)); if (v > 0) w.push([k, v]); }
    if (!w.length) w.push([Math.round((b * N) / RATE), 1]);
    const s = w.reduce((t, x) => t + x[1], 0);
    return w.map(([k, v]) => [k, v / s] as [number, number]);
  });
})();

/** Power spectrum by a plain radix-2 transform. */
const re = new Float64Array(N), im = new Float64Array(N);
function power(x: Float32Array, at: number): void {
  for (let i = 0, j = 0; i < N; i++) { re[j] = x[at + i] * HANN[i]; im[j] = 0; let m = N >> 1; while (m >= 1 && j & m) { j ^= m; m >>= 1; } j |= m; }
  for (let s = 2; s <= N; s *= 2) for (let k = 0, h = s / 2; k < h; k++) {
    const c = Math.cos((-2 * Math.PI * k) / s), d = Math.sin((-2 * Math.PI * k) / s);
    for (let i = k; i < N; i += s) { const j = i + h, a = re[j] * c - im[j] * d, b = re[j] * d + im[j] * c; re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b; }
  }
}

type Conv = { w: Float32Array; b: Float32Array; i: number; o: number };
const read = (k: string) => { const [s, scale] = WEIGHTS[k].split('|'), raw = atob(s); return Float32Array.from(raw, (c) => ((c.charCodeAt(0) << 24) >> 24) * +scale); };
let net: { conv: Conv[]; w: Float32Array; b: number } | null = null;
function judge(p: Float32Array): number {
  net ??= { conv: ([['a', 1, 8], ['b', 8, 16], ['c', 16, 24]] as const).map(([k, i, o]) => ({ w: read(k + '.weight'), b: read(k + '.bias'), i, o })), w: read('d.weight'), b: read('d.bias')[0] };
  let x = p, h = PRE + POST, w = MEL;
  for (const c of net.conv) { // 3x3, step 2, edge of zeros, then negative values become 0
    const H = (h + 1) >> 1, W = (w + 1) >> 1, y = new Float32Array(c.o * H * W);
    for (let o = 0, q = 0; o < c.o; o++) for (let r = 0; r < H; r++) for (let s = 0; s < W; s++, q++) {
      let v = c.b[o];
      for (let i = 0; i < c.i; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { const Y = r * 2 + a - 1, X = s * 2 + b - 1; if (Y >= 0 && X >= 0 && Y < h && X < w) v += x[(i * h + Y) * w + X] * c.w[((o * c.i + i) * 3 + a) * 3 + b]; }
      y[q] = v > 0 ? v : 0;
    }
    x = y; h = H; w = W;
  }
  return x.reduce((t, v, i) => t + v * net!.w[i], net.b);
}

export class HitDetector {
  private wave = new Float32Array(0);
  private rows: Float32Array[] = []; private loud: number[] = []; private first = 0; // frame number of rows[0]
  private at = 4; private last = -99; private top = 0; private wait: number[] = [];

  /** Feed sound in any lengths. Returns how sure it is of each bang judged now (log-odds, against HIT) and how long ago it was, in ms. */
  push(sound: Float32Array): { sure: number; ago: number }[] {
    const all = new Float32Array(this.wave.length + sound.length); all.set(this.wave); all.set(sound, this.wave.length);
    let from = 0;
    for (; from + N <= all.length; from += HOP) {
      power(all, from);
      const row = new Float32Array(MEL); let e = 0;
      for (let i = 0; i < MEL; i++) { let s = 0; for (const [k, v] of BANK[i]) s += (re[k] * re[k] + im[k] * im[k]) * v; row[i] = 10 * Math.log10(s + 1e-7); e += s + 1e-7; }
      this.rows.push(row); this.loud.push(10 * Math.log10(e / MEL + 1e-9));
      if (this.rows.length > KEEP * 2) { this.rows.splice(0, KEEP); this.loud.splice(0, KEEP); this.first += KEEP; }
    }
    this.wave = all.slice(from);
    const end = this.first + this.rows.length, L = (t: number) => this.loud[t - this.first];
    for (; this.at < end - 1; this.at++) {
      const t = this.at, e = L(t);
      if (t - this.last < 25 && !(t - this.last > 4 && e > this.top + 6)) { if (t - this.last < 4) this.top = Math.max(this.top, e); continue; }
      const before: number[] = []; for (let k = Math.max(this.first, t - 12); k < t - 1; k++) before.push(L(k));
      before.sort((a, b) => a - b); const calm = before.slice(0, 6), past = calm.reduce((a, b) => a + b, 0) / calm.length;
      if (e > past + 9 && e >= L(t + 1) - 3 && e > L(t - 1) - 1 && e > -38) { this.last = t; this.top = e; this.wait.push(t); }
    }
    const out: { sure: number; ago: number }[] = [];
    while (this.wait.length && this.wait[0] + POST <= end) { const t = this.wait.shift()!; out.push({ sure: this.rate(t), ago: ((end - t) * HOP * 1000) / RATE }); }
    return out;
  }
  private rate(t: number): number {
    const p = new Float32Array((PRE + POST) * MEL).fill(-70); let top = -999;
    for (let r = 0; r < PRE + POST; r++) { const row = this.rows[t - PRE + r - this.first]; if (row) p.set(row, r * MEL); }
    for (let i = 0; i < (PRE + 8) * MEL; i++) top = Math.max(top, p[i]);
    for (let i = 0; i < p.length; i++) p[i] = Math.max(p[i] - top, -50) / 25 + 1;
    return judge(p);
  }
}
