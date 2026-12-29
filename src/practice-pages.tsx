import { useEffect, useMemo, useState } from "preact/hooks";
import { setName } from "./api";
import { Board, useCaller } from "./game";
import { unlockVoice } from "./media";
import { bestKey, endCurrent, GHOST, LEVELS, loadBook, LocalGame, ROUNDS, start, summary, type Session, type Setup } from "./practice";
import { Choice, go, toast, Toggle } from "./ui";

setName(GHOST, "Your best leg");
const avg = (points: number, darts: number) => (darts ? ((points / darts) * 3).toFixed(1) : "–");
const against = { none: "", best: " against your best leg", sides: ", both sides" };
const describe = (s: Setup) => (s.kind === "finish" ? `Finishes, ${LEVELS[s.level].toLowerCase()}` : `${s.start}${against[s.against]}`);
const outcome = (s: Session) => (s.setup.kind === "finish" ? `${s.hits} of ${s.tried} hit`
  : `${s.won === undefined ? "Average" : s.won ? "Won, average" : "Lost, average"} ${avg(s.points, s.darts)}${s.bestLeg ? `, best leg ${s.bestLeg} darts` : ""}`);
const box = (v: unknown, t: string) => <div><b>{String(v)}</b><span>{t}</span></div>;

export function PracticeHome({ me }: { me: string }) {
  const [c, set] = useState<Setup>(() => ({ kind: "game", start: 501, doubleOut: true, legs: 1, against: "none", level: 0, ...JSON.parse(localStorage.getItem("practicecfg") ?? "{}") }));
  const book = useMemo(() => loadBook(me), [me]);
  const best = book.bests[bestKey(c)], missing = c.kind === "game" && c.against === "best" && !best;
  const same = book.log.filter((s) => s.setup.kind === c.kind && (c.kind === "finish" ? s.setup.level === c.level : s.setup.start === c.start && s.setup.doubleOut === c.doubleOut));
  const sum = (f: (s: Session) => number) => same.reduce((n, s) => n + f(s), 0);
  const tried = sum((s) => s.tried);
  return <div class="page">
    <div class="row"><h1 class="grow">Practice</h1><button class="btn slim" onClick={() => go("/")}>Back</button></div>
    {book.current && <div class="card row"><div class="grow"><b>{describe(book.current.setup)}</b><div class="dim small">Not finished yet</div></div>
      <button class="btn slim main" onClick={() => { unlockVoice(); go("/practice/play"); }}>Carry on</button></div>}
    <Choice label="Practise" value={c.kind} options={[["game", "Full game"], ["finish", "Finishes"]]} onPick={(kind) => set({ ...c, kind })} />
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
      <div class="statgrid">{c.kind === "finish"
        ? <>{box(`${Math.round((100 * sum((s) => s.hits)) / tried)}%`, "finishes hit")}{box(Math.max(...same.map((s) => s.hits)), `most hit in ${ROUNDS}`)}{box(tried, "tried")}</>
        : <>{box(avg(sum((s) => s.points), sum((s) => s.darts)), "3-dart average")}{box(best?.darts ?? "–", "fewest darts in a leg")}{box(sum((s) => s.t180), "180s")}</>}</div></div>}
    {book.log.length > 0 && <div class="stack"><h2>Latest</h2><div class="list">{book.log.slice(0, 8).map((s) => <div key={s.at} class="row">
      <div class="grow">{describe(s.setup)}<div class="dim small">{outcome(s)}</div></div>
      <span class="dim small">{new Date(s.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span></div>)}</div></div>}
    <p class="dim small">Practice stays on this phone and does not count in the rankings.</p>
  </div>;
}

export function PracticeGame({ me }: { me: string }) {
  const [round, again] = useState(0), [, tick] = useState(0);
  const g = useMemo(() => {
    const saved = loadBook(me).current;
    return saved && new LocalGame(me, saved, () => tick((n) => n + 1), toast);
  }, [me, round]);
  useEffect(() => { if (!g) { location.replace("#/practice"); return; } g.wake(); return () => g.close(); }, [g]);
  useCaller(g?.saved.state ?? null, me);
  if (!g) return null;
  const { saved } = g, s = saved.state, finish = saved.setup.kind === "finish";
  if (s.winner === null) return <Board live={g} s={s} me={me} solo={{
    finish, title: finish ? `Finish ${s.leg} of ${ROUNDS}, ${s.legsWon[0]} hit` : s.teams[1].length ? `Leg ${s.leg}, first to ${s.cfg.legsToWin}` : `Leg ${s.leg} of ${s.cfg.legsToWin}`,
    end: () => { g.close(); endCurrent(me); go("/practice"); },
  }} />;

  const x = summary(saved, me), sides = saved.setup.against === "sides" && !finish;
  return <div class="page"><div class={`verdict ${saved.ghost && !x.won ? "theirs" : "mine"}`}><h1>{finish ? `You hit ${x.hits} of ${ROUNDS}` : sides ? `Side ${s.winner + 1} won` : saved.ghost ? (x.won ? "You beat your best leg" : "Your best leg won") : "Practice done"}</h1>
    <p class="dim">{describe(saved.setup)}{s.teams[1].length > 0 && `, legs ${s.legsWon[0]} to ${s.legsWon[1]}`}</p></div>
    {saved.record && <p class="card"><b>New best leg: {saved.record} darts.</b> Next time you can play against it.</p>}
    {!finish && <div class="statgrid">{box(avg(x.points, x.darts), "3-dart average")}{box(x.bestLeg || "–", "fewest darts in a leg")}{box(x.hiOut || "–", "highest finish")}
      {box(x.t180, "180s")}{box(s.stats[me].t140, "140 or more")}{box(s.stats[me].t100, "100 or more")}</div>}
    <button class="btn main wide" onClick={() => { unlockVoice(); start(saved.setup, me); again(round + 1); }}>Go again</button>
    <button class="btn wide" onClick={() => go("/practice")}>Back to practice</button></div>;
}
