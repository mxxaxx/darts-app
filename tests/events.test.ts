import { expect, it } from "vitest";
import { apply, newGame, type Action, type GameState } from "../supabase/functions/game/engine";
import { diff } from "../src/events";
import { clipsFor } from "../src/modules/voice-caller";
const d = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "c" });
const go = (g: GameState, u: string, a: Action) => { const n = apply(g, u, a).state; return [n, diff(g, n)] as const; };
it("calls darts, turns, busts, corrections and wins", () => {
  let g = newGame({ start: 101, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]), e;
  [g, e] = go(g, "a", d(0, 0)); expect(e).toEqual([{ type: "dart", segment: 0, multiplier: 1 }]);
  [g, e] = go(g, "a", d(20, 3)); expect(e).toEqual([{ type: "dart", segment: 20, multiplier: 3 }]);
  [g, e] = go(g, "a", { type: "edit", i: 1, s: 5, m: 1 }); expect(e).toEqual([{ type: "correction", total: 5 }]);
  [g, e] = go(g, "a", d(20)); expect(e).toEqual([{ type: "dart", segment: 20, multiplier: 1 }, { type: "turn", total: 25, left: 76 }]);
  [g, e] = go(g, "a", { type: "edit", i: 2, s: 5, m: 1 }); expect(e).toEqual([{ type: "correction", total: 10, left: 91 }]);
  [g, e] = go(g, "a", { type: "edit", i: 2, s: 20, m: 1 });
  [g, e] = go(g, "a", { type: "endTurn" }); expect(e).toEqual([{ type: "require", left: 101 }]);
  [g, e] = go(g, "b", d(20, 3)); [g, e] = go(g, "b", d(20, 2));
  expect(e).toEqual([{ type: "dart", segment: 20, multiplier: 2 }, { type: "bust", left: 101 }]);
  [g, e] = go(g, "b", { type: "endTurn" }); expect(e).toEqual([{ type: "require", left: 76 }]);
  [g, e] = go(g, "a", d(20)); [g, e] = go(g, "a", d(16)); [g, e] = go(g, "a", d(20, 2)); [g, e] = go(g, "a", { type: "endTurn" }); expect(e).toEqual([{ type: "win" }]);
});

it("calls what is left once per turn, also when the turn ends early or you play alone", () => {
  let g = newGame({ start: 501, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]), e;
  [g, e] = go(g, "a", d(20, 3)); [g, e] = go(g, "a", { type: "endTurn" });
  expect(e).toEqual([{ type: "turn", total: 60, left: 441 }]); // 501 is no finish, so no "you require"
  g = newGame({ start: 101, doubleOut: true, legsToWin: 1, teamSize: 1, solo: true }, [["a"], []]);
  [g, e] = go(g, "a", d(1)); [g, e] = go(g, "a", d(1)); [g, e] = go(g, "a", d(1));
  expect(e.slice(1)).toEqual([{ type: "turn", total: 3, left: 98 }]);
  [g, e] = go(g, "a", { type: "endTurn" }); expect(e).toEqual([]);
});
it("says when it is your throw", () => {
  const end: Action = { type: "endTurn" }, last = (g: GameState, u: string, a: Action, me: string) => { const n = apply(g, u, a).state; return [n, diff(g, n, me)] as const; };
  let g = newGame({ start: 501, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]), e;
  [g, e] = last(g, "a", end, "a"); expect(e.at(-1)).toEqual({ type: "turn", total: 0, left: 501 });
  expect(last(g, "b", end, "b")[1].at(-1)).toEqual({ type: "turn", total: 0, left: 501 });
  [g, e] = last(g, "b", end, "a"); expect(e.at(-1)).toEqual({ type: "yours" });
  g = newGame({ start: 101, doubleOut: true, legsToWin: 2, teamSize: 1, solo: true }, [["a"], []]);
  for (const a of [d(17, 3), d(25, 2)]) [g, e] = last(g, "a", a, "a");
  [g, e] = last(g, "a", end, "a"); expect(e).toEqual([{ type: "win" }, { type: "next" }]);
  [g, e] = last(g, "a", end, "a"); expect(e.at(-1)).toEqual({ type: "next" });
});
it("has a clip for everything it calls", async () => {
  const { readFileSync } = await import("node:fs");
  const { parsePack } = await import("../src/modules/voice-caller");
  const clips = new Map(["caller-en-gb.bin", "caller-en-gb-left.bin"].flatMap((f) => {
    const file = readFileSync(`public/voice/${f}`);
    return [...parsePack(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer)];
  }));
  expect(clips.has("check")).toBe(true);
  for (let n = 1; n <= 501; n++) for (const c of clipsFor({ type: "bust", left: n })) expect(clips.has(c), c).toBe(true);
  for (let n = 1; n <= 180; n++) for (const c of [...clipsFor({ type: "turn", total: n }), ...clipsFor({ type: "require", left: n })]) expect(clips.has(c), c).toBe(true);
  for (const type of ["next", "yours", "win", "check"] as const) expect(clips.has(clipsFor({ type })[0]), type).toBe(true);
  expect(clipsFor({ type: "turn", total: 60, left: 441 })).toEqual(["n60", "l441"]);
});
