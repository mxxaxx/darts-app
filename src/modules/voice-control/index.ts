/**
 * Spoken commands for iPhone Safari, on the device.
 *
 * Not Safari's own speech recognition: it is unreliable in Home Screen apps and takes the sound away from the voice caller.
 * The microphone is opened by itself, apart from the camera. A second request for the same kind would mute the first one.
 */
import type { Heard } from "./grammar.ts";
import type { In, Out } from "./worker.ts";
export type { Heard } from "./grammar.ts";

/** What was heard, and when it was said (performance.now). */
export interface Said { heard: Heard; off: number; lead: number; from: number; to: number }
export interface VoiceControl {
  stop(): void;
  /** Whether a plain "yes" or "no" would answer a question now. */
  expectAnswer(on: boolean): void;
}
export interface VoiceControlEvents {
  ready(): void;
  said(s: Said): void;
  /** Somebody started or stopped speaking. */
  busy(on: boolean): void;
  failed(why: "denied" | "broken"): void;
}

type Session = Navigator & { audioSession?: { type: string } };
/** iPhone picks how sound plays by this. With "playback", the microphone stays silent. */
function session(type: "play-and-record" | "playback") {
  const s = (navigator as Session).audioSession;
  if (s) try { s.type = type; } catch { /* older iOS decides by itself */ }
}

const TAP = `registerProcessor("tap", class extends AudioWorkletProcessor {
  b = new Float32Array(2048); n = 0;
  process([[c]]) {
    if (c) { this.b.set(c, this.n); this.n += c.length; if (this.n >= 2048) { this.port.postMessage(this.b, [this.b.buffer]); this.b = new Float32Array(2048); this.n = 0; } }
    return true;
  }
});`;

let newest = 0;
export async function startVoiceControl(on: VoiceControlEvents): Promise<VoiceControl> {
  const mine = ++newest;
  let mic: MediaStream | null = null, ctx: AudioContext | null = null, worker: Worker | null = null, stopped = false;
  const wake = () => { if (!stopped && document.visibilityState === "visible" && ctx && ctx.state !== "running") ctx.resume().catch(() => {}); };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener("visibilitychange", wake); document.removeEventListener("pointerup", wake);
    mic?.getTracks().forEach((t) => t.stop());
    worker?.terminate();
    void ctx?.close().catch(() => {});
    if (mine === newest) session("playback"); // a newer start still needs the microphone
  };
  const fail = (why: "denied" | "broken") => { if (!stopped) { stop(); on.failed(why); } };
  try {
    // Made first, while this still counts as part of the tap.
    session("play-and-record");
    ctx = new AudioContext();
    void ctx.resume().catch(() => {});
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (mine !== newest) { stop(); return { stop, expectAnswer() {} }; } // turned off, or on again, while iPhone was asking
    mic.getAudioTracks()[0].addEventListener("ended", () => fail("broken"));
    const w = (worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
    const send = (m: In, move: Transferable[] = []) => w.postMessage(m, move);
    w.onerror = () => fail("broken");
    w.onmessage = (e: MessageEvent<Out>) => {
      const m = e.data;
      if (stopped) return;
      if ("ready" in m) on.ready();
      else if ("error" in m) { console.warn("voice-control", m.error); fail("broken"); }
      else if ("busy" in m) on.busy(m.busy);
      else on.said(m);
    };
    send({ init: ctx.sampleRate });
    const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const tap = new AudioWorkletNode(ctx, "tap", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    tap.port.onmessage = (e: MessageEvent<Float32Array>) => { if (!stopped) send({ sound: e.data, at: performance.now() }, [e.data.buffer]); };
    ctx.createMediaStreamSource(mic).connect(tap);
    document.addEventListener("visibilitychange", wake); document.addEventListener("pointerup", wake);
    return { stop, expectAnswer: (sure) => { if (!stopped) send({ sure }); } };
  } catch (e) {
    fail((e as Error).name === "NotAllowedError" ? "denied" : "broken");
    return { stop, expectAnswer() {} };
  }
}
