import { useEffect, useMemo, useState } from "preact/hooks";
import type { Config } from "../supabase/functions/game/engine.ts";
import { db, gameOp, liveChannel, loadNames, nameOf, setName, type Game } from "./api";
import { Dartboard, T20 } from "./dartboard";
import { RATED } from "./rating";
import { loadBook } from "./practice";
import { streak, weekday } from "./streak";
import { Act, Avatar, Choice, go, Toggle } from "./ui";

export interface Friend { requester: string; addressee: string; accepted: boolean }
export function useFriends(me: string) {
  const [all, set] = useState<Friend[] | null>(null);
  const load = async () => {
    const { data } = await db.from("friendships").select("requester,addressee,accepted");
    if (!data) return;
    await loadNames(data.flatMap((f) => [f.requester, f.addressee]));
    set(data);
  };
  useEffect(() => { load(); addEventListener("friends", load); return () => removeEventListener("friends", load); }, []);
  const other = (f: Friend) => (f.requester === me ? f.addressee : f.requester);
  return { all, load, other, friends: (all ?? []).filter((f) => f.accepted).map(other) };
}
export function FriendPicker({ ids, picked, set }: { ids: string[]; picked: string[]; set: (v: string[]) => void }) {
  return <div class="list">{ids.map((id) => <Toggle key={id} on={picked.includes(id)} set={(v) => set(v ? [...picked, id] : picked.filter((x) => x !== id))}>{nameOf(id)}</Toggle>)}</div>;
}
const describe = (c: Config) => `${c.start}, ${c.teamSize === 2 ? "2\u00a0v\u00a02" : "1\u00a0v\u00a01"}, first to ${c.legsToWin}${c.rated ? ", rated" : ""}`;

/** The game you usually play, or null before your first one. */
export const usual = (): Config | null => { try { const c = localStorage.getItem("cfg"); return c ? { start: 501, doubleOut: true, legsToWin: 1, teamSize: 1, ...JSON.parse(c) } : null; } catch { return null; } };

interface Last { id: string; won: boolean; foes: string; legs: [number, number] }
/** What the start screen knows about earlier days. It is kept on the phone, so nothing jumps around when the screen opens. */
interface Past { friends: { id: string; name: string }[] | null; last: Last | null; days: number[] }
function usePast(me: string): Past {
  const key = `home.${me}`;
  const [past, set] = useState<Past>(() => {
    try { const p = JSON.parse(localStorage.getItem(key) ?? "") as Past; p.friends?.forEach((f) => setName(f.id, f.name)); return p; } catch { return { friends: null, last: null, days: [] }; }
  });
  useEffect(() => {
    let live = true;
    const load = async () => {
      const [fr, ga, re] = await Promise.all([
        db.from("friendships").select("requester,addressee,accepted").eq("accepted", true),
        db.from("games").select("id,teams,players,legs:state->legsWon,winner:state->winner").eq("status", "finished").contains("players", [me]).order("updated_at", { ascending: false }).limit(20),
        db.from("game_results").select("finished_at").eq("user_id", me).order("finished_at", { ascending: false }).limit(200),
      ]);
      if (!live || fr.error || ga.error || re.error) return;
      const games = ga.data as unknown as { id: string; teams: [string[], string[]]; players: string[]; legs: [number, number]; winner: 0 | 1 }[];
      const ids = fr.data.map((f) => (f.requester === me ? f.addressee : f.requester) as string);
      await loadNames([...ids, ...(games[0]?.players ?? [])]);
      if (!live) return;
      // Whoever you played last comes first.
      const met = games.flatMap((g) => g.players), rank = (id: string) => { const i = met.indexOf(id); return i < 0 ? 1e6 : i; };
      const g = games[0], mine = g?.teams[0].includes(me) ? 0 : 1;
      const p: Past = {
        friends: ids.sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b))).map((id) => ({ id, name: nameOf(id) })),
        last: g && g.legs ? { id: g.id, won: g.winner === mine, foes: g.teams[1 - mine].map(nameOf).join(" and "), legs: [g.legs[mine], g.legs[1 - mine]] } : null,
        days: re.data.map((r) => Date.parse(r.finished_at as string)),
      };
      localStorage.setItem(key, JSON.stringify(p));
      set(p);
    };
    load(); addEventListener("friends", load);
    return () => { live = false; removeEventListener("friends", load); };
  }, [me]);
  return past;
}

export function CodeField() {
  const [code, setCode] = useState("");
  return <form class="row" onSubmit={(e) => { e.preventDefault(); if (code.trim()) go(`/join/${code.trim().toUpperCase()}`); }}>
    <input class="field" placeholder="Got a game code?" aria-label="Game code" maxLength={5} autocapitalize="characters" autocomplete="off" value={code} onInput={(e) => setCode(e.currentTarget.value)} />
    <button class="btn">Join</button></form>;
}

export function Home({ me }: { me: string }) {
  const [games, set] = useState<Game[] | null>(null);
  const past = usePast(me), book = useMemo(() => loadBook(me), [me]), cfg = usual();
  const load = async () => {
    const { data, error } = await db.from("games").select("id,code,host,cfg,status,teams,players,invited,updated_at")
      .in("status", ["lobby", "active"]).gt("updated_at", new Date(Date.now() - 2 * 864e5).toISOString()).order("updated_at", { ascending: false }).limit(20);
    if (error) return;
    await loadNames(data.flatMap((g) => [...g.players, g.host]));
    set(data as unknown as Game[]);
  };
  useEffect(() => {
    load();
    const ch = liveChannel("home").on("postgres_changes", { event: "*", schema: "public", table: "games" }, load).subscribe();
    const wake = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", wake);
    return () => { db.removeChannel(ch); document.removeEventListener("visibilitychange", wake); };
  }, []);
  const mine = games?.filter((g) => g.players.includes(me)) ?? [];
  const asks = games?.filter((g) => !g.players.includes(me) && g.status === "lobby") ?? [];
  const create = async (c: Config, invite: string[]) => {
    const g = await gameOp({ op: "create", cfg: c, invite });
    go(`/game/${g.id}`);
  };
  const run = streak([...past.days, ...book.log.map((x) => x.at)]);
  return <div class="page home">
    <div class="hero"><Dartboard hits={T20} class="spin" /><h1>Play</h1></div>
    {(asks.length > 0 || mine.length > 0) && <div class="stack">
      {asks.map((g) => <div class="call row" key={g.id}><Avatar id={g.host} name={nameOf(g.host)} />
        <div class="grow"><b>{nameOf(g.host)}</b><div class="small">wants to play {describe(g.cfg)}</div></div>
        <Act class="btn slim" onAct={async () => { await gameOp({ op: "decline", id: g.id }); load(); }}>No</Act>
        <button class="btn slim main" onClick={() => go(`/join/${g.code}`)}>Join</button></div>)}
      {mine.map((g) => { const foes = g.players.filter((p) => p !== me); return <a key={g.id} href={`#/game/${g.id}`} class="call row">
        {foes[0] && <Avatar id={foes[0]} name={nameOf(foes[0])} />}
        <div class="grow"><b>{foes.map(nameOf).join(", ") || "Waiting for players"}</b><div class="small">{describe(g.cfg)}</div></div>
        <span class="btn slim main">{g.status === "active" ? "Resume" : "Open"}</span></a>; })}</div>}
    <div class="stack">
      <div class="slab red">
        {cfg ? <><Act class="fill" onAct={() => create(cfg, [])}>New game<small>{describe(cfg)}</small></Act><button class="alter" onClick={() => go("/new")}>Change</button></>
          : <button class="fill" onClick={() => go("/new")}>New game</button>}</div>
      <button class="slab green" aria-label="Practice alone" onClick={() => go("/practice")}>Practice alone{book.current && <small>Carry on where you stopped</small>}</button></div>
    {past.friends && (past.friends.length ? <div class="stack"><h2>Challenge a friend to {(cfg ?? { start: 501 }).start}{cfg?.rated ? ", rated" : ""}</h2><div class="mates">
      {past.friends.slice(0, past.friends.length > 4 ? 3 : 4).map((f) => <Act key={f.id} class="" onAct={() => create({ ...(cfg ?? { start: 501, doubleOut: true, legsToWin: 1 }), teamSize: 1 }, [f.id])}><Avatar id={f.id} name={f.name} size={58} /><span>{f.name}</span></Act>)}
      {past.friends.length > 4 && <button onClick={() => go("/friends")}><i>{past.friends.length - 3}</i><span>more</span></button>}</div></div>
      : <p class="dim">Play somebody once by sending the game code, or <a class="plain" href="#/friends">add a friend</a> to challenge them from here.</p>)}
    {run.count > 0 && <div class="run"><div><b>{run.count}</b><span>{run.count === 1 ? "day in your streak" : "days in your streak"}<small>{run.last ? "Throw today or it ends tonight" : "Two days off are fine"}</small></span></div>
      <ol>{run.week.map((d) => <li key={d.day} class={d.played ? "hit" : ""} aria-label={d.played ? "played" : "not played"}>{weekday(d.day)}</li>)}</ol></div>}
    {past.last && <a class="last" href={`#/game/${past.last.id}`}><span class="grow">{past.last.won ? `You beat ${past.last.foes}` : `${past.last.foes} beat you`}<small>Last game, legs {past.last.legs[0]} to {past.last.legs[1]}</small></span><span class="plain">Look back</span></a>}
    <CodeField />
  </div>;
}

export function NewGame({ me }: { me: string }) {
  const [c, set] = useState<Config>(() => usual() ?? { start: 501, doubleOut: true, legsToWin: 1, teamSize: 1 });
  const [picked, pick] = useState<string[]>([]);
  const { friends } = useFriends(me);
  return <div class="page">
    <div class="row"><h1 class="grow">New game</h1><button class="btn slim" onClick={() => go("/")}>Cancel</button></div>
    <Choice big quiet label="Game" value={c.start} options={[[501, "501"], [301, "301"], [101, "101"]]} onPick={(start) => set({ ...c, start })} />
    <div class="stack"><Choice quiet label="Rating" value={c.rated ? "r" : "c"} options={[["c", "Casual"], ["r", "Rated"]]} onPick={(v) => set({ ...c, rated: v === "r" })} />
      <p class="dim small">{c.rated ? RATED : "Score by hand or with the camera. Ratings stay the same."}</p></div>
    <Choice quiet label="Players" value={c.teamSize} options={[[1, "1 v 1"], [2, "2 v 2"]]} onPick={(teamSize) => set({ ...c, teamSize })} />
    <Choice label="Legs needed to win" value={c.legsToWin} options={[[1, "1"], [2, "2"], [3, "3"], [5, "5"]]} onPick={(legsToWin) => set({ ...c, legsToWin })} />
    <div><Toggle on={c.doubleOut} set={(doubleOut) => set({ ...c, doubleOut })}>Finish on a double</Toggle></div>
    {friends.length > 0 && <div class="stack"><h2>Invite friends</h2><FriendPicker ids={friends} picked={picked} set={pick} /></div>}
    <Act class="btn main wide" onAct={async () => {
      localStorage.setItem("cfg", JSON.stringify(c));
      const g = await gameOp({ op: "create", cfg: c, invite: picked });
      location.replace(`#/game/${g.id}`);
    }}>Create game</Act></div>;
}
