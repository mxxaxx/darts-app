import { useEffect, useState } from "preact/hooks";
import { checkout, currentTurn, label, value, type Dart, type GameState } from "../supabase/functions/game/engine.ts";
import { gameOp, nameOf, type Game } from "./api";
import { minus, result, type Drill, type View } from "./drills";
import { GHOST } from "./practice";
import { FriendPicker, useFriends } from "./pages";
import { RatingChange, useRatings } from "./rating";
import { Act, go, Sheet, toast } from "./ui";
import { useGame, type Play } from "./useGame";
import { Dartboard } from "./dartboard";
import { fit, Show } from "./show";
import { MediaView, useMedia } from "./media";
import { MicButton, useVoice } from "./voice";

/** What rated means, for the screens where you start or join a game. */
export const RATED = "Rated: the result changes your rating. Only darts the camera sees count, and the other side has to agree to every correction.";

export function GameScreen({ id, me }: { id: string; me: string }) {
  const g = useGame(id, me, toast), s = g.view();
  if (g.error) return <div class="page"><h1>{g.error}</h1><button class="btn" onClick={() => go("/")}>Back to Play</button></div>;
  if (!g.row) return <div class="page"><p class="dim">Loading…</p></div>;
  if (g.row.status === "abandoned") return <div class="page"><h1>This game was ended</h1><p class="dim">It does not count for anyone.</p><button class="btn" onClick={() => go("/")}>Back to Play</button></div>;
  if (g.row.status === "lobby") return <Lobby g={g.row} me={me} take={(r) => g.take(r)} />;
  return s!.winner !== null ? <Result g={g.row} s={s!} me={me} /> : <Board live={g} s={s!} me={me} />;
}

function Lobby({ g, me, take }: { g: Game; me: string; take: (g: Game) => void }) {
  const full = g.teams.every((t) => t.length === g.cfg.teamSize), host = g.host === me;
  const { friends } = useFriends(me);
  const [picked, pick] = useState<string[]>([]), rating = useRatings(g.players);
  const link = `${location.origin}${location.pathname}#/join/${g.code}`;
  const free = friends.filter((f) => !g.players.includes(f) && !g.invited.includes(f));
  if (!g.players.includes(me)) return <div class="page"><h1>{nameOf(g.host)} invited you</h1><button class="btn main" onClick={() => go(`/join/${g.code}`)}>Join game</button></div>;
  return <div class="page">
    <div><h1>{g.cfg.start}, first to {g.cfg.legsToWin}</h1><p class="dim">{g.cfg.doubleOut ? "Finish on a double" : "Finish on anything"}</p>
      <p class="dim">{g.cfg.rated ? RATED : "Casual: ratings stay the same."}</p></div>
    {!full && <div class="stack"><h2>Game code</h2><div class="code">{g.code}</div>
      <Act class="btn wide" onAct={async () => {
        const d = { title: "Darts", text: `Play me at ${g.cfg.start}. Code ${g.code}`, url: link };
        if (navigator.share) await navigator.share(d).catch((e) => { if (e.name !== "AbortError") throw e; });
        else { await navigator.clipboard.writeText(link); toast("Link copied"); }
      }}>Send invite link</Act></div>}
    <div class="sides">{([0, 1] as const).map((t) => <div class={`card stack ${g.teams[t].includes(me) ? "mine" : ""}`} key={t}><h2>{g.cfg.teamSize === 2 ? `Team ${t + 1}` : t ? "Throws second" : "Throws first"}</h2>
      {Array.from({ length: g.cfg.teamSize }, (_, i) => g.teams[t][i] ? <div key={i}><b>{nameOf(g.teams[t][i])}</b> <span class="dim small">{g.cfg.rated && rating[g.teams[t][i]]}</span></div> : <span key={i} class="dim">Open</span>)}
      {!g.teams[t].includes(me) && g.teams[t].length < g.cfg.teamSize && <Act class="btn slim" onAct={async () => take(await gameOp({ op: "join", code: g.code, team: t }))}>Move here</Act>}</div>)}</div>
    {!full && free.length > 0 && <div class="stack"><h2>Invite friends</h2><FriendPicker ids={free} picked={picked} set={pick} />
      <Act class="btn" disabled={!picked.length} onAct={async () => { take(await gameOp({ op: "invite", id: g.id, invite: picked })); pick([]); }}>Invite</Act></div>}
    {host ? <Act class="btn main wide" disabled={!full} onAct={async () => take(await gameOp({ op: "start", id: g.id }))}>{full ? "Start game" : "Waiting for players"}</Act>
      : <p class="dim">{nameOf(g.host)} starts the game.</p>}
    <Act class="link" onAct={async () => { await gameOp({ op: "leave", id: g.id }); go("/"); }}>{host ? "Cancel this game" : "Leave"}</Act>
  </div>;
}

export function Pad({ onDart, mult, setMult, aim }: { onDart: (s: number, m: number) => void; mult: number; setMult: (m: number) => void; aim?: { s?: number; m?: number } }) {
  const hit = (s: number, m: number) => { onDart(s, m); setMult(1); };
  return <div class={`pad d${mult}`}>
    <div class="seg">{[[1, "Single"], [2, "Double"], [3, "Treble"]].map(([m, t]) => <button key={m} aria-pressed={mult === m} onClick={() => setMult(m as number)}>{t}</button>)}</div>
    <div class="nums">{Array.from({ length: 20 }, (_, i) => <button key={i} class={aim?.s === i + 1 ? "aim" : ""} onClick={() => hit(i + 1, mult)}>{i + 1}</button>)}</div>
    <div class="wide"><button onClick={() => hit(0, 0)}>Miss</button><button class={aim?.s === 25 && aim.m !== 2 ? "aim" : ""} onClick={() => hit(25, 1)}>25</button><button class={aim?.s === 25 && aim.m !== 1 ? "aim" : ""} onClick={() => hit(25, 2)}>Bull</button></div></div>;
}
function DartBox({ d, sel, onClick }: { d?: Dart; sel?: boolean; onClick?: () => void }) {
  if (!d) return onClick ? <button class={`dart empty ${sel ? "sel" : ""}`} aria-label="Add a missed dart" onClick={onClick}>+</button> : <div class="dart empty" />;
  const low = d.src === "c" && !d.was && (d.conf ?? 1) < 0.6;
  return <button class={`dart ${sel ? "sel" : ""} ${low ? "low" : ""}`} disabled={!onClick} style="opacity:1" onClick={onClick}>{label(d.s, d.m)}
    {d.was ? <small>was {label(...d.was)}</small> : low && <small>check</small>}</button>;
}

/** Cricket as it is chalked on a scoreboard: one stroke, a cross, and a circle around it when the number is closed. */
function Marks({ of }: { of: [string, number][] }) {
  return <div class="marks">{of.map(([t, n]) => <div key={t} class={n > 2 ? "closed" : ""} aria-label={`${t}: ${n} of 3`}><span>{t}</span>
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">{n > 0 && <path d="M7 17L17 7" />}{n > 1 && <path d="M7 7L17 17" />}{n > 2 && <circle cx="12" cy="12" r="10" />}</svg></div>)}</div>;
}

/** `solo` turns the board into practice on this phone; `finish` is practising one finish after another, `drill` a practice drill. */
export function Board({ live, s, me, solo }: { live: Play; s: GameState; me: string; solo?: { title: string; finish: boolean; end: () => void; drill?: View & { rules: Drill } } }) {
  const row = live.row!, cur = currentTurn(s), my = cur.p === me, team = s.teams[0].includes(me) ? 0 : 1;
  const sides = s.teams[1][0] === s.teams[0][0], finish = !!solo?.finish, drill = solo?.drill;
  const who = (p: string, t: 0 | 1) => (sides ? `Side ${t + 1}` : p === me ? "You" : nameOf(p));
  const [mult, setMult] = useState(1), [sel, setSel] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"" | "history" | "menu">("");
  const [fix, setFix] = useState<{ turn: number; i: number } | null>(null);
  const [quit, setQuit] = useState(false), [byHand, setByHand] = useState(false);
  const [asking, setAsking] = useState(false);
  const media = useMedia(s, me, live, sel !== null || asking);
  const voice = useVoice(live, s, me, media, setAsking, solo);

  useEffect(() => { setSel(null); setMult(1); }, [s.leg, s.turns.length]);
  // A drill that wants a double or a treble has it picked already, before each dart.
  const wants = (sel === null && !drill?.turnOver && drill?.aim.s !== 25 && drill?.aim.m) || 1;
  useEffect(() => { if (drill) setMult(wants); }, [wants, cur.darts.length, s.turns.length]);
  useEffect(() => {
    let lock: { release(): Promise<void> } | undefined;
    const get = () => document.visibilityState === "visible" && navigator.wakeLock?.request("screen").then((l) => (lock = l), () => {});
    get(); document.addEventListener("visibilitychange", get);
    return () => { document.removeEventListener("visibilitychange", get); lock?.release(); };
  }, []);

  const dart = (seg: number, m: number) => {
    if (sel !== null && cur.darts[sel]) { live.send({ type: "edit", i: sel, s: seg, m }); setSel(null); }
    else { live.send({ type: "dart", s: seg, m, src: "m" }); setSel(null); }
  };
  const left = s.left[cur.t], sum = cur.darts.reduce((a, d) => a + value(d), 0);
  const hint = !drill && !s.turnOver && checkout(left, 3 - cur.darts.length, s.cfg.doubleOut);
  const p = s.proposal, was = p && s.turns[p.turn].darts[p.i];
  const canFix = !p && !s.confirm;
  const quiet = Date.now() - Date.parse(row.updated_at) > 10 * 60e3;

  const rated = !!s.cfg.rated;
  // The camera takes the place of the keypad until you tap a dart or ask for the keypad.
  const camera = media.scoring && !byHand && sel === null && !s.confirm;
  // The whole screen takes the colour of the side that throws: red for yours, green for theirs.
  const side = cur.t === team ? "mine" : "theirs";
  useEffect(() => { document.documentElement.dataset.turn = side; return () => { delete document.documentElement.dataset.turn; }; }, [side]);
  return <div class={`game ${side} ${cur.bust || drill?.event === "bust" ? "lights-out" : ""} ${camera || !my ? "far" : ""}`}>
    <Show s={s} me={me} team={team} skip={GHOST} />
    <div class="bar">{finish ? <span /> : <button onClick={() => setSheet("history")}>Throws</button>}<span>{live.offline ? "Reconnecting…" : solo ? solo.title : `${rated ? "Rated, leg" : "Leg"} ${s.leg}, first to ${s.cfg.legsToWin}`}</span><span class="ends"><MicButton v={voice} /><button onClick={() => setSheet("menu")}>Menu</button></span></div>
    <div class={`scores ${s.teams[1].length ? `s${cur.t}` : "one"}`}>{([0, 1] as const).filter((t) => s.teams[t].length).map((t) => <div key={t} class={`score ${cur.t === t ? "on" : ""} ${drill && drill.aim.text.length > 3 ? "long" : ""}`}>
      <div class="who">{drill ? drill.aim.task : s.teams[t].map((q) => <span key={q} class={cur.p === q && s.teams[t].length > 1 ? "now" : ""}>{who(q, t)}</span>)}</div>
      <div class="n" key={drill ? drill.aim.text : s.left[t]} style={fit(drill ? drill.aim.text : s.left[t])}>{drill ? drill.aim.text : s.left[t]}</div>
      <div class="legs">{drill && <><span>{drill.rules.id === "121" ? drill.score ? result(drill.rules, drill.score) : "Nothing finished yet" : drill.rules.id === "ladder" ? `Reached ${drill.score}` : drill.rules.unit === "of 10" ? `Hit ${drill.score}` : drill.rules.unit === "darts" ? `Darts ${drill.score}` : drill.rules.id === "countup" ? "" : `Score ${minus(drill.score)}`}</span><span>Turn {drill.turn}{drill.rules.turns ? ` of ${drill.rules.turns}` : ""}</span></>}{!drill && !finish && <span>Legs {s.legsWon[t]}</span>}{solo && !drill && !finish && <span>Darts {s.turns.reduce((n, x) => n + (x.t === t ? x.darts.length : 0), 0)}</span>}</div></div>)}</div>
    <MediaView m={media} my={my} big={camera} wanted />
    {media.wrong && !media.pull && <p class="warn" role="status">{media.wrong}</p>}
    {media.pull && <div class="warn row" role="status"><span class="grow">Darts out. {media.wrong || (cur.out ? finish ? "You got it" : "Leg finished" : cur.darts.length < 3 && !s.turnOver ? `${cur.darts.length ? `Only ${cur.darts.length}` : "None"} scored, so the rest count as missed` : "")}</span>
      <button class="btn slim" onClick={media.pull.cancel}>Not yet</button><button class="btn slim main" disabled={!!p} onClick={media.pull.now}>{media.pull.held ? "Next" : `Next (${media.pull.left})`}</button></div>}
    <div class="darts">{[0, 1, 2].map((i) => <DartBox key={i} d={cur.darts[i]} sel={sel === i} onClick={my && canFix && (cur.darts[i] || (!rated && media.scoring && !byHand && !s.turnOver)) ? () => setSel(sel === i ? null : i) : undefined} />)}
      <div class="dart sum">{drill ? drill.gain : cur.bust ? "Bust" : sum}{!!cur.removed?.length && <small>removed {cur.removed.map((r) => label(...r)).join(", ")}</small>}</div></div>
    <div class={`note ${cur.bust ? "bust" : ""}`} aria-live="polite">{
      voice.line ? <span class={`heard ${voice.asking ? "ask" : ""}`}>{voice.line}</span> : drill ? drill.over ? <b>That was the last one</b> : drill.event === "out" ? <b>You got it!</b> : drill.event === "bust" ? <><b>Bust.</b> Back to {drill.aim.text}.</> : drill.marks ? <Marks of={drill.marks} /> : <b>{drill.note}</b> : cur.bust ? <><b>Bust.</b>{!finish && ` The score goes back to ${left}.`}</> : finish && s.turnOver ? cur.out ? <b>You got it!</b> : `Not this time, ${left} left` : cur.out ? <b>{sides ? `${who(cur.p, cur.t)} finished the leg` : my ? "You finished the leg!" : `${nameOf(cur.p)} finished the leg`}</b>
      : hint ? <>To finish: <b>{hint.join("  ")}</b></> : null}</div>
    {s.confirm ? <div class="wait">{cur.t !== team ? <div class="stack">
        <p>{nameOf(cur.p)} finished with a dart that was changed by hand. Was it right?</p>
        <button class="btn main" onClick={() => live.send({ type: "confirmLeg", accept: true })}>Yes, leg over</button>
        <button class="btn" onClick={() => live.send({ type: "confirmLeg", accept: false })}>No, send it back</button></div>
        : <p>A dart was changed by hand, so {s.teams[1 - cur.t].map(nameOf).join(" or ")} has to agree with the finish.</p>}</div>
    : my ? <>
      {sel !== null && <div class="row"><span class="grow small">{cur.darts[sel] ? `${rated ? "Ask for" : "Pick"} the right score for dart ${sel + 1}` : "Tap in the dart the camera missed"}</span>{cur.darts[sel] && <button class="btn slim warn" onClick={() => { live.send({ type: "remove", i: sel }); setSel(null); }}>No such dart</button>}<button class="btn slim" onClick={() => setSel(null)}>Cancel</button></div>}
      {rated ? null : camera ? <button class="link" onClick={() => setByHand(true)}>Tap in scores by hand</button> : byHand && media.scoring && sel === null && <button class="link" onClick={() => setByHand(false)}>Back to camera scoring</button>}
      {camera ? null : rated && sel === null && !s.turnOver ? <div class="wait"><Dartboard hits={cur.darts} /><p class="small">{media.camOn ? "Camera scoring is not working. Turn the camera off and on again in the menu." : "This game is rated, so only darts the camera sees count. Turn on the camera to throw."}</p></div>
        : !s.turnOver || sel !== null ? <Pad onDart={dart} mult={mult} setMult={setMult} aim={drill?.aim} /> : <div class="wait"><Dartboard hits={cur.darts} /><p class="small">Tap a dart above if it is wrong.</p></div>}
      {sel === null && <button class={`btn wide ${s.turnOver ? "main" : ""}`} disabled={!!p} onClick={() => live.send({ type: "endTurn" })}>{drill?.over ? "See your result" : finish && s.turnOver ? "Darts out, next finish" : cur.out ? "Finish leg" : s.turnOver ? solo && !s.teams[1].length ? "Darts out, next turn" : "Darts out, next player" : cur.darts.length ? "End turn, rest missed" : "All three missed"}</button>}
    </> : <div class="wait"><Dartboard hits={cur.darts} /><p>{nameOf(cur.p)} is throwing</p></div>}

    {p && was && <Sheet label="Score correction"><h1>Score correction</h1>
      <p>{p.by === me ? "You ask" : `${nameOf(p.by)} asks`} {p.drop ? <>to take out <b>{label(was.s, was.m)}</b>, because that dart was never thrown.</> : <>to change a dart by {s.turns[p.turn].p === me ? "you" : nameOf(s.turns[p.turn].p)} from <b>{label(was.s, was.m)}</b> to <b>{label(p.s, p.m)}</b>.</>}</p>
      {p.team !== team ? <div class="stack"><button class="btn main" onClick={() => live.send({ type: "respond", accept: true })}>Agree</button><button class="btn" onClick={() => live.send({ type: "respond", accept: false })}>Keep {label(was.s, was.m)}</button></div>
        : <><p class="dim">Waiting for the other side to agree.</p>{p.by === me && <button class="btn" onClick={() => live.send({ type: "respond", accept: false })}>Take it back</button>}</>}</Sheet>}

    {sheet === "history" && <Sheet label="Throws" onClose={() => { setSheet(""); setFix(null); }}><div class="row"><h1 class="grow">Throws this leg</h1><button class="btn slim" onClick={() => { setSheet(""); setFix(null); }}>Close</button></div>
      {fix ? <><p>Pick the right score for this dart.{!solo && " The other side has to agree."}</p><Pad mult={mult} setMult={setMult} onDart={(a, m) => { if (live.send({ type: "propose", ...fix, s: a, m })) { setSheet(""); setFix(null); } }} /><button class="btn" onClick={() => setFix(null)}>Cancel</button></>
      : s.turns.length < 2 ? <p class="dim">Finished turns show up here.</p> : <><p class="dim small">Tap a dart to {solo ? "correct it" : "ask for a correction"}. Changed darts have a yellow edge.</p>
        <div class="hist">{s.turns.slice(0, -1).map((t, k) => ({ t, k })).reverse().map(({ t, k }) => [<span class="grow" key={`n${k}`}>{who(t.p, t.t)}</span>,
          <div class="ds" key={`d${k}`}>{t.darts.map((d, i) => <button key={i} class={d.was ? "was" : ""} disabled={!canFix || t.p === GHOST} onClick={() => setFix({ turn: k, i })}>{label(d.s, d.m)}</button>)}</div>,
          <b key={`p${k}`}>{t.bust ? "Bust" : t.pts}</b>])}</div></>}</Sheet>}

    {sheet === "menu" && <Sheet label="Menu" onClose={() => { setSheet(""); setQuit(false); }}><h1>Menu</h1>
      {drill && <p class="small"><b>{drill.rules.name}.</b> {drill.rules.how}</p>}
      {media.settings}
      {voice.settings}
      <button class="btn" onClick={() => go(solo ? "/practice" : "/")}>Leave for now</button>
      {solo ? <button class="btn" onClick={solo.end}>{drill ? "End drill, no result" : finish ? "End practice" : "End practice, keep finished legs"}</button> : <>{quiet && <Act class="btn" onAct={async () => live.take(await gameOp({ op: "abandon", id: row.id }))}>End game, no result</Act>}
      {quit ? <button class="btn warn" onClick={() => live.send({ type: "resign" })}>Yes, give the win to the other side</button> : <button class="btn" onClick={() => setQuit(true)}>Resign</button>}</>}
      <button class="btn main" onClick={() => { setSheet(""); setQuit(false); }}>Back to the game</button></Sheet>}
  </div>;
}

function Result({ g, s, me }: { g: Game; s: GameState; me: string }) {
  const won = s.teams[s.winner!].includes(me);
  return <div class="page"><div class={`verdict ${won ? "mine" : "theirs"}`}><h1>{won ? "You won" : `${s.teams[s.winner!].map(nameOf).join(" and ")} won`}</h1>
    <p class="dim">{g.cfg.start}, legs {s.legsWon[0]} to {s.legsWon[1]}{s.resigned ? `. ${s.resigned === me ? "You" : nameOf(s.resigned)} resigned` : ""}</p></div>
    <table><thead><tr><th /><th>Player</th><th>Average</th><th>180s</th><th>Best finish</th></tr></thead><tbody>
      {s.teams.flat().map((p) => { const x = s.stats[p]; return <tr key={p} class={p === me ? "me" : ""}><td /><td>{nameOf(p)}</td><td>{x.darts ? ((x.points / x.darts) * 3).toFixed(1) : "–"}</td><td>{x.t180}</td><td>{x.hiOut || "–"}</td></tr>; })}</tbody></table>
    <RatingChange game={g.id} s={s} />
    <Act class="btn main wide" onAct={async () => {
      const n = await gameOp({ op: "rematch", id: g.id });
      go(`/join/${n.code}`);
    }}>{g.rematch ? "Join the rematch" : "Rematch"}</Act>
    <button class="btn wide" onClick={() => go("/")}>Back to Play</button></div>;
}
