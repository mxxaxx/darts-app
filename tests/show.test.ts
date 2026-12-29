import { expect, test } from "vitest";
import { apply, newGame, type GameState } from "../supabase/functions/game/engine.ts";
import { moment } from "../src/show";
const cfg = { start: 501, doubleOut: true, legsToWin: 2, teamSize: 1 as const };
const hit = (g: GameState, u: string, s: number, m: number) => apply(g, u, { type: "dart", s, m, src: "m" }).state;
test("a new game shows who throws first, but opening a running one does not", () => {
  const g = newGame(cfg, [["a"], ["b"]]);
  expect(moment(null, g, "a")?.kind).toBe("start");
  expect(moment(null, hit(g, "a", 20, 1), "a")).toBeNull();
});
test("180 shows once, a plain score and a repeat show nothing", () => {
  let g = newGame(cfg, [["a"], ["b"]]), before = g;
  for (let i = 0; i < 3; i++) { before = g; g = hit(g, "a", 20, 3); }
  expect(moment(before, g, "a")?.kind).toBe("max");
  expect(moment(g, structuredClone(g), "a")).toBeNull();
  const next = apply(g, "a", { type: "endTurn" }).state;
  expect(moment(g, next, "a")).toBeNull();
  expect(moment(before, next, "b")?.kind).toBe("max"); // both arrived together
  let low = next; for (let i = 0; i < 3; i++) low = hit(low, "b", 1, 1);
  expect(moment(next, low, "a")).toBeNull();
});
test("a finish names its last dart, then the next leg shows the standing; the last leg shows nothing", () => {
  let g = newGame({ ...cfg, start: 101 }, [["a"], ["b"]]);
  g = hit(hit(g, "a", 20, 3), "a", 1, 1); const out = hit(g, "a", 20, 2);
  expect(moment(g, out, "a")).toMatchObject({ kind: "out", big: "D20", line: "101 finish" });
  const leg2 = apply(out, "a", { type: "endTurn" }).state;
  expect(moment(out, leg2, "a")?.kind).toBe("start");
  expect(moment(leg2, { ...leg2, winner: 0 }, "a")).toBeNull();
});
