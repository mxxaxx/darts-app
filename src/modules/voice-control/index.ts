/**
 * Spoken commands for iPhone Safari, on the device.
 *
 * Not Safari's own speech recognition: it is unreliable in Home Screen apps.
 * The microphone is opened by itself, apart from the camera. A second request for the same kind would mute the first one.
 */
import type { Heard } from "./grammar.ts";
import type { In, Out } from "./worker.ts";
export type { Heard } from "./grammar.ts";

/** What was heard, and when it was said (performance.now). */
export interface Said { heard: Heard; off: number; lead: number; text: string; from: number; to: number }
export interface VoiceControl {
  stop(): void;
  /** Whether a plain "yes" or "no" would answer a question now. */
  expectAnswer(on: boolean): void;
  /** One line that says how the microphone is doing, to find out why it does not hear. */
  report(): string;
}
export interface VoiceControlEvents {
  ready(): void;
  said(s: Said): void;
  /** Speech that was no command, as the model wrote it down. */
  other(text: string): void;
  /** Somebody started or stopped speaking. */
  busy(on: boolean): void;
  /** A bang that may be a dart landing, and when (performance.now). Only a hint: talk and knocks set it off too. */
  hit?(h: { sure: number; at: number }): void;
  /** How loud the microphone is, 0 to 1, a few times a second. */
  level(v: number): void;
  /** The microphone is open but stays silent, also after starting it again in other ways. Or it is back. */
  deaf(on: boolean): void;
  failed(why: "denied" | "missing" | "busy" | "broken"): void;
}

type Session = Navigator & { audioSession?: { type: string } };
/** iPhone picks how sound plays by this. With "playback", the microphone stays silent. */
function session(type: "play-and-record" | "auto") {
  const s = (navigator as Session).audioSession;
  if (s) try { s.type = type; } catch { /* older iOS decides by itself */ }
}

// Sound comes in blocks of any size: WebKit has used 960 instead of 128 while the microphone is on.
export const TAP = `registerProcessor("tap", class extends AudioWorkletProcessor {
  b = new Float32Array(2048); n = 0;
  process([[c]]) {
    for (let i = 0; c && i < c.length;) {
      const k = Math.min(c.length - i, 2048 - this.n);
      this.b.set(c.subarray(i, i + k), this.n); this.n += k; i += k;
      if (this.n === 2048) { this.port.postMessage(this.b, [this.b.buffer]); this.b = new Float32Array(2048); this.n = 0; }
    }
    return true;
  }
});`;

const WAIT_MS = 2500, TRIES = 4;
let newest = 0;
export async function startVoiceControl(on: VoiceControlEvents): Promise<VoiceControl> {
  const mine = ++newest;
  let mic: MediaStream | null = null, ctx: AudioContext | null = null, worker: Worker | null = null, stopped = false, watch = 0;
  let tries = 0, blocks = 0, samples = 0, since = 0, heard = false, peak = 0, loudest = 0, deaf = false, building = false, way = "";
  const send = (m: In, move: Transferable[] = []) => worker?.postMessage(m, move);
  const wake = () => { if (!stopped && document.visibilityState === "visible" && ctx && ctx.state !== "running") ctx.resume().catch(() => {}); };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(watch);
    document.removeEventListener("visibilitychange", wake); document.removeEventListener("pointerup", wake);
    mic?.getTracks().forEach((t) => t.stop());
    worker?.terminate();
    void ctx?.close().catch(() => {});
    if (mine === newest) session("auto"); // a newer start still needs the microphone
  };
  const track = () => mic?.getAudioTracks()[0];
  const report = () => `${way || "not started"}, ${ctx?.state ?? "no sound"}, ${ctx ? Math.round(ctx.sampleRate / 1000) : 0} kHz${since && blocks ? ` (${Math.round(samples / (performance.now() - since))} arriving)` : ""}, loudest ${Math.round(loudest * 100)}%${track()?.muted ? ", muted by the device" : ""}${tries > 1 ? `, start ${tries}` : ""}`;
  const handle = { stop, expectAnswer: (sure: boolean) => { if (!stopped) send({ sure }); }, report };
  const fail = (e: unknown) => {
    if (stopped) return;
    console.warn("voice-control", e);
    const name = (e as Error)?.name;
    stop();
    on.failed(name === "NotAllowedError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "missing" : name === "NotReadableError" || name === "AbortError" ? "busy" : "broken");
  };
  const open = (plain: boolean) => navigator.mediaDevices.getUserMedia({ audio: plain || { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const sound = (b: Float32Array) => {
    if (stopped) return;
    let p = 0;
    for (const v of b) { const a = v < 0 ? -v : v; if (a > p) p = a; }
    if (!blocks) since = performance.now(); else samples += b.length;
    blocks++;
    if (p) { heard = true; if (deaf) on.deaf((deaf = false)); }
    peak = Math.max(peak, p); loudest = Math.max(loudest, p);
    send({ sound: b, at: performance.now() }, [b.buffer]);
  };
  /**
   * Opening the microphone makes iPhone set up its sound again, which can stop a sound engine that was already there or
   * leave it at the wrong rate. So the engine is made after the microphone, at its rate. While a page captures, it may start without a tap.
   */
  const listen = async () => {
    const old = ctx, t = tries;
    ctx = null; blocks = samples = 0;
    void old?.close().catch(() => {});
    const rate = track()?.getSettings().sampleRate;
    let c: AudioContext;
    try { c = new AudioContext(rate && t < 3 ? { sampleRate: rate } : {}); } catch { c = new AudioContext(); }
    ctx = c;
    c.onstatechange = wake;
    void c.resume().catch(() => {});
    let source: MediaStreamAudioSourceNode;
    try { source = c.createMediaStreamSource(mic!); } catch { ctx = c = new AudioContext(); c.onstatechange = wake; void c.resume().catch(() => {}); source = c.createMediaStreamSource(mic!); } // Firefox wants its own rate
    send({ rate: c.sampleRate });
    // Every second try takes the older way in, which some browsers handle better.
    if (c.audioWorklet && t % 2) {
      way = "worklet";
      const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
      try { await c.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const tap = new AudioWorkletNode(c, "tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      tap.port.onmessage = (e: MessageEvent<Float32Array>) => { if (ctx === c) sound(e.data); };
      source.connect(tap).connect(c.destination); // it plays nothing, but it is sure to run
    } else {
      way = "script";
      const tap = c.createScriptProcessor(2048, 1, 1);
      tap.onaudioprocess = (e) => { if (ctx === c) sound(e.inputBuffer.getChannelData(0).slice()); };
      source.connect(tap); tap.connect(c.destination);
      (c as AudioContext & { keep?: unknown }).keep = tap;
    }
  };
  const start = async () => {
    building = true; tries++;
    try {
      // The microphone itself may be the trouble: the last tries open it again, without any processing.
      if (tries === 3) { mic?.getTracks().forEach((t) => t.stop()); mic = await open(true); if (stopped) { mic.getTracks().forEach((t) => t.stop()); return; } ended(); }
      await listen();
    } finally { building = false; }
  };
  const ended = () => track()?.addEventListener("ended", () => { if (!stopped && !building) fail(new DOMException("the microphone went away", "AbortError")); });
  try {
    session("play-and-record");
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("no microphone here", "NotFoundError");
    mic = await open(false);
    if (mine !== newest) { stop(); return handle; } // turned off, or on again, while the browser was asking
    ended();
    const w = (worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
    w.onerror = (e) => fail(e.message);
    w.onmessage = (e: MessageEvent<Out>) => {
      const m = e.data;
      if (stopped) return;
      if ("ready" in m) on.ready();
      else if ("error" in m) fail(m.error);
      else if ("busy" in m) on.busy(m.busy);
      else if ("hit" in m) on.hit?.(m.hit);
      else if ("other" in m) on.other(m.other);
      else on.said(m);
    };
    send({ init: true });
    await start().catch((e) => { if (tries >= TRIES) throw e; console.warn("voice-control", e); });
    if (stopped) return handle;
    let last = blocks, quiet = 0, tick = 0;
    watch = window.setInterval(() => {
      on.level(peak); peak = 0;
      if (building || document.visibilityState !== "visible") { quiet = 0; last = blocks; return; }
      if (++tick % 7 === 0) wake();
      // No sound at all, or only perfect silence since the start: a real microphone always has some noise.
      quiet = blocks === last || !heard ? quiet + 150 : 0;
      last = blocks;
      if (quiet < (blocks ? 2 * WAIT_MS : WAIT_MS)) return; // some microphones cut the noise between words
      quiet = 0;
      if (tries < TRIES) void start().catch((e) => console.warn("voice-control", e));
      else if (!deaf) on.deaf((deaf = true));
    }, 150);
    document.addEventListener("visibilitychange", wake); document.addEventListener("pointerup", wake);
  } catch (e) { fail(e); }
  return handle;
}
