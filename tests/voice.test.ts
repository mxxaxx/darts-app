import { expect, test } from "vitest";
import { apply, currentTurn, newGame, type Action, type GameState } from "../supabase/functions/game/engine.ts";
import { buildGraph, meaning, WORDS, type Heard } from "../src/modules/voice-control/grammar.ts";
import { Resampler } from "../src/modules/voice-control/resample.ts";
import { BETWEEN, SPELL } from "../src/modules/voice-control/tokens.ts";
import { TAP } from "../src/modules/voice-control/index.ts";
import { command, stillThere, type Around, type Memory } from "../src/voice-commands.ts";

const T20 = [20, 3], play = (s: GameState, ...ds: (number[] | "end")[]) => ds.reduce((g, d) => apply(g, currentTurn(g).p, d === "end" ? { type: "endTurn" } : { type: "dart", s: (d as number[])[0], m: (d as number[])[1], src: "m" }).state, s);
const game = (start = 501, solo = false) => newGame({ start, doubleOut: true, legsToWin: 2, teamSize: 1, solo }, solo ? [["a"], []] : [["a"], ["b"]]);
const none: Memory = { ask: null, undo: null };
/** Says one thing after another, the way the app does it. */
function talk(s: GameState, said: Heard[], around: Partial<Around> = {}, mem = none) {
  let say = "", left: number | undefined;
  for (const h of said) {
    const r = command(h, s, "a", mem, { seen: null, ...around });
    if (!r) { say = ""; continue; }
    for (const a of r.actions as Action[]) s = apply(s, "a", a).state;
    mem = { ask: r.ask ?? null, undo: r.undo !== undefined ? r.undo : mem.undo };
    say = r.say; left = r.left;
  }
  return { s, say, mem, left, darts: currentTurn(s).darts.map((d) => `${d.s}x${d.m}`).join(" ") };
}
test("asks the other side in a rated game, and adds nothing", () => {
  const s = [[20, 3], [5, 1]].reduce((g, [s, m]) => apply(g, "a", { type: "dart", s, m, src: "c" }).state, newGame({ start: 501, doubleOut: true, legsToWin: 1, teamSize: 1, rated: true }, [["a"], ["b"]]));
  const hear = (h: Parameters<typeof command>[0]) => command(h, s, "a", none, { seen: null })!;
  expect(hear({ kind: "fix", dart: 1, score: { s: 20, m: 1 } })).toMatchObject({ say: "Asked to change 5 to 20", undo: null, actions: [{ type: "edit", i: 1 }] });
  expect(hear({ kind: "remove", dart: 1 })).toMatchObject({ say: "Asked to take out 5", undo: null });
  expect(hear({ kind: "add", score: { s: 20, m: 3 } })).toMatchObject({ say: "Rated game: only darts the camera sees count", actions: [] });
  expect(hear({ kind: "none" })).toMatchObject({ say: "In a rated game, take out one dart at a time", actions: [] });
});
const score = (s: number, m: number) => ({ s, m });

test("every word has a spelling, and tags become a command", () => {
  expect(WORDS.filter((w) => !SPELL[w])).toEqual([]);
  expect(buildGraph(SPELL, BETWEEN).next[0].length).toBeGreaterThan(50);
  expect(meaning(["fix", "i1", "m3", "n20"])).toEqual({ kind: "fix", dart: 1, score: { s: 20, m: 3 } });
  expect(meaning(["n0", "score"])).toEqual({ kind: "score", score: { s: 0, m: 0 } });
});
test("a correction changes the last dart, a named dart, or asks", () => {
  const s = play(game(), T20, [5, 1]);
  expect(talk(s, [{ kind: "fix", score: score(1, 1) }]).darts).toBe("20x3 1x1");
  expect(talk(s, [{ kind: "fix", dart: 0, score: score(20, 1) }]).darts).toBe("20x1 5x1");
  expect(talk(s, [{ kind: "fix", dart: 0 }, { kind: "score", score: score(12, 2) }]).darts).toBe("12x2 5x1");
  expect(talk(s, [{ kind: "fix", dart: 2, score: score(7, 1) }]).darts).toBe("20x3 5x1 7x1"); // the camera missed it
  expect(talk(s, [{ kind: "score", score: score(7, 1) }]).darts).toBe("20x3 5x1"); // just talking
});
test("undo goes back over a correction, a removed dart and cleared darts", () => {
  const s = play(game(), T20, [5, 1]);
  for (const h of [{ kind: "fix", score: score(1, 1) }, { kind: "remove", dart: "last" }, { kind: "none" }] as Heard[]) expect(talk(s, [h, { kind: "undo" }]).darts).toBe("20x3 5x1");
  expect(talk(s, [{ kind: "undo" }]).darts).toBe("20x3");
});
test("undo brings back the same darts in the same order, or nothing", () => {
  const order = play(game(40 + 61), T20, [1, 1], "end", [1, 1], "end", [20, 1], [10, 2]); // 40 left, finished with 20 and D10
  expect(currentTurn(order).out).toBe(true);
  const again = talk(order, [{ kind: "remove", dart: 0 }, { kind: "undo" }]);
  expect([again.darts, currentTurn(again.s).out]).toEqual(["20x1 10x2", true]);
  const cut = play(game(131), T20, [1, 1], "end", [1, 1], "end", [5, 1], [20, 1], [20, 1]); // 70 left: a treble 20 first busts with the second dart
  expect(talk(cut, [{ kind: "fix", dart: 0, score: score(20, 3) }]).darts).toBe("20x3 20x1");
  expect(talk(cut, [{ kind: "fix", dart: 0, score: score(20, 3) }, { kind: "undo" }]).darts).toBe("5x1 20x1 20x1");
  const cleared = talk(play(game(), T20, [5, 1], [1, 1]), [{ kind: "none" }]), landed = play(cleared.s, [19, 3]);
  expect(talk(landed, [{ kind: "undo" }], {}, cleared.mem).darts).toBe("19x3");
  const solo = play(game(501, true), T20, [5, 1], [1, 1], "end", [19, 3]);
  const back = talk(solo, [{ kind: "prev", dart: 0, score: score(20, 1) }, { kind: "undo" }], { solo: true });
  expect([back.darts, back.s.left[0]]).toEqual(["19x3", 501 - 66 - 57]);
});
test("a yes cannot finish a leg, and an answer to a question adds the dart", () => {
  const asked = talk(play(game(), T20), [{ kind: "turn" }]);
  const out = play(game(101), T20, [1, 1], [20, 2]);
  expect(talk(out, [{ kind: "yes" }], {}, asked.mem).s.leg).toBe(1);
  expect(talk(play(game(), T20), [{ kind: "add" }, { kind: "fix", score: score(5, 1) }]).darts).toBe("20x3 5x1");
});
test("no darts clears the turn, but asks first when the camera sees some", () => {
  const s = play(game(), T20, [5, 1], [1, 1]), seen = { seen: 2, sure: 0.9 };
  expect(talk(s, [{ kind: "none" }]).darts).toBe("");
  expect(talk(s, [{ kind: "none" }], { seen }).darts).toBe("20x3 5x1 1x1");
  expect(talk(s, [{ kind: "none" }, { kind: "yes" }], { seen }).darts).toBe("");
  expect(talk(s, [{ kind: "none" }, { kind: "no" }], { seen }).darts).toBe("20x3 5x1 1x1");
  expect(talk(s, [{ kind: "none" }], { seen: { seen: 0, sure: 0.9 } }).darts).toBe("");
});
test("darts the camera counts after they were cleared are reported while an undo can bring them back", () => {
  const s = play(game(), T20, [5, 1]), seen = { seen: 2, sure: 0.9 }, cleared = talk(s, [{ kind: "none" }]);
  expect(stillThere(cleared.s, cleared.mem.undo, seen)).toBe(2);
  expect(stillThere(cleared.s, cleared.mem.undo, { seen: 2, sure: 0.3 })).toBe(0);
  expect(stillThere(play(cleared.s, [1, 1]), cleared.mem.undo, seen)).toBe(0);
  expect(stillThere(s, null, seen)).toBe(0);
});
test("next player passes a full turn and asks about a short one", () => {
  expect(currentTurn(talk(play(game(), T20, T20, T20), [{ kind: "turn" }]).s).p).toBe("b");
  const short = play(game(), T20);
  expect(currentTurn(talk(short, [{ kind: "turn" }]).s).p).toBe("a");
  expect(currentTurn(talk(short, [{ kind: "turn" }, { kind: "yes" }]).s).p).toBe("b");
  expect(talk(short, [{ kind: "yes" }]).say).toBe(""); // nobody asked
});
test("next leg only finishes a leg that is won, and a changed dart still needs the other side", () => {
  const s = play(game(101), T20, [1, 1], [20, 2]);
  expect(talk(s, [{ kind: "turn" }]).s.leg).toBe(1);
  expect(talk(s, [{ kind: "leg" }]).s.leg).toBe(2);
  expect(talk(play(game(101), T20), [{ kind: "leg" }]).s.leg).toBe(1);
  const fixed = talk(play(game(101), T20, [1, 1], [20, 1]), [{ kind: "fix", score: score(20, 2) }, { kind: "leg" }]).s;
  expect([fixed.leg, fixed.confirm]).toEqual([1, true]);
});
test("a turn that has passed is corrected through the other side, or at once in practice", () => {
  const s = play(game(), T20, [5, 1], [1, 1], "end");
  expect(talk(s, [{ kind: "fix", dart: 1, score: score(20, 1) }]).s.proposal).toMatchObject({ turn: 0, i: 1, s: 20, m: 1 });
  expect(talk(s, [{ kind: "fix", score: score(20, 1) }, { kind: "fix", dart: 1 }]).s.proposal).toMatchObject({ i: 1, s: 20 });
  const solo = play(game(501, true), T20, [5, 1], [1, 1], "end");
  expect(talk(solo, [{ kind: "prev", dart: 1 }, { kind: "score", score: score(20, 1) }], { solo: true }).s.left[0]).toBe(501 - 81);
});
test("nothing happens on the other side's turn or while a correction is open", () => {
  const s = play(game(), T20, T20, T20, "end", [20, 1]);
  for (const kind of ["turn", "none", "remove", "undo", "add"] as const) expect(talk(s, [{ kind }]).s).toBe(s);
  const open = apply(play(s, [1, 1], [1, 1], "end", T20), "b", { type: "propose", turn: 0, i: 0, s: 1, m: 1 }).state;
  for (const kind of ["turn", "none", "remove", "fix"] as const) expect(talk(open, [{ kind }]).s).toBe(open);
});
test("resampling keeps speech tones and drops those that would fold back", () => {
  const level = (hz: number) => { const r = new Resampler(48000, 16000), x = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 48000)), out: number[] = [];
    for (let i = 0; i < x.length; i += 2048) out.push(...r.push(x.subarray(i, i + 2048)));
    expect(Math.abs(out.length - 16000)).toBeLessThan(40);
    const mid = out.slice(2000, 14000); return Math.sqrt(mid.reduce((a, b) => a + b * b, 0) / mid.length); };
  expect(level(1000)).toBeCloseTo(Math.SQRT1_2, 1); expect(level(12000)).toBeLessThan(0.02);
});

test("the microphone tap takes sound blocks of any size", () => {
  for (const size of [128, 480, 960, 4096]) {
    let Tap: any, got: number[] = [];
    new Function("registerProcessor", "AudioWorkletProcessor", TAP)((_: string, c: unknown) => { Tap = c; }, class { port = { postMessage: (b: Float32Array) => got.push(...b) }; });
    const tap = new Tap(), n = Math.ceil(9000 / size);
    for (let i = 0; i < n; i++) tap.process([[Float32Array.from({ length: size }, (_, k) => i * size + k)]]);
    expect(got).toEqual(Array.from({ length: Math.floor((n * size) / 2048) * 2048 }, (_, k) => k));
  }
});
