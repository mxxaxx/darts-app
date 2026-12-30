// Practice on one phone. It uses the same rules and the same board as an online game,
// but the game, your best legs and your history are kept on this phone only.
import { apply, checkout, currentTurn, newGame, type Action, type Config, type Dart, type GameState } from "../supabase/functions/game/engine.ts";
import type { Game } from "./api";
import { better, drillOf, drillState, playDrill, viewOf } from "./drills";
import type { Play } from "./useGame";

/** The player id of your best leg, thrown again against you. */
export const GHOST = "ghost";
export const ROUNDS = 10;
export const LEVELS = ["Doubles", "41 to 100", "101 to 170"];
const RANGES = [[2, 50], [41, 100], [101, 170]];

export interface Setup {
  kind: "game" | "finish" | "drill";
  /** Which drill, for that kind. */
  drill?: string;
  start: number;
  doubleOut: boolean;
  legs: number;
  against: "none" | "best" | "sides";
  level: number;
}
export interface Session {
  at: number;
  setup: Setup;
  darts: number; points: number; t180: number; hiOut: number;
  /** Fewest darts in a leg you finished, 0 if none. */
  bestLeg: number;
  /** Against your best leg: whether you won. */
  won?: boolean;
  /** Finish practice: finishes hit out of finishes tried. */
  hits: number; tried: number;
  /** A finished drill: its result. */
  score?: number;
}
export interface Saved {
  setup: Setup;
  state: GameState;
  /** The leg you play against, one list of darts per turn. */
  ghost?: Dart[][];
  /** The finishes to try, in order. */
  targets?: number[];
  /** What a drill asks for, when that is drawn at random. */
  seq?: number[];
  /** Set when this practice beat your best leg, or your best result in a drill. */
  record?: number;
}
export interface Book {
  current: Saved | null;
  log: Session[];
  bests: Record<string, { darts: number; turns: Dart[][] }>;
  /** Your best result in each drill and how often you finished it. */
  drills: Record<string, { best: number; times: number }>;
}

const key = (me: string) => `practice.${me}`;
export function loadBook(me: string): Book {
  const empty: Book = { current: null, log: [], bests: {}, drills: {} };
  try { return { ...empty, ...JSON.parse(localStorage.getItem(key(me)) ?? "{}") }; } catch { return empty; }
}
function store(me: string, b: Book) {
  try { localStorage.setItem(key(me), JSON.stringify(b)); } catch { /* storage is full or off: the game still works */ }
}
/** A best leg only counts against the same game with the same way to finish. */
export const bestKey = (s: { start: number; doubleOut: boolean }) => `${s.start}${s.doubleOut ? "d" : ""}`;

/** Different finishes that can all be hit with three darts. */
export function pickTargets(level: number, random = Math.random): number[] {
  const [lo, hi] = RANGES[level], all: number[] = [];
  for (let n = lo; n <= hi; n++) if (checkout(n, level ? 3 : 1, true)) all.push(n);
  return Array.from({ length: ROUNDS }, () => all.splice(Math.floor(random() * all.length), 1)[0]);
}
const rules = (s: Setup, start = s.start): Config =>
  ({ start, doubleOut: s.kind === "finish" || s.doubleOut, legsToWin: s.kind === "finish" ? ROUNDS + 1 : s.legs, teamSize: 1, solo: true });

export function begin(setup: Setup, me: string, book: Pick<Book, "bests">, targets = setup.kind === "finish" ? pickTargets(setup.level) : undefined): Saved {
  const drill = setup.kind === "drill" && drillOf(setup.drill);
  if (drill) return { setup, seq: drill.seq?.(Math.random), state: drillState(me) };
  if (targets) return { setup, targets, state: newGame(rules(setup, targets[0]), [[me], []]) };
  const ghost = setup.against === "best" ? book.bests[bestKey(setup)]?.turns : undefined;
  const other = setup.against === "sides" ? [me] : ghost ? [GHOST] : [];
  return { setup, ghost, state: newGame(rules(setup), [[me], other]) };
}

/** One action in practice. `leg` is a leg that you finished, for your best leg. */
export function play(g: Saved, user: string, a: Action): { saved: Saved; leg?: Dart[][] } {
  const drill = drillOf(g.setup.drill);
  if (drill) return { saved: { ...g, state: playDrill(drill, g.state, g.seq, user, a) } };
  const r = apply(g.state, user, a);
  let state = r.state;
  if (g.targets && a.type === "endTurn") {
    // Three darts per finish, hit or not. Then the next number comes up.
    const tried = g.state.leg;
    state = tried >= ROUNDS
      ? { ...state, leg: tried, winner: 0 }
      : { ...newGame(rules(g.setup, g.targets[tried]), state.teams), leg: tried + 1, legsWon: state.legsWon, stats: state.stats };
  }
  const mine = !g.targets && r.leg?.turns.filter((t) => t.t === r.leg!.winner && t.p !== GHOST);
  return { saved: { ...g, state }, leg: mine && mine.length ? mine.map((t) => t.darts) : undefined };
}

/** What the best leg does next, or null when it is not its turn. */
export function ghostMove(g: Saved): Action | null {
  const s = g.state, cur = currentTurn(s);
  if (s.winner !== null || cur?.p !== GHOST) return null;
  const d = g.ghost?.[s.turns.filter((t) => t.p === GHOST).length - 1]?.[cur.darts.length];
  return s.turnOver || !d ? { type: "endTurn" } : { type: "dart", s: d.s, m: d.m, src: "m" };
}

export function summary(g: Saved, me: string, at = Date.now()): Session {
  const s = g.state, x = s.stats[me], drill = drillOf(g.setup.drill);
  if (drill) { const v = viewOf(drill, s, g.seq); return { at, setup: g.setup, darts: v.darts, points: 0, t180: 0, hiOut: 0, bestLeg: 0, hits: 0, tried: 0, score: v.score }; }
  return {
    at, setup: g.setup, darts: x.darts, points: x.points, t180: x.t180, hiOut: x.hiOut, bestLeg: x.bestLeg,
    ...(g.ghost && s.winner !== null ? { won: s.winner === 0 } : {}),
    hits: g.targets ? s.legsWon[0] : 0, tried: g.targets ? (s.winner !== null ? ROUNDS : s.leg - 1) : 0,
  };
}

/** Puts the current practice in your history and clears it. Nothing is kept if no leg or finish was completed. */
export function endCurrent(me: string) {
  const b = loadBook(me);
  if (!b.current) return;
  const s = summary(b.current, me), drill = drillOf(b.current.setup.drill);
  if (drill) {
    // Half a drill has no result to compare.
    if (b.current.state.winner === null) { store(me, { ...b, current: null }); return; }
    const old = b.drills[drill.id];
    b.drills[drill.id] = { best: old && !better(drill, s.score!, old.best) ? old.best : s.score!, times: (old?.times ?? 0) + 1 };
  }
  // The best leg can win a leg before you do, and those darts of yours count as well.
  if (s.darts || s.tried) b.log = [s, ...b.log].slice(0, 200);
  store(me, { ...b, current: null });
}
export function start(setup: Setup, me: string) {
  endCurrent(me);
  const b = loadBook(me);
  store(me, { ...b, current: begin(setup, me, b) });
}

/** Takes the place of an online game for the board. */
export class LocalGame implements Play {
  offline = false;
  private timer = 0;
  constructor(readonly me: string, public saved: Saved, private changed: () => void, private onError: (m: string) => void) {}

  get row(): Game {
    const s = this.saved.state;
    return {
      id: "practice", code: "", host: this.me, cfg: s.cfg, video: false, status: "active", teams: s.teams, players: [this.me],
      invited: [], state: s, version: 0, rematch: null, updated_at: new Date().toISOString(),
    };
  }
  take() {}
  send(a: Action) { return this.act(this.me, a); }
  private act(user: string, a: Action): boolean {
    let r: ReturnType<typeof play>;
    try { r = play(this.saved, user, a); } catch (e) { this.onError((e as Error).message); return false; }
    this.saved = r.saved;
    const b = loadBook(this.me);
    if (r.leg) {
      const k = bestKey(this.saved.setup), darts = r.leg.flat().length;
      if (!b.bests[k] || darts < b.bests[k].darts) {
        // A first leg is a best too, but only beating an older one is news.
        if (b.bests[k]) this.saved = { ...this.saved, record: darts };
        b.bests[k] = { darts, turns: r.leg };
      }
    }
    const drill = drillOf(this.saved.setup.drill), old = drill && b.drills[drill.id];
    if (drill && old && this.saved.state.winner !== null) {
      const { score } = viewOf(drill, this.saved.state, this.saved.seq);
      if (better(drill, score, old.best)) this.saved = { ...this.saved, record: score };
    }
    store(this.me, { ...b, current: this.saved });
    if (this.saved.state.winner !== null) endCurrent(this.me);
    this.wake();
    this.changed();
    return true;
  }
  /** Let the best leg throw, one dart at a time so that you can follow it. */
  wake() {
    clearTimeout(this.timer);
    const a = ghostMove(this.saved);
    if (a) this.timer = window.setTimeout(() => this.act(GHOST, a), a.type === "endTurn" ? 1100 : 650);
  }
  close() { clearTimeout(this.timer); }
}
