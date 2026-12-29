import { expect, test } from 'vitest';
import { apply, inv, mul, type Mat3 } from './geometry.ts';
import { BoardMesh, flightShift, voteFor } from './boardMesh.ts';
import { change, study, voteAt } from './irregular.ts';
import { flatten } from './tipNet.ts';

const W = 480, F = 430;
/** A drawn board; `dart` puts a grey, dart-shaped streak at its tip. */
function colour(x: number, y: number, dart?: { x: number; y: number }): number[] {
  if (dart) { const u = (x - dart.x) * 0.6 + (y - dart.y) * 0.8, v = Math.abs((x - dart.x) * 0.8 - (y - dart.y) * 0.6); if (u > 0 && u < 45 && v < (u > 25 ? 8 : 3)) return [120, 120, 190]; }
  const r = Math.hypot(x, y), k = Math.floor(((Math.atan2(x, -y) * 180) / Math.PI + 369) / 18) % 20, a = (((Math.atan2(x, -y) * 180) / Math.PI + 369) % 18) - 9;
  if (r > 225) return [90, 80, 70]; if (r > 170) return [22, 22, 22]; if (r < 6.35) return [200, 40, 45]; if (r < 15.9) return [30, 120, 65];
  if (9 - Math.abs(a) < 40 / r) return [170, 170, 170];
  if ((r > 99 && r < 107) || r > 162) return k % 2 ? [30, 120, 65] : [200, 40, 45];
  return k % 2 ? [215, 200, 160] : [28, 27, 26];
}
function shoot(yaw: number, roll: number, dx: number, dart?: { x: number; y: number }) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), c = Math.cos(roll), s = Math.sin(roll), z = 430;
  const H: Mat3 = mul(Float64Array.of(F, 0, W / 2, 0, F, W / 2, 0, 0, 1), Float64Array.of(c * cy, -s, dx, s * cy, c, 4, -sy, 0, z)), I = inv(H), d = new Uint8ClampedArray(W * W * 4);
  for (let y = 0, p = 0; y < W; y++) for (let x = 0; x < W; x++, p += 4) { const q = apply(I, x, y), v = colour(q.x, q.y, dart), n = ((x * 7 + y * 13) % 9) - 4; d[p] = v[0] + n; d[p + 1] = v[1] + n; d[p + 2] = v[2] + n; d[p + 3] = 255; }
  return { im: { data: d, width: W, height: W }, H };
}
const off = (H: Mat3, T: Mat3) => { const I = inv(H); let m = 0; for (const [x, y] of [[0, 0], [150, 0], [0, 150], [-150, 0], [0, -150]]) { const t = apply(T, x, y), q = apply(I, t.x, t.y); m = Math.max(m, Math.hypot(q.x - x, q.y - y)); } return m; };

test('the mesh follows the board from picture to picture', () => {
  const m = new BoardMesh();
  for (let i = 0; i < 4; i++) { const s = shoot(0.3 + i * 0.01, 0.05, i * 2), v = m.see(s.im)!; expect(v).toBeTruthy(); expect(off(v.H, s.H)).toBeLessThan(0.8); }
});
test('no board, no mesh', () => { expect(new BoardMesh().see({ data: new Uint8ClampedArray(W * W * 4).fill(120), width: W, height: W })).toBeNull(); });
test('a new dart breaks the pattern, a moved phone does not', () => {
  const t = { x: 40, y: -60 }, a = shoot(0.2, 0, 0), b = shoot(0.24, 0.02, 3), d = shoot(0.24, 0.02, 3, t), A = study(flatten(a.im, a.H)), B = study(flatten(b.im, b.H)), D = study(flatten(d.im, d.H));
  expect(voteAt(t.x, t.y, change(A, D)).p).toBeGreaterThan(0.4); expect(voteAt(t.x, t.y, change(A, B)).p).toBeLessThan(0.3); expect(voteAt(-90, 80, change(A, D)).p).toBeLessThan(0.3);
});
test('two views tell how far flights slide', () => { const a = shoot(0.2, 0, 0), b = shoot(0.2, 0.3, 9), c = shoot(0.35, 0, 0); expect(flightShift(a.H, b.H, a.im)).toBeLessThan(6); expect(flightShift(a.H, c.H, a.im)).toBeGreaterThan(10); });
test('a tip near a wire is less sure', () => { expect(voteFor(0, -103, 0.8)).toMatchObject({ segment: 20, multiplier: 3 }); expect(voteFor(0, -103, 0.8).p).toBeGreaterThan(voteFor(0, -106.6, 0.8).p); });
