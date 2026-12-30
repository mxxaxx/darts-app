import { describe, expect, it } from 'vitest';
import { apply, scoreAt } from './geometry.ts';
import { findBoard } from './boardFinder.ts';
import { locate } from './boardMesh.ts';
import { ScorerCore } from './scorer.ts';
import { changedAway, FLAT } from './tipNet.ts';

describe('scoreAt', () => {
  it('reads the usual beds', () => {
    expect(scoreAt(0, 0)).toEqual({ segment: 25, multiplier: 2 });
    expect(scoreAt(10, 0)).toEqual({ segment: 25, multiplier: 1 });
    expect(scoreAt(0, -103)).toEqual({ segment: 20, multiplier: 3 });
    expect(scoreAt(0, 166)).toEqual({ segment: 3, multiplier: 2 });
    expect(scoreAt(130, 0)).toEqual({ segment: 6, multiplier: 1 });
    expect(scoreAt(-130, 0)).toEqual({ segment: 11, multiplier: 1 });
    expect(scoreAt(0, -180).multiplier).toBe(0);
  });
});

describe('findBoard', () => {
  it('finds a drawn board seen at an angle', () => {
    const w = 640, h = 480, data = new Uint8ClampedArray(w * h * 4);
    const H = Float64Array.of(1.02, 0.12, 330, -0.08, 0.98, 236, 0.0004, -0.0003, 1);
    const [a, b, c, d, e, f, g, i, j] = H, det = a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
    const I = [e * j - f * i, c * i - b * j, b * f - c * e, f * g - d * j, a * j - c * g, c * d - a * f, d * i - e * g, b * g - a * i, a * e - b * d].map((v) => v / det);
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p += 4) {
      const W = I[6] * x + I[7] * y + I[8], X = (I[0] * x + I[1] * y + I[2]) / W, Y = (I[3] * x + I[4] * y + I[5]) / W, r = Math.hypot(X, Y);
      const k = Math.floor(((Math.atan2(X, -Y) * 180) / Math.PI + 369) / 18) % 20, s = scoreAt(X, Y);
      const col = r > 225 ? [140, 130, 120] : r > 170 ? [20, 20, 20] : s.multiplier === 1 && s.segment !== 25 ? (k % 2 ? [225, 210, 175] : [25, 24, 22]) : (s.segment === 25 ? s.multiplier === 2 : k % 2 === 0) ? [190, 40, 35] : [20, 120, 60];
      data.set([...col, 255], p);
    }
    const fit = findBoard({ data, width: w, height: h })!;
    expect(fit).toBeTruthy();
    for (const [x, y] of [[0, 0], [0, -170], [170, 0], [-120, 120]]) {
      const p = apply(fit.H, x, y), q = apply(H, x, y);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(1.5);
    }
  });
});

/** A drawn board with blue blocks for darts, `k` px per mm. */
function draw(k: number, darts: [number, number][], cx = 240, cy = 240, surround = [140, 130, 120], red = [190, 40, 35], green = [20, 120, 60]) {
  const n = 480, data = new Uint8ClampedArray(n * n * 4);
  for (let y = 0, p = 0; y < n; y++) for (let x = 0; x < n; x++, p += 4) {
    const X = (x - cx) / k, Y = (y - cy) / k, r = Math.hypot(X, Y), s = scoreAt(X, Y), w = Math.floor(((Math.atan2(X, -Y) * 180) / Math.PI + 369) / 18) % 20;
    const col = darts.some(([a, b]) => Math.abs(X - a) < 8 && Math.abs(Y - b) < 8) ? [30, 60, 230] : r > 225 ? surround : r > 170 ? [20, 20, 20]
      : s.multiplier === 1 && s.segment !== 25 ? (w % 2 ? [225, 210, 175] : [25, 24, 22]) : (s.segment === 25 ? s.multiplier === 2 : w % 2 === 0) ? red : green;
    data.set([...col, 255], p);
  }
  return { data, width: n, height: n };
}
/** Stands in for the network: a tip wherever blue is new. */
const fakeNet = (at: [number, number][]) => async (x: Float32Array) => {
  const n = FLAT * FLAT, m = FLAT / 2, o = new Float32Array(3 * m * m).fill(-10, 0, m * m);
  for (const [a, b] of at) {
    const px = Math.round(a / 0.8 + m), py = Math.round(b / 0.8 + m), i = py * FLAT + px, blue = (c: number) => x[c * n + 2 * n + i] > 0.7 && x[c * n + i] < 0.4;
    if (blue(3) && !blue(0)) o[(py >> 1) * m + (px >> 1)] = 3;
  }
  return o;
};

it('finds a small, faded board in a bright orange surround', () => {
  const p = locate(draw(0.7, [], 250, 230, [255, 70, 0], [115, 70, 65], [45, 90, 60]))!;
  expect(p).toBeTruthy();
  expect(Math.hypot(apply(p.H, 0, 0).x - 250, apply(p.H, 0, 0).y - 230)).toBeLessThan(1.5);
});

it('takes a long dart seen from the side for one dart, but not a wide change', () => {
  const n = FLAT * FLAT, grey = new Float32Array(3 * n).fill(0.5), paint = (from: number, to: number, half: number) => {
    const o = grey.slice();
    for (let y = 0; y < FLAT; y++) for (let x = 0; x < FLAT; x++) { const X = (x - FLAT / 2) * 0.8, Y = (y - FLAT / 2) * 0.8; if (X > from && X < to && Math.abs(Y) < half) for (let c = 0; c < 3; c++) o[c * n + y * FLAT + x] = 0.1; }
    return o;
  };
  const tip = [{ x: -90, y: 0 }];
  expect(changedAway(grey, paint(-90, 120, 12), tip)).toBe(0);
  expect(changedAway(grey, paint(-90, 120, 90), tip)).toBeGreaterThan(0.05);
});

describe('ScorerCore', () => {
  const A: [number, number] = [0, -60], B: [number, number] = [70, 40];
  const setup = () => {
    const got: string[] = [], core = new ScorerCore(fakeNet([A, B]), (e, v) => { if (e === 'dart') got.push(`dart ${(v as { segment: number }).segment}`); else if (e === 'dartsRemoved' || (e === 'boardStatus' && v === 'locked')) got.push(e === 'boardStatus' ? 'locked' : e); });
    const show = async (im: ReturnType<typeof draw>, n = 22) => { for (let i = 0; i < n; i++) await core.frame(im, im, () => im); };
    return { got, core, show };
  };
  it('scores a dart once and sees it pulled', async () => {
    const { got, show } = setup();
    await show(draw(1.1, [])); await show(draw(1.1, [A])); await show(draw(1.1, []));
    expect(got).toEqual(['locked', 'dart 20', 'dartsRemoved']);
  }, 60000);
  it('counts the darts in the board, leaving out those there before the turn', async () => {
    const got: number[] = [], one = async (x: Float32Array) => {
      const tips = await fakeNet([A, B])(new Float32Array([...new Float32Array(x.length), ...x])), n = tips.subarray(0, (FLAT / 2) ** 2).filter((v) => v > 0).length;
      return { tips, count: Float32Array.from([0, 1, 2, 3], (k) => (k === n ? 5 : 0)) };
    };
    const core = new ScorerCore(fakeNet([A, B]), (e, v) => { if (e === 'count') got.push((v as { seen: number }).seen); }, one);
    const show = async (im: ReturnType<typeof draw>, n = 40) => { for (let i = 0; i < n; i++) await core.frame(im, im, () => im); };
    await show(draw(1.1, [A])); core.resetTurn(); await show(draw(1.1, [A])); await show(draw(1.1, [A, B]));
    expect(got).toEqual([0, 0, 1]);
  }, 60000);
  it('after a heard dart it says so when none shows up, and keeps quiet when one does', async () => {
    const got: string[] = [], core = new ScorerCore(fakeNet([A, B]), (e) => { if (e === 'dart' || e === 'unseen') got.push(e); });
    const show = async (im: ReturnType<typeof draw>, n = 40) => { for (let i = 0; i < n; i++) await core.frame(im, im, () => im); };
    await show(draw(1.1, [])); expect(got).toEqual([]);
    core.heard(); await show(draw(1.1, [])); expect(got).toEqual(['unseen']);
    core.heard(); await show(draw(1.1, [A])); expect(got).toEqual(['unseen', 'dart']);
  }, 60000);
  it('a zoom adds, loses and removes nothing', async () => {
    const { got, core, show } = setup();
    await show(draw(0.9, [])); await show(draw(0.9, [A]));
    core.cameraMoving(true); await show(draw(1, [A], 230)); await show(draw(1.2, [A, B], 230));
    expect(got).toEqual(['locked', 'dart 20']);
    core.cameraMoving(false); await show(draw(1.25, [A], 236));
    expect(got).toEqual(['locked', 'dart 20', 'locked']);
    await show(draw(1.25, [A, B], 236)); await show(draw(1.25, [], 236));
    expect(got).toEqual(['locked', 'dart 20', 'locked', 'dart ' + scoreAt(...B).segment, 'dartsRemoved']);
  }, 60000);
});
