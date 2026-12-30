import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { db, gameOp, loadNames, nameOf, setName } from "./api";
import { Dartboard } from "./dartboard";
import { useFriends, usual, type Friend } from "./pages";
import { Act, Avatar, go, toast } from "./ui";

interface Rank { id: string; username: string; games: number; wins: number; avg3: number; t180: number; t140: number; t100: number; hi_out: number; best_leg: number | null; rating: number | null }
const board = async (friends: boolean, start = 0) => {
  const { data, error } = await db.rpc("leaderboard", { p_start: start || null, p_friends: friends });
  if (error) throw error;
  return data as Rank[];
};
const avg = (r: { avg3: number }) => Number(r.avg3).toFixed(1);

/** Your usual game, against one friend. */
const play = async (id: string) => {
  const g = await gameOp({ op: "create", cfg: { ...(usual() ?? { start: 501, doubleOut: true, legsToWin: 1 }), teamSize: 1 }, invite: [id] });
  go(`/game/${g.id}`);
};
const drop = async (f: Friend) => { const { error } = await db.from("friendships").delete().eq("requester", f.requester).eq("addressee", f.addressee); if (error) throw error; };
const accept = async (f: Friend) => { const { error } = await db.from("friendships").update({ accepted: true }).eq("requester", f.requester).eq("addressee", f.addressee); if (error) throw error; };
const ask = async (name: string) => {
  const { data, error } = await db.rpc("add_friend", { p_username: name });
  if (error) throw error;
  toast(data === "accepted" ? `You and ${name} are friends` : `Request sent to ${name}`);
};

export function Friends({ me }: { me: string }) {
  const { all, load, other } = useFriends(me);
  const [n, set] = useState("");
  const asks = all?.filter((f) => !f.accepted && f.addressee === me) ?? [], sent = all?.filter((f) => !f.accepted && f.requester === me) ?? [];
  const ok = (all?.filter((f) => f.accepted) ?? []).map(other).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const share = async () => {
    const url = `${location.origin}${location.pathname}#/player/${me}`;
    if (navigator.share) await navigator.share({ text: `Play darts with me. My player name is ${nameOf(me)}.`, url }).catch(() => {});
    else { await navigator.clipboard.writeText(url); toast("Link copied"); }
  };
  return <div class="page"><h1>Friends</h1>
    {asks.length > 0 && <div class="stack">{asks.map((f) => <div class="call row" key={f.requester}><Avatar id={f.requester} name={nameOf(f.requester)} />
      <div class="grow"><b>{nameOf(f.requester)}</b><div class="small">wants to be friends</div></div>
      <Act class="btn slim" onAct={async () => { await drop(f); await load(); }}>No</Act>
      <Act class="btn slim main" onAct={async () => { await accept(f); await load(); }}>Accept</Act></div>)}</div>}
    {ok.length > 0 && <div class="people">{ok.map((id) => <div class="row" key={id}>
      <a class="row grow" href={`#/player/${id}`}><Avatar id={id} name={nameOf(id)} size={52} /><b class="grow">{nameOf(id)}</b></a>
      <Act class="btn slim" onAct={() => play(id)}>Play</Act></div>)}</div>}
    {sent.length > 0 && <div class="people">{sent.map((f) => <div class="row dim" key={f.addressee}><span class="grow">Waiting for {nameOf(f.addressee)}</span>
      <Act class="link" onAct={async () => { await drop(f); await load(); }}>Cancel</Act></div>)}</div>}
    <form class="stack" onSubmit={(e) => e.preventDefault()}><h2>Ask a friend for their player name</h2><div class="row">
      <input class="field" placeholder="Player name" aria-label="Player name" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck={false} value={n} onInput={(e) => set(e.currentTarget.value)} />
      <Act class="btn" disabled={!n.trim()} onAct={async () => { await ask(n.trim()); set(""); await load(); }}>Add</Act></div></form>
    {all && <div class="stack"><h2>Or send them yours, <b class="cream">{nameOf(me)}</b></h2><Act class={ok.length || asks.length ? "btn wide" : "btn main wide"} onAct={share}>Send my link</Act></div>}
  </div>;
}

const GAMES = [[0, "All games"], [501, "501"], [301, "301"], [101, "101"]] as const;
export function Rankings({ me }: { me: string }) {
  const [start, setStart] = useState(0), [friends, setFriends] = useState(true);
  const [got, set] = useState<{ rows: Rank[]; start: number } | null>(null);
  useEffect(() => {
    let live = true;
    // One rating covers every game, so a single game is ranked by its own average instead.
    board(friends, start).then((rows) => live && set({ start, rows: start ? rows.sort((a, b) => b.avg3 - a.avg3) : rows }), () => live && toast("Could not load the rankings"));
    return () => { live = false; };
  }, [start, friends]);
  const rows = got?.rows ?? [], one = got?.start;
  return <div class="page"><h1>Rankings</h1>
    <div><div class="seg" role="group" aria-label="Who">{([[true, "Friends"], [false, "Everyone"]] as const).map(([v, t]) => <button key={t} aria-pressed={friends === v} onClick={() => setFriends(v)}>{t}</button>)}</div>
      <div class="words" role="group" aria-label="Game">{GAMES.map(([v, t]) => <button key={v} aria-pressed={start === v} onClick={() => setStart(v)}>{t}</button>)}</div></div>
    {got && rows.length > 0 && <div><h2 class="order"><span>Player</span><span>{one ? `Average in ${one}` : "Rating"}</span></h2>
      <ol class="ladder">{rows.map((r, i) => <li key={r.id}><a class={r.id === me ? "me" : ""} href={r.id === me ? "#/me" : `#/player/${r.id}`}>
        <i>{i + 1}</i><Avatar id={r.id} name={r.username} size={i ? 40 : 60} /><span class="grow"><b>{r.username}</b><small>{r.wins} won of {r.games}</small></span>
        <strong>{one ? avg(r) : r.rating ?? "–"}</strong></a></li>)}</ol></div>}
    {got && !rows.some((r) => r.id === me) && <div class="stack"><p>{one ? `Finish a game of ${one} and you are on the board.` : "Finish a game and you are on the board."}</p><button class="btn main wide" onClick={() => go("/new")}>New game</button></div>}
    {rows.length === 1 && rows[0].id === me && friends && <p class="dim"><a class="plain" href="#/friends">Add a friend</a> to see who is ahead.</p>}
    {rows.length > 0 && !one && <p class="dim small">Everyone starts at 1000. Winning a rated game raises your rating, and beating a higher rated player raises it more. Practice and casual games do not count.</p>}
  </div>;
}

interface Played { id: string; at: string; start: number; won: boolean; mates: string[]; foes: string[]; legs: [number, number] | null; avg: number | null; change: number | null }
/** Your last finished games, newest first; with someone's id, only the ones they were in. */
async function played(me: string, them?: string): Promise<Played[]> {
  const { data: games, error } = await db.from("games").select("id,cfg,teams,players,legs:state->legsWon,winner:state->winner,updated_at")
    .eq("status", "finished").contains("players", them ? [me, them] : [me]).order("updated_at", { ascending: false }).limit(them ? 100 : 20);
  if (error) throw error;
  const list = games as unknown as { id: string; cfg: { start: number }; teams: [string[], string[]]; players: string[]; legs: [number, number] | null; winner: 0 | 1; updated_at: string }[];
  if (!list.length) return [];
  const [{ data: mine }] = await Promise.all([
    db.from("game_results").select("game_id,darts,points,finished_at,rating_before,rating_after").eq("user_id", me).in("game_id", list.map((g) => g.id)), loadNames(list.flatMap((g) => g.players))]);
  return list.map((g) => {
    const t = g.teams[0].includes(me) ? 0 : 1, r = mine?.find((x) => x.game_id === g.id);
    return { id: g.id, at: r?.finished_at ?? g.updated_at, start: g.cfg.start, won: g.winner === t, mates: g.teams[t].filter((p) => p !== me), foes: g.teams[1 - t], legs: g.legs && [g.legs[t], g.legs[1 - t]],
      avg: r?.darts ? (3 * r.points) / r.darts : null, change: r?.rating_after != null ? r.rating_after - r.rating_before : null };
  });
}
const both = (ids: string[]) => ids.map(nameOf).join(" and ");
const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);

function Games({ list }: { list: Played[] }) {
  const [more, set] = useState(false);
  return <div><h2>Last games</h2><div class="people">{list.slice(0, more ? 20 : 5).map((g) => <a class="row" key={g.id} href={`#/game/${g.id}`}>
    <span class="grow"><b>{g.won ? `You beat ${both(g.foes)}` : `${both(g.foes)} beat you`}</b><small>{g.start}{g.legs && `, legs ${g.legs[0]} to ${g.legs[1]}`}, {new Date(g.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}</small></span>
    {g.avg !== null && <span class="end"><strong>{g.avg.toFixed(1)}</strong>{g.change !== null && <small>rating {signed(g.change)}</small>}</span>}</a>)}</div>
    {!more && list.length > 5 && <button class="link" onClick={() => set(true)}>Show older games</button>}</div>;
}

/** Your average in each of your last games. Slide a finger along it to read one. */
function Form({ list }: { list: Played[] }) {
  const g = list.filter((x) => x.avg !== null).reverse(), [at, pick] = useState<number | null>(null), svg = useRef<SVGSVGElement>(null);
  if (g.length < 4) return null;
  const W = 344, H = 104, v = g.map((x) => x.avg!), lo = Math.min(...v), span = Math.max(Math.max(...v) - lo, 8);
  const x = (i: number) => 7 + (i * (W - 14)) / (g.length - 1), y = (n: number) => H - 9 - ((n - lo) / span) * (H - 18);
  const i = Math.min(at ?? g.length - 1, g.length - 1), mean = v.reduce((a, b) => a + b, 0) / v.length;
  const slide = (e: PointerEvent) => { const b = svg.current!.getBoundingClientRect(); pick(Math.max(0, Math.min(g.length - 1, Math.round((((e.clientX - b.left) / b.width) * W - 7) / ((W - 14) / (g.length - 1)))))); };
  return <div class="form"><h2>Average in your last {g.length} games</h2>
    <p aria-live="off"><strong>{v[i].toFixed(1)}</strong> <span>{at === null ? "last time, " : ""}against {both(g[i].foes)}</span></p>
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`From ${v[0].toFixed(1)} to ${v.at(-1)!.toFixed(1)}. Lowest ${lo.toFixed(1)}, highest ${Math.max(...v).toFixed(1)}.`} onPointerDown={slide} onPointerMove={slide}>
      <path class="mean" d={`M0 ${y(mean)}H${W}`} />{at !== null && <path class="mean" d={`M${x(i)} 0V${H}`} />}
      <path class="wire" d={v.map((n, k) => `${k ? "L" : "M"}${x(k).toFixed(1)} ${y(n).toFixed(1)}`).join("")} /><circle cx={x(i)} cy={y(v[i])} r="6" /></svg>
    <div class="ends"><span>Oldest</span><span>Latest</span></div></div>;
}

const Line = ({ t, children }: { t: string; children: ComponentChildren }) => <div><dt>{t}</dt><dd>{children}</dd></div>;
/** Scores of 100 and up, the way a scorer calls them. Only the ones that happened. */
const tons = (s: Rank) => ([[s.t180, "180s"], [s.t140, "140s"], [s.t100, "100s"]] as const).filter(([n]) => n > 0);

function Band({ id, name, s, green, children }: { id: string; name: string; s?: Rank; green?: boolean; children?: ComponentChildren }) {
  return <div class={`band ${green ? "green" : ""}`}>{children}<div class="row"><Avatar id={id} name={name} size={56} /><h1 class="grow">{name}</h1></div>
    {s && <p><b>{avg(s)}</b>three-dart average</p>}</div>;
}

interface Profile { username: string | null; rating: number; best_rating: number; rated_games: number }
const profile = async (id: string) => { const { data, error } = await db.from("profiles").select("username,rating,best_rating,rated_games").eq("id", id).maybeSingle(); if (error) throw error; return data as Profile | null; };

export function Me({ me, name }: { me: string; name: string }) {
  const [d, set] = useState<{ s?: Rank; p: Profile | null; list: Played[] } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([board(true), profile(me), played(me)]).then(([rows, p, list]) => live && set({ s: rows.find((r) => r.id === me), p, list }), () => live && toast("Could not load your stats"));
    return () => { live = false; };
  }, [me]);
  const s = d?.s, p = d?.p;
  return <div class="page"><Band id={me} name={name} s={s} />
    {s && <dl class="lines">
      {p && p.rated_games > 0 && <Line t="Rating">{p.best_rating > p.rating && <small class="was">best {p.best_rating}</small>}{p.rating}</Line>}
      {s.hi_out > 0 && <Line t="Best finish">{s.hi_out}</Line>}
      {s.best_leg && <Line t="Best leg">{s.best_leg}<small>darts</small></Line>}
      <Line t="Games won">{s.wins}<small>of {s.games}</small></Line>
      {tons(s).length > 0 && <div class="tons">{tons(s).map(([n, t]) => <span key={t}><dt>{t}</dt><dd>{n}</dd></span>)}</div>}</dl>}
    {d && !s && <div class="stack"><Dartboard class="empty" /><p>Finish a game and your average goes up here, with your best finish and best leg.</p><button class="btn main wide" onClick={() => go("/new")}>New game</button></div>}
    {d && <Form list={d.list} />}{d && d.list.length > 0 && <Games list={d.list} />}
    <div class="feet"><a class="link" href="#/credits">Credits</a><button class="link" onClick={() => db.auth.signOut()}>Sign out</button></div></div>;
}

/** Someone else: how good they are, and how you two compare. */
export function Player({ me, id }: { me: string; id: string }) {
  const { all, load } = useFriends(me), f = all?.find((x) => x.requester === id || x.addressee === id);
  const [d, set] = useState<{ s?: Rank; mine?: Rank; p: Profile | null; list: Played[] } | null>(null), [sure, setSure] = useState(false);
  useEffect(() => {
    let live = true;
    scrollTo(0, 0);
    (async () => {
      const [p, list, near] = await Promise.all([profile(id), played(me, id), board(true)]);
      if (p?.username) setName(id, p.username);
      const s = near.find((r) => r.id === id) ?? (await board(false)).find((r) => r.id === id);
      if (live) set({ p, list, s, mine: near.find((r) => r.id === me) });
    })().catch(() => live && toast("Could not load this player"));
    return () => { live = false; };
  }, [id]);
  const back = <button class="link" onClick={() => (history.length > 1 ? history.back() : go("/friends"))}>Back</button>;
  if (!d) return <div class="page">{back}</div>;
  if (!d.p?.username) return <div class="page">{back}<h1>No player here</h1><p class="dim">The link may be cut off. Ask your friend for their player name instead.</p><button class="btn main wide" onClick={() => go("/friends")}>Friends</button></div>;
  const { s, mine, p } = d, name = p.username!, duels = d.list.filter((g) => g.foes.includes(id)), won = duels.filter((g) => g.won).length;
  const rows: [string, number | null | undefined, number | null | undefined, boolean?][] = s ? [
    ["Rating", mine?.rating, p.rated_games ? p.rating : null], ["Average", mine && Number(mine.avg3), Number(s.avg3)], ["Best finish", mine?.hi_out, s.hi_out], ["Best leg", mine?.best_leg, s.best_leg, true],
    ["180s", mine?.t180, s.t180], ["140s", mine?.t140, s.t140], ["100s", mine?.t100, s.t100], ["Games won", mine?.wins, s.wins]] : [];
  const show = (t: string, n?: number | null) => (n ? (t === "Average" ? n.toFixed(1) : n) : "–");
  return <div class="page"><Band id={id} name={name} s={s} green>{back}</Band>
    {all && (f?.accepted ? <Act class="btn main wide" onAct={() => play(id)}>Play {name}</Act>
      : f?.addressee === me ? <Act class="btn main wide" onAct={async () => { await accept(f); await load(); }}>Accept as a friend</Act>
      : f ? <p class="dim">You asked {name} to be friends. They have not answered yet.</p>
      : <Act class="btn main wide" onAct={async () => { await ask(name); await load(); }}>Add as a friend</Act>)}
    {duels.length > 0 && <p class="duel"><b>{won} to {duels.length - won}</b>{won * 2 === duels.length ? "Level between you two" : won * 2 > duels.length ? `You lead ${name}` : `${name} leads you`}{duels.length > 99 && " in your last 100 games"}</p>}
    {rows.length > 0 && <table class="facing"><thead><tr><th /><th>You</th><th>{name}</th></tr></thead><tbody>{rows.filter(([, a, b]) => a || b).map(([t, a, b, low]) => {
      const up = a && b && a !== b ? (low ? a < b : a > b) ? 1 : 2 : 0;
      return <tr key={t}><th scope="row">{t}</th><td class={up === 1 ? "up" : ""}>{show(t, a)}</td><td class={up === 2 ? "up" : ""}>{show(t, b)}</td></tr>; })}</tbody></table>}
    {!s && <p class="dim">{name} has not finished a game yet.</p>}
    {duels.length > 0 && <Games list={duels} />}
    {f?.accepted && <div class="feet">{sure ? <><span>Remove {name}?</span><Act class="link" onAct={async () => { await drop(f); go("/friends"); }}>Yes, remove</Act><button class="link" onClick={() => setSure(false)}>Keep</button></> : <button class="link" onClick={() => setSure(true)}>Remove friend</button>}</div>}</div>;
}

export function Credits() {
  return <div class="page"><button class="link" onClick={() => go("/me")}>Back</button><h1>Credits</h1>
    <p>Camera scoring was trained on the <a class="plain" href="https://ieee-dataport.org/open-access/deepdarts-dataset">DeepDarts dataset</a> by McNally, Walters, Vats, Wong and McPhee, and on changed photos from <a class="plain" href="https://universe.roboflow.com">Roboflow Universe</a>: dartpg/autodarts_only_tip, darts-yolo/dart_final, darts-yolo/static_tip and jonas-workspace-lm7ia/dart-pose-v6 (all <a class="plain" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).</p>
    <p>The sound of a dart landing was learned from <a class="plain" href="https://freesound.org">Freesound</a> recordings, shortened and changed: “Dartboard 1” to “Dartboard 5” by tonnonic, “Dart-Thud-1”, “Dart Thud 2” and “Dart Thud 3” by CosmicEmbers, and “A Dart Being Thrown” by theguitarmanjp, all under <a class="plain" href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>.</p></div>;
}
