import { expect, test } from "vitest";
import { apply, newGame, type Turn } from "../supabase/functions/game/engine.ts";
import { review, type Leg } from "../src/review";
import { streak } from "../src/streak";
const cfg = { start: 101, doubleOut: true, legsToWin: 1, teamSize: 1 as const };
/** Plays a leg. "." ends the turn. */
const leg = (...darts: ([number, number] | ".")[]): Leg[] => {
  let s = newGame(cfg, [["a"], ["b"]]), out: { no: number; winner: 0 | 1; turns: Turn[] } | undefined;
  for (const d of darts) { const r = apply(s, s.turns.at(-1)!.p, d === "." ? { type: "endTurn" } : { type: "dart", s: d[0], m: d[1], src: "m" }); s = r.state; out = r.leg ?? out; }
  return [out!];
};
const game = leg([20, 3], [1, 1], ".", [20, 1], ".", [1, 1], [1, 1], [1, 1], ".", [20, 3], ".", [2, 1], [3, 1], [6, 1], ".", [1, 1], ".", [1, 1], [1, 1], [1, 1], ".", [10, 2], ".");
test("the loser also sees what went well, and what to practise", () => {
  const r = review(game, "a", cfg);
  expect(r.moments[0]).toEqual({ big: "61", text: "your best three darts" });
  expect(r.moments.some((m) => m.text.includes("quickest"))).toBe(false);
  expect(r.doubles).toEqual({ tried: 6, hit: 0 });
});
test("the winner sees the finish", () => {
  const r = review(game, "b", cfg);
  expect(r.moments[1]).toEqual({ big: "20", text: "finished on D10" });
  expect(r.moments[2]).toEqual({ big: "10", text: "darts in your quickest leg" });
  expect(r.doubles).toBeNull();
});
test("a player without a dart gets an empty review", () => expect(review([], "a", cfg)).toEqual({ best: null, moments: [], doubles: null }));
test("a streak survives two days off, not three", () => {
  const now = new Date(2026, 11, 30, 18).getTime(), ago = (...d: number[]) => d.map((n) => new Date(2026, 11, 30 - n, 12).getTime());
  expect(streak([], now).count).toBe(0);
  expect(streak(ago(0, 0, 1, 4, 5), now).count).toBe(4);
  expect(streak(ago(0, 4), now).count).toBe(1);
  expect(streak(ago(2, 3), now)).toMatchObject({ count: 2, last: true });
  expect(streak(ago(3, 4), now).count).toBe(0);
  expect(streak(ago(0, 6), now).week.map((d) => d.played)).toEqual([true, false, false, false, false, false, true]);
});
