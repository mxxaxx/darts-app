/**
 * Hears a fixed set of phrases, on the phone itself. Nothing is sent anywhere.
 *
 * 1. A speech detector (Silero VAD, MIT) cuts the sound into stretches between pauses.
 * 2. A speech model (Moonshine tiny, English, MIT) scores every phrase of the grammar against the stretch,
 *    and also writes down freely what it hears. If the best phrase fits much worse than the free text, it was not a command.
 */
import type * as Ort from "onnxruntime-web/wasm";
import { buildGraph, meaning, type Heard } from "./grammar.ts";
import { BETWEEN, SPELL } from "./tokens.ts";

export interface Match {
  heard: Heard;
  /** How much better the free text fits than the phrase. 0 or less is a sure command. */
  off: number;
  /** How much worse the next phrase with another meaning fits. */
  lead: number;
}
/** A stretch of sound, and how far it is from being a phrase the app knows. Null when nothing fits at all. */
export type Listener = (m: Match | null) => void;

export const RATE = 16000;
const WINDOW = 512, CONTEXT = 64;
const START = 0.3, STOP = 0.2; // low, because the phone's noise suppression makes short words faint; the phrases decide what counts
/** Seconds. */
const PAUSE = 0.55, LEAD_IN = 0.35, TAIL = 0.4, SHORTEST = 0.1, LONGEST = 6;
const VOCAB = 32768, BEGIN = 1, END = 2, LAYERS = 6, STEPS = 24, BEAM = 8;
/** Every piece costs a little, which would favour short phrases. This evens it out. */
const PER_PIECE = 0.75;

type Past = Record<string, Ort.Tensor>;
export class Recognizer {
  private ort: typeof Ort;
  private enc!: Ort.InferenceSession;
  private dec!: Ort.InferenceSession;
  private vad!: Ort.InferenceSession;
  private graph = buildGraph(SPELL, BETWEEN);
  private state: Ort.Tensor;
  private rest: Float32Array = new Float32Array(0);
  private context: Float32Array = new Float32Array(CONTEXT);
  private kept: Float32Array[] = [];
  private pieces: string[] = [];
  private talking = false;
  private quiet = 0;
  private spoken = 0;

  constructor(ort: typeof Ort) { this.ort = ort; this.state = this.zero(); }
  private zero() { return new this.ort.Tensor("float32", new Float32Array(256), [2, 1, 128]); }

  async load(get: (name: "encoder" | "decoder" | "speech") => Promise<Uint8Array>, pieces = "") {
    this.pieces = pieces.split("\n");
    const open = async (n: "encoder" | "decoder" | "speech") => this.ort.InferenceSession.create(await get(n), { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    this.vad = await open("speech"); this.enc = await open("encoder"); this.dec = await open("decoder");
  }

  reset() {
    this.state = this.zero();
    this.rest = new Float32Array(0); this.context = new Float32Array(CONTEXT);
    this.clear();
  }
  private clear() { this.kept = []; this.talking = false; this.quiet = this.spoken = 0; }

  /** Whether somebody is speaking right now. */
  get busy() { return this.talking; }

  /** 16 kHz sound, any length. Returns the stretches of speech that ended in it. */
  async listen(sound: Float32Array): Promise<Float32Array[]> {
    const all = join([this.rest, sound]), out: Float32Array[] = [], step = WINDOW / RATE;
    let at = 0;
    for (; at + WINDOW <= all.length; at += WINDOW) {
      const w = all.slice(at, at + WINDOW), x = join([this.context, w]);
      this.context = w.slice(WINDOW - CONTEXT);
      const r = await this.vad.run({ input: new this.ort.Tensor("float32", x, [1, x.length]), state: this.state, sr: new this.ort.Tensor("int64", BigInt64Array.of(BigInt(RATE)), []) });
      this.state = r.stateN;
      const p = (r.output.data as Float32Array)[0];
      this.kept.push(w);
      if (!this.talking) {
        if (p > START) { this.talking = true; this.spoken = 1; this.quiet = 0; }
        else if (this.kept.length > LEAD_IN / step) this.kept.shift();
        continue;
      }
      if (p < STOP) this.quiet++; else { this.quiet = 0; this.spoken++; }
      if (this.quiet * step >= PAUSE) {
        const long = this.kept.length * step;
        if (this.spoken * step >= SHORTEST && long <= LONGEST) out.push(join(this.kept.slice(0, Math.ceil(this.kept.length - this.quiet + TAIL / step))));
        // The end of this stretch is the lead-in of the next.
        const tail = this.kept.slice(-Math.floor((PAUSE - TAIL) / step));
        this.clear(); this.kept = tail;
      } else if (this.kept.length * step > LONGEST + 1) this.kept.splice(1, 1); // a long story: only its length matters
    }
    this.rest = all.slice(at);
    return out;
  }

  private async step(hidden: Ort.Tensor, last: number[], past: Past | null) {
    const T = this.ort.Tensor, feeds: Record<string, Ort.Tensor> = {
      input_ids: new T("int64", BigInt64Array.from(last, BigInt), [last.length, 1]), encoder_hidden_states: hidden, use_cache_branch: new T("bool", Uint8Array.of(past ? 1 : 0), [1]),
    };
    for (let l = 0; l < LAYERS; l++) for (const n of [`${l}.decoder.key`, `${l}.decoder.value`, `${l}.encoder.key`, `${l}.encoder.value`]) feeds[`past_key_values.${n}`] = past ? past[n] : new T("float32", new Float32Array(0), [0, 8, 1, 36]);
    const r = await this.dec.run(feeds), now: Past = {}, p = r.logits.data as Float32Array;
    for (const k in r) if (k !== "logits") { const n = k.slice("present.".length); now[n] = past && n.includes("encoder") ? past[n] : r[k]; }
    for (let b = 0; b < last.length; b++) {
      const o = b * VOCAB;
      let max = -Infinity, sum = 0;
      for (let i = o; i < o + VOCAB; i++) if (p[i] > max) max = p[i];
      for (let i = o; i < o + VOCAB; i++) sum += Math.exp(p[i] - max);
      const z = max + Math.log(sum);
      for (let i = o; i < o + VOCAB; i++) p[i] -= z;
    }
    return { p, now };
  }
  private rows(t: Ort.Tensor, rows: number[]) {
    const size = t.size / t.dims[0], from = t.data as Float32Array, to = new Float32Array(size * rows.length);
    rows.forEach((r, i) => to.set(from.subarray(r * size, (r + 1) * size), i * size));
    return new this.ort.Tensor("float32", to, [rows.length, ...t.dims.slice(1)]);
  }

  /** The phrase that fits a stretch of speech best, among the kinds that make sense now. */
  async understand(sound: Float32Array, wanted: (h: Heard) => boolean = () => true): Promise<{ match: Match | null; text: string }> {
    interface Hyp { lp: number; last: number; row: number; n: number; at: Map<number, string[]> }
    const one = (await this.enc.run({ input_values: new this.ort.Tensor("float32", sound, [1, sound.length]) })).last_hidden_state;
    const free = { lp: 0, last: BEGIN, row: 0, n: 0, on: true, text: "" };
    const done = new Map<string, number>();
    let hyps: Hyp[] = [{ lp: 0, last: BEGIN, row: 0, n: 0, at: new Map([[0, []]]) }], past: Past | null = null, top = -Infinity;
    for (let s = 0; s < STEPS && (hyps.length || free.on); s++) {
      // The free text shares the batch with the phrases. It is always the last row, except that both begin the same.
      const from = [...hyps, ...(s && free.on ? [free] : [])], mine = from.length - 1;
      if (past) for (const n in past) past[n] = this.rows(past[n], from.map((h) => h.row));
      const { p, now }: { p: Float32Array; now: Past } = await this.step(this.rows(one, from.map(() => 0)), from.map((h) => h.last), past);
      past = now;
      if (free.on) {
        const o = mine * VOCAB;
        let best = 0;
        for (let i = 1; i < VOCAB; i++) if (p[o + i] > p[o + best]) best = i;
        free.lp += p[o + best];
        if (best === END) free.on = false; else { free.last = best; free.row = mine; free.n++; free.text += this.pieces[best] ?? ""; }
      }
      const more: Hyp[] = [];
      hyps.forEach((h, b) => {
        const o = b * VOCAB, by = new Map<number, Map<number, string[]>>();
        for (const [state, tags] of h.at) {
          const end = this.graph.end[state];
          if (end && h.n) {
            const heard = meaning([...tags, ...end]), k = JSON.stringify(heard), lp = h.lp + p[o + END] + PER_PIECE * h.n;
            if (wanted(heard) && lp > (done.get(k) ?? -Infinity)) { done.set(k, lp); top = Math.max(top, lp); }
          }
          for (const a of this.graph.next[state]) {
            let to = by.get(a.p);
            if (!to) by.set(a.p, (to = new Map()));
            if (!to.has(a.to)) to.set(a.to, a.tags.length ? [...tags, ...a.tags] : tags);
          }
        }
        for (const [piece, at] of by) more.push({ lp: h.lp + p[o + piece], last: piece, row: b, n: h.n + 1, at });
      });
      hyps = more.sort((a, b) => b.lp - a.lp).slice(0, BEAM).filter((h) => h.lp + PER_PIECE * (h.n + 4) > top - 6);
    }
    const all = [...done].sort((a, b) => b[1] - a[1]);
    const text = free.text.replace(/▁/g, " ").trim();
    if (!all.length) return { match: null, text };
    return { text, match: { heard: JSON.parse(all[0][0]) as Heard, off: free.lp + PER_PIECE * free.n - all[0][1], lead: all.length > 1 ? all[0][1] - all[1][1] : 99 } };
  }
}

export function join(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
