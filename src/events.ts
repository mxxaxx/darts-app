// Works out what just happened by comparing two game states, for the voice caller.
import { currentTurn, value, type GameState } from "../supabase/functions/game/engine.ts";
import type { CallerEvent } from "./modules/voice-caller/index.ts";

export function diff(a: GameState | null, b: GameState | null): CallerEvent[] {
  if (!a || !b || a === b) return [];
  if (b.winner !== null || a.leg !== b.leg) {
    const won = (g: GameState) => g.legsWon[0] + g.legsWon[1];
    return won(b) > won(a) ? [{ type: "win" }] : [];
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
  if (earlier) out.push({ type: "correction" });
  else if (changed) out.push({ type: "correction", total: sum });
  else if (now.darts.length > was.darts.length && b.turns.length === a.turns.length) {
    const d = now.darts[now.darts.length - 1];
    out.push({ type: "dart", segment: d.s, multiplier: (d.m || 1) as 1 | 2 | 3 });
  }
  if (now.bust && !was.bust) out.push({ type: "bust" });
  if (b.turns.length > a.turns.length && !now.bust) {
    // "You require" is said to the player who throws next.
    out.push({ type: "turn", total: now.pts, ...(b.cfg.doubleOut ? { remaining: b.left[currentTurn(b).t] } : {}) });
  }
  return out;
}
