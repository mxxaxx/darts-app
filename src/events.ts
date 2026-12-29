// Works out what just happened by comparing two game states, for the voice caller.
import { currentTurn, value, type GameState } from "../supabase/functions/game/engine.ts";

export type CallerEvent =
  | { type: "dart"; segment: number; multiplier: 0 | 1 | 2 | 3 }
  | { type: "turn"; total: number; remaining?: number }
  | { type: "bust" }
  | { type: "win" }
  | { type: "correction"; total?: number };

export function diff(a: GameState | null, b: GameState | null): CallerEvent[] {
  if (!a || !b || a === b) return [];
  if (b.winner !== null) return a.winner === null && !b.resigned ? [{ type: "win" }] : [];
  if (a.leg !== b.leg) return [{ type: "win" }];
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
  if (earlier) out.push({ type: "correction" });
  else if (changed) out.push({ type: "correction", total: sum });
  else if (now.darts.length > was.darts.length && b.turns.length === a.turns.length) {
    const d = now.darts[now.darts.length - 1];
    out.push({ type: "dart", segment: d.s, multiplier: d.m as 0 | 1 | 2 | 3 });
  }
  if (now.bust && !was.bust) out.push({ type: "bust" });
  if (b.turns.length > a.turns.length && !now.bust) out.push({ type: "turn", total: now.pts, remaining: b.left[now.t] });
  return out;
}
