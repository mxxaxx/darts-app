import { expect, test } from "vitest";
import { apply, newGame } from "../supabase/functions/game/engine.ts";
import { compare } from "../src/result.tsx";

const T: [number, number] = [20, 3];
const play = (turns: [number, number][][], start = 301) => {
  let s = newGame({ start, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]);
  for (const t of turns) { for (const [seg, m] of t) s = apply(s, s.turns.at(-1)!.p, { type: "dart", s: seg, m, src: "m" }).state; s = apply(s, s.turns.at(-1)!.p, { type: "endTurn" }).state; }
  return s;
};
test("puts your side first and leaves out what nobody has", () => {
  const s = play([[T, T, T], [[1, 1], [1, 1], [1, 1]], [T, [1, 1], [20, 1]], [[5, 1], [5, 1], [5, 1]], [[20, 2]]]);
  const mine = compare(s, 0), theirs = compare(s, 1);
  expect(mine.map((r) => r.what)).toEqual(["Average", "Highest finish", "Darts in best leg", "180s"]);
  expect(mine.map((r) => r.n)).toEqual([["129.0", "9.0"], ["40", ""], ["7", ""], ["1", "0"]]);
  expect(theirs.map((r) => r.n[1])).toEqual(["129.0", "40", "7", "1"]);
});
test("a game given up at once has nothing to compare", () => {
  const s = apply(newGame({ start: 301, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]), "a", { type: "resign" }).state;
  expect(compare(s, 0)).toEqual([]);
});
