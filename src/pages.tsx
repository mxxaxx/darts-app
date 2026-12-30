import { useEffect, useState } from "preact/hooks";
import type { Config } from "../supabase/functions/game/engine.ts";
import { db, gameOp, liveChannel, loadNames, nameOf, type Game } from "./api";
import { Dartboard, T20 } from "./dartboard";
import { unlockVoice } from "./media";
import { Rating } from "./rating";
import { Act, Choice, go, toast, Toggle } from "./ui";

interface Friend { requester: string; addressee: string; accepted: boolean }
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
const describe = (c: Config) => `${c.start}, ${c.teamSize === 2 ? "2 v 2" : "1 v 1"}, first to ${c.legsToWin}`;

export function Home({ me }: { me: string }) {
  const [games, set] = useState<Game[] | null>(null), [code, setCode] = useState("");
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
  return <div class="page home">
    <div class="hero"><Dartboard hits={T20} class="spin" /><h1>Play</h1></div>
    {asks.length > 0 && <div class="stack"><h2>Invites</h2>{asks.map((g) => <div class="card row" key={g.id}>
      <div class="grow"><b>{nameOf(g.host)}</b><div class="dim small">{describe(g.cfg)}</div></div>
      <Act class="btn slim" onAct={async () => { await gameOp({ op: "decline", id: g.id }); load(); }}>No</Act>
      <button class="btn slim main" onClick={() => { unlockVoice(); go(`/join/${g.code}`); }}>Join</button></div>)}</div>}
    <div class="stack"><button class="slab red" onClick={() => go("/new")}>New game</button>
      <button class="slab green" onClick={() => go("/practice")}>Practice alone</button></div>
    <form class="row" onSubmit={(e) => { e.preventDefault(); if (code.trim()) go(`/join/${code.trim().toUpperCase()}`); }}>
      <input class="field" placeholder="Game code" aria-label="Game code" maxLength={5} autocapitalize="characters" autocomplete="off" value={code} onInput={(e) => setCode(e.currentTarget.value)} />
      <button class="btn">Join</button></form>
    {mine.length > 0 && <div class="stack"><h2>Your games</h2><div class="list">{mine.map((g) => <a key={g.id} href={`#/game/${g.id}`} class="row" style="color:inherit;text-decoration:none">
      <div class="grow">{g.players.filter((p) => p !== me).map(nameOf).join(", ") || "Waiting for players"}<div class="dim small">{describe(g.cfg)}</div></div>
      <b>{g.status === "active" ? "Resume" : "Open"}</b></a>)}</div></div>}
    {games && !mine.length && !asks.length && <p class="dim">Start a game and send the code or link to a friend.</p>}
  </div>;
}

export function NewGame({ me }: { me: string }) {
  const [c, set] = useState<Config>(() => ({ start: 501, doubleOut: true, legsToWin: 1, teamSize: 1, ...JSON.parse(localStorage.getItem("cfg") ?? "{}") }));
  const [video, setVideo] = useState(localStorage.getItem("video") === "1");
  const [picked, pick] = useState<string[]>([]);
  const { friends } = useFriends(me);
  return <div class="page">
    <div class="row"><h1 class="grow">New game</h1><button class="btn slim" onClick={() => go("/")}>Cancel</button></div>
    <Choice big label="Game" value={c.start} options={[[501, "501"], [301, "301"], [101, "101"]]} onPick={(start) => set({ ...c, start })} />
    <Choice label="Players" value={c.teamSize} options={[[1, "1 v 1"], [2, "2 v 2"]]} onPick={(teamSize) => set({ ...c, teamSize })} />
    <Choice label="Legs needed to win" value={c.legsToWin} options={[[1, "1"], [2, "2"], [3, "3"], [5, "5"]]} onPick={(legsToWin) => set({ ...c, legsToWin })} />
    <div><Toggle on={c.doubleOut} set={(doubleOut) => set({ ...c, doubleOut })}>Finish on a double</Toggle>
      <Toggle on={video} set={setVideo}>Live video of the board</Toggle>
      {video && <p class="dim small">Only the person throwing is shown, without sound. Phones connect directly, so players could see each other's IP address.</p>}</div>
    {friends.length > 0 && <div class="stack"><h2>Invite friends</h2><FriendPicker ids={friends} picked={picked} set={pick} /></div>}
    <Act class="btn main wide" onAct={async () => {
      localStorage.setItem("cfg", JSON.stringify(c)); localStorage.setItem("video", video ? "1" : "0");
      const g = await gameOp({ op: "create", cfg: c, video, invite: picked });
      location.replace(`#/game/${g.id}`);
    }}>Create game</Act></div>;
}

export function Friends({ me }: { me: string }) {
  const { all, load, other } = useFriends(me);
  const [n, set] = useState("");
  const drop = async (f: Friend) => { const { error } = await db.from("friendships").delete().eq("requester", f.requester).eq("addressee", f.addressee); if (error) throw error; await load(); };
  const asks = all?.filter((f) => !f.accepted && f.addressee === me) ?? [], sent = all?.filter((f) => !f.accepted && f.requester === me) ?? [], ok = all?.filter((f) => f.accepted) ?? [];
  const [confirm, setConfirm] = useState("");
  return <div class="page"><h1>Friends</h1>
    <div class="row"><input class="field" placeholder="Player name" aria-label="Player name" autocapitalize="off" autocomplete="off" value={n} onInput={(e) => set(e.currentTarget.value)} />
      <Act class="btn main" disabled={!n.trim()} onAct={async () => {
        const { data, error } = await db.rpc("add_friend", { p_username: n }); if (error) throw error;
        toast(data === "accepted" ? `You and ${n.trim()} are friends` : `Request sent to ${n.trim()}`); set(""); await load();
      }}>Add</Act></div>
    {asks.length > 0 && <div class="stack"><h2>Requests</h2>{asks.map((f) => <div class="card row" key={f.requester}><b class="grow">{nameOf(f.requester)}</b>
      <Act class="btn slim" onAct={() => drop(f)}>No</Act>
      <Act class="btn slim main" onAct={async () => { const { error } = await db.from("friendships").update({ accepted: true }).eq("requester", f.requester).eq("addressee", me); if (error) throw error; await load(); }}>Accept</Act></div>)}</div>}
    {ok.length > 0 && <div class="list">{ok.map((f) => { const id = other(f); return <div class="row" key={id}><b class="grow">{nameOf(id)}</b>
      {confirm === id ? <Act class="btn slim warn" onAct={() => drop(f)}>Remove friend</Act> : <button class="btn slim" onClick={() => setConfirm(id)}>Remove</button>}</div>; })}</div>}
    {sent.length > 0 && <div class="stack"><h2>Sent</h2><div class="list">{sent.map((f) => <div class="row" key={f.addressee}><span class="grow">{nameOf(f.addressee)}</span><Act class="btn slim" onAct={() => drop(f)}>Cancel</Act></div>)}</div></div>}
    {all && !all.length && <p class="dim">Add friends by the player name they picked.</p>}
  </div>;
}

interface Rank { id: string; username: string; games: number; wins: number; avg3: number; t180: number; t140: number; t100: number; hi_out: number; best_leg: number | null; rating: number; best_rating: number }
export function Rankings({ me }: { me: string }) {
  const [start, setStart] = useState(0), [who, setWho] = useState<"f" | "a">("f"), [rows, set] = useState<Rank[] | null>(null);
  useEffect(() => {
    let live = true;
    db.rpc("leaderboard", { p_start: start || null, p_friends: who === "f" }).then(({ data, error }) => { if (live) { if (error) toast("Could not load the rankings"); else set(data as Rank[]); } });
    return () => { live = false; };
  }, [start, who]);
  return <div class="page"><h1>Rankings</h1>
    <div class="stack"><div class="seg">{([["f", "Friends"], ["a", "Everyone"]] as const).map(([v, t]) => <button key={v} aria-pressed={who === v} onClick={() => setWho(v)}>{t}</button>)}</div>
      <div class="seg">{[0, 501, 301, 101].map((v) => <button key={v} aria-pressed={start === v} onClick={() => setStart(v)}>{v || "All"}</button>)}</div></div>
    {rows && (rows.length ? <table><thead><tr><th>#</th><th>Player</th><th>Rating</th><th>Won</th><th>Average</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.id} class={r.id === me ? "me" : ""}><td>{i + 1}</td><td>{r.username}</td><td><b>{r.rating}</b></td><td>{r.wins} of {r.games}</td><td>{Number(r.avg3).toFixed(1)}</td></tr>)}</tbody></table>
      : <p class="dim">No finished games here yet.</p>)}
    <p class="dim small">Everyone starts at 1000. Winning an online game raises your rating, and beating a higher rated player raises it more. There is one rating for all game types. Practice does not count.</p>
  </div>;
}

export function Me({ me, name }: { me: string; name: string }) {
  const [s, set] = useState<Rank | null | undefined>();
  useEffect(() => { db.rpc("leaderboard", { p_friends: true }).then(({ data }) => set((data as Rank[] | null)?.find((r) => r.id === me) ?? null)); }, []);
  const box = (v: unknown, t: string) => <div><b>{String(v)}</b><span>{t}</span></div>;
  return <div class="page"><h1>{name}</h1>
    <Rating id={me} />
    {s ? <div class="statgrid">{box(s.wins, "games won")}{box(s.games, "games played")}{box(Number(s.avg3).toFixed(1), "3-dart average")}
      {box(s.t180, "180s")}{box(s.t140, "140 or more")}{box(s.t100, "100 or more")}{box(s.hi_out || "–", "highest finish")}{box(s.best_leg ?? "–", "fewest darts in a leg")}</div>
      : s === null && <p class="dim">Your stats appear after your first finished game.</p>}
    <button class="btn wide" onClick={() => db.auth.signOut()}>Sign out</button>
    <p class="dim small">Camera scoring was trained on the <a style="color:inherit" href="https://ieee-dataport.org/open-access/deepdarts-dataset">DeepDarts dataset</a> by McNally, Walters, Vats, Wong and McPhee, and on changed photos from <a style="color:inherit" href="https://universe.roboflow.com">Roboflow Universe</a>: dartpg/autodarts_only_tip, darts-yolo/dart_final, darts-yolo/static_tip and jonas-workspace-lm7ia/dart-pose-v6 (all <a style="color:inherit" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>). Caller voice made with Kokoro-82M.</p></div>;
}
