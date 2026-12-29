import { describe, expect, it } from 'vitest';
import { apply, scoreAt } from './geometry.ts';
import { findBoard } from './boardFinder.ts';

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
