/**
 * Live scoring state machine. Pure logic: feed it camera frames, it emits events. No DOM.
 *
 * Every frame: keep track of the board as the phone moves (cheap). When the picture has been changing and
 * then holds still, compare it with the last settled picture of the board and score whatever is new.
 */
import { apply, bedCertainty, inv, R, scaled, scoreAt, type Mat3 } from './geometry.ts';
import { contrast, findBoard, patternScore, planes, refine, type BoardFit, type Rings } from './boardFinder.ts';
import { type Rgba } from './image.ts';
import { changedAway, changedSince, FLAT, sharpness, flatten, newTips, type Flat, type RunTips } from './tipNet.ts';

export interface DartEvent { segment: number; multiplier: 0 | 1 | 2 | 3; confidence: number; /** where it landed, mm from the bull, x right, y down */ x: number; y: number }
export interface ScorerEvents {
  boardStatus: 'searching' | 'locked' | 'lost';
  lighting: { ok: boolean; reason?: string };
  framing: { ok: boolean; hint?: string };
  dart: DartEvent;
  dartsRemoved: void;
  /** where the board is: bull as a share of the frame's width and height, outer double ring's radius as a share of its shorter side */
  board: { x: number; y: number; r: number };
}
export type Emit = <K extends keyof ScorerEvents>(event: K, value: ScorerEvents[K]) => void;

export const TRACK = 480; // side used for tracking between full looks

/** What a change must look like to count as a dart. Tuned on simulated scenes where nobody throws and on real throws. */
export const LIMIT = { looks: 3, score: 0.4, weak: 0.28, miss: 0.5, clean: 0.001, undoLocal: 0.85, undoWide: 0.55, local: 0.004, wide: 0.025, focus: 0.75 };

/** Darts land one at a time, so a second one in the same look must be clear in its own right. */
const throwOf = <T extends { x: number; y: number; score: number }>(t: T[]): T[] =>
  t.filter((p, i) => i === 0 || (p.score > 0.5 && t.slice(0, i).every((q) => Math.hypot(p.x - q.x, p.y - q.y) > 7 || p.score > 0.65)));

export class ScorerCore {
  private fit: BoardFit | null = null; // in full-frame pixels
  private status: ScorerEvents['boardStatus'] | null = null;
  private ref: Flat | null = null; // last settled board
  private refSmall: Flat | null = null; // the same moment as seen in the small tracking picture
  private empty: Flat | null = null; // board without darts, once known
  private tips: { x: number; y: number }[] = [];
  private max = 3; // darts this turn can still bring in all
  private prev: Flat | null = null;
  private still = 0; private moved = true; private misses = 0; private steadyLook = 0;
  private lightKey = ''; private frameKey = '';
  private recent: number[] = [];
  private busy = false; private quiet = 0; private skipped = 0;
  private refCrisp = 1; private soft = 0; private pulled = 0;
  private looks = 0; private hyps: { x: number; y: number; n: number; sum: number; undo: number; away: number; first: number; last: number }[] = [];
  private moving = false; private rebase = false; private epoch = 0; private told = 0;
  trace?: (o: unknown) => void;
  private emit: Emit; private run: RunTips;
  constructor(run: RunTips, emit: Emit) { this.run = run; this.emit = emit; }

  /** Player's turn begins. Darts still in the board become part of the background. */
  resetTurn(): void { this.epoch++; this.empty = this.tips.length ? null : this.ref; this.tips = []; this.max = 3; this.moved = true; this.still = 0; this.forget(); }
  /** The app moves the picture itself (zoom). Nothing counts until the board is found again; darts already scored stay scored. */
  cameraMoving(on: boolean): void {
    this.moving = on; this.epoch++; this.forget();
    if (!on) { this.fit = null; this.ref = null; this.refSmall = null; this.prev = null; this.status = null; this.rebase = true; this.moved = true; this.still = 0; this.misses = 0; this.recent = []; }
  }
  /** One of the darts was not a dart, so the turn has one more to come. */
  expectMore(): void { this.max++; }
  get board(): { H: Mat3; rings: Rings } | null { return this.fit; }

  /** `small` is the frame scaled down to about 480 px, `size` the full frame's size, `full` fetches the full frame when needed. */
  async frame(small: Rgba, size: { width: number; height: number }, full: () => Rgba): Promise<void> {
    if (this.busy || this.moving) return;
    this.busy = true;
    try { await this.step(small, size, full); } finally { this.busy = false; }
  }

  private setStatus(s: ScorerEvents['boardStatus']) { if (s !== this.status) { this.status = s; this.emit('boardStatus', s); } }

  private tellBoard(H: Mat3, im: { width: number; height: number }): void {
    const t = performance.now(); if (t - this.told < 900) return; this.told = t;
    const c = apply(H, 0, 0); let r = 0;
    for (let a = 0; a < 8; a++) { const p = apply(H, Math.cos((a * Math.PI) / 4) * 170, Math.sin((a * Math.PI) / 4) * 170); r = Math.max(r, Math.hypot(p.x - c.x, p.y - c.y)); }
    this.emit('board', { x: c.x / im.width, y: c.y / im.height, r: r / Math.min(im.width, im.height) });
  }

  private async step(small: Rgba, im: { width: number; height: number }, grab: () => Rgba): Promise<void> {
    const scale = small.width / im.width, P = planes(small);
    let coarse: BoardFit | null = null;
    if (this.fit) {
      const c = refine(P, scaled(this.fit.H, scale), 9, 6, this.fit.rings);
      if (c.support > 0.42 && patternScore(P, c.H) > 0.45) coarse = c;
    }
    if (!coarse) {
      coarse = findBoard(small, P);
      if (coarse && coarse.support < 0.42) coarse = null;
    }
    if (!coarse) {
      this.still = 0; this.moved = true; this.prev = null;
      if (++this.misses >= 4) { this.setStatus(this.fit || this.status === 'locked' ? 'lost' : this.status ?? 'searching'); this.fit = null; if (this.misses >= 12) this.frameHint('Point the camera at the whole dartboard.'); }
      else if (!this.status) this.setStatus('searching');
      if (this.misses >= 4) this.checkDark(P.L);
      return;
    }
    this.misses = 0;
    const H = scaled(coarse.H, 1 / scale);
    this.fit = { ...coarse, H };
    if (!this.rebase) this.setStatus('locked');
    this.tellBoard(H, im);
    this.checkFraming(H, im);
    this.checkLight(P, coarse.H);

    // Motion is judged on the flattened board, so a moving phone alone does not count as a throw.
    const now = flatten(small, coarse.H);
    const motion = this.prev ? changedSince(this.prev, now) : 1;
    this.prev = now;
    // What counts as movement depends on this phone's usual shake and grain.
    const usual = [...this.recent].sort((a, b) => a - b)[this.recent.length >> 1] ?? 0;
    this.recent.push(motion); if (this.recent.length > 9) this.recent.shift();
    if (motion > Math.min(0.03, Math.max(0.003, usual * 1.8))) { this.still = 0; this.moved = true; return; }
    this.still++;
    // Look when the settled board differs from the last scored one, and now and then regardless.
    if (this.still >= 2 && !this.moved && this.refSmall && changedSince(this.refSmall, now) > 0.0007) this.steadyLook += 2;
    if (this.still < 2 || (!this.moved && ++this.steadyLook < (this.looks || this.soft || this.pulled ? 2 : 6))) return;
    this.moved = false; this.steadyLook = 0;
    await this.look(grab(), H, now);
  }

  private async look(im: Rgba, H0: Mat3, tiny: Flat): Promise<void> {
    const full = refine(planes(im), H0, Math.max(3, (3 * Math.max(im.width, im.height)) / TRACK), 6, this.fit!.rings);
    if (full.support < 0.42) return;
    this.fit = full;
    const now = flatten(im, full.H), crisp = sharpness(now);
    if (!this.ref) { this.settleOn(now, tiny, crisp); if (!this.tips.length) this.empty = now; if (this.rebase) { this.rebase = false; this.setStatus('locked'); } return; }
    const epoch = this.epoch, ref = this.ref, diff = changedSince(ref, now), faint = changedSince(ref, now, 0.04);
    if (diff > 0.22) { this.forget(); return; } // someone is in front of the board
    if (faint < 0.00008 && diff < 0.0006) { this.forget(); this.refSmall = tiny; return; }
    const small = diff < 0.0006;
    if (small && this.quiet > 0 && faint < this.quiet * 1.6 && ++this.skipped < 6) return;
    this.skipped = 0;
    // While the camera refocuses the whole picture changes: wait for it, and if it stays that way, start from there.
    const focus = crisp / this.refCrisp;
    if (focus < LIMIT.focus || focus > 1 / LIMIT.focus) { this.hyps = []; if (++this.soft >= 6) this.settleOn(now, tiny, crisp); return; }
    this.soft = 0;

    // Pulled when every dart is seen to go, or the board looks far more like the empty one than like the last picture.
    const like = this.empty && this.tips.length ? [changedSince(this.empty, now), changedSince(this.empty, ref)] : null;
    const bare = like !== null && like[1] > 0.0012 && like[0] < like[1] * 0.35;
    const gone = bare ? [] : await newTips(this.run, now, ref);
    if (epoch !== this.epoch) return; // the turn changed or a zoom began meanwhile
    const lost = gone.filter((t) => t.score > 0.3 && this.tips.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 12)).length;
    if (this.tips.length > 0 && (bare || lost >= this.tips.length)) {
      if (++this.pulled < 2) return;
      this.tips = []; this.max = 3; this.settleOn(now, tiny, crisp); this.empty = now; this.emit('dartsRemoved', undefined); return;
    }
    this.pulled = 0;
    if (lost) return; // darts are being pulled: wait until the board is clear
    if (this.tips.length >= this.max) return; // a turn is three darts; anything else is a hand or a pulled dart

    // A dart must be seen in the same place in several separate looks, and be the only thing that changed.
    const undo = gone.length ? gone[0].score : 0; // the same change read backwards: a dart that landed leaves nothing here
    const seen = await newTips(this.run, ref, now);
    if (epoch !== this.epoch) return;
    const added = seen.filter((t) => !this.tips.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 3));
    this.looks++;
    for (const t of added) {
      const h = this.hyps.find((q) => Math.hypot(q.x - t.x, q.y - t.y) < 5), away = changedAway(ref, now, added.filter((q) => q === t || q.score > 0.5));
      if (h) { h.x += (t.x - h.x) / ++h.n; h.y += (t.y - h.y) / h.n; h.sum += t.score; h.undo += undo; h.away += away; h.last = this.looks; }
      else this.hyps.push({ x: t.x, y: t.y, n: 1, sum: t.score, undo, away, first: this.looks, last: this.looks });
    }
    const L = this.looks;
    if (L < LIMIT.looks) return;
    // Judged from the look where it first showed up; looks without it count as zero.
    const rated = this.hyps.filter((h) => h.last === L).map((h) => ({ x: h.x, y: h.y, score: h.sum / (L - h.first + 1), undo: h.undo / h.n, away: h.away / h.n, n: h.n })).sort((p, q) => q.score - p.score);
    this.trace?.({ L, diff, faint, focus, rated: rated.slice(0, 3) });
    const clear = (h: (typeof rated)[0]) => h.away < LIMIT.clean ? h.score > LIMIT.weak && h.undo < h.score * LIMIT.undoLocal
      : h.score > LIMIT.score && (h.away < LIMIT.local ? h.undo < h.score * LIMIT.undoLocal : h.away < LIMIT.wide && h.undo < h.score * LIMIT.undoWide);
    const good = rated.filter((h) => clear(h) && (Math.hypot(h.x, h.y) < full.rings.doubleOut + 3 || h.score > LIMIT.miss));
    const fresh = good.filter((h) => h.n >= LIMIT.looks);
    if (!fresh.length) {
      if (small && L >= LIMIT.looks && !good.length) { this.quiet = faint; this.forget(); return; }
      // Something changed for good but it is not a dart (light, a moved phone, a pulled dart nobody threw this turn): accept it.
      if (L >= LIMIT.looks + (good.length ? 6 : rated.some((h) => h.score > LIMIT.weak) || changedAway(ref, now, []) > LIMIT.wide ? 5 : 2)) this.settleOn(now, tiny, crisp);
      return;
    }
    for (const t of throwOf(fresh).slice(0, this.max - this.tips.length)) {
      this.tips.push({ x: t.x, y: t.y });
      const s = scoreAt(t.x, t.y, full.rings), sure = bedCertainty(t.x, t.y, 1.6, full.rings);
      this.emit('dart', { ...s, x: t.x, y: t.y, confidence: Math.min(1, t.score * 1.5) * sure });
    }
    this.settleOn(now, tiny, crisp);
  }
  /** Take this picture as the board to compare with from here on. */
  private settleOn(now: Flat, tiny: Flat, crisp: number): void { this.ref = now; this.refSmall = tiny; this.refCrisp = crisp; this.quiet = 0; this.forget(); }
  private forget(): void { this.hyps = []; this.looks = 0; this.soft = 0; this.pulled = 0; }

  // A hint must hold for a few frames before it shows, so an arm passing by does not trigger it.
  private pend: Record<'framing' | 'lighting', { key: string; n: number }> = { framing: { key: '', n: 0 }, lighting: { key: '', n: 0 } };
  private settle(kind: 'framing' | 'lighting', text: string | undefined): boolean {
    const p = this.pend[kind], key = text ?? '';
    if (p.key !== key) { p.key = key; p.n = 0; }
    return ++p.n >= 5;
  }
  private frameHint(hint?: string) {
    if (this.settle('framing', hint) && (hint ?? 'ok') !== this.frameKey) { this.frameKey = hint ?? 'ok'; this.emit('framing', hint ? { ok: false, hint } : { ok: true }); }
  }
  private lightHint(reason?: string) {
    if (this.settle('lighting', reason) && (reason ?? 'ok') !== this.lightKey) { this.lightKey = reason ?? 'ok'; this.emit('lighting', reason ? { ok: false, reason } : { ok: true }); }
  }

  private checkFraming(H: Mat3, im: { width: number; height: number }): void {
    const pt = (a: number, r: number) => apply(H, Math.sin((a * Math.PI) / 180) * r, -Math.cos((a * Math.PI) / 180) * r);
    let l = 0, r = 0, t = 0, b = 0;
    for (let a = 0; a < 360; a += 10) { const p = pt(a, 185); if (p.x < 0) l++; if (p.x > im.width) r++; if (p.y < 0) t++; if (p.y > im.height) b++; }
    const d1 = Math.hypot(pt(0, 170).x - pt(180, 170).x, pt(0, 170).y - pt(180, 170).y), d2 = Math.hypot(pt(90, 170).x - pt(270, 170).x, pt(90, 170).y - pt(270, 170).y);
    const e1 = Math.hypot(pt(45, 170).x - pt(225, 170).x, pt(45, 170).y - pt(225, 170).y), e2 = Math.hypot(pt(135, 170).x - pt(315, 170).x, pt(135, 170).y - pt(315, 170).y);
    const big = Math.max(d1, d2, e1, e2), min = Math.min(d1, d2, e1, e2);
    let hint: string | undefined;
    if ((l && r) || (t && b)) hint = 'Move the phone back a little. The board does not fit in the picture.';
    else if (l) hint = 'Turn the phone a little to the left. Part of the board is cut off.';
    else if (r) hint = 'Turn the phone a little to the right. Part of the board is cut off.';
    else if (t) hint = 'Tilt the phone up a little. The top of the board is cut off.';
    else if (b) hint = 'Tilt the phone down a little. The bottom of the board is cut off.';
    else if (big < 300) hint = 'Move the phone closer to the board.';
    else if (min / big < 0.6) hint = 'Move the phone more in front of the board. The angle is too steep.';
    this.frameHint(hint);
  }

  private checkDark(L: Float32Array): void {
    let s = 0; for (let i = 0; i < L.length; i += 16) s += L[i];
    if (s / Math.ceil(L.length / 16) < 28) this.lightHint('It is too dark to see the board. Turn on more light.');
  }

  private checkLight(P: ReturnType<typeof planes>, H: Mat3): void {
    const c = contrast(P, H);
    let lo = 1e9, hi = 0, blown = 0, n = 0;
    for (let q = 0; q < 4; q++) { // light sectors in each quarter of the board
      const v: number[] = [];
      for (let k = q * 5; k < q * 5 + 5; k++) if (k % 2) for (const r of [60, 80, 125, 145]) {
        const a = (k * 18 * Math.PI) / 180, p = apply(H, Math.sin(a) * r, -Math.cos(a) * r), x = Math.round(p.x), y = Math.round(p.y);
        if (x >= 0 && y >= 0 && x < P.w && y < P.h) { const u = P.L[y * P.w + x]; v.push(u); n++; if (u > 250) blown++; }
      }
      v.sort((a, b) => a - b);
      if (v.length) { const m = v[v.length >> 1]; lo = Math.min(lo, m); hi = Math.max(hi, m); }
    }
    let reason: string | undefined;
    if (c.white < 62) reason = 'The board is too dark. Turn on more light.';
    else if (n && blown / n > 0.4) reason = 'The light on the board is too bright. Dim it or point it away.';
    else if (lo < hi * 0.35) reason = 'Part of the board is in shadow. Move the light to cover the whole board.';
    else if (c.L < 45) reason = 'The board looks washed out. Avoid glare or a bright light behind it.';
    this.lightHint(reason);
  }
}
export { FLAT, inv, R };
