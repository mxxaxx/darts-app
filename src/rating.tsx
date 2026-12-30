import { useEffect, useState } from "preact/hooks";
import type { GameState } from "../supabase/functions/game/engine.ts";
import { db, nameOf } from "./api";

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

/** Your own rating, your best, and what your last games did to it. */
export function Rating({ id }: { id: string }) {
  const [p, set] = useState<{ rating: number; best_rating: number; rated_games: number } | null>(null), [last, setLast] = useState<number[]>([]);
  useEffect(() => {
    let live = true;
    db.from("profiles").select("rating,best_rating,rated_games").eq("id", id).maybeSingle().then(({ data }) => { if (live) set(data); });
    db.from("game_results").select("rating_before,rating_after").eq("user_id", id).not("rating_after", "is", null).order("finished_at", { ascending: false }).limit(6)
      .then(({ data }) => { if (live) setLast((data ?? []).map((r) => r.rating_after - r.rating_before)); });
    return () => { live = false; };
  }, [id]);
  if (!p) return null;
  return <div class="card stack rating"><h2>Rating</h2><b class="big">{p.rated_games ? p.rating : "–"}</b>
    {p.rated_games ? <><span class="dim small">Best {p.best_rating}. Latest rated games first:</span><div class="changes">{last.map((d, i) => <Change key={i} by={d} />)}</div></>
      : <span class="dim small">Everyone starts at 1000. Finish a rated game to get yours.</span>}</div>;
}

/** Everyone's new rating after a finished game. */
export function RatingChange({ game, s }: { game: string; s: GameState }) {
  // The server leaves out games that somebody resigned before both sides had thrown.
  const counts = !!s.cfg.rated && (!s.resigned || s.leg > 1 || s.turns.length > 2);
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
  if (!s.cfg.rated) return null;
  if (!counts) return <p class="dim">This game ended too early to change the ratings.</p>;
  if (!rated.length) return null;
  return <div class="stack"><h2>Ratings</h2><div class="list">{s.teams.flat().map((p) => {
    const r = rated.find((x) => x.user_id === p);
    return r && <div class="row" key={p}><span class="grow">{nameOf(p)}</span><b>{r.rating_after}</b><Change by={r.rating_after - r.rating_before} /></div>; })}</div></div>;
}
