import { expect, it } from "vitest";
import { apply, newGame, type Action, type GameState } from "../supabase/functions/game/engine";
import { diff } from "../src/events";
const d = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "c" });
const go = (g: GameState, u: string, a: Action) => { const n = apply(g, u, a).state; return [n, diff(g, n)] as const; };
it("calls darts, turns, busts, corrections and wins", () => {
  let g = newGame({ start: 101, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]), e;
  [g, e] = go(g, "a", d(0, 0)); expect(e).toEqual([{ type: "dart", segment: 0, multiplier: 1 }]);
  [g, e] = go(g, "a", d(20, 3)); expect(e).toEqual([{ type: "dart", segment: 20, multiplier: 3 }]);
  [g, e] = go(g, "a", { type: "edit", i: 1, s: 5, m: 1 }); expect(e).toEqual([{ type: "correction", total: 5 }]);
  [g, e] = go(g, "a", d(20)); [g, e] = go(g, "a", { type: "endTurn" }); expect(e).toEqual([{ type: "turn", total: 25, remaining: 101 }]);
  [g, e] = go(g, "b", d(20, 3)); [g, e] = go(g, "b", d(20, 2)); expect(e.map((x) => x.type)).toEqual(["dart", "bust"]);
  [g, e] = go(g, "b", { type: "endTurn" }); expect(e).toEqual([]);
  [g, e] = go(g, "a", d(20)); [g, e] = go(g, "a", d(16)); [g, e] = go(g, "a", d(20, 2)); [g, e] = go(g, "a", { type: "endTurn" }); expect(e).toEqual([{ type: "win" }]);
});
