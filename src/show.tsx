// The big moments of a game: a short full-screen picture for a start, a high score and a finished leg.
// It never takes a tap away from the game, any tap ends it, and it only moves and fades,
// because camera scoring needs the phone's power at the same time.
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, label, type GameState } from "../supabase/functions/game/engine.ts";
import { nameOf } from "./api";

export interface Moment { kind: "start" | "high" | "max" | "out"; big: string; line?: string; mine: boolean; ms: number }

/** What deserves the whole screen, from the state before and the state now. */
export function moment(a: GameState | null, b: GameState, me: string, skip = ""): Omit<Moment, "mine"> | null {
  const now = currentTurn(b);
  if (b.winner !== null) return null;
  // A new game or a new leg: who throws first, and how it stands.
  if (!a || a.leg !== b.leg) return b.turns.length === 1 && !now.darts.length && b.teams[1].length && (a || b.leg === 1)
    ? { kind: "start", big: "", ms: 2200 } : null;
  // Look at the turn that was open before: online, the end of a turn and the next one can arrive together.
  const k = a.turns.length - 1, t = b.turns[k], was = a.turns[k];
  if (!t || t.p === skip || t.bust || t.darts.length < 3 && !t.out) return null;
  const done = was.darts.length >= 3 && !was.bust || was.out;
  if (t.out && !was.out) return { kind: "out", big: label(t.darts[t.darts.length - 1].s, t.darts[t.darts.length - 1].m), line: `${t.pts} finish`, ms: 2200 };
  if (done && was.pts === t.pts || t.out || t.pts < 100) return null;
  return t.pts === 180 ? { kind: "max", big: "180", ms: 2600 } : { kind: "high", big: String(t.pts), ms: 1300 };
}

export function Show({ s, me, team, skip }: { s: GameState; me: string; team: 0 | 1; skip?: string }) {
  const prev = useRef<GameState | null>(null), [m, set] = useState<(Moment & { id: number }) | null>(null);
  useEffect(() => {
    if (prev.current === s) return;
    const x = moment(prev.current, s, me, skip);
    // Judge the colour by the turn that caused it.
    const t = prev.current ? currentTurn(prev.current).t : currentTurn(s).t;
    prev.current = s;
    if (x) set({ ...x, mine: t === team, id: Date.now() });
  });
  useEffect(() => {
    if (!m) return;
    const end = () => set(null), t = setTimeout(end, m.ms);
    addEventListener("pointerdown", end);
    return () => { clearTimeout(t); removeEventListener("pointerdown", end); };
  }, [m?.id]);
  if (!m) return null;
  const names = (t: 0 | 1) => s.teams[t].map((p) => (p === me ? "You" : nameOf(p))).join(" & ");
  if (m.kind === "start") {
    const first = currentTurn(s).t, played = s.leg > 1, sides = s.teams[0][0] === s.teams[1][0];
    return <div class="show start" key={m.id} aria-hidden="true">{([0, 1] as const).map((t) => <div key={t} class={`half ${t === team ? "mine" : "theirs"}`}>
      {played && <b class="legs-now">{s.legsWon[t]}</b>}
      <b>{sides ? `Side ${t + 1}` : names(t)} <em>{(sides ? 1 : s.teams[t].length) > 1 || !sides && t === team ? "throw" : "throws"} {t === first ? "first" : "second"}</em></b></div>)}</div>;
  }
  return <div class={`show ${m.kind} ${m.mine ? "mine" : "theirs"}`} key={m.id} style={`--ms:${m.ms}ms`} aria-hidden="true">
    {m.kind !== "high" && <><i class="rays" /><i class="rays two" /></>}
    <div class="shout"><b style={fit(m.big)}>{m.big}</b>{m.line && <span>{m.line}</span>}</div></div>;
}
/** Shorter numbers are set wider, so a score always fills its place. */
export const fit = (t: string | number) => `font-stretch:var(--w${Math.min(5, String(t).length)})`;
