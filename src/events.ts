// Works out what just happened by comparing two game states, for the voice caller.
import { checkout, currentTurn, value, type GameState } from "../supabase/functions/game/engine.ts";
import type { View } from "./drills";
import type { CallerEvent } from "./modules/voice-caller/index.ts";

const ready = (s: GameState, me?: string): CallerEvent[] => (currentTurn(s).p === me ? [{ type: s.cfg.solo ? "next" : "yours" }] : []);

/** `me` is who holds this phone: they hear when it is their throw. */
export function diff(a: GameState | null, b: GameState | null, me?: string): CallerEvent[] {
  if (!a || !b || a === b) return [];
  if (b.winner !== null || a.leg !== b.leg) {
    const won = (g: GameState) => g.legsWon[0] + g.legsWon[1];
    return [...(won(b) > won(a) ? [{ type: "win" } as const] : []), ...(b.winner === null ? ready(b, me) : [])];
  }
  const out: CallerEvent[] = [];
  const k = a.turns.length - 1;
  const was = currentTurn(a), now = b.turns[k];
  if (!now) return [{ type: "correction" }];
  const earlier = a.turns.slice(0, k).some((t, i) => t.darts.some((d, j) => {
    const n = b.turns[i]?.darts[j];
    return !n || n.s !== d.s || n.m !== d.m;
  }));
  const sum = now.darts.reduce((x, d) => x + value(d), 0);
  const changed = now.darts.length < was.darts.length
    || was.darts.some((d, i) => now.darts[i].s !== d.s || now.darts[i].m !== d.m);
  // Like a professional caller: the total comes with the last dart, and "you require"
  // when the next player steps up. What the thrower has left is called every turn.
  const left = b.left[was.t], next = currentTurn(b);
  const passed = b.turns.length > a.turns.length;
  const scored = (passed || b.turnOver) && !now.bust && !now.out;
  if (earlier) out.push({ type: "correction" });
  else if (changed) out.push({ type: "correction", total: sum, ...(scored ? { left } : {}) });
  else if (now.darts.length > was.darts.length && !passed) {
    const d = now.darts[now.darts.length - 1];
    out.push({ type: "dart", segment: d.s, multiplier: (d.m || 1) as 1 | 2 | 3 });
  }
  if (now.bust && !was.bust) out.push({ type: "bust", left });
  else if (scored && !a.turnOver && !earlier && !changed) out.push({ type: "turn", total: now.pts, left });
  // Alone, "you require" would only repeat what was just called.
  if (passed && next.t !== was.t && checkout(b.left[next.t], 3, b.cfg.doubleOut)) {
    out.push({ type: "require", left: b.left[next.t] });
  } else if (passed) out.push(...ready(b, me));
  return out;
}

/** The same for a practice drill. `a` is null when it is opened. */
export function diffDrill(a: { s: GameState; v: View } | null, b: { s: GameState; v: View }): CallerEvent[] {
  const { s, v } = b, { segment, multiplier, require } = { segment: v.aim.s, multiplier: v.aim.m, require: v.aim.require };
  const aim = (next: boolean): CallerEvent => ({ type: "aim", segment, multiplier, require, next });
  if (!a) return s.winner === null && !currentTurn(s).darts.length && (segment || require) ? [aim(false)] : [];
  if (a.s === s) return [];
  if (s.winner !== null) return [{ type: "turn", total: v.score }];
  // What is left out: totals that mean nothing here.
  const out = diff(a.s, s).flatMap((e): CallerEvent[] => (e.type === "dart" ? [e] : e.type === "correction" ? [{ type: "correction" }] : []));
  if (v.event && v.event !== a.v.event) out.push(v.event === "out" ? { type: "win" } : { type: "bust", left: v.aim.require });
  if (s.turns.length > a.s.turns.length) out.push(aim(true));
  return out;
}
