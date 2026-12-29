// Camera zoom. Uses the phone's own zoom, which gives the scorer more detail.
// A phone that has none only gets the picture enlarged: the scorer already reads the full picture.
type ZoomTrack = Omit<MediaStreamTrack, "getCapabilities"> & { getCapabilities?: () => { zoom?: { min: number; max: number } } };

export const SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } };
const SETTLE_MS = 400;

export interface Zoomer {
  readonly min: number; readonly max: number;
  /** Relative to how the camera opened: 1 is no zoom. */
  readonly value: number;
  readonly real: boolean;
  set(v: number): void;
  close(): void;
}

/**
 * moving(true) runs before the picture starts to change, moving(false) once it has been still for a moment.
 * Fast changes are merged: only the newest value waits while the camera is busy.
 */
export function createZoomer(track: MediaStreamTrack, on: { change: (v: number) => void; moving: (m: boolean) => void }): Zoomer {
  const t = track as unknown as ZoomTrack;
  const cap = t.getCapabilities?.().zoom;
  const real = !!cap && cap.max > cap.min;
  const base = (real && (t.getSettings() as { zoom?: number }).zoom) || (real ? Math.max(1, cap!.min) : 1);
  const min = real ? cap!.min / base : 1, max = real ? Math.min(cap!.max / base, 8) : 4;
  let value = 1, wanted: number | null = null, busy = false, moving = false, closed = false, timer: ReturnType<typeof setTimeout> | undefined;

  const settle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!closed && !busy && moving) { moving = false; on.moving(false); } }, SETTLE_MS);
  };
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (wanted !== null && !closed) {
      const v = wanted;
      wanted = null;
      // The size goes along because every call replaces all earlier wishes.
      try { await t.applyConstraints({ ...SIZE, advanced: [{ zoom: v * base } as MediaTrackConstraintSet] }); } catch (e) { console.warn("zoom", e); }
    }
    busy = false;
    settle();
  };
  return {
    min, max, real,
    get value() { return value; },
    set(v) {
      const next = Math.round(Math.min(max, Math.max(min, v)) * 100) / 100;
      if (closed || !Number.isFinite(next) || next === value) return;
      value = next;
      on.change(next);
      if (!real) return;
      if (!moving) { moving = true; on.moving(true); }
      clearTimeout(timer);
      wanted = next;
      void pump();
    },
    close() { closed = true; clearTimeout(timer); },
  };
}
