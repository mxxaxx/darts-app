/// <reference lib="webworker" />
/** All listening runs here, off the page's main thread. Sound goes in, commands come out, and nothing leaves the phone. */
import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import encoder from "./assets/encoder.onnx?url";
import decoder from "./assets/decoder.onnx?url";
import pieces from "./assets/pieces.txt?url";
import speech from "./assets/speech.onnx?url";
import type { Heard } from "./grammar.ts";
import { HIT, HitDetector } from "../dart-scorer/hit.ts";
import { RATE, Recognizer } from "./recognizer.ts";
import { Resampler } from "./resample.ts";

export type In = { init: true } | { rate: number } | { sound: Float32Array; at: number } | { sure: boolean };
export type Out = { ready: true } | { error: string } | { busy: boolean } | { other: string } | { hit: { sure: number; at: number } } | { heard: Heard; off: number; lead: number; text: string; from: number; to: number };
const post = (m: Out) => (self as unknown as Worker).postMessage(m);

let rec: Recognizer | null = null, resample = new Resampler(RATE, RATE), queue: { sound: Float32Array; at: number }[] = [], working = false, sure = false, busy = false;
const hits = new HitDetector();
const urls = { encoder, decoder, speech };

async function init() {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
  const r = new Recognizer(ort);
  const get = async (url: string) => {
    const a = await fetch(new URL(url, self.location.href));
    if (!a.ok) throw new Error(`HTTP ${a.status}`);
    return new Uint8Array(await a.arrayBuffer());
  };
  await r.load((n) => get(urls[n]), new TextDecoder().decode(await get(pieces)));
  rec = r;
  post({ ready: true });
}

async function work() {
  if (working || !rec) return;
  working = true;
  try {
    while (queue.length) {
      const { sound, at } = queue.shift()!;
      for (const s of await rec.listen(sound)) {
        // A plain yes or no only counts right after a question.
        const m = await rec.understand(s, (h) => sure || (h.kind !== "yes" && h.kind !== "no"));
        if (!m.match) { if (m.text) post({ other: m.text }); }
        else post({ ...m.match, text: m.text, from: at - (s.length / RATE) * 1000, to: at });
      }
      if (rec.busy !== busy) post({ busy: (busy = rec.busy) });
    }
  } catch (e) { post({ error: String(e) }); } finally { working = false; }
}

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if ("init" in m) init().catch((err) => post({ error: String(err) }));
  else if ("rate" in m) { queue = []; resample = new Resampler(m.rate, RATE); }
  else if ("sure" in m) sure = m.sure;
  else {
    const sound = resample.push(m.sound);
    // A dart landing is judged at once, and does not wait for the speech.
    for (const h of hits.push(sound)) if (h.sure > HIT) post({ hit: { sure: h.sure, at: m.at - h.ago } });
    // If the phone cannot keep up, old sound is of no use any more.
    if (queue.length > 60) { queue = []; rec?.reset(); }
    queue.push({ sound, at: m.at });
    void work();
  }
};
