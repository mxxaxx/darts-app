/// <reference lib="webworker" />
/** All vision runs here, off the page's main thread. */
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import modelUrl from './assets/dart-tips.onnx?url';
import { ScorerCore, TRACK } from './scorer.ts';
import { FLAT } from './tipNet.ts';

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
let core: ScorerCore | null = null;
let small: OffscreenCanvas, big: OffscreenCanvas;

function pixels(c: OffscreenCanvas, bmp: ImageBitmap, w: number, h: number) {
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'medium';
  g.drawImage(bmp, 0, 0, w, h);
  return { data: g.getImageData(0, 0, w, h).data, width: w, height: h };
}

async function init() {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
  small = new OffscreenCanvas(1, 1); big = new OffscreenCanvas(1, 1);
  const session = await ort.InferenceSession.create(new URL(modelUrl, self.location.href).href, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  const run = async (x: Float32Array) => {
    const r = await session.run({ pair: new ort.Tensor('float32', x, [1, 6, FLAT, FLAT]) });
    return r.tips.data as Float32Array;
  };
  core = new ScorerCore(run, (event, value) => post({ event, value }));
  post({ ready: true });
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data as { init?: true; reset?: true; more?: true; moving?: boolean; frame?: ImageBitmap };
  if (m.init) { init().catch((err) => post({ error: String(err) })); return; }
  if (m.reset) { core?.resetTurn(); return; }
  if (m.more) { core?.expectMore(); return; }
  if (m.moving !== undefined) { core?.cameraMoving(m.moving); return; }
  const bmp = m.frame;
  if (!bmp) return;
  try {
    if (core) {
      const f = Math.min(1, TRACK / Math.max(bmp.width, bmp.height));
      await core.frame(pixels(small, bmp, Math.round(bmp.width * f), Math.round(bmp.height * f)), bmp, () => pixels(big, bmp, bmp.width, bmp.height));
    }
  } catch (err) { console.warn('dart-scorer', err); } finally { bmp.close(); post({ done: true }); }
};
