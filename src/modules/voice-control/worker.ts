/// <reference lib="webworker" />
/** All listening runs here, off the page's main thread. Sound goes in, commands come out, and nothing leaves the phone. */
import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import encoder from "./assets/encoder.onnx?url";
import decoder from "./assets/decoder.onnx?url";
import speech from "./assets/speech.onnx?url";
import type { Heard } from "./grammar.ts";
import { RATE, Recognizer } from "./recognizer.ts";
import { Resampler } from "./resample.ts";

export type In = { init: number } | { sound: Float32Array; at: number } | { sure: boolean };
export type Out = { ready: true } | { error: string } | { busy: boolean } | { heard: Heard; off: number; lead: number; from: number; to: number };
const post = (m: Out) => (self as unknown as Worker).postMessage(m);

let rec: Recognizer | null = null, resample: Resampler, queue: { sound: Float32Array; at: number }[] = [], working = false, sure = false, busy = false;
const urls = { encoder, decoder, speech };

async function init(rate: number) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
  resample = new Resampler(rate, RATE);
  const r = new Recognizer(ort);
  await r.load(async (n) => {
    const a = await fetch(new URL(urls[n], self.location.href));
    if (!a.ok) throw new Error(`HTTP ${a.status}`);
    return new Uint8Array(await a.arrayBuffer());
  });
  rec = r;
  post({ ready: true });
}

async function work() {
  if (working || !rec) return;
  working = true;
  try {
    while (queue.length) {
      const { sound, at } = queue.shift()!;
      for (const s of await rec.listen(resample.push(sound))) {
        // A plain yes or no only counts right after a question.
        const m = await rec.understand(s, (h) => sure || (h.kind !== "yes" && h.kind !== "no"));
        if (m) post({ ...m, from: at - (s.length / RATE) * 1000, to: at });
      }
      if (rec.busy !== busy) post({ busy: (busy = rec.busy) });
    }
  } catch (e) { post({ error: String(e) }); } finally { working = false; }
}

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if ("init" in m) init(m.init).catch((err) => post({ error: String(err) }));
  else if ("sure" in m) sure = m.sure;
  else {
    // If the phone cannot keep up, old sound is of no use any more.
    if (queue.length > 60) { queue = []; rec?.reset(); }
    queue.push(m);
    void work();
  }
};
