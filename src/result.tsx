// The end of a game: who won, both sides next to each other, your best moments, and the scorer's sheet of every leg.
import { useEffect, useMemo, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { GameState, Turn } from "../supabase/functions/game/engine.ts";
import { db, gameOp, nameOf, type Game } from "./api";
import { Dartboard } from "./dartboard";
import { review, type Leg } from "./review";
import { RatingRow, tooEarly } from "./rating";
import { Act, Choice, go } from "./ui";

const avg = (points: number, darts: number) => (darts ? ((points / darts) * 3).toFixed(1) : "");

/** Everything both sides did, yours first. Rows that nobody has are left out. */
export function compare(s: GameState, team: 0 | 1): { what: string; n: [string, string] }[] {
  const of = (t: number) => {
    const all = s.teams[t].map((p) => s.stats[p]), sum = (k: "darts" | "points" | "t100" | "t140" | "t180") => all.reduce((a, x) => a + x[k], 0);
    const legs = all.map((x) => x.bestLeg).filter(Boolean);
    return { avg: avg(sum("points"), sum("darts")), out: Math.max(...all.map((x) => x.hiOut)), leg: legs.length ? Math.min(...legs) : 0, t180: sum("t180"), t140: sum("t140"), t100: sum("t100") };
  };
  const a = of(team), b = of(1 - team);
  const rows: [string, string | number, string | number, boolean][] = [
    ["Average", a.avg, b.avg, false], ["Highest finish", a.out, b.out, false], ["Darts in best leg", a.leg, b.leg, false],
    // A side that has none of these really has 0. A side without a finish has no number to show.
    ["180s", a.t180, b.t180, true], ["140 or more", a.t140, b.t140, true], ["100 or more", a.t100, b.t100, true]];
  return rows.filter(([, x, y]) => x || y).map(([what, x, y, zero]) => ({ what, n: [x, y].map((v) => (v || zero ? String(v) : "")) as [string, string] }));
}

/** One leg the way a scorer chalks it: scored and to go for each side, and the darts thrown down the middle. */
export function LegSheet({ turns, start, team, names }: { turns: Turn[]; start: number; team: 0 | 1; names: [ComponentChildren, ComponentChildren] }) {
  const left = [start, start], cols: { pts: number; bust?: boolean; out?: boolean; left: number; darts: number }[][] = [[], []];
  for (const t of turns) { left[t.t] -= t.pts; cols[t.t].push({ pts: t.pts, bust: t.bust, out: t.out, left: left[t.t], darts: t.darts.length }); }
  const a = cols[team], b = cols[1 - team];
  const side = (x?: (typeof a)[0]) => [<td class={x && x.pts >= 100 ? "ton" : ""}>{x ? (x.bust ? "Bust" : x.pts) : ""}</td>, <td class={x?.out ? "gone" : "togo"}>{x?.left}</td>];
  return <table class="chalk"><thead>
    <tr><th colSpan={2}>{names[0]}</th><th /><th colSpan={2}>{names[1]}</th></tr>
    <tr><th>Scored</th><th>To go</th><th>Darts</th><th>Scored</th><th>To go</th></tr></thead>
    <tbody><tr><td /><td class="togo">{start}</td><td /><td /><td class="togo">{start}</td></tr>
      {Array.from({ length: Math.max(a.length, b.length) }, (_, i) => <tr key={i}>{side(a[i])}<td>{i * 3 + (a[i]?.out ? a[i].darts : b[i]?.out ? b[i].darts : 3)}</td>{side(b[i])}</tr>)}</tbody></table>;
}

export function Result({ g, s, me }: { g: Game; s: GameState; me: string }) {
  const team = s.teams[0].includes(me) ? 0 : 1, won = s.winner === team, size = s.cfg.teamSize;
  const [legs, setLegs] = useState<Leg[]>([]), [no, setNo] = useState(0);
  useEffect(() => {
    let on = true;
    db.from("game_legs").select("no,winner,turns").eq("game_id", g.id).order("no").then(({ data }) => on && data && setLegs(data as Leg[]));
    return () => { on = false; };
  }, [g.id]);
  const r = useMemo(() => {
    const x = review(legs, me, s.cfg);
    // Three darts below 60 are nothing to remember, as in a game that ended after a turn.
    return x.best && x.best.pts < 60 ? { ...x, best: null, moments: x.moments.slice(1) } : x;
  }, [legs, me]);
  const last = s.turns[s.turns.length - 1], double = last.out ? last.darts[last.darts.length - 1] : null;
  const leg = legs.find((l) => l.no === no) ?? legs[legs.length - 1];
  const side = (t: number) => s.teams[t].map((p) => <span key={p}>{p === me ? "You" : nameOf(p)}{size === 2 && s.stats[p].darts > 0 && <small>{avg(s.stats[p].points, s.stats[p].darts)}</small>}</span>);
  const names = s.teams[1 - team].map(nameOf).join(" and ");
  return <div class="page result">
    {/* After a win the board shows the winning dart, after a defeat your own best turn. */}
    <div class={`verdict ${won ? "mine" : "theirs"}`}><Dartboard hits={won ? (double ? [double] : []) : r.best?.darts} />
      <h1><span>{won ? "You" : names}</span> won</h1>
      <p>{s.legsWon[s.winner!]} {s.legsWon[s.winner!] === 1 ? "leg" : "legs"} to {s.legsWon[1 - s.winner!]} at {s.cfg.start}{s.resigned ? `. ${s.resigned === me ? "You" : nameOf(s.resigned)} resigned` : ""}</p></div>
    {tooEarly(s) && <p class="dim">This game ended too early to change the ratings.</p>}
    <table class="versus"><thead><tr><th>{side(team)}</th><th /><th>{side(1 - team)}</th></tr></thead>
      <tbody><RatingRow game={g.id} s={s} team={team} />{compare(s, team).map(({ what, n }) => <tr key={what}><td>{n[0]}</td><th scope="row">{what}</th><td>{n[1]}</td></tr>)}</tbody></table>
    <Act class="btn main wide" onAct={async () => {
      const n = await gameOp({ op: "rematch", id: g.id });
      go(`/join/${n.code}`);
    }}>{g.rematch ? "Join the rematch" : "Rematch"}</Act>
    {r.moments.length > 0 && <div class="stack best"><h2>Your best of the game</h2>{r.moments.map((m) => <p key={m.text}><b>{m.big}</b><span>{m.text}</span></p>)}</div>}
    {r.doubles && <p>You hit {r.doubles.hit} of {r.doubles.tried} darts at a double. <a class="plain" href="#/practice">Practise finishes</a></p>}
    {leg && <div class="stack">{legs.length > 1 ? <Choice label="Leg" value={leg.no} options={legs.map((l) => [l.no, String(l.no)] as [number, string])} onPick={setNo} /> : <h2>The scorer's sheet</h2>}
      <LegSheet turns={leg.turns} start={s.cfg.start} team={team} names={[size === 2 ? "Your side" : "You", size === 2 ? "Their side" : names]} /></div>}
    <button class="link" onClick={() => go("/")}>Back to Play</button></div>;
}
