import { beforeEach, expect, it, vi } from "vitest";
import { checkout, currentTurn, type Action } from "../supabase/functions/game/engine";
import { diff } from "../src/events";
import { begin, endCurrent, GHOST, ghostMove, loadBook, LocalGame, pickTargets, play, ROUNDS, start, type Saved, type Setup } from "../src/practice";

const setup = (o: Partial<Setup> = {}): Setup => ({ kind: "game", start: 101, doubleOut: true, legs: 1, against: "none", level: 0, ...o });
const D = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "m" });
const end: Action = { type: "endTurn" };
const run = (g: Saved, ...as: Action[]) => as.reduce((x, a) => play(x, "me", a).saved, g);
const empty = { current: null, log: [], bests: {}, drills: {} };
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers();
});

it("alone: every turn is yours and the leg finishes", () => {
  let g = run(begin(setup(), "me", empty), D(20, 3), D(1), D(20), end);
  expect(currentTurn(g.state)).toMatchObject({ p: "me", t: 0 });
  expect(g.state.left[0]).toBe(20);
  g = run(g, D(10, 2), end);
  expect(g.state.winner).toBe(0);
  expect(g.state.stats.me).toMatchObject({ darts: 4, bestLeg: 4, hiOut: 20 });
});
it("corrections need nobody else, also on a finish", () => {
  let g = run(begin(setup(), "me", empty), D(20, 3), D(1), D(20), end, { type: "propose", turn: 0, i: 1, s: 5, m: 1 });
  expect(g.state.proposal).toBe(null);
  expect(g.state.left[0]).toBe(16);
  g = run(g, D(8), { type: "edit", i: 0, s: 8, m: 2 }, end);
  expect(g.state.winner).toBe(0);
});
it("both sides are you, in turns", () => {
  let g = begin(setup({ against: "sides" }), "me", empty);
  g = run(g, D(20, 3), end, D(17, 3), D(25, 2), end);
  expect(g.state.winner).toBe(1);
  expect(g.state.stats.me.darts).toBe(5);
});
it("finish practice: three darts each, ten finishes, misses move on", () => {
  let g = begin(setup({ kind: "finish" }), "me", empty, [40, 32, 40, 40, 40, 40, 40, 40, 40, 40]);
  let prev = g.state;
  g = run(g, D(20, 2)); prev = g.state; g = run(g, end);
  expect(diff(prev, g.state)).toEqual([{ type: "win" }]);
  expect(g.state).toMatchObject({ leg: 2, legsWon: [1, 0], left: [32, 32] });
  g = run(g, D(16)); prev = g.state; g = run(g, end);
  expect(diff(prev, g.state)).toEqual([]);
  expect(g.state).toMatchObject({ leg: 3, legsWon: [1, 0], left: [40, 40] });
  for (let i = 3; i <= ROUNDS; i++) g = run(g, D(20, 2), end);
  expect(g.state).toMatchObject({ winner: 0, legsWon: [9, 0] });
});
it("picks ten different finishes that are possible", () => {
  for (const l of [0, 1, 2]) for (const r of [Math.random, () => 0, () => 0.9999]) {
    const t = pickTargets(l, r);
    expect(new Set(t).size).toBe(ROUNDS);
    t.forEach((n) => expect(checkout(n, 3, true)).not.toBe(null));
  }
});
it("keeps your best leg and plays it back against you", () => {
  start(setup(), "me");
  const open = () => new LocalGame("me", loadBook("me").current!, () => {}, (m) => { throw new Error(m); });
  let g = open();
  [D(20, 3), D(1), D(20), end, D(10, 2), end].forEach((a) => g.send(a));
  expect(g.saved.record).toBeUndefined();
  expect(loadBook("me")).toMatchObject({ current: null, log: [{ darts: 4, bestLeg: 4 }], bests: { "101d": { darts: 4 } } });

  start(setup({ against: "best" }), "me");
  g = open();
  expect(ghostMove(g.saved)).toBe(null);
  g.send(D(5)); g.send(end);
  expect(currentTurn(g.saved.state).p).toBe(GHOST);
  vi.runAllTimers();
  expect(g.saved.state.left[1]).toBe(20);
  g.send(end); vi.runAllTimers();
  expect(g.saved.state.winner).toBe(1);
  expect(loadBook("me").log[0]).toMatchObject({ won: false });

  start(setup({ against: "best" }), "me");
  g = open();
  [D(17, 3), D(25, 2), end].forEach((a) => g.send(a));
  expect(g.saved.record).toBe(2);
  expect(loadBook("me").bests["101d"].darts).toBe(2);
});
it("resumes, and ending early keeps nothing when nothing was finished", () => {
  start(setup(), "me");
  new LocalGame("me", loadBook("me").current!, () => {}, () => {}).send(D(20));
  expect(loadBook("me").current!.state.left[0]).toBe(81);
  endCurrent("me");
  expect(loadBook("me")).toEqual({ current: null, log: [], bests: {}, drills: {} });
});
