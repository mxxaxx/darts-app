/**
 * Live scoring state machine. Pure logic: feed it camera frames, it emits events. No DOM.
 *
 * Every frame: keep track of the board as the phone moves (cheap). When the picture has been changing and
 * then holds still, compare it with the last settled picture of the board and score whatever is new.
 */
import { apply, inv, R, scaled, scoreAt, type Mat3 } from './geometry.ts';
import { BoardMesh, flightShift, voteFor } from './boardMesh.ts';
import { change, study, voteAt, type Board } from './irregular.ts';
import { vote } from './vote.ts';
import { contrast, planes, type BoardFit, type Rings } from './boardFinder.ts';
import { type Rgba } from './image.ts';
import { chances, changedAway, patched, changedSince, FLAT, flatten, newTips, readTips, sharpness, type Flat, type RunBoard, type RunTips, type Tip } from './tipNet.ts';

export interface DartEvent { segment: number; multiplier: 0 | 1 | 2 | 3; confidence: number; /** where it landed, mm from the bull, x right, y down */ x: number; y: number }
export interface ScorerEvents {
  boardStatus: 'searching' | 'locked' | 'lost';
  lighting: { ok: boolean; reason?: string };
  framing: { ok: boolean; hint?: string };
  dart: DartEvent;
  dartsRemoved: void;
  /** where the board is: bull as a share of the frame's width and height, outer double ring's radius as a share of its shorter side */
  board: { x: number; y: number; r: number };
  /** darts in the board now, not counting those there when the turn began; looks at whole pictures, whatever was scored; sent again after every scored dart, even if the number is the same */
  count: { seen: number; sure: number };
  /** a dart was heard (see heard()) but none was found: it may have missed the board */
  unseen: void;
  /** ms this phone needs per camera frame and per network run, now and then */
  speed: { frame: number; network: number; /** which main network this phone got */ model: 'large' | 'small' };
}
export type Emit = <K extends keyof ScorerEvents>(event: K, value: ScorerEvents[K]) => void;

export const TRACK = 480; // side used for tracking between full looks

/** What a change must look like to count as a dart. Tuned on simulated scenes where nobody throws and on real throws. */
export const LIMIT = { looks: 3, /** votes needed */ yes: 1.2, /** the same after many pictures that all agree */ least: 0.4, /** enough after two looks */ sure: 3.5, /** off the board */ miss: 2, focus: 0.75, /** mm a flight may seem to slide because the phone moved; a resting phone stays under 4 */ slide: 8, /** extra votes needed once it slid further */ turned: 2, /** mm past which nothing can be told apart any more */ far: 14, /** the count says one dart more: chance from which nothing is taken as background */ grew: 0.6, /** looks a heard dart has to show up, how many of them it gets a bonus, and that bonus in votes */ wait: 12, fresh: 6, heard: 2.5 };

/** Darts land one at a time, so a second one in the same look must be clear in its own right. */
const throwOf = <T extends { x: number; y: number; score: number }>(t: T[]): T[] =>
  t.filter((p, i) => i === 0 || (p.score > 0.5 && t.slice(0, i).every((q) => Math.hypot(p.x - q.x, p.y - q.y) > 7 || p.score > 0.65)));

/** Chance that `b` counts more darts than `a`. The network stops at three, so a board that was full already says nothing. */
const more = (a: number[], b: number[]): number => a.reduce((s, p, i) => s + p * b.slice(i + 1).reduce((t, q) => t + q, 0), 0);

export class ScorerCore {
  private mesh = new BoardMesh();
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
  private refH: Mat3 | null = null; // where the camera stood when `ref` was taken
  private looks = 0; private hyps: { x: number; y: number; n: number; sum: number; undo: number; away: number; seen: number; before: number; odd: number; first: number; last: number }[] = [];
  private moving = false; private rebase = false; private epoch = 0; private told = 0;
  trace?: (o: unknown) => void;
  private emit: Emit; private run: RunTips; private one: RunBoard | null;
  private base: Flat | null = null; private baseCount: number[] | null = null; // the board as this turn began
  private votes: number[][] = []; // counts from the looks at the present change
  private due = 2; private tally: number[][] = []; private counted = '';
  private refStudy: Board | null = null;
  private refCount: number[] | null = null; // and how many it counts there
  private slid = 0;
  private ear = 0; private clear = false; private earFrom = 0; // looks left for a dart that was heard, and the look it can have shown up in first
  private refSeen: Tip[] | null = null; // darts the one-picture model sees in the last settled picture
  /** `run` compares two pictures, `one` looks at a single picture. */
  constructor(run: RunTips, emit: Emit, one: RunBoard | null = null) { this.run = run; this.emit = emit; this.one = one; }

  /** Player's turn begins. Darts still in the board become part of the background. */
  resetTurn(): void { this.epoch++; this.ear = 0; this.base = this.ref; this.baseCount = null; this.recount(); this.empty = this.tips.length ? null : this.ref; this.tips = []; this.max = 3; this.moved = true; this.still = 0; this.forget(); }
  /** The app moves the picture itself (zoom). Nothing counts until the board is found again; darts already scored stay scored. */
  cameraMoving(on: boolean): void {
    this.moving = on; this.ear = 0; this.epoch++; this.forget();
    if (!on) { this.mesh.jump(); this.fit = null; this.ref = null; this.refSmall = null; this.prev = null; this.status = null; this.rebase = true; this.recount(); this.moved = true; this.still = 0; this.misses = 0; this.recent = []; }
  }
  /** A dart was heard landing. Until it is found, or some looks have gone by, nothing is taken as background. Only a `clear` sound leads to 'unseen', at once when the next one is heard halfway. */
  heard(clear = true): void { if (!this.moving && this.ref && this.tips.length < this.max) { if (this.clear && this.ear > 0 && this.ear <= LIMIT.wait / 2) { this.clear = false; this.emit('unseen', undefined); } this.clear = clear || (this.ear > 0 && this.clear); this.ear = LIMIT.wait; this.earFrom = this.looks - 1; } }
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
    const coarse = this.mesh.see(small);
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
    if (this.still < 2 || (!this.moved && ++this.steadyLook < (this.looks || this.ear ? 1 : this.soft || this.pulled ? 2 : 6))) return;
    this.moved = false; this.steadyLook = 0;
    await this.look(grab(), H, now);
  }

  private async look(im: Rgba, H0: Mat3, tiny: Flat): Promise<void> {
    const full = this.mesh.see(im);
    if (!full || full.verdict === 'moving') return;
    if (full.verdict === 'blocked') { this.forget(); return; } // someone is in front of the board
    this.fit = full;
    const now = flatten(im, full.H), crisp = sharpness(now);
    if (!this.ref) { this.settleOn(now, tiny, crisp); this.base ??= now; if (!this.tips.length) this.empty = now; if (this.rebase) { this.rebase = false; this.setStatus('locked'); } return; }
    if (this.ear && !--this.ear && this.clear) this.emit('unseen', undefined);
    const epoch = this.epoch, ref = this.ref, diff = changedSince(ref, now), faint = changedSince(ref, now, 0.04);
    if (diff > 0.22) { this.forget(); return; } // someone is in front of the board
    if (faint < 0.00008 && diff < 0.0006) { this.forget(); this.refSmall = tiny; this.refH = full.H; await this.count(now); return; }
    const small = diff < 0.0006;
    if (small && this.quiet > 0 && faint < this.quiet * 1.6 && ++this.skipped < 6) { await this.count(now); return; }
    this.skipped = 0;
    // While the camera refocuses the whole picture changes: wait for it, and if it stays that way, start from there.
    const focus = crisp / this.refCrisp;
    let refocused = false;
    // The camera was still focusing when the last picture was taken, and nothing has landed since: go on from the sharp one.
    if (full.verdict === 'ok' && focus > 1.15 && diff < 0.0003 && !this.ear) { this.settleOn(now, tiny, crisp); return; }
    if (full.verdict === 'blurry' || focus < LIMIT.focus || focus > 1 / LIMIT.focus) {
      if (++this.soft < 6) { this.hyps = []; this.looks = 0; this.votes = []; this.earFrom = -1; return; }
      // It stays that way. A dart may have landed meanwhile, so ask the count before starting over.
      if (this.soft === 6 || this.soft > 18) { const g = await this.growth(ref, now); if (epoch !== this.epoch) return; if (!this.ear && (g < LIMIT.grew || this.soft > 18)) { this.settleOn(now, tiny, crisp); return; } }
      refocused = true;
    } else this.soft = 0;

    // Pulled when every dart is seen to go, or the board looks far more like the empty one than like the last picture.
    const like = this.empty && this.tips.length ? [changedSince(this.empty, now), changedSince(this.empty, ref)] : null;
    const bare = like !== null && like[1] > 0.0012 && like[0] < like[1] * 0.35;
    const gone = bare ? [] : await newTips(this.run, now, ref);
    if (epoch !== this.epoch) return; // the turn changed or a zoom began meanwhile
    // Read forwards only when it matters: a new dart next to an old one can look a little like the old one leaving.
    let seen: Tip[] | null = null;
    if (!bare && this.tips.length && gone.some((t) => t.score > 0.3)) { seen = await newTips(this.run, ref, now); if (epoch !== this.epoch) return; }
    const lost = gone.filter((t) => t.score > Math.max(0.3, seen?.[0]?.score ?? 0) && this.tips.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 12)).length;
    if (this.tips.length > 0 && (bare || lost >= this.tips.length)) {
      if (++this.pulled < 2) return;
      this.ear = 0;
      this.tips = []; this.max = 3; this.settleOn(now, tiny, crisp); this.empty = now; this.base = now; this.baseCount = null; this.recount(); this.emit('dartsRemoved', undefined); return;
    }
    this.pulled = 0;
    if (lost) return; // darts are being pulled: wait until the board is clear
    // The phone itself has moved: darts already in the board now look different, and that is not a throw.
    // But one may have landed meanwhile, so the change is still judged, with a higher bar.
    const slid = this.refH ? flightShift(this.refH, full.H, im) : 0, turned = slid > LIMIT.slide;
    const drifting = turned && Math.abs(slid - this.slid) > 1; this.slid = slid; // still on its way: wait until the phone rests
    if (slid > LIMIT.far && !this.ear) { this.settleOn(now, tiny, crisp); return; }
    if (this.tips.length >= this.max) return; // a turn is three darts; anything else is a hand or a pulled dart

    // A dart must be seen in the same place in several separate looks, and be the only thing that changed.
    const undo = gone.length ? gone[0].score : 0; // the same change read backwards: a dart that landed leaves nothing here
    seen ??= await newTips(this.run, ref, now);
    if (epoch !== this.epoch) return;
    const added = seen.filter((t) => !this.tips.some((o) => Math.hypot(o.x - t.x, o.y - t.y) < 3));
    this.looks++;
    // The second model knows nothing about the first one's answer: does it see a dart there now, and did it see one before?
    let here: Tip[] = [];
    if (this.one && (added.length || turned)) {
      if (!this.refSeen || !this.refCount) { const o = await this.one(ref); this.refSeen = readTips(o.tips, 0.02); this.refCount = chances(o.count); }
      const r = await this.one(now); here = readTips(r.tips, 0.02);
      if (r.count) this.votes.push(chances(r.count));
      if (epoch !== this.epoch) return;
    }
    // Plain vision, no network: is a bed broken here that was whole before?
    const broken = added.length ? change((this.refStudy ??= study(ref)), study(now)) : null;
    const odd = (t: Tip) => { const v = voteAt(t.x, t.y, broken!); return v.usable ? v.p : 0.5; };
    const best = (l: Tip[], t: Tip, d: number) => l.reduce((m, q) => Math.hypot(q.x - t.x, q.y - t.y) < d ? Math.max(m, q.score) : m, 0);
    for (const t of added) {
      const h = this.hyps.find((q) => Math.hypot(q.x - t.x, q.y - t.y) < 5), away = changedAway(ref, now, added.filter((q) => q === t || q.score > 0.5));
      if (h) { h.x += (t.x - h.x) / ++h.n; h.y += (t.y - h.y) / h.n; h.sum += t.score; h.undo += undo; h.away += away; h.seen += best(here, t, 8); h.before += best(this.refSeen ?? [], t, 6); h.odd += odd(t); h.last = this.looks; }
      else this.hyps.push({ x: t.x, y: t.y, n: 1, sum: t.score, undo, away, seen: best(here, t, 8), before: best(this.refSeen ?? [], t, 6), odd: odd(t), first: this.looks, last: this.looks });
    }
    const L = this.looks;
    if (L < 2) return;
    // One dart more, says the count of whole pictures. It makes us wait and, once the phone has moved, weighs in; it never scores a dart by itself.
    const grew = this.refCount && this.votes.length ? this.votes.reduce((a, c) => a + more(this.refCount!, c), 0) / this.votes.length : 0;
    const full3 = !this.refCount || this.refCount[3] > 0.4, g = Math.min(0.95, Math.max(0.05, grew)), bar = turned || refocused ? LIMIT.turned - (full3 ? 0 : 1.2 * Math.log(g / (1 - g))) : 0;
    const bonus = (first: number) => (this.ear > LIMIT.wait - LIMIT.fresh && first > this.earFrom && full.seen > 0.85 ? LIMIT.heard : 0);
    // After a refocus, a change all over the board is only the picture getting sharper or softer.
    // Judged from the look where it first showed up; looks without it count as zero.
    const rated = this.hyps.filter((h) => h.last === L).map((h) => {
      const b = { score: h.sum / (L - h.first + 1), undo: h.undo / h.n, away: h.away / h.n, seen: this.one ? h.seen / h.n : undefined, before: this.one ? h.before / h.n : undefined, odd: h.odd / h.n };
      return { ...b, x: h.x, y: h.y, n: h.n, first: h.first, yes: vote(b) - bar - (refocused && b.away > 0.1 ? 5 : 0) + bonus(h.first) - (Math.hypot(h.x, h.y) > full.rings.doubleOut + 3 ? LIMIT.miss - LIMIT.yes : 0) };
    }).sort((p, q) => q.yes - p.yes);
    this.trace?.({ L, slid, grew, diff, faint, focus, rated: rated.slice(0, 3) });
    const fresh = rated.filter((h) => h.n >= LIMIT.looks ? h.yes > Math.max(LIMIT.least, LIMIT.yes - (h.n - LIMIT.looks) * 0.16) : h.n === 2 && !turned && !refocused && h.yes > LIMIT.sure).filter(() => !drifting);
    if (!fresh.length) {
      if (L < LIMIT.looks) return;
      const top = rated.length ? rated[0].yes : -9;
      if (this.ear) return; // one was heard: keep looking
      if (small && top < -1 && !turned && grew < LIMIT.grew) { this.quiet = faint; this.forget(); return; }
      // Something changed for good but it is not a dart (light, a moved phone, a pulled dart nobody threw this turn): accept it.
      if (rated.some((h) => h.n < LIMIT.looks && h.yes > 0)) return; // the next dart just landed
      // While the count says there is one more, wait longer: a dart that was once taken as background is never found again.
      if (L >= LIMIT.looks + (grew > LIMIT.grew ? 9 : top > 0 ? 6 : turned && top < -2 ? 0 : top > -2 || changedAway(ref, now, []) > 0.025 ? 5 : 2)) { const votes = this.votes; this.settleOn(now, tiny, crisp); await this.report(votes); }
      return;
    }
    this.ear = 0;
    const taken = throwOf(fresh).slice(0, turned ? 1 : this.max - this.tips.length); // old darts have shifted too, so then only the clearest one
    for (const t of taken) {
      this.tips.push({ x: t.x, y: t.y });
      const s = scoreAt(t.x, t.y, full.rings), bed = voteFor(t.x, t.y, Math.max(1.2, full.sigma), full.rings).p;
      this.emit('dart', { ...s, x: t.x, y: t.y, confidence: bed / (1 + Math.exp(LIMIT.yes - t.yes)) });
    }
    // A next dart may have landed while this one was judged: keep its place as it was before, so it still counts as new.
    const next = rated.filter((h) => !taken.includes(h) && h.yes > 0 && taken.every((t) => h.first > t.first && Math.hypot(t.x - h.x, t.y - h.y) > 10));
    const votes = next.length ? [] : this.votes;
    this.settleOn(next.length ? patched(ref, now, taken, next) : now, tiny, crisp);
    await this.report(votes);
  }
  /** Take this picture as the board to compare with from here on. */
  private settleOn(now: Flat, tiny: Flat, crisp: number): void { this.ref = now; this.refH = this.fit?.H ?? null; this.refSeen = null; this.refCount = null; this.refStudy = null; this.refSmall = tiny; this.refCrisp = crisp; this.quiet = 0; this.recount(); this.forget(); }
  private recount(): void { this.due = 2; this.tally = []; this.counted = ''; }
  /**
   * How many darts are in the board, from two whole settled pictures by the one-picture network, which was trained to
   * count up to three. It says how sure it is of each number, so `sure` can be read as a chance.
   */
  private async count(now: Flat): Promise<void> {
    if (!this.one || !this.due) return;
    const epoch = this.epoch;
    const c = chances((await this.one(now)).count);
    if (epoch !== this.epoch) return;
    this.tally.push(c);
    if (--this.due) return;
    const both = this.tally;
    this.tally = [];
    await this.report(both);
  }
  /** Chance that a dart was added between two pictures, by the count alone. */
  private async growth(ref: Flat, now: Flat): Promise<number> {
    if (!this.one) return 0;
    const epoch = this.epoch;
    if (!this.refCount) { const o = await this.one(ref); if (epoch !== this.epoch) return 0; this.refSeen = readTips(o.tips, 0.02); this.refCount = chances(o.count); }
    return more(this.refCount, chances((await this.one(now)).count));
  }
  /**
   * Sends the count from the last two pictures given. The looks that judged a dart have counted already, so this is known
   * as soon as the dart is: whoever throws fast and pulls soon leaves no time for two more pictures.
   */
  private async report(votes: number[][]): Promise<void> {
    if (!this.one || votes.length < 2) return;
    const epoch = this.epoch, two = votes.slice(-2);
    if (!this.baseCount && this.base) { const b = chances((await this.one(this.base)).count); if (epoch !== this.epoch) return; this.baseCount = b; this.base = null; }
    const mean = [0, 1, 2, 3].map((k) => (two[0][k] + two[1][k]) / 2);
    let seen = mean.indexOf(Math.max(...mean)), sure = mean[seen];
    // Darts that were there when the turn began do not count. The network stops at three, so then a full board proves nothing.
    const had = this.baseCount ? this.baseCount.indexOf(Math.max(...this.baseCount)) : 0;
    if (had) { sure = seen === 3 ? 0 : sure * this.baseCount![had]; seen = Math.max(0, seen - had); }
    if (this.counted !== String(seen)) { this.counted = String(seen); this.emit('count', { seen, sure }); }
  }
  private forget(): void { this.votes = []; this.hyps = []; this.looks = 0; this.soft = 0; this.pulled = 0; }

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
    // Past about 40 degrees the network still misses many darts on boards it was not trained on.
    else if (min / big < 0.76) hint = 'Move the phone more in front of the board. The angle is too steep.';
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
