// Joins the camera scorer, live video and voice caller to a game.
// The camera is opened once and the same stream feeds the scorer and the video call.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type GameState } from "../supabase/functions/game/engine.ts";
import { db, type Game } from "./api";
import { attachVideo, createBoardVideo, supabaseSignal, type BoardVideo, type PeerStatus } from "./modules/board-video/index.ts";
import { createVoiceCaller, type CallerEvent } from "./modules/voice-caller/index.ts";
import { Act, Toggle, toast } from "./ui";
import type { LiveGame } from "./useGame";

// The scorer is the one big part, so it loads only when somebody turns the camera on.
interface Scorer {
  start(): unknown; stop(): void; resetTurn(): void;
  on(event: string, cb: (v: never) => void): unknown;
}
const scorers = import.meta.glob<{ createDartScorer(el: HTMLVideoElement): Scorer }>("./modules/dart-scorer/index.ts");
const loadScorer = Object.values(scorers)[0];
export const canScore = !!loadScorer;

const pref = (k: string, d = true) => (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1";
const keep = (k: string, v: boolean) => localStorage.setItem(k, v ? "1" : "0");
const caller = createVoiceCaller({
  packUrl: new URL("./voice/", document.baseURI).href,
  enabled: pref("voice"), mode: pref("eachdart") ? "darts-and-turns" : "turns-only",
});
/** iPhone only allows sound after a tap, so this must run first in a tap handler. */
export const unlockVoice = () => { if (pref("voice")) void caller.unlock(); };

export interface Media {
  announce: (e: CallerEvent) => void;
  settings: ComponentChildren;
  camOn: boolean;
  camError: string;
  openCam: () => Promise<void>;
  tip: string;
  tipBad: boolean;
  mine: RefObject<HTMLVideoElement | null>;
  theirs: MediaStream | null;
  scoring: boolean;
  /** Why the thrower's video is not showing, if it is not. */
  videoNote: string;
}

export function useMedia(row: Game, s: GameState, me: string, live: LiveGame): Media {
  const mine = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camError, setErr] = useState("");
  const [score, setScore] = useState(pref("camscore")), [say, setSay] = useState(pref("voice")), [each, setEach] = useState(pref("eachdart"));
  const [board, setBoard] = useState("searching"), [light, setLight] = useState(""), [frame, setFrame] = useState("");
  const [remotes, setRemotes] = useState<Record<string, MediaStream | null>>({}), [peers, setPeers] = useState<Record<string, PeerStatus>>({});
  const scorer = useRef<Scorer | null>(null), video = useRef<BoardVideo | null>(null);
  const cur = currentTurn(s), turnKey = `${s.leg}.${s.turns.length}`;
  const now = useRef(s); now.current = s;

  const openCam = async () => {
    unlockVoice();
    setErr("");
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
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
    if (stream) el.play().catch(() => {});
  }, [stream]);

  // Camera scoring
  useEffect(() => {
    const el = mine.current;
    if (!stream || !score || !el || !loadScorer) return;
    let off = false;
    loadScorer().then((m) => {
      if (off) return;
      const sc = m.createDartScorer(el);
      scorer.current = sc;
      const myTurn = () => { const g = now.current; return currentTurn(g).p === me && !g.proposal && !g.confirm; };
      sc.on("boardStatus", (v: { status?: string } | string) => setBoard(typeof v === "string" ? v : v.status ?? ""));
      sc.on("lighting", (v: { ok?: boolean; status?: string; reason?: string }) => setLight(v.ok || v.status === "ok" ? "" : v.reason ?? "The light is too poor to score"));
      sc.on("framing", (v: { ok?: boolean; status?: string; hint?: string }) => setFrame(v.ok || v.status === "ok" ? "" : v.hint ?? "Move the phone to fit the whole board"));
      sc.on("dart", (d: { segment: number; multiplier: number; confidence: number }) => {
        if (myTurn() && !now.current.turnOver) live.send({ type: "dart", s: d.multiplier ? d.segment : 0, m: d.segment ? d.multiplier : 0, src: "c", conf: d.confidence });
      });
      // Pulling the darts passes the turn. A finished leg waits for a tap, because it cannot be undone.
      sc.on("dartsRemoved", () => { const g = now.current; if (myTurn() && g.turnOver && !currentTurn(g).out) live.send({ type: "endTurn" }); });
      Promise.resolve(sc.start()).catch(() => toast("Camera scoring could not start. Tap the scores in instead"));
    }).catch(() => toast("Camera scoring could not load. Tap the scores in instead"));
    return () => { off = true; scorer.current?.stop(); scorer.current = null; setBoard("searching"); setLight(""); setFrame(""); };
  }, [stream, score]);
  useEffect(() => { if (cur.p === me) scorer.current?.resetTurn(); }, [turnKey]);

  // Live video, over a private channel that only this game's players can join
  useEffect(() => {
    if (!row.video) return;
    let off = false;
    const ch = db.channel(`game:${row.id}`, { config: { private: true, broadcast: { self: false } } });
    const v = createBoardVideo({ stream: null, gameId: row.id, selfId: me, signal: supabaseSignal(ch) });
    v.on("remote", (a) => setRemotes((r) => ({ ...r, [a.playerId]: a.stream })));
    v.on("status", (a) => setPeers((r) => ({ ...r, [a.playerId]: a.status })));
    v.setThrower(currentTurn(now.current).p);
    let started = false;
    ch.subscribe((st) => {
      if (st !== "SUBSCRIBED" || off || started) return;
      started = true;
      v.start().catch((e) => console.warn("video", e));
    });
    video.current = v;
    return () => { off = true; v.stop(); video.current = null; setRemotes({}); setPeers({}); db.removeChannel(ch); };
  }, [row.id, row.video]);
  useEffect(() => video.current?.replaceStream(stream), [stream]);
  useEffect(() => video.current?.setThrower(cur.p), [cur.p]);

  const scoring = !!stream && score && canScore;
  const tip = !scoring ? "" : light || frame || (board === "locked" ? "Board found. Throw when ready" : board === "lost" ? "Lost the board. Point the phone back at it" : "Looking for the board");
  return {
    announce: caller.announce,
    camOn: !!stream, camError, openCam, tip, tipBad: !!(light || frame) || board === "lost", mine,
    theirs: cur.p === me ? null : remotes[cur.p] ?? null, scoring,
    videoNote: !row.video || cur.p === me ? "" : peers[cur.p] === "unavailable" ? "Video cannot connect. Scores still update" : peers[cur.p] === "connected" ? "Their camera is off" : "Connecting video…",
    settings: <div>
      {canScore && <Toggle on={score} set={(v) => { setScore(v); keep("camscore", v); }}>Score with the camera</Toggle>}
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
    <div class={show ? "media big" : "media off"}><video ref={m.mine} muted playsInline autoplay />{show && m.tip && <div class={`tip ${m.tipBad ? "bad" : ""}`} aria-live="polite">{m.tip}</div>}</div>
    {m.theirs && <div class="media big"><video ref={far} muted playsInline autoplay /></div>}
    {!m.camOn && wanted && <Act class="btn slim wide" onAct={m.openCam}>{m.camError ? "Try the camera again" : "Turn on the camera"}</Act>}
    {m.camError && <p class="err small">{m.camError}</p>}
  </>;
}
