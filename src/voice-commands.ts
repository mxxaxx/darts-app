// What a spoken command does. It only ever sends what a tap could send, so the same rules and fairness checks apply.
import { apply, currentTurn, label, type Action, type GameState } from "../supabase/functions/game/engine.ts";
import type { Heard } from "./modules/voice-control/grammar.ts";
import { SURE, type Seen } from "./pull";

type Score = { s: number; m: number };
/** A question that waits for an answer. */
export type Ask =
  | { kind: "fix"; i: number }
  | { kind: "add" }
  | { kind: "prev"; turn: number; i?: number; score?: Score }
  | { kind: "sure"; what: "turn" | "none" };
/** `darts` is how the turn has to look for the undo to still make sense. */
export interface Undo { actions: Action[]; what: string; darts: string }
export interface Memory { ask: Ask | null; undo: Undo | null }
export interface Around {
  /** Practice alone. In finish practice there are no legs. */
  solo?: boolean;
  finish?: boolean;
  /** In a practice drill: what to throw at, in words. There the score left means nothing. */
  aim?: string;
  seen: Seen | null;
  /** The darts were pulled and the turn is about to pass. */
  pulling?: boolean;
}
export interface Reply {
  actions: Action[];
  /** What to show. */
  say: string;
  ask?: Ask | null;
  undo?: Undo | null;
  pull?: "now" | "cancel";
  /** Let the caller say what is left. */
  left?: number;
}

const ORDER = ["first", "second", "third"];
const darts = (n: number) => `${n} dart${n === 1 ? "" : "s"}`;
const show = (d: Score) => label(d.s, d.m);
export const dartsOf = (s: GameState) => currentTurn(s).darts.map((d) => `${d.s}x${d.m}`).join(" ");
/** The darts the camera is sure it sees. */
const sees = (c: Seen | null) => (c && c.sure >= SURE ? c.seen : 0);
/** After "no darts": how many darts the camera sees in the board after all, while an undo can still bring the score back. */
export const stillThere = (s: GameState, undo: Undo | null, c: Seen | null) => (undo && undo.darts === "" && dartsOf(s) === "" ? sees(c) : 0);
const run = (s: GameState, me: string, actions: Action[]) => actions.reduce((g, a) => apply(g, me, a).state, s);

/** What brings the turn back to the darts it had, in the same order: a correction can end a turn early and drop darts. */
function restore(from: GameState, to: GameState, me: string): Action[] {
  const now = currentTurn(from).darts, old = currentTurn(to).darts, k = old.findIndex((d, i) => now[i]?.s !== d.s || now[i]?.m !== d.m), at = k < 0 ? old.length : k;
  if (now.length === old.length && old[at]) {
    const edit: Action[] = [{ type: "edit", i: at, s: old[at].s, m: old[at].m }];
    if (dartsOf(run(from, me, edit)) === dartsOf(to)) return edit;
  }
  return [...now.slice(at).map((_, i): Action => ({ type: "remove", i: now.length - 1 - i })), ...old.slice(at).map((d): Action => ({ type: "dart", s: d.s, m: d.m, src: "m" }))];
}

/** Null means that it was nothing for the app: no message, no change. */
export function command(h: Heard, s: GameState, me: string, mem: Memory, a: Around): Reply | null {
  const cur = currentTurn(s), my = cur.p === me, n = cur.darts.length, { ask } = mem;
  const say = (text: string, more: Partial<Reply> = {}): Reply => ({ actions: [], say: text, ask: null, ...more });
  /** All of it or nothing: the actions are tried here first. `back` is what an undo says. */
  const act = (actions: Action[], text: string, back = "", more: Partial<Reply> = {}): Reply => {
    let after: GameState;
    try { after = run(s, me, actions); } catch (e) { return say((e as Error).message); }
    return { actions, say: text, ask: null, undo: back ? { actions: restore(after, s, me), what: back, darts: dartsOf(after) } : null, ...more };
  };
  const wait = s.proposal ? "Answer the correction on the screen first" : s.confirm ? "Waiting for the finish to be agreed" : "";

  // In a rated game the rules turn a change into a question for the other side.
  const rated = !!s.cfg.rated;
  const drop = (i: number): Reply => rated ? act([{ type: "remove", i }], `Asked to take out ${show(cur.darts[i])}`)
    : act([{ type: "remove", i }], `Removed ${show(cur.darts[i])}`, `Brought back ${show(cur.darts[i])}`);
  const put = (d: Score): Reply => s.turnOver ? say(cur.out || cur.bust ? "This turn is over" : "All three darts are in. Say \"correction\" to change one")
    : act([{ type: "dart", ...d, src: "m" }], `Added ${show(d)}`, `Took ${show(d)} back out`);
  const change = (i: number, d: Score): Reply => {
    // The camera missed the dart that was named.
    if (i === n && !s.turnOver) return put(d);
    const old = cur.darts[i];
    if (!old) return say(`There is no ${ORDER[i]} dart yet`);
    if (old.s === d.s && old.m === d.m) return say(`Dart ${i + 1} is already ${show(d)}`);
    if (rated) return act([{ type: "edit", i, ...d }], `Asked to change ${show(old)} to ${show(d)}`);
    return act([{ type: "edit", i, ...d }], `Dart ${i + 1}: ${show(old)} is now ${show(d)}`, `Dart ${i + 1} is ${show(old)} again`);
  };
  /** Correcting a turn that has passed. Online, the other side has to agree. */
  const earlier = (turn: number, i?: number, d?: Score): Reply => {
    const t = s.turns[turn];
    if (!t) return say("You have no earlier turn in this leg");
    const all = t.darts.map(show).join(", ");
    if (i === undefined) return say(`Your last turn was ${all}. Which dart was wrong?`, { ask: { kind: "prev", turn, score: d } });
    const old = t.darts[i];
    if (!old) return say(`That turn had only ${darts(t.darts.length)}`);
    if (!d) return say(`Dart ${i + 1} was ${show(old)}. What should it be?`, { ask: { kind: "prev", turn, i } });
    if (old.s === d.s && old.m === d.m) return say(`That dart is already ${show(d)}`);
    const r = act([{ type: "propose", turn, i, ...d }], a.solo ? `Last turn, dart ${i + 1}: ${show(old)} is now ${show(d)}` : `Asked to change ${show(old)} to ${show(d)}`);
    // Alone the change counts at once, so it can be undone. Online it can be taken back on the screen.
    return a.solo && r.actions.length ? { ...r, undo: { actions: [{ type: "propose", turn, i, s: old.s, m: old.m }], what: `That dart is ${show(old)} again`, darts: dartsOf(s) } } : r;
  };
  const lastMine = () => { for (let k = s.turns.length - 2; k >= 0; k--) if (s.turns[k].p === me) return k; return -1; };
  const clear = (): Reply => rated ? n === 1 ? drop(0) : say("In a rated game, take out one dart at a time") : act(Array.from({ length: n }, (_, k) => ({ type: "remove", i: n - 1 - k }) as Action), `Cleared ${darts(n)}. Say "undo" to bring ${n === 1 ? "it" : "them"} back`, `Brought back ${darts(n)}`, a.pulling ? { pull: "cancel" } : {});
  const pass = (): Reply => act(a.pulling ? [] : [{ type: "endTurn" }], a.finish ? "Next finish" : "Next turn", "", a.pulling ? { pull: "now" } : {});

  switch (h.kind) {
    case "cancel": return a.pulling ? say("Okay, still your turn", { pull: "cancel" }) : ask ? say("Okay") : null;
    case "no": return ask ? say("Okay") : null;
    case "yes": return ask?.kind !== "sure" || !my || wait ? null : ask.what === "turn" ? (cur.out && !a.finish ? say("You finished the leg. Say \"next leg\"") : pass()) : n ? clear() : null;
    case "left": if (a.aim) return say(a.aim, { ask });
      return say(`${s.left[cur.t]} left`, { left: s.left[cur.t], ask });
  }
  // People talk about scores all the time, so a score alone only counts as an answer.
  if (h.kind === "score" && !ask) return null;
  if (wait) return h.kind === "score" ? null : say(wait);

  // "What did it score?" "It was a five."
  if (ask?.kind === "add" && h.kind === "fix" && h.score && h.dart === undefined && my) return put(h.score);
  if (ask?.kind === "prev" && (h.kind === "score" || h.kind === "fix")) {
    const i = h.dart === "last" ? s.turns[ask.turn].darts.length - 1 : h.dart ?? ask.i;
    return earlier(ask.turn, i, h.score ?? ask.score);
  }
  switch (h.kind) {
    case "score":
      if (!my) return null;
      return ask!.kind === "add" ? put(h.score!) : ask!.kind === "fix" ? change(ask!.i, h.score!) : null;
    case "prev": {
      const turn = lastMine();
      return earlier(turn, h.dart === "last" ? (s.turns[turn]?.darts.length ?? 1) - 1 : h.dart, h.score);
    }
    case "fix": {
      // Right after your turn passed, or before your first dart, it can only be about your last turn.
      if (!my || !n) {
        const turn = lastMine();
        if (turn >= 0 && !(my && h.dart === 0 && h.score)) return earlier(turn, h.dart === "last" ? s.turns[turn].darts.length - 1 : h.dart, h.score);
        return my ? h.score ? put(h.score) : say("No dart is scored yet") : say("It is not your turn");
      }
      const i = h.dart === undefined || h.dart === "last" ? (h.dart === undefined && ask?.kind === "fix" ? ask.i : n - 1) : h.dart;
      if (h.score) return change(i, h.score);
      if (i > n || (i === n && s.turnOver)) return say(`There is no ${ORDER[i]} dart yet`);
      return say(cur.darts[i] ? `Dart ${i + 1} is ${show(cur.darts[i])}. What should it be?` : `What was dart ${i + 1}?`, { ask: { kind: "fix", i } });
    }
  }
  if (!my) return say("It is not your turn");
  switch (h.kind) {
    case "add": return h.score ? put(h.score) : s.turnOver || rated ? put({ s: 0, m: 0 }) : say("What did it score?", { ask: { kind: "add" } });
    case "remove": {
      if (!n) return say("No dart is scored yet");
      const i = h.dart === undefined || h.dart === "last" ? n - 1 : h.dart, d = cur.darts[i];
      return d ? drop(i) : say(`There is no ${ORDER[i]} dart yet`);
    }
    case "none":
      if (!n) return say("No darts are scored", a.pulling ? { pull: "cancel" } : {});
      if (sees(a.seen) && !(ask?.kind === "sure" && ask.what === "none"))
        return say(`The camera sees ${darts(sees(a.seen))} in the board. Clear anyway? Say yes or no`, { ask: { kind: "sure", what: "none" } });
      return clear();
    case "undo":
      if (mem.undo) return mem.undo.darts === dartsOf(s) ? act(mem.undo.actions, mem.undo.what) : say("The darts have changed since then", { undo: null });
      if (!n) return say("Nothing to undo");
      return drop(n - 1);
    case "leg":
      if (a.finish && s.turnOver) return pass();
      return cur.out ? act([{ type: "endTurn" }], "Leg finished") : say("This leg is not finished yet");
    case "turn":
      // Finishing a leg cannot be undone, so it needs its own words.
      if (cur.out && !a.finish) return say("You finished the leg. Say \"next leg\"");
      if (s.turnOver || (a.pulling && n > 0)) return pass();
      return say(n ? `Only ${darts(n)} scored. End the turn? Say yes or no` : "No darts scored. End the turn? Say yes or no", { ask: { kind: "sure", what: "turn" } });
  }
  return null;
}
