import { expect, it } from "vitest";
import { apply, newGame, type Action, type GameState } from "../supabase/functions/game/engine";
import { mismatch, onPull } from "../src/pull";
const d = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "c" });
const game = (start: 101 | 501, ...ds: Action[]) => ds.reduce((g: GameState, a) => apply(g, "a", a).state, newGame({ start, doubleOut: true, legsToWin: 1, teamSize: 1 }, [["a"], ["b"]]));
it("passes at once only when the turn is complete and the count agrees", () => {
  expect(onPull(game(501, d(20), d(5), d(1)), "a", "")).toBe("pass");
  expect(onPull(game(501, d(20), d(5), d(1)), "a", "wrong")).toBe("count");
  expect(onPull(game(501, d(20), d(5)), "a", "")).toBe("count");
  expect(onPull(game(101, d(20, 3), d(20, 2)), "a", "")).toBe("pass"); // bust
  expect(onPull(game(501), "a", "")).toBe("ignore");
  expect(onPull(game(501), "a", "wrong", true)).toBe("count"); // the camera saw darts but scored none
  expect(onPull(game(501, d(20)), "b", "")).toBe("ignore");
  expect(onPull(game(101, d(17, 3), d(25, 2)), "a", "")).toBe("ignore"); // a finish takes a tap
  const alone = [d(17, 3), d(25, 2)].reduce((g: GameState, a) => apply(g, "a", a).state, newGame({ start: 101, doubleOut: true, legsToWin: 2, teamSize: 1, solo: true }, [["a"], []]));
  expect(onPull(alone, "a", "")).toBe("count"); // but not alone
});
it("compares the score with the darts in the board", () => {
  const two = game(501, d(20), d(0, 0));
  for (const seen of [1, 2]) expect(mismatch(two, { seen, sure: 0.9 })).toBe("");
  expect(mismatch(two, { seen: 3, sure: 0.9 })).toContain("add one");
  expect(mismatch(two, { seen: 0, sure: 0.9 })).toContain("remove");
  const rated = { ...two, cfg: { ...two.cfg, rated: true } };
  expect(mismatch(rated, { seen: 3, sure: 0.9 })).toContain("counts as a miss");
  expect(mismatch(rated, { seen: 0, sure: 0.9 })).toContain("ask");
  expect(mismatch(two, { seen: 3, sure: 0.4 })).toBe("");
  expect(mismatch(game(101, d(20, 3), d(20, 2)), { seen: 3, sure: 1 })).toBe("");
});
