// Joins the camera scorer, live video and voice caller to a game.
// The camera is opened once and the same stream feeds the scorer and the video call.
import type { ComponentChildren, RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { currentTurn, type GameState } from "../supabase/functions/game/engine.ts";
import { db, type Game } from "./api";
import type { CallerEvent } from "./events";
import { Act, Toggle, toast } from "./ui";
import type { LiveGame } from "./useGame";

// What each module provides. They load only when a game needs them.
interface Scorer {
  start(): unknown; stop(): void; resetTurn(): void;
  on(event: string, cb: (v: never) => void): unknown;
}
interface BoardVideo {
  start(): unknown; stop(): void; setThrower(id: string | null): void;
  on(event: string, cb: (v: never, w: never) => void): unknown;
}
interface Voice { unlock(): unknown; announce(e: CallerEvent): void; setEnabled(on: boolean): void }
const parts = import.meta.glob<Record<string, (...a: unknown[]) => unknown>>("./modules/*/index.ts");
const part = async (name: string) => (await parts[`./modules/${name}/index.ts`]?.()) ?? null;
export const has = (name: string) => `./modules/${name}/index.ts` in parts;

let voice: Promise<Voice | null> | undefined;
const pref = (k: string, d = true) => (localStorage.getItem(k) ?? (d ? "1" : "0")) === "1";
const getVoice = () => (voice ??= part("voice-caller").then((m) =>
  (m?.createVoiceCaller({ packUrl: new URL("./voice/", document.baseURI).href, enabled: pref("voice") }) as Voice) ?? null).catch(() => null));
/** iPhone only allows sound after a tap, so call this from Start and Join. */
export const unlockVoice = () => void getVoice().then((v) => v?.unlock());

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
}

export function useMedia(row: Game, s: GameState, me: string, live: LiveGame): Media {
  const mine = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [camError, setErr] = useState("");
  const [score, setScore] = useState(pref("camscore")), [say, setSay] = useState(pref("voice"));
  const [board, setBoard] = useState("searching"), [light, setLight] = useState(""), [frame, setFrame] = useState("");
  const [remotes, setRemotes] = useState<Record<string, MediaStream | null>>({});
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
    if (!stream || !score || !el) return;
    let off = false;
    part("dart-scorer").then((m) => {
      if (off || !m) return;
      const sc = m.createDartScorer(el) as Scorer;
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
    if (!row.video || !has("board-video")) return;
    let off = false;
    const ch = db.channel(`game:${row.id}`, { config: { private: true, broadcast: { self: false } } });
    const subs = new Set<(m: unknown) => void>();
    ch.on("broadcast", { event: "rtc" }, (p) => subs.forEach((f) => f(p.payload)));
    ch.subscribe(async (st) => {
      if (st !== "SUBSCRIBED" || off || video.current) return;
      const m = await part("board-video");
      if (off || !m || video.current) return;
      const v = m.createBoardVideo({
        stream, gameId: row.id, selfId: me,
        signal: {
          send: (payload: unknown) => void ch.send({ type: "broadcast", event: "rtc", payload }),
          subscribe: (f: (m: unknown) => void) => { subs.add(f); return () => subs.delete(f); },
        },
      }) as BoardVideo;
      video.current = v;
      v.on("remote", (a: { playerId: string; stream: MediaStream | null }) => setRemotes((r) => ({ ...r, [a.playerId]: a.stream })));
      v.setThrower(currentTurn(now.current).p);
      v.start();
    });
    return () => { off = true; video.current?.stop(); video.current = null; setRemotes({}); db.removeChannel(ch); };
  }, [row.id, row.video, stream]);
  useEffect(() => video.current?.setThrower(cur.p), [cur.p]);

  const scoring = !!stream && score && has("dart-scorer");
  const tip = !scoring ? "" : light || frame || (board === "locked" ? "Board found. Throw when ready" : board === "lost" ? "Lost the board. Point the phone back at it" : "Looking for the board");
  return {
    announce: (e) => { if (say) getVoice().then((v) => v?.announce(e)); },
    camOn: !!stream, camError, openCam, tip, tipBad: !!(light || frame) || board === "lost", mine,
    theirs: cur.p === me ? null : remotes[cur.p] ?? null, scoring,
    settings: <div>
      {has("dart-scorer") && <Toggle on={score} set={(v) => { setScore(v); localStorage.setItem("camscore", v ? "1" : "0"); }}>Score with the camera</Toggle>}
      {has("voice-caller") && <Toggle on={say} set={(v) => { setSay(v); localStorage.setItem("voice", v ? "1" : "0"); getVoice().then((c) => { c?.setEnabled(v); if (v) c?.unlock(); }); }}>Voice caller</Toggle>}
      {stream && <button class="btn slim" onClick={() => setStream(null)}>Turn off the camera</button>}</div>,
  };
}

/** Your own camera on your turn, the thrower's video otherwise. The own video stays mounted because scoring reads it. */
export function MediaView({ m, my, big, wanted }: { m: Media; my: boolean; big: boolean; wanted: boolean }) {
  const far = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (far.current && far.current.srcObject !== m.theirs) { far.current.srcObject = m.theirs; far.current.play().catch(() => {}); } }, [m.theirs]);
  const show = m.camOn && my && big;
  return <>
    <div class={show ? "media big" : "media off"}><video ref={m.mine} muted playsInline autoplay />{show && m.tip && <div class={`tip ${m.tipBad ? "bad" : ""}`} aria-live="polite">{m.tip}</div>}</div>
    {m.theirs && <div class="media big"><video ref={far} muted playsInline autoplay /></div>}
    {!m.camOn && wanted && <Act class="btn wide" onAct={m.openCam}>{m.camError ? "Try the camera again" : "Turn on the camera"}</Act>}
    {m.camError && <p class="err small">{m.camError}</p>}
  </>;
}
