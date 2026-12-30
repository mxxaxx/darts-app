// Pulling the darts out ends the turn. When the score may be incomplete it counts down first, so a mistake can be stopped.
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type GameState } from "../supabase/functions/game/engine.ts";
import type { Play } from "./useGame";

/** Seconds until the turn passes, and how many when the camera saw darts that are not scored. */
export const WAIT_S = 6, WAIT_WRONG_S = 15;
/** Below this the camera is too unsure of its count to say anything: above it, 96 in 100 test counts were right. */
export const SURE = 0.8;
export interface Seen { seen: number; sure: number }

/** Compares the score with the darts the camera sees. A miss may or may not have stuck in the board, so it fits either way. */
export function mismatch(s: GameState, c: Seen | null): string {
  if (!c || c.sure < SURE) return "";
  const darts = currentTurn(s).darts, hits = darts.filter((d) => d.m > 0).length, n = (k: number) => `${k} dart${k === 1 ? "" : "s"}`;
  // After a bust or a finish, further darts do not count.
  if (c.seen > darts.length && !s.turnOver) return `The camera sees ${n(c.seen)}, but ${darts.length} ${darts.length === 1 ? "is" : "are"} scored. ${s.cfg.rated ? "What the camera missed counts as a miss" : "Tap + to add one"}`;
  if (c.seen < hits) return `The camera sees ${n(c.seen)}, but ${hits} ${hits === 1 ? "is" : "are"} scored. Tap a wrong one to ${s.cfg.rated ? "ask to take it out" : "remove it"}`;
  return "";
}

/** What pulling the darts does: pass now, count down first, or wait for a tap. `saw`: the camera saw darts in the board, scored or not. */
export function onPull(s: GameState, me: string, wrong: string, saw = false): "pass" | "count" | "ignore" {
  const cur = currentTurn(s);
  if (cur.p !== me || s.confirm || (!cur.darts.length && !saw)) return "ignore";
  // A finished leg cannot be undone. Against somebody else it takes a tap, alone it counts down.
  if (cur.out) return s.cfg.solo ? "count" : "ignore";
  return s.turnOver && !wrong && !s.proposal ? "pass" : "count";
}

export interface Pull { left: number; held: boolean; now: () => void; cancel: () => void }

export function usePull(s: GameState, me: string, live: Play, held: boolean) {
  const cur = currentTurn(s), key = `${s.leg}.${s.turns.length}`;
  const [at, setAt] = useState(""), [last, setLast] = useState<Seen | null>(null), [left, setLeft] = useState(WAIT_S);
  const ref = useRef(s); ref.current = s;
  const on = at === key && cur.p === me && (!cur.out || !!s.cfg.solo) && !s.confirm;
  // What the camera counted just before the darts came out, against the score as it is now.
  const wrong = on ? mismatch(s, last) : "", wait = wrong && !(s.cfg.rated && last!.seen > cur.darts.length) ? WAIT_WRONG_S : WAIT_S; // nothing to add by hand in a rated game
  const stop = held || !!s.proposal;
  // Any change to the darts starts the countdown again, so there is always time to see the result.
  const sig = cur.darts.map((d) => `${d.s}x${d.m}`).join();
  useEffect(() => {
    if (!on) return;
    setLeft(wait);
    if (stop) return;
    const end = Date.now() + wait * 1000;
    const t = setInterval(() => {
      const rest = Math.ceil((end - Date.now()) / 1000);
      if (rest > 0) { setLeft(rest); return; }
      clearInterval(t);
      setAt("");
      live.send({ type: "endTurn" });
    }, 200);
    return () => clearInterval(t);
  }, [on, stop, sig, key, wait]);
  return {
    pull: on ? { left, held: stop, now: () => { setAt(""); live.send({ type: "endTurn" }); }, cancel: () => setAt("") } as Pull : null,
    /** Why the score may be wrong, while it counts down. */
    pullWrong: wrong,
    pulled: (seen: Seen | null) => {
      const g = ref.current, what = onPull(g, me, mismatch(g, seen), !!seen?.seen);
      setLast(seen);
      if (what === "pass") live.send({ type: "endTurn" });
      else if (what === "count") setAt(`${g.leg}.${g.turns.length}`);
    },
    /** Another dart landed, so the darts were not pulled after all. */
    thrown: () => setAt(""),
  };
}
