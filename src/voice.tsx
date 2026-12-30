// Voice control in a game: turns the microphone on and off, runs what was said, and shows what it understood.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type GameState } from "../supabase/functions/game/engine.ts";
import type { Media } from "./media";
import { startVoiceControl, type Said, type VoiceControl } from "./modules/voice-control/index.ts";
import { command, dartsOf, stillThere, type Memory } from "./voice-commands";
import { Toggle, toast } from "./ui";
import type { Play } from "./useGame";

/** How much worse than free text a phrase may fit. Tuned with computer-made voices in a simulated room. */
const OFF = 6, OFF_SHORT = 4, LEAD = 0.5;
const ASK_MS = 9000, SHOW_MS = 4500, HEARD_MS = 3000, LATE_MS = 12000;

const NO_SOUND = "No sound from the microphone. Is the right one chosen, and not muted?";
const WHY = {
  denied: "Microphone access is off. Allow it for this site in your browser's settings",
  missing: "No microphone found on this device",
  busy: "The microphone is in use by another app. Close it and try again",
  broken: "Voice control could not start",
};

export interface Voice {
  on: boolean;
  state: "off" | "loading" | "ready";
  busy: boolean;
  /** What it understood or asks. It takes the place of the note line for a moment. */
  line: string;
  asking: boolean;
  toggle: () => void;
  /** The button, which grows and shrinks with your voice. */
  meter: RefObject<HTMLButtonElement | null>;
  settings: ComponentChildren;
}

export function useVoice(live: Play, s: GameState, me: string, media: Media, hold: (asking: boolean) => void, solo?: { finish: boolean; drill?: { aim: { task: string } } }): Voice {
  const [on, setOn] = useState(false), [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [line, setLine] = useState("");
  const [asking, setAsking] = useState(false), [help, setHelp] = useState(false);
  const ctl = useRef<VoiceControl | null>(null), mem = useRef<Memory>({ ask: null, undo: null }), timer = useRef(0);
  const meter = useRef<HTMLButtonElement | null>(null), last = useRef(""), missed = useRef(0), [report, setReport] = useState("");
  const unchecked = useRef(0); // darts were cleared before the camera had counted them: check until this time
  const now = useRef({ live, s, media, solo }); now.current = { live, s, media, solo };
  const cur = currentTurn(s), key = `${s.leg}.${s.turns.length}`;

  const remember = (m: Partial<Memory>) => {
    mem.current = { ...mem.current, ...m };
    setAsking(!!mem.current.ask);
    hold(!!mem.current.ask); // the darts-out countdown waits for the answer
    ctl.current?.expectAnswer(mem.current.ask?.kind === "sure");
  };
  const tell = (text: string, ms: number) => {
    clearTimeout(timer.current);
    setLine(text);
    timer.current = window.setTimeout(() => { setLine(""); remember({ ask: null }); }, ms);
  };
  /** Not a command. Showing the words tells the player that it hears them, and what went wrong. */
  const other = (text: string) => {
    last.current = text;
    const { ask } = mem.current, short = text.length > 40 ? `${text.slice(0, 38).trimEnd()}…` : text;
    // Other people's talk must not keep a question open for ever.
    if (ask && ++missed.current > 2) return;
    if (ask) tell(short ? `I heard “${short}”. Say it again` : "I didn't catch that. Say it again", ASK_MS);
    else if (short) tell(`Heard “${short}”`, HEARD_MS);
  };
  const said = (x: Said) => {
    const { live, s, media, solo } = now.current, { ask } = mem.current;
    // One or two everyday words are easily heard in something else.
    const short = x.heard.kind === "turn" || (x.heard.kind === "fix" && !x.heard.score && x.heard.dart === undefined);
    if (x.off > (short ? OFF_SHORT : OFF) || x.lead < LEAD) { other(x.text); return; }
    const r = command(x.heard, s, me, mem.current, { solo: !!solo, finish: solo?.finish, aim: solo?.drill?.aim.task, seen: media.scoring ? media.seen : null, pulling: !!media.pull });
    if (!r) { other(x.text); return; }
    last.current = x.text; missed.current = 0;
    let ok = true;
    for (const a of r.actions) if (!(ok = live.send(a))) break;
    if (r.pull === "now") media.pull?.now(); else if (r.pull === "cancel") media.pull?.cancel();
    // A refused action already shows why.
    remember({ ask: ok ? r.ask ?? null : null, ...(r.undo !== undefined || r.actions.length ? { undo: ok ? r.undo ?? null : null } : {}) });
    if (ok && r.actions.length) unchecked.current = x.heard.kind === "none" && media.scoring && !media.seen ? Date.now() + LATE_MS : 0;
    if (ok) tell(r.say, r.ask ? ASK_MS : SHOW_MS);
  };
  const latest = useRef({ said, other, tell }); latest.current = { said, other, tell };

  // An undo or a question belongs to one turn. A question about an earlier turn stays.
  useEffect(() => { remember({ undo: null, ...(mem.current.ask?.kind === "prev" ? {} : { ask: null }) }); }, [key, cur.p]);
  useEffect(() => { if (mem.current.ask?.kind === "prev") remember({ ask: null }); }, [s.leg]);
  // A yes was meant for the darts that were there when it asked.
  useEffect(() => { if (mem.current.ask?.kind === "sure") { remember({ ask: null }); setLine(""); } }, [dartsOf(s)]);

  // "No darts" acts at once, even while the camera is still counting. If the count then finds darts, it says so.
  useEffect(() => {
    const n = stillThere(s, mem.current.undo, media.seen);
    if (!on || !n || Date.now() > unchecked.current) return;
    unchecked.current = 0;
    if (!mem.current.ask) tell(`The camera still sees ${n} dart${n === 1 ? "" : "s"}. Say "undo" to bring the score back`, ASK_MS);
  }, [media.seen]);

  useEffect(() => {
    if (!on) return;
    let off = false, watch = 0;
    const end = () => { off = true; clearInterval(watch); clearTimeout(timer.current); ctl.current?.stop(); ctl.current = null; setReady(false); setBusy(false); setLine(""); remember({ ask: null, undo: null }); };
    const quit = (why: string) => { if (!off) { toast(why); setOn(false); } };
    starting.current?.then((c) => {
      if (off) { c.stop(); return; }
      ctl.current = c;
      // Scoring matters more than listening: if the microphone ever silences the camera, it goes.
      let dark = 0;
      watch = window.setInterval(() => {
        const t = (now.current.media.mine.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
        dark = t?.muted && document.visibilityState === "visible" ? dark + 1 : 0;
        if (dark >= 8) { localStorage.setItem("voicecontrol", "0"); quit("Voice control stopped the camera, so it is off now"); }
      }, 1000);
    });
    return end;
  }, [on]);

  useEffect(() => {
    if (!on) { setReport(""); return; }
    const t = setInterval(() => setReport(`${ctl.current?.report() ?? "starting"}${last.current ? `. Last heard “${last.current.slice(0, 60)}”` : ""}`), 1000);
    return () => clearInterval(t);
  }, [on]);

  const starting = useRef<Promise<VoiceControl> | null>(null), latestStart = useRef(0);
  // The first tap can also be the one that ends the game, before the effect above has run.
  useEffect(() => () => { latestStart.current++; void starting.current?.then((c) => c.stop()); }, []);
  const toggle = () => {
    localStorage.setItem("voicecontrol", on ? "0" : "1");
    if (on) { latestStart.current++; setOn(false); return; }
    begin();
  };
  // iPhone wants the microphone opened by a tap, so this runs inside one.
  const DEAF = useRef(false);
  const begin = () => {
    const mine = ++latestStart.current, still = () => mine === latestStart.current;
    const events = {
      ready: () => { if (still()) { setReady(true); latest.current.tell(DEAF.current ? NO_SOUND : "Listening. Try “what's left”", SHOW_MS); } },
      deaf: (on: boolean) => { if (still()) { DEAF.current = on; latest.current.tell(on ? NO_SOUND : "Now I hear you", on ? 60_000 : HEARD_MS); } },
      level: (v: number) => { meter.current?.style.setProperty("--loud", String(Math.min(1, Math.sqrt(v) * 1.4).toFixed(2))); },
      other: (t: string) => { if (still()) latest.current.other(t); },
      hit: (h: { sure: number }) => { if (still()) now.current.media.heard(h.sure); },
      busy: (b: boolean) => { if (still()) setBusy(b); }, said: (x: Said) => { if (still()) latest.current.said(x); },
      failed: (why: keyof typeof WHY) => { if (!still()) return; toast(WHY[why]); setOn(false); },
    };
    DEAF.current = false; last.current = "";
    setOn(true);
    starting.current = startVoiceControl(events);
  };
  // If it was on last time, the first tap in the game turns it on again.
  useEffect(() => {
    if (localStorage.getItem("voicecontrol") !== "1") return;
    const first = (e: Event) => { if (!(e.target as Element).closest?.(".mic")) begin(); };
    document.addEventListener("click", first, { once: true, capture: true });
    return () => document.removeEventListener("click", first, { capture: true });
  }, []);

  return {
    on, state: !on ? "off" : ready ? "ready" : "loading", busy, line: line || (on && !ready ? "Loading voice control. The first time takes a moment" : ""), asking, toggle, meter,
    settings: <div>
      <Toggle on={on} set={toggle}>Voice control</Toggle>
      {on && report && <p class="small dim">Microphone: {report}</p>}
      <button class="link" aria-expanded={help} onClick={() => setHelp(!help)}>What can I say?</button>
      {help && <dl class="says">{SAYS.map(([a, b]) => <><dt>{a}</dt><dd>{b}</dd></>)}</dl>}</div>,
  };
}

const SAYS = [
  ["“Correction, treble twenty”", "changes your last dart"],
  ["“It's a different thing”", "asks what your last dart was"],
  ["“Second dart was a five”", "changes that dart"],
  ["“Last turn, first dart, double ten”", "corrects a turn that has passed"],
  ["“No darts”", "clears this turn's darts"],
  ["“Remove second dart”", "takes one out"],
  ["“Add treble nineteen”", "adds one the camera missed"],
  ["“Undo”", "takes back the last change"],
  ["“Next player”", "ends your turn"],
  ["“Next leg”", "finishes a won leg"],
  ["“What's left”", "shows your score"],
];

export function MicButton({ v }: { v: Voice }) {
  return <button ref={v.meter} class={`mic ${v.state} ${v.busy ? "busy" : ""}`} aria-pressed={v.on} aria-label={v.on ? "Turn voice control off" : "Turn voice control on"} onClick={v.toggle}>
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />{!v.on && <path d="M4 4l16 16" />}</svg></button>;
}
