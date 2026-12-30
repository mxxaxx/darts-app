// Joins the camera scorer to a game.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type Action, type GameState } from "../supabase/functions/game/engine.ts";
import type { DartScorer } from "./modules/dart-scorer/index.ts";
import { Act, Toggle, toast } from "./ui";
import { mismatch, SURE, usePull, type Pull, type Seen } from "./pull";
import type { Play } from "./useGame";
import { createZoomer, SIZE, type Zoomer } from "./zoom";

// The scorer is the one big part, so it loads only when somebody turns the camera on.
const loadScorer = () => import("./modules/dart-scorer/index.ts");

const COUNT_MS = 4000, LOST_MS = 8000;
const pref = (k: string, d = true) => (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1";
const keep = (k: string, v: boolean) => localStorage.setItem(k, v ? "1" : "0");
export interface Media {
  settings: ComponentChildren;
  camOn: boolean;
  camError: string;
  openCam: () => Promise<void>;
  tip: string;
  tipBad: boolean;
  mine: RefObject<HTMLVideoElement | null>;
  scoring: boolean;
  /** Set while a pulled turn counts down to the next player. */
  pull: Pull | null;
  /** Why the score and the darts in the board disagree, if they do. */
  wrong: string;
  /** The darts the camera counts in the board, if it can. */
  seen: Seen | null;
  /** A dart was heard landing, but the camera cannot find it. */
  lost: boolean;
  forget: () => void;
  /** Voice control heard a dart land. */
  heard: (sure: number) => void;
  zoom: number;
  zoomer: Zoomer | null;
  /** Zooms so that the board fills the picture. Missing until the board is found. */
  fit?: () => void;
}

export function useMedia(s: GameState, me: string, live: Play, held = false): Media {
  const mine = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camError, setErr] = useState("");
  const rated = !!s.cfg.rated, [want, setScore] = useState(pref("camscore")), score = want || rated; // rated games only count what the camera sees
  const [board, setBoard] = useState("loading"), [light, setLight] = useState(""), [frame, setFrame] = useState("");
  const scorer = useRef<DartScorer | null>(null);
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
  const darts = `${turnKey} ${cur.darts.map((d) => `${d.s}x${d.m}`).join()}`;
  useEffect(() => {
    fresh.current = false; setSettled(false);
    const t = setTimeout(() => setSettled(true), COUNT_MS);
    return () => clearTimeout(t);
  }, [darts]);
  const [lost, setLost] = useState(false);
  useEffect(() => { if (!lost) return; const t = setTimeout(() => setLost(false), LOST_MS); return () => clearTimeout(t); }, [lost]);
  useEffect(() => setLost(false), [darts, !!pull, stream]);
  const gone = useRef(false);
  const solo = !!s.cfg.solo;
  // Alone you may throw again before the last turn has closed, or while your best leg still throws. Those darts wait for your next turn.
  const early = useRef<Action[]>([]), empty = useRef(false), pulling = useRef(pull); pulling.current = pull;
  const [zoomer, setZoomer] = useState<Zoomer | null>(null), [zoom, setZoom] = useState(1), [zooming, setZooming] = useState(false), [place, setPlace] = useState<{ x: number; y: number; r: number } | null>(null);
  // From the start of a zoom until the board is found again, a change in the picture is not a dart.
  const moving = useRef(false), unsettled = useRef(false);
  useEffect(() => () => { gone.current = true; }, []);

  const openCam = async () => {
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

  const instead = rated ? "Turn the camera off and on again" : "Tap the scores in instead";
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
      let locked = false;
      sc.on("boardStatus", (v) => { setBoard(v); locked = v === "locked"; if (!locked) setLost(false); if (v === "locked" && !moving.current) unsettled.current = false; });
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
      sc.on("unseen", () => { const g = now.current; if (locked && myTurn() && !g.turnOver && currentTurn(g).darts.length < 3 && !pulling.current) setLost(true); });
      // The count drops to nothing as the darts come out, so compare with the last one before that.
      sc.on("count", (v) => {
        if (moving.current) return;
        if (v.seen > 0 || !count.current) setSeen(v);
        if (v.sure < SURE) return;
        if (v.seen > (most.current?.seen ?? 0)) most.current = v;
        // None of the darts were scored by the camera, so it does not report them as pulled. Two darts or more, because one can be a mistake.
        else if (v.seen === 0 && most.current && most.current.seen >= 2 && myTurn() && !pulling.current) out();
      });
      sc.on("speed", (v) => console.info(`Camera speed: ${v.frame} ms a picture, ${v.network} ms a dart check, ${v.model} model`));
      const out = () => {
        empty.current = true; early.current = [];
        const n = currentTurn(now.current).darts.length, top = most.current;
        if (myTurn()) pulled(top && top.seen > n ? top : fresh.current ? count.current : null);
        most.current = null;
        setSeen(null);
      };
      sc.on("dartsRemoved", out);
      sc.start().catch(() => { if (!off) { toast(`Camera scoring could not start. ${instead}`); setBoard("failed"); } });
    }).catch(() => { if (!off) { toast(`Camera scoring could not load. ${instead}`); setBoard("failed"); } });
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

  const scoring = !!stream && score && board !== "failed";
  const wrong = pull ? pullWrong : scoring && settled && cur.p === me ? mismatch(s, seen) : "";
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
    pull, seen, wrong, lost, forget: () => setLost(false),
    // Only a loud and clear sound is worth telling the player about.
    heard: (sure) => { const g = now.current; if (currentTurn(g).p === me && !g.confirm && !g.turnOver) scorer.current?.heard(sure > 2); },
    zoom, zoomer, fit,
    camOn: !!stream, camError, openCam, tip, tipBad: !!(light || frame) || board === "lost", mine,
    scoring,
    settings: <div>
      {!rated && <Toggle on={score} set={(v) => { setScore(v); keep("camscore", v); }}>Score with the camera</Toggle>}
      {stream && <button class="btn slim" onClick={() => setStream(null)}>Turn off the camera</button>}</div>,
  };
}

/** Your own camera on your turn. The video stays mounted because scoring reads it. */
export function MediaView({ m, my, big, wanted, quiet }: { m: Media; my: boolean; big: boolean; wanted: boolean; /** Scores are being tapped in, so the camera is only offered in small. */ quiet?: boolean }) {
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
    {!m.camOn && wanted && <Act class={quiet ? "link quiet" : "btn slim wide"} onAct={m.openCam}>{m.camError ? "Try the camera again" : "Turn on the camera"}</Act>}
    {m.camError && <p class="err small">{m.camError}</p>}
  </>;
}
