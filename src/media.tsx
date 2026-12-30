// Joins the camera scorer, live video and voice caller to a game.
// The camera is opened once and the same stream feeds the scorer and the video call.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type Action, type GameState } from "../supabase/functions/game/engine.ts";
import { db, type Game } from "./api";
import { attachVideo, createBoardVideo, supabaseSignal, type BoardVideo, type PeerStatus } from "./modules/board-video/index.ts";
import type { DartScorer, ScorerEvents } from "./modules/dart-scorer/index.ts";
import { createVoiceCaller, type CallerEvent } from "./modules/voice-caller/index.ts";
import { Act, Toggle, toast } from "./ui";
import { mismatch, SURE, usePull, type Pull, type Seen } from "./pull";
import type { Play } from "./useGame";
import { createZoomer, SIZE, type Zoomer } from "./zoom";

// The scorer is the one big part, so it loads only when somebody turns the camera on.
const loadScorer = () => import("./modules/dart-scorer/index.ts");

const COUNT_MS = 4000;
/** Scoring looks at the camera every 110 ms. A phone that cannot keep up sends smaller video, because a missed dart is worse than a rough picture. */
const videoFor = (v: ScorerEvents["speed"]) => v.model === "small" || v.frame > 110 ? "low" as const : v.frame < 80 ? "normal" as const : null;
const pref = (k: string, d = true) => (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1";
const keep = (k: string, v: boolean) => localStorage.setItem(k, v ? "1" : "0");
export const caller = createVoiceCaller({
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
  /** Set while a pulled turn counts down to the next player. */
  pull: Pull | null;
  /** Why the score and the darts in the board disagree, if they do. */
  wrong: string;
  /** The darts the camera counts in the board, if it can. */
  seen: Seen | null;
  zoom: number;
  zoomer: Zoomer | null;
  /** Zooms so that the board fills the picture. Missing until the board is found. */
  fit?: () => void;
  /** Why the thrower's video is not showing, if it is not. */
  videoNote: string;
}

export function useMedia(row: Game, s: GameState, me: string, live: Play, held = false): Media {
  const mine = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camError, setErr] = useState("");
  const [score, setScore] = useState(pref("camscore")), [say, setSay] = useState(pref("voice")), [each, setEach] = useState(pref("eachdart"));
  const [board, setBoard] = useState("loading"), [light, setLight] = useState(""), [frame, setFrame] = useState("");
  const [remotes, setRemotes] = useState<Record<string, MediaStream | null>>({}), [peers, setPeers] = useState<Record<string, PeerStatus>>({}), [flows, setFlows] = useState<Record<string, boolean>>({}), [waited, setWaited] = useState(false);
  const scorer = useRef<DartScorer | null>(null), video = useRef<BoardVideo | null>(null), quality = useRef<"normal" | "low">("normal");
  const cur = currentTurn(s), turnKey = `${s.leg}.${s.turns.length}`;
  const now = useRef(s); now.current = s;
  const count = useRef<Seen | null>(null);
  const { pull, pullWrong, pulled, thrown } = usePull(s, me, live, held);
  const [seen, setSeen] = useState<Seen | null>(null);
  count.current = seen;
  // The most darts the camera was sure of in this turn. It still knows once they are out.
  const most = useRef<Seen | null>(null);
  // A dart typed in by hand may still be on its way to the count, so the two are compared once the score has been still for a while.
  const [settled, setSettled] = useState(false), fresh = useRef(settled); fresh.current = settled;
  const [speed, setSpeed] = useState<ScorerEvents["speed"] | null>(null);
  const darts = `${turnKey} ${cur.darts.map((d) => `${d.s}x${d.m}`).join()}`;
  useEffect(() => {
    fresh.current = false; setSettled(false);
    const t = setTimeout(() => setSettled(true), COUNT_MS);
    return () => clearTimeout(t);
  }, [darts]);
  const cam = useRef(stream); cam.current = stream;
  const gone = useRef(false);
  const solo = !!s.cfg.solo;
  // Alone you may throw again before the last turn has closed, or while your best leg still throws. Those darts wait for your next turn.
  const early = useRef<Action[]>([]), empty = useRef(false), pulling = useRef(pull); pulling.current = pull;
  const [zoomer, setZoomer] = useState<Zoomer | null>(null), [zoom, setZoom] = useState(1), [zooming, setZooming] = useState(false), [place, setPlace] = useState<{ x: number; y: number; r: number } | null>(null);
  // From the start of a zoom until the board is found again, a change in the picture is not a dart.
  const moving = useRef(false), unsettled = useRef(false);
  useEffect(() => () => { gone.current = true; }, []);

  const openCam = async () => {
    unlockVoice();
    setErr("");
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, ...SIZE } });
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

  useEffect(() => {
    if (!stream) return;
    const z = createZoomer(stream.getVideoTracks()[0], {
      change: (v) => { setZoom(v); localStorage.setItem("zoom", String(v)); },
      moving: (m) => {
        moving.current = m;
        if (scorer.current) { unsettled.current = true; scorer.current.cameraMoving(m); }
        setZooming(m);
        if (m) setPlace(null);
      },
    });
    setZoomer(z);
    setZoom(1);
    z.set(Number(localStorage.getItem("zoom")) || 1);
    return () => { z.close(); setZoomer(null); setZooming(false); setPlace(null); moving.current = unsettled.current = false; };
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
      const myTurn = () => { const g = now.current; return currentTurn(g).p === me && !g.confirm && !moving.current && !unsettled.current; };
      sc.setIdle(!solo && currentTurn(now.current).p !== me);
      unsettled.current = moving.current;
      if (moving.current) sc.cameraMoving(true);
      sc.on("boardStatus", (v) => { setBoard(v); if (v === "locked" && !moving.current) unsettled.current = false; });
      sc.on("board", (v) => { if (!moving.current) setPlace(v); });
      sc.on("lighting", (v) => setLight(v.ok ? "" : v.reason ?? "The light is too poor to score"));
      sc.on("framing", (v) => setFrame(v.ok ? "" : v.hint ?? "Move the phone to fit the whole board"));
      sc.on("dart", (d) => {
        setSeen(null); // counted before this dart, and the scorer counts again now
        const dart: Action = { type: "dart", s: d.multiplier ? d.segment : 0, m: d.segment ? d.multiplier : 0, src: "c", conf: d.confidence };
        const last = pulling.current && !pulling.current.held ? pulling.current : null;
        if (solo && empty.current && !moving.current && !unsettled.current && (last || currentTurn(now.current).p !== me)) {
          if (early.current.length < 3) early.current.push(dart);
          last?.now();
          return;
        }
        if (!myTurn()) return;
        empty.current = false;
        thrown();
        if (!now.current.turnOver) live.send(dart);
      });
      // The count drops to nothing as the darts come out, so compare with the last one before that.
      sc.on("count", (v) => {
        if (moving.current) return;
        if (v.seen > 0 || !count.current) setSeen(v);
        if (v.sure < SURE) return;
        if (v.seen > (most.current?.seen ?? 0)) most.current = v;
        // None of the darts were scored by the camera, so it does not report them as pulled. Two darts or more, because one can be a mistake.
        else if (v.seen === 0 && most.current && most.current.seen >= 2 && myTurn() && !pulling.current) out();
      });
      sc.on("speed", (v) => { setSpeed(v); const q = videoFor(v); if (q) quality.current = q; video.current?.setQuality(quality.current); });
      const out = () => {
        empty.current = true; early.current = [];
        const n = currentTurn(now.current).darts.length, top = most.current;
        if (myTurn()) pulled(top && top.seen > n ? top : fresh.current ? count.current : null);
        most.current = null;
        setSeen(null);
      };
      sc.on("dartsRemoved", out);
      sc.start().catch(() => { if (!off) { toast("Camera scoring could not start. Tap the scores in instead"); setBoard("failed"); } });
    }).catch(() => { if (!off) { toast("Camera scoring could not load. Tap the scores in instead"); setBoard("failed"); } });
    return () => { off = true; scorer.current?.stop(); scorer.current = null; unsettled.current = false; setPlace(null); setBoard("loading"); setLight(""); setFrame(""); };
  }, [stream, score]);
  useEffect(() => {
    // Darts of this turn that are in the board already must not become part of the background.
    if (cur.p === me && early.current.length) { empty.current = false; early.current.splice(0).forEach((a) => live.send(a)); }
    else if (cur.p === me) scorer.current?.resetTurn();
    scorer.current?.setIdle(!solo && cur.p !== me);
    setSeen(null);
    most.current = null;
  }, [turnKey]);
  // Something that was not a dart does not use up one of the three.
  useEffect(() => { if (cur.p === me && cur.removed?.length) scorer.current?.expectMore(); }, [turnKey, cur.removed?.length]);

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
      v.setQuality(quality.current);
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
  const wrong = pull ? pullWrong : scoring && settled && cur.p === me ? mismatch(s, seen) : "";
  // The player stands too far away to read a warning, so it is also spoken, once a turn.
  const warned = useRef("");
  useEffect(() => { if (wrong && warned.current !== turnKey) { warned.current = turnKey; announce({ type: "check" }); } }, [wrong, turnKey]);
  const tip = !scoring ? "" : board === "loading" ? "Loading camera scoring. The first time takes a moment" : zooming ? "Zooming" : light || frame || (board === "locked" ? "Board found. Throw when ready" : board === "lost" ? "Lost the board. Point the phone back at it" : "Looking for the board");
  const fit = place && zoomer?.real ? () => {
    const el = mine.current!, w = el.videoWidth, h = el.videoHeight;
    // The rim with the numbers reaches a third further out than the double ring. Zoom grows from the middle of the picture.
    const rim = place.r * Math.min(w, h) * 1.36, dx = Math.abs(place.x - 0.5) * w, dy = Math.abs(place.y - 0.5) * h;
    const grow = 0.96 * Math.min(w / 2 / (dx + rim), h / 2 / (dy + rim));
    if (grow > 1 && grow < 1.1 && rim < Math.min(w, h) * 0.4) toast("Move the phone so the board is in the middle, then try again");
    else if (Math.abs(grow - 1) < 0.05) toast("The board already fills the picture");
    else zoomer.set(zoom * grow);
  } : undefined;
  return {
    pull, seen, wrong,
    zoom, zoomer, fit,
    camOn: !!stream, camError, openCam, tip, tipBad: !!(light || frame) || board === "lost", mine,
    theirs: cur.p === me ? null : remotes[cur.p] ?? null, scoring,
    watching: cur.p !== me && !!remotes[cur.p] && !!flows[cur.p],
    videoNote: !row.video || cur.p === me ? "" : peers[cur.p] === "unavailable" ? "Video cannot connect. Scores still update" : peers[cur.p] === "connected" && waited ? "Their camera is off" : "Connecting video…",
    settings: <div>
      <Toggle on={score} set={(v) => { setScore(v); keep("camscore", v); }}>Score with the camera</Toggle>
      {score && speed && <p class="small dim">Camera speed on this phone: {speed.frame} ms a picture, {speed.network} ms a dart check, {speed.model} model</p>}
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
  const touches = useRef(new Map<number, { x: number; y: number }>()), pinch = useRef<{ gap: number; zoom: number } | null>(null);
  const gap = () => { const [a, b] = [...touches.current.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const down = (e: PointerEvent) => {
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch.current = touches.current.size === 2 ? { gap: Math.max(20, gap()), zoom: m.zoom } : null;
  };
  const move = (e: PointerEvent) => {
    if (!touches.current.has(e.pointerId)) return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current) m.zoomer?.set(pinch.current.zoom * (gap() / pinch.current.gap));
  };
  const up = (e: PointerEvent) => { touches.current.delete(e.pointerId); pinch.current = null; };
  useEffect(() => { if (!show) { touches.current.clear(); pinch.current = null; } }, [show]);
  return <>
    <div class={show ? "media own big" : "media off"} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}>
      <video ref={m.mine} muted playsInline autoplay style={m.zoomer && !m.zoomer.real ? `transform:scale(${m.zoom})` : ""} />
      {show && m.zoomer && <div class="zoom" role="group" aria-label="Camera zoom">
        <button aria-label="Zoom out" disabled={m.zoom <= m.zoomer.min} onClick={() => m.zoomer!.set(m.zoom / 1.25)}>−</button>
        <button aria-label="Reset zoom" onClick={() => m.zoomer!.set(1)}>{m.zoom.toFixed(1)}×</button>
        <button aria-label="Zoom in" disabled={m.zoom >= m.zoomer.max} onClick={() => m.zoomer!.set(m.zoom * 1.25)}>+</button>
        {m.fit && <button class="fit" onClick={m.fit}>Fit board</button>}</div>}
      {show && m.tip && <div class={`tip ${m.tipBad ? "bad" : ""}`} aria-live="polite">{m.tip}</div>}</div>
    {m.theirs && <div class={m.watching ? "media big" : "media off"}><video ref={far} muted playsInline autoplay /></div>}
    {!m.camOn && wanted && <Act class="btn slim wide" onAct={m.openCam}>{m.camError ? "Try the camera again" : "Turn on the camera"}</Act>}
    {m.camError && <p class="err small">{m.camError}</p>}
  </>;
}
