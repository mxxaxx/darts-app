import { describe, expect, it } from "vitest";
import { apply, checkout, currentTurn, newGame, validDart, type Action, type Config, type GameState } from "../supabase/functions/game/engine";

const cfg = (o: Partial<Config> = {}): Config => ({ start: 501, doubleOut: true, legsToWin: 1, teamSize: 1, ...o });
const D = (s: number, m = 1): Action => ({ type: "dart", s, m, src: "c" });
const end: Action = { type: "endTurn" };
const run = (g: GameState, u: string, ...as: Action[]) => as.reduce((x, a) => apply(x, u, a).state, g);
const T20 = D(20, 3), miss = D(0, 0);
const g1 = (o: Partial<Config> = {}) => newGame(cfg(o), [["a"], ["b"]]);

describe("rated games", () => {
  const g = (o: Partial<Config> = {}, ds = [T20, D(5)]) => run(g1({ rated: true, ...o }), "a", ...ds);
  it("refuses a dart that the camera did not see", () => {
    expect(() => apply(g(), "a", { type: "dart", s: 20, m: 3, src: "m" })).toThrow("camera");
    expect(() => apply(g(), "a", { type: "dart", s: 20, m: 3 } as Action)).toThrow("camera");
    expect(run(g(), "a", end).turns[0].darts.map((d) => d.s)).toEqual([20, 5, 0]);
  });
  it("changes or takes out a dart only when the other side agrees", () => {
    for (const a of [{ type: "edit", i: 1, s: 20, m: 3 }, { type: "remove", i: 1 }] as Action[]) {
      const asked = run(g(), "a", a);
      expect(asked.left[0]).toBe(436);
      expect(asked.turns[0].darts).toHaveLength(2);
      expect(() => apply(asked, "a", { type: "respond", accept: true })).toThrow("other team");
      expect(() => apply(asked, "a", a)).toThrow("Answer the correction");
      expect(() => apply(asked, "a", end)).toThrow();
      const no = run(asked, "b", { type: "respond", accept: false });
      expect([no.left[0], no.proposal]).toEqual([436, null]);
      expect(run(asked, "a", { type: "respond", accept: false }).left[0]).toBe(436); // the thrower takes it back
      const yes = run(asked, "b", { type: "respond", accept: true });
      expect(yes.left[0]).toBe(a.type === "edit" ? 381 : 441);
      expect(yes.turns[0].removed).toEqual(a.type === "edit" ? undefined : [[5, 1]]);
    }
  });
  it("keeps darts that land while the question is open, and lets a full turn throw again after a phantom", () => {
    let s = run(g(), "a", { type: "remove", i: 0 }, D(1));
    s = run(s, "b", { type: "respond", accept: true });
    expect(currentTurn(s).darts.map((d) => d.s)).toEqual([5, 1]);
    expect(s.turnOver).toBe(false);
    expect(run(s, "a", D(19)).turnOver).toBe(true);
  });
  it("a finish with an agreed change ends the leg without asking twice", () => {
    let s = g({ start: 101 }, [D(17, 3), D(25)]);
    s = run(run(s, "a", { type: "edit", i: 1, s: 25, m: 2 }), "b", { type: "respond", accept: true });
    expect(currentTurn(s).out).toBe(true);
    expect(run(s, "a", end).winner).toBe(0);
  });
});
describe("scoring", () => {
  it("counts down and alternates", () => {
    let g = run(g1(), "a", T20, T20, T20);
    expect(g.left).toEqual([321, 501]);
    expect(g.turnOver).toBe(true);
    expect(() => apply(g, "a", T20)).toThrow();
    g = run(g, "a", end);
    expect(currentTurn(g).p).toBe("b");
    expect(() => apply(g, "a", T20)).toThrow("not your turn");
  });
  it("busts below zero and on one, and puts the score back", () => {
    for (const ds of [[T20, T20], [T20, D(20, 2)]]) {
      const g = run(g1({ start: 101 }), "a", ...ds);
      expect(currentTurn(g).bust).toBe(true);
      expect(g.left[0]).toBe(101);
      expect(g.turnOver).toBe(true);
      expect(run(g, "a", end).left[0]).toBe(101);
    }
  });
  it("zero without a double is a bust with double out and a win without it", () => {
    const seq = [T20, D(7, 3), D(20)];
    expect(currentTurn(run(g1({ start: 101 }), "a", ...seq)).bust).toBe(true);
    expect(run(g1({ start: 101, doubleOut: false }), "a", ...seq, end).winner).toBe(0);
  });
  it("the bull finishes", () => {
    const g = run(g1({ start: 101 }), "a", D(17, 3), D(25, 2), end);
    expect(g.winner).toBe(0);
    expect(g.stats.a).toMatchObject({ darts: 2, points: 101, hiOut: 101, bestLeg: 2 });
  });
  it("ending early fills in misses", () => {
    const g = run(g1(), "a", T20, end);
    expect(g.turns[0].darts).toHaveLength(3);
    expect(g.left[0]).toBe(441);
  });
  it("rejects impossible darts", () => {
    expect(validDart(25, 3)).toBe(false);
    expect(validDart(21, 1)).toBe(false);
    expect(validDart(0, 1)).toBe(false);
    expect(validDart(20, 0)).toBe(false);
    expect(validDart("20", 1)).toBe(false);
    expect(validDart(0, 0)).toBe(true);
  });
  it("ignores a repeated action id", () => {
    const g = apply(g1(), "a", T20, "x").state;
    expect(apply(g, "a", T20, "x").state.left[0]).toBe(441);
  });
});

describe("legs and teams", () => {
  it("swaps who starts each leg", () => {
    const g = run(g1({ start: 101, legsToWin: 2 }), "a", D(17, 3), D(25, 2), end);
    expect(g.legsWon).toEqual([1, 0]);
    expect(currentTurn(g).p).toBe("b");
    expect(g.left).toEqual([101, 101]);
  });
  it("rotates four players and shares the team score", () => {
    let g = newGame(cfg({ teamSize: 2 }), [["a", "c"], ["b", "d"]]);
    const order: string[] = [];
    for (let i = 0; i < 5; i++) { const p = currentTurn(g).p; order.push(p); g = run(g, p, D(20), end); }
    expect(order).toEqual(["a", "b", "c", "d", "a"]);
    expect(g.left).toEqual([441, 461]);
  });
});

describe("fair corrections", () => {
  it("lets the thrower fix the current turn and leaves a mark", () => {
    const g = run(g1(), "a", T20, { type: "edit", i: 0, s: 5, m: 1 });
    expect(g.left[0]).toBe(496);
    expect(currentTurn(g).darts[0].was).toEqual([20, 3]);
    expect(() => apply(g, "b", { type: "edit", i: 0, s: 1, m: 1 })).toThrow();
    expect(currentTurn(run(g, "a", { type: "edit", i: 0, s: 20, m: 3 })).darts[0].was).toBeUndefined();
  });
  it("needs the other side for an earlier turn", () => {
    const p: Action = { type: "propose", turn: 0, i: 0, s: 20, m: 3 };
    let g = run(g1(), "a", D(20), miss, miss, end, p);
    expect(g.left[0]).toBe(481);
    expect(() => apply(g, "a", { type: "respond", accept: true })).toThrow();
    // the turn cannot pass until it is answered, but a dart in the air still counts
    expect(() => apply(g, "b", end)).toThrow();
    expect(run(g, "b", { type: "respond", accept: false }).left[0]).toBe(481);
    expect(run(g, "a", { type: "respond", accept: false }).proposal).toBeNull();
    g = run(g, "b", { type: "respond", accept: true });
    expect(g.left[0]).toBe(441);
    expect(currentTurn(g).p).toBe("b");
  });
  it("a teammate cannot approve", () => {
    let g = newGame(cfg({ teamSize: 2 }), [["a", "c"], ["b", "d"]]);
    g = run(g, "a", D(20), end, { type: "propose", turn: 0, i: 0, s: 20, m: 3 });
    expect(() => apply(g, "c", { type: "respond", accept: true })).toThrow();
    expect(run(g, "d", { type: "respond", accept: true }).left[0]).toBe(441);
  });
  it("asks the opponent about a finish that used a corrected dart", () => {
    let g = run(g1({ start: 101 }), "a", D(17, 3), D(25), { type: "edit", i: 1, s: 25, m: 2 }, end);
    expect(g.confirm).toBe(true);
    expect(g.winner).toBeNull();
    expect(() => apply(g, "a", { type: "confirmLeg", accept: true })).toThrow();
    expect(() => apply(g, "a", { type: "edit", i: 0, s: 1, m: 1 })).toThrow();
    const no = run(g, "b", { type: "confirmLeg", accept: false });
    expect(no.confirm).toBe(false);
    expect(run(no, "a", { type: "edit", i: 1, s: 25, m: 1 }, D(0, 0), end).left[0]).toBe(25);
    g = run(g, "b", { type: "confirmLeg", accept: true });
    expect(g.winner).toBe(0);
  });
  it("an agreed correction can finish the leg on the earlier turn", () => {
    let g = run(g1({ start: 101 }), "a", D(17, 3), D(18, 2), D(7), end);
    g = run(g, "b", T20);
    g = run(g, "b", { type: "propose", turn: 0, i: 1, s: 25, m: 2 });
    const r = apply(g, "a", { type: "respond", accept: true });
    expect(r.state.winner).toBe(0);
    expect(r.leg?.turns).toHaveLength(1);
  });
  it("a dart that lands while a correction is open still counts", () => {
    let g = run(g1({ start: 101 }), "a", T20, D(1), D(1), end);
    g = run(g, "a", { type: "propose", turn: 0, i: 0, s: 5, m: 1 });
    g = run(g, "b", D(19));
    expect(() => apply(g, "b", end)).toThrow(/correction/);
    g = run(g, "b", { type: "respond", accept: true });
    expect(g.left).toEqual([94, 82]);
    expect(g.turns.at(-1)!.darts).toHaveLength(1);
  });
  it("resigning gives the other team the game", () => {
    expect(run(g1(), "a", { type: "resign" }).winner).toBe(1);
  });
});

describe("checkout hints", () => {
  it("adds up and ends on a double, with the known impossible ones", () => {
    const val = (l: string) => l === "Bull" ? 50 : l === "25" ? 25 : l[0] === "T" ? 3 * +l.slice(1) : l[0] === "D" ? 2 * +l.slice(1) : +l;
    const none = [159, 162, 163, 165, 166, 168, 169];
    for (let n = 2; n <= 170; n++) {
      const c = checkout(n, 3, true);
      if (none.includes(n)) { expect(c, String(n)).toBeNull(); continue; }
      expect(c, String(n)).not.toBeNull();
      expect(c!.reduce((a, x) => a + val(x), 0)).toBe(n);
      expect(c!.at(-1)).toMatch(/^(D|Bull)/);
    }
    expect(checkout(171, 3, true)).toBeNull();
    expect(checkout(41, 3, true)?.[0]).toMatch(/^\d+$/);
    expect(checkout(170, 3, true)).toEqual(["T20", "T20", "Bull"]);
    expect(checkout(40, 1, true)).toEqual(["D20"]);
  });
});
