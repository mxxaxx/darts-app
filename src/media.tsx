// Joins the camera scorer, live video and voice caller to a game.
// The camera is opened once and the same stream feeds the scorer and the video call.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type GameState } from "../supabase/functions/game/engine.ts";
import { db, type Game } from "./api";
import { attachVideo, createBoardVideo, supabaseSignal, type BoardVideo, type PeerStatus } from "./modules/board-video/index.ts";
import type { DartScorer } from "./modules/dart-scorer/index.ts";
import { createVoiceCaller, type CallerEvent } from "./modules/voice-caller/index.ts";
import { Act, Toggle, toast } from "./ui";
import type { Play } from "./useGame";

// The scorer is the one big part, so it loads only when somebody turns the camera on.
const loadScorer = () => import("./modules/dart-scorer/index.ts");

const pref = (k: string, d = true) => (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1";
const keep = (k: string, v: boolean) => localStorage.setItem(k, v ? "1" : "0");
const caller = createVoiceCaller({
  packUrl: new URL("./voice/", document.baseURI).href,
  enabled: pref("voice"), mode: pref("eachdart") ? "darts-and-turns" : "turns-only",
});
/** iPhone only allows sound after a tap, so this must run first in a tap handler. */
export const unlockVoice = () => { if (pref("voice")) void caller.unlock(); };

// The private video channel has a fixed name, so a new one waits until the old one has closed.
let closing: Promise<unknown> = Promise.resolve();

export const announce = (e: CallerEvent) => caller.announce(e);

export interface Media {
  settings: ComponentChildren;
  camOn: boolean;
  camError: string;
  openCam: () => Promise<void>;
  tip: string;
  tipBad: boolean;
  mine: RefObject<HTMLVideoElement | null>;
  theirs: MediaStream | null;
  /** Whether the thrower's picture is really arriving. */
  watching: boolean;
  scoring: boolean;
  /** Why the thrower's video is not showing, if it is not. */
  videoNote: string;
}

export function useMedia(row: Game, s: GameState, me: string, live: Play): Media {
  const mine = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camError, setErr] = useState("");
  const [score, setScore] = useState(pref("camscore")), [say, setSay] = useState(pref("voice")), [each, setEach] = useState(pref("eachdart"));
  const [board, setBoard] = useState("loading"), [light, setLight] = useState(""), [frame, setFrame] = useState("");
  const [remotes, setRemotes] = useState<Record<string, MediaStream | null>>({}), [peers, setPeers] = useState<Record<string, PeerStatus>>({}), [flows, setFlows] = useState<Record<string, boolean>>({}), [waited, setWaited] = useState(false);
  const scorer = useRef<DartScorer | null>(null), video = useRef<BoardVideo | null>(null);
  const cur = currentTurn(s), turnKey = `${s.leg}.${s.turns.length}`;
  const now = useRef(s); now.current = s;
  const cam = useRef(stream); cam.current = stream;
  const gone = useRef(false), pulled = useRef("");
  useEffect(() => () => { gone.current = true; }, []);

  const openCam = async () => {
    unlockVoice();
    setErr("");
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (gone.current) { st.getTracks().forEach((t) => t.stop()); return; } // left the game while iPhone was asking
      st.getVideoTracks()[0].addEventListener("ended", () => { setStream(null); setErr("The camera stopped. Turn it on again"); });
      setStream(st);
    } catch (e) {
      setErr((e as Error).name === "NotAllowedError" ? "Camera access is off. Allow it for this site in Safari's settings" : "The camera could not start");
    }
  };
  useEffect(() => () => stream?.getTracks().forEach((t) => t.stop()), [stream]);
  useEffect(() => {
    const el = mine.current;
    if (!el) return;
    el.srcObject = stream;
    if (!stream) return;
    const play = () => { if (document.visibilityState === "visible") el.play().catch(() => {}); };
    play();
    // iPhone pauses the picture when you leave the app, and does not always start it again.
    document.addEventListener("visibilitychange", play);
    stream.getVideoTracks()[0].addEventListener("unmute", play);
    return () => { document.removeEventListener("visibilitychange", play); stream.getVideoTracks()[0].removeEventListener("unmute", play); };
  }, [stream]);

  // Camera scoring
  useEffect(() => {
    const el = mine.current;
    if (!stream || !score || !el) return;
    let off = false;
    loadScorer().then((m) => {
      if (off) return;
      const sc = m.createDartScorer(el);
      scorer.current = sc;
      const myTurn = () => { const g = now.current; return currentTurn(g).p === me && !g.confirm; };
      sc.setIdle(currentTurn(now.current).p !== me);
      sc.on("boardStatus", setBoard);
      sc.on("lighting", (v) => setLight(v.ok ? "" : v.reason ?? "The light is too poor to score"));
      sc.on("framing", (v) => setFrame(v.ok ? "" : v.hint ?? "Move the phone to fit the whole board"));
      sc.on("dart", (d) => {
        if (myTurn() && !now.current.turnOver) live.send({ type: "dart", s: d.multiplier ? d.segment : 0, m: d.segment ? d.multiplier : 0, src: "c", conf: d.confidence });
      });
      // Pulling the darts passes the turn. A finished leg waits for a tap, because it cannot be undone.
      sc.on("dartsRemoved", () => {
        const g = now.current;
        if (!myTurn() || !g.turnOver || currentTurn(g).out) return;
        // A correction has to be answered before the turn can pass.
        if (g.proposal) pulled.current = `${g.leg}.${g.turns.length}`; else live.send({ type: "endTurn" });
      });
      sc.start().catch(() => { if (!off) { toast("Camera scoring could not start. Tap the scores in instead"); setBoard("failed"); } });
    }).catch(() => { if (!off) { toast("Camera scoring could not load. Tap the scores in instead"); setBoard("failed"); } });
    return () => { off = true; scorer.current?.stop(); scorer.current = null; setBoard("loading"); setLight(""); setFrame(""); };
  }, [stream, score]);
  useEffect(() => {
    if (cur.p === me) scorer.current?.resetTurn();
    scorer.current?.setIdle(cur.p !== me);
  }, [turnKey]);
  // Something that was not a dart does not use up one of the three.
  useEffect(() => { if (cur.p === me && cur.removed?.length) scorer.current?.expectMore(); }, [turnKey, cur.removed?.length]);
  useEffect(() => {
    if (s.proposal || pulled.current !== turnKey) return;
    pulled.current = "";
    if (cur.p === me && s.turnOver && !cur.out) live.send({ type: "endTurn" });
  }, [s.proposal]);

  // Live video, over a private channel that only this game's players can join
  useEffect(() => {
    if (!row.video) return;
    let off = false, stop = () => {};
    closing.then(() => {
      if (off) return;
      const ch = db.channel(`game:${row.id}`, { config: { private: true, broadcast: { self: false } } });
      const v = createBoardVideo({ stream: cam.current, gameId: row.id, selfId: me, signal: supabaseSignal(ch) });
      v.on("remote", (a) => setRemotes((r) => ({ ...r, [a.playerId]: a.stream })));
      v.on("status", (a) => setPeers((r) => ({ ...r, [a.playerId]: a.status })));
      v.on("flow", (a) => setFlows((r) => ({ ...r, [a.playerId]: a.flowing })));
      v.setThrower(currentTurn(now.current).p);
      let started = false;
      ch.subscribe((st) => {
        if (st !== "SUBSCRIBED" || off || started) return;
        started = true;
        v.start().catch((e) => console.warn("video", e));
      });
      video.current = v;
      stop = () => { v.stop(); video.current = null; closing = db.removeChannel(ch).catch(() => {}); };
    });
    return () => { off = true; stop(); setRemotes({}); setPeers({}); setFlows({}); };
  }, [row.id, row.video]);
  useEffect(() => video.current?.replaceStream(stream), [stream]);
  useEffect(() => {
    video.current?.setThrower(cur.p);
    // A picture takes a moment to start, so do not call the camera off straight away.
    setWaited(false);
    const t = setTimeout(() => setWaited(true), 3000);
    return () => clearTimeout(t);
  }, [cur.p]);

  const scoring = !!stream && score && board !== "failed";
  const tip = !scoring ? "" : board === "loading" ? "Loading camera scoring. The first time takes a moment" : light || frame || (board === "locked" ? "Board found. Throw when ready" : board === "lost" ? "Lost the board. Point the phone back at it" : "Looking for the board");
  return {
    camOn: !!stream, camError, openCam, tip, tipBad: !!(light || frame) || board === "lost", mine,
    theirs: cur.p === me ? null : remotes[cur.p] ?? null, scoring,
    watching: cur.p !== me && !!remotes[cur.p] && !!flows[cur.p],
    videoNote: !row.video || cur.p === me ? "" : peers[cur.p] === "unavailable" ? "Video cannot connect. Scores still update" : peers[cur.p] === "connected" && waited ? "Their camera is off" : "Connecting video…",
    settings: <div>
      <Toggle on={score} set={(v) => { setScore(v); keep("camscore", v); }}>Score with the camera</Toggle>
      <Toggle on={say} set={(v) => { keep("voice", v); setSay(v); if (v) void caller.unlock(); caller.setEnabled(v); }}>Voice caller</Toggle>
      {say && <Toggle on={each} set={(v) => { keep("eachdart", v); setEach(v); caller.setMode(v ? "darts-and-turns" : "turns-only"); }}>Call every dart</Toggle>}
      {stream && <button class="btn slim" onClick={() => setStream(null)}>Turn off the camera</button>}</div>,
  };
}

/** Your own camera on your turn, the thrower's video otherwise. The own video stays mounted because scoring reads it. */
export function MediaView({ m, my, big, wanted }: { m: Media; my: boolean; big: boolean; wanted: boolean }) {
  const far = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (far.current) attachVideo(far.current, m.theirs); }, [m.theirs]);
  const show = m.camOn && my && big;
  return <>
    <div class={show ? "media own big" : "media off"}><video ref={m.mine} muted playsInline autoplay />{show && m.tip && <div class={`tip ${m.tipBad ? "bad" : ""}`} aria-live="polite">{m.tip}</div>}</div>
    {m.theirs && <div class={m.watching ? "media big" : "media off"}><video ref={far} muted playsInline autoplay /></div>}
    {!m.camOn && wanted && <Act class="btn slim wide" onAct={m.openCam}>{m.camError ? "Try the camera again" : "Turn on the camera"}</Act>}
    {m.camError && <p class="err small">{m.camError}</p>}
  </>;
}
