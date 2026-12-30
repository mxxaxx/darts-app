// The room before a game: two sides in their colours, and the game code stands in the empty seat.
import { gameOp, nameOf, type Game } from "./api";
import { useFriends } from "./pages";
import { RATED, useRatings } from "./rating";
import { Act, Avatar, go, toast } from "./ui";

export function Lobby({ g, me, take }: { g: Game; me: string; take: (g: Game) => void }) {
  const size = g.cfg.teamSize, full = g.teams.every((t) => t.length === size), host = g.host === me;
  const { friends } = useFriends(me), rating = useRatings(g.players);
  if (!g.players.includes(me)) return <div class="page"><h1>{nameOf(g.host)} invited you</h1><button class="btn main wide" onClick={() => go(`/join/${g.code}`)}>Join game</button></div>;
  const link = `${location.origin}${location.pathname}#/join/${g.code}`;
  const my = g.teams[0].includes(me) ? 0 : 1, empty = ([1 - my, my] as (0 | 1)[]).find((t) => g.teams[t].length < size);
  const away = friends.filter((f) => !g.players.includes(f));
  const share = async () => {
    const d = { title: "Darts", text: `Play me at ${g.cfg.start}. Code ${g.code}`, url: link };
    if (navigator.share) await navigator.share(d).catch((e) => { if (e.name !== "AbortError") throw e; });
    else { await navigator.clipboard.writeText(link); toast("Link copied"); }
  };
  return <div class="page lobby">
    <div class="oche">{([0, 1] as const).map((t) => <div key={t} class={t === my ? "mine" : "theirs"}>
      <h2>{t ? "Throws second" : "Throws first"}</h2>
      {g.teams[t].map((p) => <div class="row" key={p}><Avatar id={p} name={nameOf(p)} size={size === 2 ? 40 : 56} /><b>{p === me ? "You" : nameOf(p)}</b>{g.cfg.rated && rating[p] && <span class="elo">{rating[p]}</span>}</div>)}
      {t === empty && <><span>{size === 2 ? "Seat free. Game code" : "Game code"}</span><div class="code">{g.code}</div><Act class="btn" onAct={share}>Send invite link</Act></>}
      {t !== my && g.teams[t].length < size && <Act class="link" onAct={async () => take(await gameOp({ op: "join", code: g.code, team: t }))}>{size === 2 ? "Move to this side" : `Throw ${t ? "second" : "first"} instead`}</Act>}
    </div>)}</div>
    <div><h1>{g.cfg.start}, first to {g.cfg.legsToWin}</h1><p class="dim">{g.cfg.doubleOut ? "Finish on a double" : "Finish on anything"}</p>{g.cfg.rated && <p class="dim">{RATED}</p>}</div>
    {!full && away.length > 0 && <div class="stack"><h2>Invite a friend</h2><div class="list">{away.map((f) => <div class="row" key={f}>
      <Avatar id={f} name={nameOf(f)} size={40} /><span class="grow">{nameOf(f)}</span>
      {g.invited.includes(f) ? <span class="dim">Invited</span> : <Act class="btn slim" onAct={async () => take(await gameOp({ op: "invite", id: g.id, invite: [f] }))}>Invite</Act>}</div>)}</div></div>}
    {host && full ? <Act class="btn main wide" onAct={async () => take(await gameOp({ op: "start", id: g.id }))}>Start game</Act>
      : <p class="dim" role="status">{host ? `Waiting for ${size === 2 ? "all four players" : "somebody to join"}.` : full ? `${nameOf(g.host)} starts the game.` : `${nameOf(g.host)} starts the game once everybody is in.`}</p>}
    <Act class="link" onAct={async () => { await gameOp({ op: "leave", id: g.id }); go("/"); }}>{host ? "Cancel this game" : "Leave"}</Act>
  </div>;
}
