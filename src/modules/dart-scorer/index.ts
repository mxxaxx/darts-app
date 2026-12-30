/**
 * Camera dart scoring for iPhone Safari, on the device.
 *
 *   const scorer = createDartScorer(videoElement);
 *   scorer.on('dart', (d) => ...);   // { segment 1-20 or 25, multiplier 0-3 (0 = miss), confidence 0-1, x, y }
 *   await scorer.start();
 */
import type { ScorerEvents } from './scorer.ts';
export type { DartEvent, ScorerEvents } from './scorer.ts';

export interface DartScorer {
  start(): Promise<void>;
  stop(): void;
  /** Call when the player's own turn begins. */
  resetTurn(): void;
  /** Look less often while somebody else throws, to save battery and heat. */
  setIdle(idle: boolean): void;
  /** The player took back a dart that was not one, so the turn has one more to come. */
  expectMore(): void;
  /** A dart was heard landing: look harder for it. `clear` when there is little doubt about the sound; then 'unseen' follows if no dart shows up. */
  heard(clear: boolean): void;
  /** true when a zoom begins, false once it has settled. No darts are reported from the start of a zoom until the next 'locked'. */
  cameraMoving(on: boolean): void;
  on<K extends keyof ScorerEvents>(event: K, cb: (value: ScorerEvents[K]) => void): () => void;
}

/** Shortest gap between two looks at the camera. */
const GAP = 110, IDLE_GAP = 800;

export function createDartScorer(video: HTMLVideoElement): DartScorer {
  const subs = new Map<string, Set<(v: never) => void>>();
  let worker: Worker | null = null, timer = 0, inFlight = false, last = 0, gap = GAP;
  const emit = (event: string, value: unknown) => subs.get(event)?.forEach((cb) => cb(value as never));

  const tick = async () => {
    if (!worker) return;
    timer = window.setTimeout(tick, 40);
    const now = performance.now();
    if (inFlight || now - last < gap || video.readyState < 2 || !video.videoWidth || document.hidden) return;
    inFlight = true; last = now;
    const w = worker;
    try {
      const frame = await createImageBitmap(video);
      if (w === worker && w) w.postMessage({ frame }, [frame]); else { frame.close(); inFlight = false; }
    } catch { inFlight = false; }
  };

  return {
    start: () => new Promise<void>((resolve, reject) => {
      if (worker) return resolve();
      const w = (worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
      const fail = (why: string) => { if (worker === w) { w.terminate(); worker = null; } reject(new Error(why)); };
      w.onerror = (e) => fail(e.message || 'The camera scorer could not load');
      w.onmessage = (e: MessageEvent) => {
        if (worker !== w) return;
        const m = e.data as { ready?: true; done?: true; error?: string; event?: string; value?: unknown };
        if (m.ready) { emit('boardStatus', 'searching'); resolve(); void tick(); }
        else if (m.error) fail(m.error);
        else if (m.done) inFlight = false;
        else if (m.event) emit(m.event, m.value);
      };
      w.postMessage({ init: true });
    }),
    stop() { clearTimeout(timer); worker?.terminate(); worker = null; inFlight = false; },
    setIdle(idle) { gap = idle ? IDLE_GAP : GAP; },
    expectMore() { worker?.postMessage({ more: true }); },
    cameraMoving(on) { worker?.postMessage({ moving: on }); },
    heard(clear) { worker?.postMessage({ heard: clear }); },
    resetTurn() { worker?.postMessage({ reset: true }); },
    on(event, cb) {
      const set = subs.get(event) ?? new Set(); subs.set(event, set); set.add(cb as (v: never) => void);
      return () => { set.delete(cb as (v: never) => void); };
    },
  };
}
