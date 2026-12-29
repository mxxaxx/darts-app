/** Small RGBA image helpers. No DOM types, so everything runs in a worker or in Node. */
export interface Rgba { data: Uint8ClampedArray | Uint8Array; width: number; height: number }

export function luma(im: Rgba): Float32Array {
  const n = im.width * im.height, o = new Float32Array(n), d = im.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) o[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  return o;
}
/** Red-minus-green signal: positive on red beds, negative on green ones, near zero on black, white and wood. */
export function opponent(im: Rgba): Float32Array {
  const n = im.width * im.height, o = new Float32Array(n), d = im.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2], mx = Math.max(r, g, b);
    // Divided by brightness so dim boards look like bright ones; +24 stops noise in black from exploding.
    if (r >= g) o[i] = (Math.max(0, r - Math.max(g, b)) / (mx + 24)) * 255;
    else o[i] = (-Math.max(0, g - Math.max(r, b * 0.92)) / (mx + 24)) * 255;
  }
  return o;
}
export function downscale(im: Rgba, maxSide: number): { im: Rgba; scale: number } {
  const f = Math.max(im.width, im.height) / maxSide;
  if (f <= 1) return { im, scale: 1 };
  const w = Math.round(im.width / f), h = Math.round(im.height / f), o = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * im.height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * im.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * im.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * im.width) / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const p = (yy * im.width + xx) * 4;
        r += im.data[p]; g += im.data[p + 1]; b += im.data[p + 2]; n++;
      }
      const q = (y * w + x) * 4;
      o[q] = r / n; o[q + 1] = g / n; o[q + 2] = b / n; o[q + 3] = 255;
    }
  }
  return { im: { data: o, width: w, height: h }, scale: w / im.width };
}
export function sample(a: Float32Array, w: number, h: number, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x < w - 1 && y < h - 1)) return NaN;
  const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, p = iy * w + ix;
  return (a[p] * (1 - fx) + a[p + 1] * fx) * (1 - fy) + (a[p + w] * (1 - fx) + a[p + w + 1] * fx) * fy;
}
export function blur3(a: Float32Array, w: number, h: number): Float32Array {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    t[p] = (a[x ? p - 1 : p] + 2 * a[p] + a[x < w - 1 ? p + 1 : p]) / 4;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    o[p] = (t[y ? p - w : p] + 2 * t[p] + t[y < h - 1 ? p + w : p]) / 4;
  }
  return o;
}
