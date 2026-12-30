import { useEffect, useMemo, useState } from "preact/hooks";
import { setName } from "./api";
import { better, DRILLS, drillOf, drillState, GROUPS, minus, result, viewOf, type Drill } from "./drills";
import { Board, useCaller } from "./game";
import { unlockVoice } from "./media";
import { bestKey, endCurrent, GHOST, LEVELS, loadBook, LocalGame, ROUNDS, start, summary, type Session, type Setup } from "./practice";
import { FREE_A_DAY, isPremium, left, takeOne } from "./premium";
import { Dartboard, T20 } from "./dartboard";
import { Choice, go, Sheet, toast, Toggle } from "./ui";

setName(GHOST, "Your best leg");
const avg = (points: number, darts: number) => (darts ? ((points / darts) * 3).toFixed(1) : "–");
const against = { none: "", best: " against your best leg", sides: ", both sides" };
const describe = (s: Setup) => (s.kind === "drill" ? drillOf(s.drill)?.name ?? "Drill" : s.kind === "finish" ? `Finishes, ${LEVELS[s.level].toLowerCase()}` : `${s.start}${against[s.against]}`);
const outcome = (s: Session) => (s.setup.kind === "drill" ? (drillOf(s.setup.drill) ? result(drillOf(s.setup.drill)!, s.score ?? 0) : "") : s.setup.kind === "finish" ? `${s.hits} of ${s.tried} hit`
  : `${s.won === undefined ? "Average" : s.won ? "Won, average" : "Lost, average"} ${avg(s.points, s.darts)}${s.bestLeg ? `, best leg ${s.bestLeg} darts` : ""}`);
/** Numbers in lines, what it is on the left. What has no value yet is left out. */
const Lines = ({ of }: { of: [string, string | number | undefined | false][] }) => <dl class="lines">{of.filter(([, v]) => v).map(([t, v]) => <div key={t}><dt>{t}</dt><dd>{v}</dd></div>)}</dl>;
const settings = (): Setup => ({ kind: "game", start: 501, doubleOut: true, legs: 1, against: "none", level: 0, ...JSON.parse(localStorage.getItem("practicecfg") ?? "{}") });
const say = (s: Setup) => (s.kind === "finish" ? `${ROUNDS} scores, three darts at each` : `${s.legs === 1 ? "One leg" : s.against === "none" ? `${s.legs} legs` : `First to ${s.legs} legs`}, finish on ${s.doubleOut ? "a double" : "anything"}`);

export function PracticeHome({ me }: { me: string }) {
  const [open, set] = useState<Drill | null>(null), book = useMemo(() => loadBook(me), [me]), c = settings();
  const best = (d: Drill) => book.drills[d.id];
  // The game from last time starts at once, unless there is no best leg to play against yet.
  const ready = c.kind === "finish" || c.against !== "best" || book.bests[bestKey(c)];
  const board = (d: Drill) => { const a = viewOf(d, drillState(me), d.seq?.(() => 0.5)).aim; return a.s ? [{ s: a.s, m: a.m ?? 1 }] : a.require ? [{ s: 20, m: 3 }] : T20; };
  return <div class="page">
    <div class="row"><h1 class="grow">Practice</h1><button class="btn slim" onClick={() => go("/")}>Back</button></div>
    {book.current && <div class="card row"><div class="grow"><b>{describe(book.current.setup)}</b><div class="dim small">Not finished yet</div></div>
      <button class="btn slim main" onClick={() => { unlockVoice(); go("/practice/play"); }}>Carry on</button></div>}
    <div><button class="slab green" onClick={() => { if (!ready) { go("/practice/game"); return; } unlockVoice(); start(c, me); go("/practice/play"); }}>{describe(c)}<small>{say(c)}</small></button>
      <button class="link" onClick={() => go("/practice/game")}>Change the game</button></div>
    {isPremium() ? null : <Allowance me={me} />}
    {GROUPS.map((g) => <div class="stack" key={g}><h2>{g}</h2><div class="list">{DRILLS.filter((d) => d.group === g).map((d) => <button key={d.id} class="row drill" onClick={() => set(d)}>
      <Dartboard hits={board(d)} /><span class="grow"><b>{d.name}</b><span class="dim small">{d.line}</span></span>{best(d) && <span class="best"><b>{minus(best(d).best)}</b><span class="dim small">best</span></span>}</button>)}</div></div>)}
    <p class="dim small">Practice stays on this phone and does not count in the rankings. {isPremium() && "The drills are part of Premium, which every account has for now."}</p>
    {open && <Sheet label={open.name} onClose={() => set(null)}>
      <div class="row"><h1 class="grow">{open.name}</h1><button class="btn slim" onClick={() => set(null)}>Close</button></div>
      <p>{open.how}</p><p class="dim small">Length: {open.size}.{best(open) && ` Your best: ${result(open, best(open).best)}, finished ${best(open).times === 1 ? "once" : `${best(open).times} times`}.`}</p>
      {book.current && <p class="small">This ends the {describe(book.current.setup)} practice that you have not finished.</p>}
      <Allowance me={me} />
      <button class="btn main wide" disabled={!left(me)} onClick={() => { unlockVoice(); if (startDrill(open.id, me)) go("/practice/play"); }}>Start drill</button></Sheet>}
  </div>;
}

/** Solo games and finishes: what to play, and how it has gone so far. */
export function PracticeSetup({ me }: { me: string }) {
  const [c, set] = useState(settings);
  const book = useMemo(() => loadBook(me), [me]);
  const best = book.bests[bestKey(c)], missing = c.kind === "game" && c.against === "best" && !best;
  const same = book.log.filter((s) => s.setup.kind === c.kind && (c.kind === "finish" ? s.setup.level === c.level : s.setup.start === c.start && s.setup.doubleOut === c.doubleOut));
  const sum = (f: (s: Session) => number) => same.reduce((n, s) => n + f(s), 0);
  const tried = sum((s) => s.tried);
  return <div class="page">
    <div class="row"><h1 class="grow">Play alone</h1><button class="btn slim" onClick={() => go("/practice")}>Back</button></div>
    <Choice label="What to play" value={c.kind} options={[["game", "Full game"], ["finish", "Finishes"]]} onPick={(kind) => set({ ...c, kind })} />
    {c.kind === "game" ? <>
      <Choice big label="Game" value={c.start} options={[[501, "501"], [301, "301"], [101, "101"]]} onPick={(n) => set({ ...c, start: n })} />
      <div class="stack"><Choice label="Against" value={c.against} options={[["none", "Nobody"], ["best", "My best leg"], ["sides", "Both sides"]]} onPick={(a) => set({ ...c, against: a })} />
        <p class="dim small">{c.against === "none" ? "Just you, counting down to zero." : c.against === "sides" ? "You throw for both sides, one turn each."
          : best ? `Your best ${c.start} took ${best.darts} darts. It plays again, dart for dart, and you try to beat it.` : `Finish a ${c.start} ${c.doubleOut ? "on a double" : "on anything"} first. Then you can play against it here.`}</p></div>
      <Choice label={c.against === "none" ? "Legs to play" : "Legs needed to win"} value={c.legs} options={[[1, "1"], [2, "2"], [3, "3"], [5, "5"]]} onPick={(legs) => set({ ...c, legs })} />
      <Toggle on={c.doubleOut} set={(doubleOut) => set({ ...c, doubleOut })}>Finish on a double</Toggle></>
      : <div class="stack"><Choice label="Score to finish" value={c.level} options={LEVELS.map((t, i) => [i, t] as [number, string])} onPick={(level) => set({ ...c, level })} />
        <p class="dim small">{ROUNDS} different scores, three darts at each. The last dart has to be a double or the bull.</p></div>}
    <button class="btn main wide" disabled={missing} onClick={() => {
      unlockVoice();
      localStorage.setItem("practicecfg", JSON.stringify(c));
      start(c, me); go("/practice/play");
    }}>Start practice</button>
    {same.length > 0 && <div class="stack"><h2>Your {c.kind === "finish" ? LEVELS[c.level].toLowerCase() : c.start} practice</h2>
      <Lines of={c.kind === "finish"
        ? [["Finishes hit", `${Math.round((100 * sum((s) => s.hits)) / tried)}%`], [`Most hit in ${ROUNDS}`, Math.max(...same.map((s) => s.hits))], ["Tried", tried]]
        : [["3-dart average", avg(sum((s) => s.points), sum((s) => s.darts))], ["Fewest darts in a leg", best?.darts], ["180s", sum((s) => s.t180)]]} /></div>}
    {book.log.length > 0 && <div class="stack"><h2>Latest</h2><div class="list">{book.log.slice(0, 8).map((s) => <div key={s.at} class="row">
      <div class="grow">{describe(s.setup)}<div class="dim small">{outcome(s)}</div></div>
      <span class="dim small">{new Date(s.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span></div>)}</div></div>}
  </div>;
}

export function PracticeGame({ me }: { me: string }) {
  const [round, again] = useState(0), [, tick] = useState(0);
  const g = useMemo(() => {
    const saved = loadBook(me).current;
    return saved && new LocalGame(me, saved, () => tick((n) => n + 1), toast);
  }, [me, round]);
  useEffect(() => { if (!g) { location.replace("#/practice"); return; } g.wake(); return () => g.close(); }, [g]);
  const rules = drillOf(g?.saved.setup.drill), view = g && rules ? viewOf(rules, g.saved.state, g.saved.seq) : undefined;
  useCaller(g?.saved.state ?? null, me, view);
  if (!g) return null;
  const { saved } = g, s = saved.state, finish = saved.setup.kind === "finish";
  if (s.winner === null) return <Board live={g} s={s} me={me} solo={{
    finish, drill: rules && view && { ...view, rules }, title: rules ? rules.name : finish ? `Finish ${s.leg} of ${ROUNDS}, ${s.legsWon[0]} hit` : s.teams[1].length ? `Leg ${s.leg}, first to ${s.cfg.legsToWin}` : `Leg ${s.leg} of ${s.cfg.legsToWin}`,
    end: () => { g.close(); endCurrent(me); go("/practice"); },
  }} />;
  if (rules && view) return <DrillResult me={me} d={rules} score={view.score} darts={view.darts} record={saved.record !== undefined} again={() => { unlockVoice(); start(saved.setup, me); again(round + 1); }} />;

  const x = summary(saved, me), sides = saved.setup.against === "sides" && !finish, was = loadBook(me).bests[bestKey(saved.setup)];
  return <div class="page"><div class={`verdict ${saved.ghost && !x.won ? "theirs" : "mine"}`}><h1>{finish ? `You hit ${x.hits} of ${ROUNDS}` : sides ? `Side ${s.winner + 1} won` : saved.ghost ? (x.won ? "You beat your best leg" : "Your best leg won") : x.bestLeg ? `${x.bestLeg} darts` : "Practice done"}</h1>
    <p class="dim">{describe(saved.setup)}{s.teams[1].length > 0 && `, legs ${s.legsWon[0]} to ${s.legsWon[1]}`}{!finish && !saved.ghost && !sides && !saved.record && was && was.darts < x.bestLeg && `, your best is ${was.darts}`}</p></div>
    {saved.record && <p class="card"><b>New best leg: {saved.record} darts.</b> Next time you can play against it.</p>}
    {!finish && <Lines of={[["3-dart average", avg(x.points, x.darts)], [s.teams[1].length || s.cfg.legsToWin > 1 ? "Fewest darts in a leg" : "", x.bestLeg], ["Highest finish", x.hiOut], ["180s", x.t180], ["140 or more", s.stats[me].t140], ["100 or more", s.stats[me].t100]].filter(([t]) => t) as [string, number][]} />}
    <button class="btn main wide" onClick={() => { unlockVoice(); start(saved.setup, me); again(round + 1); }}>Go again</button>
    <button class="btn wide" onClick={() => go("/practice")}>Back to practice</button></div>;
}

/** What a free account has left. Premium accounts see nothing about it. */
const Allowance = ({ me }: { me: string }) => (isPremium() ? null : <p class="small">{left(me) ? `${left(me)} of ${FREE_A_DAY} free drills left today.` : "You have used today's free drills. New ones come at midnight."}</p>);

function startDrill(id: string, me: string) {
  if (!takeOne(me)) return false;
  start({ kind: "drill", drill: id, start: 501, doubleOut: false, legs: 1, against: "none", level: 0 }, me);
  return true;
}
function DrillResult({ me, d, score, darts, record, again }: { me: string; d: Drill; score: number; darts: number; record: boolean; again: () => void }) {
  const book = loadBook(me), mine = book.drills[d.id];
  const others = book.log.filter((s) => s.setup.drill === d.id).slice(1).map((s) => s.score ?? 0), old = others.length ? others.reduce((a, b) => (better(d, a, b) ? a : b)) : undefined;
  return <div class="page"><div class={`verdict ${record ? "mine" : ""}`}><h1>{result(d, score)}</h1><p>{d.name}{d.grade && `, ${d.grade(score)}`}. {record ? `Your new best${old !== undefined ? `, it was ${minus(old)}` : ""}` : old === undefined ? `That took ${darts} darts` : score === mine?.best ? "As good as your best" : `Your best is ${minus(mine?.best ?? score)}`}.</p></div>
    {others.length > 0 && <p class="dim">Before this: {others.slice(0, 5).map(minus).join(", ")}</p>}
    <Allowance me={me} />
    <button class="btn main wide" disabled={!left(me)} onClick={() => takeOne(me) && again()}>Go again</button>
    <button class="btn wide" onClick={() => go("/practice")}>Back to practice</button></div>;
}
