// The practice drills. Each is worked out from its darts alone, so correcting any dart, also in an
// earlier turn, always gives the right score. The darts themselves are kept by the same rules as a game.
import { apply, checkout, label, newGame, value, type Action, type Dart, type GameState } from "../supabase/functions/game/engine.ts";

type D = Pick<Dart, "s" | "m">;
/** What to throw at. `s` and `m` name one bed, for the keypad and the caller; `m` is left out when any part counts. */
export interface Aim { text: string; task: string; s?: number; m?: number; require?: number }
export interface View {
  aim: Aim;
  score: number;
  /** The turn that is open or was just thrown, from 1. */
  turn: number;
  darts: number;
  /** What this turn brought, next to its darts. */
  gain: string;
  note: string;
  turnOver: boolean;
  over: boolean;
  event?: "out" | "bust";
  /** Cricket: hits on each number so far, up to three. */
  marks?: [string, number][];
}
/** Where a drill stands. `i` is the target; the rest is for the drills that need it. */
interface X { score: number; i: number; darts: number; hits: number; over: boolean; stop: boolean; event?: "out" | "bust"; seq: number[]; left: number; from: number; used: number; lives: number; marks: number[]; floor: number; beds: number }
export interface Drill {
  id: string; name: string; group: Group;
  /** One line for the list. */
  line: string;
  how: string;
  /** How long it takes. */
  size: string;
  turns?: number;
  /** What the score counts. */
  unit: string;
  low?: boolean;
  /** Reads better as hits than as points for each turn. */
  byHits?: boolean;
  start?: Partial<X>;
  seq?: (random: () => number) => number[];
  aim: (x: X) => Aim;
  dart: (x: X, d: D) => void;
  /** After the third dart, or when the turn ended early. */
  end?: (x: X) => void;
  note?: (x: X, dartsLeft: number) => string;
  grade?: (score: number) => string;
}
export type Group = "Doubles" | "Scoring" | "Finishing" | "All-round";
export const GROUPS: Group[] = ["Doubles", "Scoring", "Finishing", "All-round"];

const up = (n: number, m: number) => Array.from({ length: m - n + 1 }, (_, i) => n + i);
const on = (s: number, m?: number): Aim => ({
  s, m, text: m ? label(s, m) : s === 25 ? "Bull" : String(s),
  task: `Hit ${s === 25 ? (m === 2 ? "the bull" : m ? "the outer bull" : "the bull or outer bull") : m === 3 ? `treble ${s}` : m === 2 ? `double ${s}` : m ? `single ${s}` : `any ${s}`}`,
});
const isOn = (d: D, a: Aim) => d.m > 0 && d.s === a.s && (!a.m || a.m === d.m);
const hit = (x: X, points: number) => { x.hits++; x.score += points; };

/** Works through targets, moving on with each hit. The score is the darts it took. */
const race = (targets: Aim[]) => ({
  unit: "darts", low: true, byHits: true,
  aim: (x: X) => targets[x.i],
  dart(x: X, d: D) { x.score++; if (isOn(d, targets[x.i])) { x.hits++; if (++x.i === targets.length) x.over = true; } },
  note: (x: X) => (x.over ? "" : `${targets.length - x.i} to go`),
});
/** Points for any hit on the number, and 100 more for a single, double and treble in one turn. */
const shanghai = (x: X, d: D, s: number) => {
  if (d.m && d.s === s) { hit(x, value(d)); x.beds |= 1 << d.m; if (x.beds === 14) { x.score += 100; x.beds = 0; } }
};
const outs = (o: { turns: number; darts?: number; next: (x: X, out: boolean) => void }) => ({
  aim: (x: X): Aim => ({ text: String(x.left), task: !x.left ? "Finished" : x.left === x.seq[x.i] ? `Finish ${x.left}` : `Finish ${x.seq[x.i]}, ${x.left} left`, require: x.left }),
  dart(x: X, d: D) {
    x.used++; x.hits++;
    x.left -= value(d);
    if (x.left === 0 && d.m === 2) { x.event = "out"; x.stop = true; }
    else if (x.left < 2) { x.event = "bust"; x.stop = true; x.left = x.from; }
    else if (x.hits === o.darts) x.stop = true;
  },
  end(x: X) {
    const out = x.event === "out", last = x.beds + 1 >= o.turns;
    if (out || last) { o.next(x, out); x.beds = 0; x.used = 0; if (x.i >= x.seq.length) x.over = true; else x.left = x.seq[x.i]; }
    else { x.beds++; x.used = x.beds * 3; }
    x.from = x.left;
  },
  note: (x: X, n: number) => {
    const turns = o.turns > 1 ? `Turn ${x.beds + 1} of ${o.turns}` : "", way = checkout(x.left, Math.min(n, (o.darts ?? 3) - x.hits), true);
    return way ? way.join("  ") : turns;
  },
});
const shuffle = (all: number[], n: number, random: () => number) => { const a = [...all]; return Array.from({ length: n }, () => a.splice(Math.floor(random() * a.length), 1)[0]); };
const JDC = up(1, 20).map((n) => on(n, 2)).concat(on(25, 2));
const HALVE: Aim[] = [on(15), on(16), { text: "Double", task: "Hit any double", m: 2 }, on(17), on(18), { text: "Treble", task: "Hit any treble", m: 3 }, on(19), on(20), on(25)];
const CRICKET = [20, 19, 18, 17, 16, 15, 25];
const BIG = [20, 19, 18, 17];
const hearts = (x: X) => (x.lives === 1 ? "Last life" : `${x.lives} lives left`);

export const DRILLS: Drill[] = [
  { id: "bobs27", name: "Bob's 27", group: "Doubles", line: "The classic test of every double", size: "up to 63 darts", turns: 21, unit: "points",
    how: "Start with 27 points. Throw three darts at each double from 1 to 20, then at the bull. Each hit adds the value of the double. Miss with all three and you lose that value once. At zero or below it is over.",
    start: { score: 27 }, aim: (x) => on([...up(1, 20), 25][x.i], 2),
    dart: (x, d) => { if (isOn(d, JDC[x.i])) hit(x, value(d)); },
    end: (x) => { if (!x.hits) x.score -= 2 * JDC[x.i].s!; x.i++; x.over = x.score <= 0 || x.i > 20; } },
  { id: "doubles", name: "Round the doubles", group: "Doubles", line: "Every double in order, then the bull", size: "until you are round",
    how: "Hit double 1, then double 2, and so on up to double 20 and the bull. Stay on a double until you hit it. The fewer darts, the better.", ...race(JDC) },
  { id: "lives", name: "Three lives", group: "Doubles", line: "A surprise double every turn", size: "until you lose your lives", unit: "doubles",
    how: "Each turn gives you a random double and three darts. One hit keeps you alive and scores a point. Miss with all three and you lose one of your three lives.",
    start: { lives: 3 }, seq: (r) => Array.from({ length: 200 }, () => { const n = 1 + Math.floor(r() * 21); return n === 21 ? 25 : n; }),
    aim: (x) => on(x.seq[x.i], 2), dart: (x, d) => { if (isOn(d, on(x.seq[x.i], 2)) && !x.hits) hit(x, 1); },
    end: (x) => { if (!x.hits) x.lives--; x.i++; x.over = !x.lives || x.i >= x.seq.length; }, note: hearts },

  { id: "trebles", name: "Big trebles", group: "Scoring", line: "Nine darts each at treble 20, 19, 18 and 17", size: "36 darts", turns: 12, unit: "trebles", byHits: true,
    how: "Throw three turns at treble 20, then three each at treble 19, 18 and 17. Only trebles count.",
    aim: (x) => on(BIG[Math.floor(x.i / 3)], 3), dart: (x, d) => { if (isOn(d, on(BIG[Math.floor(x.i / 3)], 3))) hit(x, 1); }, end: (x) => { x.over = ++x.i >= 12; } },
  { id: "countup", name: "Count up", group: "Scoring", line: "As many points as you can in eight turns", size: "24 darts", turns: 8, unit: "points",
    how: "Eight turns, and everything you hit counts. Go for the big trebles.",
    aim: (x) => ({ text: String(x.score), task: "Score all you can" }), dart: (x, d) => hit(x, value(d)), end: (x) => { x.over = ++x.i >= 8; } },
  { id: "ladder", name: "The ladder", group: "Scoring", line: "Every turn has to beat a higher score", size: "until you lose your lives", unit: "points",
    how: "Score at least 20 with your first three darts, then 25, 30 and so on, 5 more each time. Fall short and you lose one of your three lives and try the same step again. Your result is the highest step you reached.",
    start: { lives: 3, i: 20 }, aim: (x) => ({ text: `${x.i}+`, task: `Score ${x.i} or more`, require: x.i }), dart: (x, d) => { x.hits += value(d); },
    end: (x) => { if (x.hits >= x.i) { x.score = x.i; x.i += 5; } else x.lives--; x.over = !x.lives || x.i > 180; }, note: hearts },
  { id: "bull30", name: "Thirty at the bull", group: "Scoring", line: "Thirty darts at the middle", size: "30 darts", turns: 10, unit: "points",
    how: "Throw thirty darts at the bull. The bull is worth 2 points and the outer bull 1.",
    aim: () => on(25), dart: (x, d) => { if (d.s === 25) hit(x, d.m); }, end: (x) => { x.over = ++x.i >= 10; } },

  { id: "121", name: "121", group: "Finishing", line: "Finish 121 in nine darts, then climb", size: "10 finishes, up to 90 darts", unit: "highest finish",
    how: "You have nine darts to finish 121 on a double. Do it and you go up to 122, then 123 and on. Miss and you drop back to 121. A finish with your first three darts is safe: you never drop below that number again. After ten tries, your result is the highest score you finished.",
    start: { floor: 121, seq: [121] }, ...outs({ turns: 3, next(x, out) {
      const now = x.seq[x.i];
      if (out) { x.score = Math.max(x.score, now); if (x.used <= 3) x.floor = now; }
      if (x.seq.length < 10) x.seq.push(out ? now + 1 : x.floor);
      x.i++;
    } }) },
  { id: "catch40", name: "Catch 40", group: "Finishing", line: "Every finish from 61 to 100", size: "40 finishes, up to 240 darts", unit: "points",
    how: "Finish every score from 61 to 100 on a double, with six darts for each. Two darts earn 3 points, three darts 2 points, and four to six darts 1 point. 99 cannot be done in two, so there three darts earn 3. The most you can get is 120.",
    seq: () => up(61, 100), ...outs({ turns: 2, next(x, out) { if (out) x.score += x.used <= 2 || (x.used === 3 && x.seq[x.i] === 99) ? 3 : x.used === 3 ? 2 : 1; x.i++; } }) },
  { id: "bullout", name: "Bull finishes", group: "Finishing", line: "81 to 90, where the bull saves you", size: "10 finishes, 30 darts", turns: 10, unit: "of 10",
    how: "Finish every score from 81 to 90 with three darts each. When the first dart misses the treble, look for the way that ends on the bull.",
    seq: () => up(81, 90), ...outs({ turns: 1, next(x, out) { if (out) x.score++; x.i++; } }) },
  { id: "twodart", name: "Two-dart finishes", group: "Finishing", line: "Ten scores, only two darts each", size: "10 finishes, 20 darts", turns: 10, unit: "of 10",
    how: "Ten random scores from 41 to 100 that can be finished with two darts. Two is all you get for each, and the last has to be a double or the bull.",
    seq: (r) => shuffle(up(41, 100).filter((n) => checkout(n, 2, true)), 10, r), ...outs({ turns: 1, darts: 2, next(x, out) { if (out) x.score++; x.i++; } }) },

  { id: "clock", name: "Round the clock", group: "All-round", line: "1 to 20 in order, then the bull", size: "until you are round",
    how: "Hit any part of 1, then 2, and so on up to 20. End on the bull or the outer bull. The fewer darts, the better.", ...race([...up(1, 20), 25].map((n) => on(n))) },
  { id: "jdc", name: "JDC Challenge", group: "All-round", line: "The test junior players are graded on", size: "57 darts", turns: 19, unit: "points",
    how: "Three darts at each number from 10 to 15, counting every hit. Then one dart at each double from 1 to 20 and one at the bull, 50 points a hit and 100 for the bull. Then three darts at each number from 15 to 20. A single, double and treble of the number in one turn is a Shanghai and adds 100.",
    aim: (x) => (x.i < 6 ? on(10 + x.i) : x.i < 13 ? JDC[Math.min(20, x.darts - 18)] : on(x.i + 2)),
    dart: (x, d) => { if (x.i < 6) shanghai(x, d, 10 + x.i); else if (x.i > 12) shanghai(x, d, x.i + 2); else { const t = JDC[Math.min(20, x.darts - 19)]; if (isOn(d, t)) hit(x, t.s === 25 ? 100 : 50); } },
    end: (x) => { x.over = ++x.i >= 19; }, note: (x) => `Part ${x.i < 6 ? 1 : x.i < 13 ? 2 : 3} of 3`,
    grade: (n) => `${n < 150 ? "White" : n < 300 ? "Purple" : n < 450 ? "Yellow" : n < 600 ? "Green" : n < 700 ? "Blue" : n < 850 ? "Red" : "Black"} level` },
  { id: "halve", name: "Halve it", group: "All-round", line: "Miss the target and lose half", size: "27 darts", turns: 9, unit: "points",
    how: "Start with 40 points. The targets are 15, 16, any double, 17, 18, any treble, 19, 20 and the bull, with three darts each. Every hit adds what it is worth. Miss with all three and your score is cut in half.",
    start: { score: 40 }, aim: (x) => HALVE[x.i], dart: (x, d) => { const a = HALVE[x.i]; if (a.s ? isOn(d, a) : d.m === a.m) hit(x, value(d)); },
    end: (x) => { if (!x.hits) x.score = Math.floor(x.score / 2); x.over = ++x.i >= HALVE.length; } },
  { id: "shanghai", name: "Shanghai", group: "All-round", line: "1 to 7, with a big bonus", size: "21 darts", turns: 7, unit: "points",
    how: "Three darts at each number from 1 to 7, and only that number counts. Hit its single, double and treble in one turn and you have a Shanghai, worth 100 extra.",
    aim: (x) => on(x.i + 1), dart: (x, d) => shanghai(x, d, x.i + 1), end: (x) => { x.over = ++x.i >= 7; } },
  { id: "golf", name: "Golf", group: "All-round", line: "18 holes, the lowest score wins", size: "54 darts", turns: 18, unit: "strokes", low: true,
    how: "The numbers 1 to 18 are the holes, with three darts each. Your best dart decides: a treble is 2 strokes, a double 3, a single 4, and no hit at all 5. Par is 54.",
    aim: (x) => on(x.i + 1), dart: (x, d) => { if (d.s === x.i + 1) x.hits = Math.max(x.hits, d.m); }, end: (x) => { x.score += 5 - x.hits; x.over = ++x.i >= 18; } },
  { id: "cricket", name: "Solo cricket", group: "All-round", line: "Close 15 to 20 and the bull", size: "until all are closed",
    how: "Hit each of 20, 19, 18, 17, 16, 15 and the bull three times, in any order you like. A double counts as two hits and a treble as three. The outer bull is one hit and the bull two. The fewer darts, the better.",
    unit: "darts", low: true, byHits: true, start: { marks: CRICKET.map(() => 0) },
    aim: (x) => { const k = x.marks.findIndex((n) => n < 3), a = on(CRICKET[Math.max(0, k)]); return { ...a, task: `Close ${a.s === 25 ? "the bull" : a.text}`, m: undefined }; },
    dart: (x, d) => { x.score++; const k = CRICKET.indexOf(d.s); if (k >= 0 && d.m) { const n = Math.min(3, x.marks[k] + d.m); x.hits += n - x.marks[k]; x.marks[k] = n; } x.over = x.marks.every((n) => n > 2); } },
  { id: "dragon", name: "Chase the dragon", group: "All-round", line: "Treble 10 up to treble 20, then the bull", size: "for strong players",
    how: "Hit treble 10, then treble 11, and so on up to treble 20. Then the outer bull, and last the bull. Stay on each until you hit it. The fewer darts, the better.",
    ...race([...up(10, 20).map((n) => on(n, 3)), on(25, 1), on(25, 2)]) },
  { id: "called", name: "Called shots", group: "All-round", line: "The caller names a target, you hit it", size: "30 darts", turns: 10, unit: "points",
    how: "Each turn names one spot on the board, and you have three darts at it. A single is worth 1 point a hit, a double 2, a treble or the bull 3.",
    seq: (r) => shuffle([1, 2, 3].flatMap((m) => up(1, 20).map((s) => s * 10 + m)).concat(252), 10, r),
    aim: (x) => on(Math.floor(x.seq[x.i] / 10), x.seq[x.i] % 10), dart: (x, d) => { const c = x.seq[x.i]; if (d.s * 10 + d.m === c) hit(x, c === 252 ? 3 : d.m); }, end: (x) => { x.over = ++x.i >= 10; } },
];
export const drillOf = (id?: string) => DRILLS.find((d) => d.id === id);
export const minus = (n: number) => (n < 0 ? `−${-n}` : String(n));
export const better = (d: Drill, a: number, b: number) => (d.low ? a < b : a > b);
/** A result in words, such as "87 points" or "7 of 10". */
export const result = (d: Drill, n: number) => (d.id === "121" ? (n ? `Finished ${n}` : "No finish") : `${minus(n)} ${n === 1 && d.unit.endsWith("s") ? d.unit.slice(0, -1) : d.unit}`);

export function run(d: Drill, turns: D[][], seq: number[] = []): View {
  const x: X = { score: 0, i: 0, darts: 0, hits: 0, over: false, stop: false, left: 0, from: 0, used: 0, lives: 0, floor: 0, beds: 0, ...structuredClone(d.start ?? {}), seq: seq.length ? [...seq] : [...(d.start?.seq ?? [])], marks: [...(d.start?.marks ?? [])] };
  if (d.group === "Finishing") x.left = x.from = x.seq[0];
  let aim = d.aim(x), note = "", gain = "", turn = 1, over = false;
  for (let k = 0; k < turns.length && !x.over; k++) {
    const open = k === turns.length - 1, before = x.score, finishing = d.group === "Finishing";
    x.hits = 0; x.stop = false; x.event = undefined;
    if (!finishing) x.beds = 0; // there it counts the turns spent on one finish
    turn = k + 1;
    aim = d.aim(x);
    let n = 0;
    for (const dart of turns[k].slice(0, 3)) {
      if (x.stop || x.over) break;
      x.darts++; n++; d.dart(x, dart);
      if (!x.over) aim = d.aim(x);
    }
    const done = x.stop || x.over || n >= 3 || !open;
    if (open) note = done && finishing ? "" : d.note?.(x, 3 - n) ?? "";
    const hits = x.hits;
    if (done) {
      d.end?.(x);
      if (open && !finishing && d.note && x.lives) note = d.note(x, 0);
    }
    if (open || x.over) {
      over = x.over;
      const diff = x.score - before, sum = turns[k].slice(0, n).reduce((a, t) => a + value(t), 0);
      gain = !n ? "" : finishing || d.id === "ladder" ? (x.event === "bust" ? "Bust" : String(sum)) : d.byHits ? `${hits} hit${hits === 1 ? "" : "s"}` : diff < 0 ? minus(diff) : diff ? `+${diff}` : "0";
      return { aim, score: x.score, turn, darts: x.darts, gain, note, turnOver: done, over, event: x.event, marks: x.marks.length ? x.marks.map((n, i) => [CRICKET[i] === 25 ? "Bull" : String(CRICKET[i]), n]) : undefined };
    }
  }
  return { aim, score: x.score, turn, darts: x.darts, gain, note, turnOver: over, over };
}

/** So high that no drill gets near zero: the game rules then only keep the darts and the turns. */
const FAR = 1_000_000;
export const drillState = (me: string): GameState => newGame({ start: FAR, doubleOut: false, legsToWin: 1, teamSize: 1, solo: true }, [[me], []]);
const dartsIn = (s: GameState) => s.turns.map((t) => t.darts);
export const viewOf = (d: Drill, s: GameState, seq?: number[]) => run(d, dartsIn(s), seq);

export function playDrill(d: Drill, s: GameState, seq: number[] | undefined, user: string, a: Action): GameState {
  const g = apply(s, user, a).state;
  if (a.type === "endTurn") {
    const done = { ...g, turns: g.turns.slice(0, -1) };
    return viewOf(d, done, seq).over ? { ...done, turnOver: true, winner: 0 } : g;
  }
  return { ...g, turnOver: g.turnOver || viewOf(d, g, seq).turnOver };
}
