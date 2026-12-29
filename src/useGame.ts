import { useEffect, useMemo, useState } from "preact/hooks";
import { apply, type Action, type GameState } from "../supabase/functions/game/engine.ts";
import { db, gameOp, liveChannel, loadNames, Refused, type Game } from "./api";

/**
 * Keeps one game in step with the server. Your own darts show at once and are sent in order.
 * Each has an id, so sending it again after a dropped connection can never count it twice.
 */
export class LiveGame {
  row: Game | null = null;
  error = "";
  offline = false;
  private queue: { aid: string; action: Action }[] = [];
  private pumping = false;
  private closed = false;
  private hurry = () => {};
  private poll = 0;
  private channel?: ReturnType<typeof db.channel>;
  constructor(readonly id: string, readonly me: string, private changed: () => void, private onError: (m: string) => void) {}

  open() {
    this.channel = liveChannel(`row:${this.id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "games", filter: `id=eq.${this.id}` },
        (p) => {
          const g = p.new as Game;
          // Large values that did not change are left out of live updates, so a long game can arrive without its scores.
          if (g.state === undefined) this.refresh(); else this.take(g);
        })
      .subscribe((s) => s === "SUBSCRIBED" && this.refresh());
    this.refresh();
    // iPhone drops the live connection when the phone sleeps, so also ask now and then.
    this.poll = window.setInterval(() => document.visibilityState === "visible" && this.refresh(), 5000);
    document.addEventListener("visibilitychange", this.wake);
    window.addEventListener("online", this.wake);
  }
  close() {
    this.closed = true;
    clearInterval(this.poll);
    document.removeEventListener("visibilitychange", this.wake);
    window.removeEventListener("online", this.wake);
    if (this.channel) db.removeChannel(this.channel);
  }
  private wake = () => {
    if (document.visibilityState !== "visible") return;
    this.hurry();
    this.refresh();
  };

  async refresh() {
    // A cheap version check first; the full row only when something changed.
    if (this.row) {
      const { data, error } = await db.from("games").select("version").eq("id", this.id).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
      this.setOffline(!!error);
      if (error || !data || data.version <= this.row.version) return;
    }
    const { data, error } = await db.from("games").select("*").eq("id", this.id).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
    this.setOffline(!!error);
    if (data) this.take(data as Game);
    else if (!error && !this.closed) { this.error = "This game is not available"; this.changed(); }
  }
  private setOffline(o: boolean) {
    if (o !== this.offline && !this.closed) { this.offline = o; this.changed(); }
  }
  take(g: Game) {
    if (this.closed || (this.row && g.version <= this.row.version)) return;
    this.row = g;
    this.error = "";
    this.changed();
    loadNames(g.players).then(() => !this.closed && this.changed());
  }

  /** Server state plus your own actions that have not been confirmed yet. */
  view(): GameState | null {
    let s = this.row?.state ?? null;
    if (s) for (const q of this.queue) {
      try { s = apply(s, this.me, q.action, q.aid).state; } catch { break; }
    }
    return s;
  }
  send(action: Action): boolean {
    const s = this.view();
    if (!s) return false;
    try { apply(s, this.me, action); } catch (e) { this.onError((e as Error).message); return false; }
    this.queue.push({ aid: crypto.randomUUID(), action });
    this.changed();
    this.pump();
    return true;
  }
  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    let wait = 500, tries = 0;
    // Darts that were tapped in before leaving this screen are still sent.
    while (this.queue.length && (!this.closed || tries < 5)) {
      const { aid, action } = this.queue[0];
      try {
        const row = await gameOp({ op: "act", id: this.id, action, aid });
        this.queue.shift();
        this.setOffline(false);
        wait = 500; tries = 0;
        if (row.version > (this.row?.version ?? -1)) this.take(row); else this.changed();
      } catch (e) {
        if (e instanceof Refused) {
          this.queue = [];
          this.onError(e.message);
          this.changed();
          this.refresh();
        } else {
          this.setOffline(true);
          tries++;
          // Waits, but goes on at once when the phone wakes up or is back online.
          await new Promise<void>((r) => { this.hurry = r; setTimeout(r, wait); });
          wait = Math.min(wait * 2, 8000);
        }
      }
    }
    this.pumping = false;
  }
}

/** What the game board needs from a game, whether it is online or practice on this phone. */
export type Play = Pick<LiveGame, "row" | "offline" | "send" | "take">;

export function useGame(id: string, me: string, onError: (m: string) => void) {
  const [, tick] = useState(0);
  const g = useMemo(() => new LiveGame(id, me, () => tick((n) => n + 1), onError), [id, me]);
  useEffect(() => { g.open(); return () => g.close(); }, [g]);
  return g;
}
