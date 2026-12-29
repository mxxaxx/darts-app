import { expect, it, vi } from "vitest";
import { createZoomer } from "../src/zoom";
const track = (cap: object, zoom?: number, slow = 10) => ({
  calls: [] as number[],
  getCapabilities: () => cap, getSettings: () => ({ zoom }),
  applyConstraints(c: { advanced: { zoom: number }[] }) { this.calls.push(c.advanced[0].zoom); return new Promise<void>((r) => setTimeout(r, slow)); },
});
it("merges a pinch into few camera calls and ends on the last value", async () => {
  vi.useFakeTimers();
  const t = track({ zoom: { min: 1, max: 10 } }, 2), log: string[] = [];
  const z = createZoomer(t as never, { change: () => {}, moving: (m) => log.push(String(m)) });
  expect([z.min, z.max, z.value]).toEqual([0.5, 5, 1]);
  for (let i = 1; i <= 20; i++) z.set(1 + i / 20);
  expect(log).toEqual(["true"]);
  await vi.advanceTimersByTimeAsync(200);
  expect(t.calls).toEqual([2.1, 4]);
  expect(log).toEqual(["true"]);
  await vi.advanceTimersByTimeAsync(400);
  expect(log).toEqual(["true", "false"]);
  z.set(99); expect(z.value).toBe(5);
  vi.useRealTimers();
});
it("only enlarges the picture when the camera cannot zoom, and leaves scoring alone", () => {
  const moving = vi.fn(), change = vi.fn(), t = track({});
  const z = createZoomer(t as never, { change, moving });
  z.set(2);
  expect(z.real).toBe(false); expect(change).toHaveBeenCalledWith(2); expect(moving).not.toHaveBeenCalled(); expect(t.calls).toEqual([]);
});
