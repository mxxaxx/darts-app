import { useEffect, useState } from "preact/hooks";
import type { GameState } from "../supabase/functions/game/engine.ts";
import { db } from "./api";

// Elo ratings. The database works them out when a result is saved (supabase/migrations/*_ratings.sql); this only shows them.

/** What rated means, for the screens where you start or join a game. */
export const RATED = "Rated: the result changes your rating. Only darts the camera sees count, and the other side has to agree to every correction.";

/** Current ratings by player id. */
export function useRatings(ids: string[]) {
  const [all, set] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    db.from("profiles").select("id,rating").in("id", ids).then(({ data }) => { if (live && data) set(Object.fromEntries(data.map((p) => [p.id, p.rating]))); });
    return () => { live = false; };
  }, [ids.join()]);
  return all;
}

const Change = ({ by }: { by: number }) => <span class={`change ${by < 0 ? "down" : "up"}`}>{by < 0 ? `−${-by}` : `+${by}`}</span>;

/** The server leaves out games that somebody resigned before both sides had thrown. */
export const tooEarly = (s: GameState) => !!s.cfg.rated && !!s.resigned && s.leg === 1 && s.turns.length <= 2;

/** Everyone's new rating after a finished game, as the first line of the comparison. */
export function RatingRow({ game, s, team }: { game: string; s: GameState; team: 0 | 1 }) {
  const counts = !!s.cfg.rated && !tooEarly(s);
  const [rated, set] = useState<{ user_id: string; rating_before: number; rating_after: number }[]>([]);
  useEffect(() => {
    if (!counts) return;
    let live = true;
    // The result is saved just after the game ends, so ask again for a few seconds.
    (async () => {
      for (let i = 0; i < 8 && live; i++) {
        if (i) await new Promise((r) => setTimeout(r, 400 * i));
        const { data } = await db.rpc("game_ratings", { p_game: game });
        if (data?.length) { if (live) set(data); return; }
      }
    })();
    return () => { live = false; };
  }, [game]);
  if (!rated.length) return null;
  const side = (t: number) => <td>{s.teams[t].map((p) => {
    const r = rated.find((x) => x.user_id === p);
    return r && <div key={p}>{r.rating_after}<Change by={r.rating_after - r.rating_before} /></div>; })}</td>;
  return <tr class="new-rating">{side(team)}<th scope="row">New rating</th>{side(1 - team)}</tr>;
}
