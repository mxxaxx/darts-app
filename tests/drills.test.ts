import { beforeEach, expect, it, vi } from "vitest";
import { currentTurn, type Action } from "../supabase/functions/game/engine";
import { DRILLS, drillOf, run } from "../src/drills";
import { diffDrill } from "../src/events";
import { clipsFor } from "../src/modules/voice-caller";
import { begin, endCurrent, loadBook, LocalGame, start, type Setup } from "../src/practice";
import { command } from "../src/voice-commands";

const M = { s: 0, m: 0 }, d = (s: number, m = 1) => ({ s, m }), none = [M, M, M];
const go = (id: string, turns: { s: number; m: number }[][], seq?: number[]) => run(drillOf(id)!, turns, seq);
const setup = (drill: string): Setup => ({ kind: "drill", drill, start: 501, doubleOut: false, legs: 1, against: "none", level: 0 });
const D = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "m" }), end: Action = { type: "endTurn" };
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
  vi.stubGlobal("window", globalThis);
});

it("Bob's 27: adds each hit, takes the double once, ends at zero or after the bull", () => {
  expect(go("bobs27", [[d(1, 2), d(1), d(1, 2)]])).toMatchObject({ score: 31, gain: "+4", turnOver: true, over: false });
  expect(go("bobs27", [none])).toMatchObject({ score: 25, gain: "−2" });
  expect(go("bobs27", [none, none, none, none, none])).toMatchObject({ score: -3, over: true });
  const all = [...Array.from({ length: 20 }, (_, i) => Array(3).fill(d(i + 1, 2))), Array(3).fill(d(25, 2))];
  expect(go("bobs27", all)).toMatchObject({ score: 1437, over: true });
});
it("races count the darts and stop on the last target", () => {
  const t = Array.from({ length: 7 }, (_, k) => [1, 2, 3].map((i) => d(Math.min(21, k * 3 + i) === 21 ? 25 : k * 3 + i)));
  expect(go("clock", t)).toMatchObject({ score: 21, over: true });
  expect(go("clock", [[d(1, 3), d(5), d(2)], []]).aim.text).toBe("3");
  expect(go("doubles", [[d(1), d(1, 2), M]])).toMatchObject({ score: 3, gain: "1 hit" });
  const dragon = [[10, 11, 12], [13, 14, 15], [16, 17, 18]].map((r) => r.map((s) => d(s, 3)));
  expect(go("dragon", [...dragon, [d(19, 3), d(20, 3), d(25, 2)], [d(25), d(25, 2)]])).toMatchObject({ score: 14, over: true, turnOver: true });
});
it("three lives and the ladder end with the last life", () => {
  expect(go("lives", [[d(5, 2), M, M], none, none, none], [5, 6, 7, 8, 9])).toMatchObject({ score: 1, over: true });
  expect(go("ladder", [[d(20), M, M], [d(20), M, M], [d(20, 3)], none, none])).toMatchObject({ score: 25, over: true });
  expect(go("ladder", [[d(20), M, M], none, []]).aim.text).toBe("25+");
});
it("121: climbs, falls back, and a three-dart finish is safe", () => {
  const out = [d(20, 3), d(7, 3), d(20, 2)], nine = [none, none, none];
  expect(go("121", [out, []])).toMatchObject({ score: 121, aim: { text: "122" } });
  expect(go("121", [out, ...nine, []]).aim.text).toBe("121");
  const out122 = [d(18, 3), d(18, 3), d(7, 2)], out123 = [d(19, 3), d(16, 3), d(9, 2)];
  expect(go("121", [out, out122, none, out123, ...nine, []])).toMatchObject({ score: 123, aim: { text: "122" } });
  expect(go("121", Array(29).fill(none)).over).toBe(false);
  expect(go("121", Array(30).fill(none))).toMatchObject({ over: true, score: 0 });
  expect(go("121", [[d(20, 3), d(20, 3)]])).toMatchObject({ event: "bust", turnOver: true, aim: { text: "121" } });
  expect(go("121", [[d(20, 3), M, M], [d(20, 3), d(1)]])).toMatchObject({ event: "bust", aim: { text: "61" } });
});
it("Catch 40: 3, 2 or 1 point by the darts used, and 99 is special", () => {
  const seq = Array.from({ length: 40 }, (_, i) => 61 + i);
  expect(go("catch40", [[d(25), d(18, 2)]], seq).score).toBe(3);
  expect(go("catch40", [[M, d(25), d(18, 2)]], seq).score).toBe(2);
  expect(go("catch40", [[d(1), M, M], [d(20), d(20, 2)]], seq).score).toBe(1);
  expect(go("catch40", [none, none, []], seq).aim.text).toBe("62");
  expect(go("catch40", [[d(19, 3), d(10), d(16, 2)]], [99])).toMatchObject({ score: 3, over: true });
});
it("two-dart finishes give two darts", () => {
  expect(go("twodart", [[M, M]], [60, 70])).toMatchObject({ turnOver: true, over: false });
  expect(go("twodart", [[d(20), d(20, 2)], [M, M]], [60, 70])).toMatchObject({ score: 1, over: true });
});
it("halve it, golf, JDC, Shanghai, cricket, bull and the rest", () => {
  expect(go("halve", [none])).toMatchObject({ score: 20, gain: "−20" });
  expect(go("halve", [none, none, [d(3, 2), M, M]]).score).toBe(16);
  expect(go("golf", [[d(1, 3), M, M], [d(2, 2), d(2), M], [d(3), M, M], none]).score).toBe(2 + 3 + 4 + 5);
  expect(go("shanghai", [[d(1), d(1, 2), d(1, 3)], [d(2, 3), d(2, 3), d(3)]]).score).toBe(106 + 12);
  const jdc = [...[10, 11, 12, 13, 14, 15].map((s) => [d(s), d(s, 2), d(s, 3)]), ...Array.from({ length: 7 }, (_, k) => [1, 2, 3].map((i) => d(k * 3 + i > 20 ? 25 : k * 3 + i, 2))), ...[15, 16, 17, 18, 19, 20].map((s) => [d(s), d(s, 2), d(s, 3)])];
  expect(go("jdc", jdc)).toMatchObject({ score: 6 * 75 + 600 + 1100 + 6 * 105 + 600, over: true, darts: 57 });
  expect(go("cricket", [[d(20, 3), d(19, 3), d(18, 3)], [d(17, 3), d(16, 3), d(15, 3)], [d(25, 2), d(25)]])).toMatchObject({ score: 8, over: true });
  expect(go("cricket", [[d(20, 2), d(20, 2), d(5)]])).toMatchObject({ gain: "3 hits" });
  expect(go("bull30", Array(10).fill([d(25, 2), d(25), M]))).toMatchObject({ score: 30, over: true });
  expect(go("trebles", [[d(20, 3), d(20), M], [], ]).score).toBe(1);
  expect(go("countup", Array(8).fill([d(20, 3), d(20, 3), d(20, 3)]))).toMatchObject({ score: 1440, over: true });
  expect(go("called", [[d(7, 2), d(7), M]], [72, 13]).score).toBe(2);
});
it("every drill can be played with random darts, corrections included, and its calls exist", () => {
  let z = 7; const rnd = () => ((z = (z * 48271) % 2147483647) / 2147483647);
  for (const drill of DRILLS) for (let round = 0; round < 4; round++) {
    let ended = false;
    start(setup(drill.id), "me");
    const g = new LocalGame("me", loadBook("me").current!, () => {}, (m) => { throw new Error(`${drill.id}: ${m}`); });
    for (let k = 0; k < 4000 && !ended; k++) {
      const s = g.saved.state, before = run(drill, s.turns.map((t) => t.darts), g.saved.seq), a = before.aim;
      expect(a.text).toBeTruthy();
      if (s.turns.length > 1 && !s.turnOver && rnd() < 0.05) { const t = Math.floor(rnd() * (s.turns.length - 1)), old = s.turns[t].darts[0]; if (old.s !== 4) g.send({ type: "propose", turn: t, i: 0, s: 4, m: 1 }); }
      else if (s.turnOver) g.send(end);
      else g.send(rnd() < 0.55 && a.s ? D(a.s, a.m ?? 1) : D(1 + Math.floor(rnd() * 20), 1 + Math.floor(rnd() * 3)));
      const n = g.saved.state, v = run(drill, n.turns.map((t) => t.darts), g.saved.seq);
      for (const e of diffDrill({ s, v: before }, { s: n, v })) if (e.type === "aim" && (e.segment || e.require)) expect(clipsFor(e).length, drill.id).toBe(e.require === 1 ? 2 : (e.next ? 1 : 0) + (e.require ? 2 : 1));
      ended = n.winner !== null;
    }
    expect(ended, drill.id).toBe(true);
  }
  expect(Object.keys(loadBook("me").drills)).toHaveLength(DRILLS.length);
});
it("keeps the best result, also when fewer is better, and nothing of a drill that was stopped", () => {
  const play = (bad: number) => {
    start(setup("trebles"), "me");
    const g = new LocalGame("me", loadBook("me").current!, () => {}, (m) => { throw new Error(m); });
    for (let i = 0; i < 12; i++) { g.send(D(i < bad ? 1 : [20, 19, 18, 17][Math.floor(i / 3)], 3)); g.send(end); }
    return g.saved.record;
  };
  expect(play(6)).toBeUndefined(); expect(play(8)).toBeUndefined(); expect(play(2)).toBe(10);
  expect(loadBook("me")).toMatchObject({ current: null, drills: { trebles: { best: 10, times: 3 } } });
  expect(loadBook("me").log.map((s) => s.score)).toEqual([10, 4, 6]);
  start(setup("golf"), "me"); endCurrent("me");
  expect(loadBook("me").drills.golf).toBeUndefined();
});
it("voice: what's left names the target", () => {
  const g = begin(setup("bobs27"), "me", { bests: {} });
  expect(currentTurn(g.state).p).toBe("me");
  expect(command({ kind: "left" } as never, g.state, "me", { ask: null, undo: null }, { solo: true, seen: null, aim: "Hit double 1" })).toMatchObject({ say: "Hit double 1" });
});
it("a free account gets three a day, premium has no limit", async () => {
  const p = await import("../src/premium");
  for (let i = 0; i < 5; i++) expect(p.takeOne("me")).toBe(true);
  vi.useFakeTimers({ now: new Date("2027-01-05T12:00:00") });
  mem.set("plan", "free");
  expect([1, 2, 3, 4].map(() => p.takeOne("me"))).toEqual([true, true, true, false]);
  expect(p.left("me")).toBe(0);
  vi.setSystemTime(new Date("2027-01-06T00:01:00"));
  expect(p.left("me")).toBe(3);
  vi.useRealTimers();
});
