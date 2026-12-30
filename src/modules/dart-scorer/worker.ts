/// <reference lib="webworker" />
/** All vision runs here, off the page's main thread. */
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import pairUrl from './assets/dart-tips.onnx?url';
import smallUrl from './assets/dart-tips-small.onnx?url';
import oneUrl from './assets/dart-count.onnx?url';
import { ScorerCore, TRACK } from './scorer.ts';
import { FLAT } from './tipNet.ts';

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);
/** How long this phone takes: per camera frame, and per network run. */
const spent: number[] = [], frames: number[] = [];
const middle = (a: number[]) => Math.round([...a].sort((p, q) => p - q)[a.length >> 1] ?? 0);
/** A phone that needs longer than this (ms) for one run of the main network uses the smaller one, about half the work. */
const SLOW = 300;
let core: ScorerCore | null = null, model: 'large' | 'small' = 'large';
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
  const load = async (url: string, input: string, ch: number) => {
    const s = await ort.InferenceSession.create(new URL(url, self.location.href).href, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    const run = async (x: Float32Array) => {
      const t = performance.now(), r = await s.run({ [input]: new ort.Tensor('float32', x, [1, ch, FLAT, FLAT]) });
      spent.push(performance.now() - t);
      return { tips: r.tips.data as Float32Array, count: r.count?.data as Float32Array };
    };
    return Object.assign(run, { free: () => s.release() });
  };
  const [wide, one] = await Promise.all([load(pairUrl, 'pair', 6), load(oneUrl, 'image', 3)]);
  // Time it once it is warm. What is in the picture makes no difference to the time.
  let pair = wide;
  const still = new Float32Array(6 * FLAT * FLAT);
  for (let i = 0; i < 3; i++) await wide(still);
  if (Math.min(...spent.slice(-2)) > SLOW) { model = 'small'; pair = await load(smallUrl, 'pair', 6); await wide.free(); await pair(still); }
  spent.length = 0;
  core = new ScorerCore(async (x) => (await pair(x)).tips, (event, value) => post({ event, value }), one);
  post({ ready: true });
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data as { init?: true; reset?: true; more?: true; moving?: boolean; heard?: boolean; frame?: ImageBitmap };
  if (m.init) { init().catch((err) => post({ error: String(err) })); return; }
  if (m.reset) { core?.resetTurn(); return; }
  if (m.more) { core?.expectMore(); return; }
  if (m.moving !== undefined) { core?.cameraMoving(m.moving); return; }
  if (m.heard !== undefined) { core?.heard(m.heard); return; }
  const bmp = m.frame;
  if (!bmp) return;
  try {
    if (core) {
      const f = Math.min(1, TRACK / Math.max(bmp.width, bmp.height));
      const t = performance.now(), runs = spent.length;
      await core.frame(pixels(small, bmp, Math.round(bmp.width * f), Math.round(bmp.height * f)), bmp, () => pixels(big, bmp, bmp.width, bmp.height));
      if (spent.length === runs) frames.push(performance.now() - t);
      if (spent.length >= 12 && frames.length >= 12) { post({ event: 'speed', value: { frame: middle(frames), network: middle(spent), model } }); spent.length = frames.length = 0; }
    }
  } catch (err) { console.warn('dart-scorer', err); } finally { bmp.close(); post({ done: true }); }
};
