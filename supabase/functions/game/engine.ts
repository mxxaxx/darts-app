// Darts rules. This one file runs in both places: the server applies every action
// with it, and the phone uses it to show the result before the server answers.

export type Seg = number; // 1-20, 25 for bull, 0 for a miss
export interface Dart {
  s: Seg;
  m: number; // 0 miss, 1 single, 2 double, 3 treble
  src: "c" | "m"; // camera or manual
  conf?: number;
  /** What it was before somebody changed it. Its presence marks a corrected dart. */
  was?: [Seg, number];
}
export interface Turn {
  p: string;
  t: 0 | 1;
  darts: Dart[];
  /** Darts taken back during the turn, so the opponent can see them. */
  removed?: [Seg, number][];
  pts: number;
  bust?: boolean;
  out?: boolean;
}
export interface Config {
  start: number; // 101, 301 or 501 online; finish practice starts anywhere
  doubleOut: boolean;
  legsToWin: number;
  teamSize: 1 | 2;
  /** Practice on one phone: nobody else has to agree to a correction. The server never sets this. */
  solo?: boolean;
  /** Moves the Elo rating. Only darts the camera saw count, and the other side has to agree to every change. */
  rated?: boolean;
}
export interface PlayerStats {
  darts: number;
  points: number;
  turns: number;
  t100: number;
  t140: number;
  t180: number;
  hiOut: number;
  bestLeg: number; // fewest darts in a leg won, 1v1 only, 0 if none
  corrections: number;
}
export interface Proposal {
  by: string;
  team: 0 | 1;
  turn: number;
  i: number;
  s: Seg;
  m: number;
  /** Take the dart out: the camera saw one that was not there. */
  drop?: boolean;
}
export interface GameState {
  cfg: Config;
  teams: [string[], string[]];
  leg: number;
  legsWon: [number, number];
  turns: Turn[]; // this leg; the last one is the turn in progress
  left: [number, number];
  /** The turn is over and waits for the thrower to pull the darts. */
  turnOver: boolean;
  /** A corrected dart won the leg: the other team has to agree. */
  confirm: boolean;
  proposal: Proposal | null;
  stats: Record<string, PlayerStats>;
  winner: 0 | 1 | null;
  resigned?: string;
  seen: string[];
}
export type Action =
  | { type: "dart"; s: Seg; m: number; src: "c" | "m"; conf?: number }
  | { type: "edit"; i: number; s: Seg; m: number }
  | { type: "remove"; i: number }
  | { type: "endTurn" }
  | { type: "propose"; turn: number; i: number; s: Seg; m: number }
  | { type: "respond"; accept: boolean }
  | { type: "confirmLeg"; accept: boolean }
  | { type: "resign" };

export class RuleError extends Error {}
const fail = (m: string): never => {
  throw new RuleError(m);
};

export function validDart(s: unknown, m: unknown): boolean {
  if (!Number.isInteger(s) || !Number.isInteger(m)) return false;
  const seg = s as number, mul = m as number;
  if (seg === 0 || mul === 0) return seg === 0 && mul === 0;
  if (seg === 25) return mul === 1 || mul === 2;
  return seg >= 1 && seg <= 20 && mul >= 1 && mul <= 3;
}
export const value = (d: { s: Seg; m: number }) => d.s * d.m;
export function label(s: Seg, m: number): string {
  if (!s || !m) return "Miss";
  if (s === 25) return m === 2 ? "Bull" : "25";
  return (m === 3 ? "T" : m === 2 ? "D" : "") + s;
}

export function throwerAt(teams: GameState["teams"], leg: number, turn: number): { p: string; t: 0 | 1 } {
  // Practising alone leaves the second team empty.
  if (!teams[1].length) return { t: 0, p: teams[0][turn % teams[0].length] };
  const t = ((leg - 1 + turn) % 2) as 0 | 1;
  const team = teams[t];
  return { t, p: team[Math.floor(turn / 2) % team.length] };
}

const emptyStats = (): PlayerStats =>
  ({ darts: 0, points: 0, turns: 0, t100: 0, t140: 0, t180: 0, hiOut: 0, bestLeg: 0, corrections: 0 });

export function newGame(cfg: Config, teams: GameState["teams"]): GameState {
  const st: GameState = {
    cfg, teams, leg: 1, legsWon: [0, 0], turns: [], left: [cfg.start, cfg.start],
    turnOver: false, confirm: false, proposal: null,
    stats: Object.fromEntries(teams.flat().map((id) => [id, emptyStats()])),
    winner: null, seen: [],
  };
  openTurn(st);
  return st;
}
function openTurn(g: GameState) {
  const { p, t } = throwerAt(g.teams, g.leg, g.turns.length);
  g.turns.push({ p, t, darts: [], pts: 0 });
  g.turnOver = false;
}

/** Work the whole leg out again from its darts, so a correction can never leave a stale score. */
function replay(g: GameState) {
  g.left = [g.cfg.start, g.cfg.start];
  g.confirm = false;
  for (let k = 0; k < g.turns.length; k++) {
    const turn = g.turns[k];
    const before = g.left[turn.t];
    let left = before;
    delete turn.bust;
    delete turn.out;
    for (let i = 0; i < turn.darts.length; i++) {
      const d = turn.darts[i];
      left -= value(d);
      const zero = left === 0 && (!g.cfg.doubleOut || d.m === 2);
      if (zero || left < 0 || left === 0 || (left === 1 && g.cfg.doubleOut)) {
        turn[zero ? "out" : "bust"] = true;
        // Darts after a bust or a checkout do not count.
        turn.darts.length = i + 1;
        break;
      }
    }
    turn.pts = turn.bust ? 0 : before - left;
    g.left[turn.t] = before - turn.pts;
    if (turn.out) {
      g.turns.length = k + 1;
      break;
    }
  }
  const last = g.turns[g.turns.length - 1];
  g.turnOver = !!(last.bust || last.out || last.darts.length >= 3);
}

function finishLeg(g: GameState): Turn[] {
  const played = g.turns;
  const won = played[played.length - 1].t;
  for (const t of played) {
    const s = g.stats[t.p];
    s.darts += t.darts.length;
    s.points += t.pts;
    s.turns++;
    if (t.pts === 180) s.t180++;
    else if (t.pts >= 140) s.t140++;
    else if (t.pts >= 100) s.t100++;
    if (t.out) s.hiOut = Math.max(s.hiOut, t.pts);
    s.corrections += t.darts.filter((d) => d.was).length;
  }
  if (g.cfg.teamSize === 1) {
    const s = g.stats[g.teams[won][0]];
    const n = played.filter((t) => t.t === won).reduce((a, t) => a + t.darts.length, 0);
    s.bestLeg = s.bestLeg ? Math.min(s.bestLeg, n) : n;
  }
  g.legsWon[won]++;
  g.confirm = false;
  g.proposal = null;
  if (g.legsWon[won] >= g.cfg.legsToWin) {
    g.winner = won;
    g.turnOver = true;
  } else {
    g.leg++;
    g.turns = [];
    g.left = [g.cfg.start, g.cfg.start];
    openTurn(g);
  }
  return played;
}

export interface Result {
  state: GameState;
  /** Set when this action completed a leg. */
  leg?: { no: number; winner: 0 | 1; turns: Turn[] };
}

/** Apply one action by one player. Never changes `prev`. Throws RuleError when it is not allowed. */
export function apply(prev: GameState, user: string, a: Action, id?: string): Result {
  if (id && prev.seen.includes(id)) return { state: prev };
  const g: GameState = structuredClone(prev);
  if (id) g.seen = [...g.seen, id].slice(-20);
  if (g.winner !== null) fail("The game is over");
  const team = g.teams[0].includes(user) ? 0 : g.teams[1].includes(user) ? 1 : fail("You are not in this game");
  const cur = g.turns[g.turns.length - 1];
  const mine = () => cur.p === user || fail("It is not your turn");
  const okDart = (s: Seg, m: number) => validDart(s, m) || fail("That is not a possible score");
  const free = () => !g.proposal || fail("Answer the correction first");
  const close = (): Result => {
    const no = g.leg;
    const turns = finishLeg(g);
    return { state: g, leg: { no, winner: turns[turns.length - 1].t, turns } };
  };
  const correct = (p: { turn: number; i: number; s: Seg; m: number; drop?: boolean }): Result => {
    const t = g.turns[p.turn], d = t?.darts[p.i] ?? fail("No such dart");
    if (p.drop) take(t, p.i); else change(d, p.s, p.m);
    const open = g.turns.length - 1;
    replay(g);
    // The correction finished the leg on an earlier turn, and everyone who has a say agreed to it.
    return g.turns.length - 1 < open ? close() : { state: g };
  };
  const same = (d: Dart | undefined, to: { s: Seg; m: number }) => { if (!d) fail("No such dart"); if (d!.s === to.s && d!.m === to.m) fail("That is already the score"); };
  /** Nothing changes until the other side agrees. */
  const ask = (p: { turn: number; i: number; s: Seg; m: number; drop?: boolean }): Result => {
    if (!p.drop) same(g.turns[p.turn].darts[p.i], p);
    g.proposal = { by: user, team: team as 0 | 1, ...p };
    return { state: g };
  };

  switch (a.type) {
    case "dart": {
      // A dart can land while the other side asks for a correction, so that must not lose it.
      mine(); okDart(a.s, a.m);
      if (g.turnOver) fail("This turn is over");
      if (g.cfg.rated && a.src !== "c") fail("Rated game: only darts the camera sees count");
      const d: Dart = { s: a.s, m: a.m, src: a.src === "c" ? "c" : "m" };
      if (typeof a.conf === "number") d.conf = Math.round(a.conf * 100) / 100;
      cur.darts.push(d);
      replay(g);
      return { state: g };
    }
    case "edit": {
      mine(); free(); okDart(a.s, a.m);
      if (g.confirm) fail("Waiting for your opponent");
      const d = cur.darts[a.i] ?? fail("No such dart");
      if (g.cfg.rated) return ask({ turn: g.turns.length - 1, i: a.i, s: a.s, m: a.m });
      change(d, a.s, a.m);
      replay(g);
      return { state: g };
    }
    case "remove": {
      mine(); free();
      if (g.confirm) fail("Waiting for your opponent");
      if (!cur.darts[a.i]) fail("No such dart");
      if (g.cfg.rated) return ask({ turn: g.turns.length - 1, i: a.i, s: 0, m: 0, drop: true });
      take(cur, a.i);
      replay(g);
      return { state: g };
    }
    case "endTurn": {
      mine(); free();
      if (g.confirm) fail("Waiting for your opponent");
      if (!g.turnOver) {
        while (cur.darts.length < 3) cur.darts.push({ s: 0, m: 0, src: "m" });
        replay(g);
      }
      if (cur.out) {
        // In a rated game the other side has agreed to each change already.
        if (!g.cfg.solo && !g.cfg.rated && (cur.darts.some((d) => d.was) || cur.removed?.length)) {
          g.confirm = true;
          return { state: g };
        }
        return close();
      }
      openTurn(g);
      return { state: g };
    }
    case "confirmLeg": {
      if (!g.confirm) fail("Nothing to confirm");
      if (team === cur.t) fail("Your opponent has to confirm this");
      if (a.accept) return close();
      g.confirm = false; // back to the thrower, who can fix the darts
      return { state: g };
    }
    case "propose": {
      free(); okDart(a.s, a.m);
      if (g.confirm) fail("Confirm the finish first");
      const t = g.turns[a.turn];
      if (!t || a.turn >= g.turns.length - 1) fail("That turn cannot be changed this way");
      if (g.cfg.solo) { same(t.darts[a.i], a); return correct(a); }
      return ask({ turn: a.turn, i: a.i, s: a.s, m: a.m });
    }
    case "respond": {
      const p = g.proposal ?? fail("No correction to answer");
      const withdraw = !a.accept && p.by === user;
      if (p.team === team && !withdraw) fail("The other team has to answer");
      g.proposal = null;
      return a.accept ? correct(p) : { state: g };
    }
    case "resign": {
      g.winner = (1 - team) as 0 | 1;
      g.resigned = user;
      g.proposal = null;
      g.confirm = false;
      return { state: g };
    }
    default:
      return fail("Unknown action");
  }
}

function take(t: Turn, i: number) {
  const [d] = t.darts.splice(i, 1);
  (t.removed ??= []).push([d.s, d.m]);
}
function change(d: Dart, s: Seg, m: number) {
  d.was ??= [d.s, d.m];
  d.s = s;
  d.m = m;
  if (d.was[0] === s && d.was[1] === m) delete d.was;
}

export const currentTurn = (g: GameState) => g.turns[g.turns.length - 1];

/** A finish for the darts left in hand, or null. Prefers trebles of 20 and 19 and common doubles. */
export function checkout(left: number, darts: number, doubleOut: boolean): string[] | null {
  if (left < 1 || left > 180 || darts < 1) return null;
  const setup: [number, number][] = [];
  for (const m of [3, 1, 2]) for (let s = 20; s >= 1; s--) setup.push([s, m]);
  setup.push([25, 1], [25, 2]);
  // The dart before the double is easiest as a single; earlier darts go for a big treble.
  const cost = (i: number, lastSetup: boolean) => (!lastSetup ? i : setup[i][1] === 1 ? i - 20 : i + 40);
  const pref = [20, 16, 18, 12, 8, 10, 14, 6, 4, 2, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1];
  const finals: [number, number][] = pref.map((s) => [s, 2] as [number, number]);
  finals.push([25, 2]);
  if (!doubleOut) finals.unshift(...setup);
  const last = (n: number) => finals.find(([s, m]) => s * m === n);
  for (let n = 1; n <= darts; n++) {
    let best: { path: [number, number][]; rank: number } | null = null;
    const walk = (rest: number, path: [number, number][], rank: number) => {
      if (path.length === n - 1) {
        const f = last(rest);
        if (f) {
          const r = rank + finals.indexOf(f) * 3;
          if (!best || r < best.rank) best = { path: [...path, f], rank: r };
        }
        return;
      }
      setup.forEach(([s, m], i) => {
        if (rest - s * m >= (doubleOut ? 2 : 1)) walk(rest - s * m, [...path, [s, m]], rank + cost(i, path.length === n - 2));
      });
    };
    walk(left, [], 0);
    if (best) return (best as { path: [number, number][] }).path.map(([s, m]) => label(s, m));
  }
  return null;
}
