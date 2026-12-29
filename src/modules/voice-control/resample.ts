/** Brings sound down to a lower rate, a piece at a time, without the high tones folding back into the speech. */
export class Resampler {
  private step: number;
  private half: number;
  private keep: Float32Array;
  private pos: number;
  private cut: number;
  constructor(from: number, to: number) {
    this.step = from / to;
    this.cut = Math.min(1, 1 / this.step) * 0.94;
    this.half = Math.ceil(16 * Math.max(1, this.step));
    this.keep = new Float32Array(this.half);
    this.pos = this.half;
  }
  push(s: Float32Array): Float32Array {
    if (this.step === 1) return s;
    const x = new Float32Array(this.keep.length + s.length), out: number[] = [], { half, cut } = this;
    x.set(this.keep); x.set(s, this.keep.length);
    for (; this.pos + half < x.length; this.pos += this.step) {
      const mid = Math.floor(this.pos);
      let sum = 0;
      for (let i = mid - half + 1; i <= mid + half; i++) {
        const t = i - this.pos, a = Math.PI * t * cut;
        if (Math.abs(t) < half) sum += x[i] * (t === 0 ? cut : Math.sin(a) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * t) / half));
      }
      out.push(sum);
    }
    const from = Math.floor(this.pos) - half;
    this.keep = x.slice(Math.max(0, from));
    this.pos -= Math.max(0, from);
    return Float32Array.from(out);
  }
}
