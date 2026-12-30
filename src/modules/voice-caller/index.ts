/**
 * Voice caller: plays recorded clips through Web Audio.
 *
 * Do not swap this for speechSynthesis. On iOS 27 it can mute the camera track and
 * freeze it at 0 fps, which stops the scoring: https://bugs.webkit.org/show_bug.cgi?id=218815
 */

export type CallerEvent =
  /** segment: 1 to 20, 25 for bull, 0 for a miss. */
  | { type: "dart"; segment: number; multiplier: 1 | 2 | 3 }
  /** left: what the thrower still needs, called as "441 left". */
  | { type: "turn"; total: number; left?: number }
  | { type: "bust"; left?: number }
  /** "You require ...", for the player who throws next. Send it only when they can finish. */
  | { type: "require"; left: number }
  /** Answers "what's left". */
  | { type: "left"; left: number }
  | { type: "win" }
  /** The darts are out and the same player throws again: "Next three darts". */
  | { type: "next" }
  /** The turn has come to the player with this phone: "Your throw". */
  | { type: "yours" }
  /** What to throw at in a practice drill: a bed, or a score to get. `next` puts "Next three darts" in front. */
  | { type: "aim"; segment?: number; multiplier?: number; require?: number; next?: boolean }
  /** The camera counts other darts than are scored: "Check the score". */
  | { type: "check" }
  | { type: "correction"; total?: number; left?: number };

export type CallerMode = "darts-and-turns" | "turns-only";

export interface VoiceCallerOptions {
  /** The folder with the clips, ending with a slash. */
  packUrl: string;
  enabled?: boolean;
  mode?: CallerMode;
  /** 0 to 1. */
  volume?: number;
  /** Play even when the iPhone's silent switch is on. Pauses the player's own music. Default true. */
  ignoreSilentSwitch?: boolean;
}

export interface VoiceCaller {
  /** Call inside a tap handler. Resolves true once sound can play. */
  unlock(): Promise<boolean>;
  announce(event: CallerEvent): void;
  /** Stop talking now, because the player is. */
  hush(): void;
  /** Whether the caller could be heard at any time between two moments (performance.now). */
  spoke(from: number, to: number): boolean;
  setEnabled(on: boolean): void;
  setMode(mode: CallerMode): void;
  setVolume(volume: number): void;
  dispose(): void;
}

/** A call this late would confuse more than help. */
const STALE_MS = 8_000;
const GAP_S = 0.04;
/** Scores and most calls. */
const MAIN_PACK = "caller-en-gb.bin";
/** "441 left" and so on: twice the size, so it loads second. */
const LEFT_PACK = "caller-en-gb-left.bin";
/** A clip still downloading after this long is left out, so the calls behind it are not held up. */
const CLIP_WAIT_MS = 2_000;

interface Call {
  clips: string[];
  at: number;
  isDart: boolean;
}

/** The clips for one event. Exported for tests. */
export function clipsFor(event: CallerEvent): string[] {
  const whole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const left = (n?: number) => (n !== undefined && whole(n, 1, 501) ? [`l${n}`] : []);
  switch (event.type) {
    case "dart": {
      const { segment, multiplier } = event;
      if (segment === 0) return ["miss"];
      if (segment === 25) return [multiplier === 2 ? "d25" : "s25"];
      if (!whole(segment, 1, 20) || !whole(multiplier, 1, 3)) return [];
      return [`${"sdt"[multiplier - 1]}${segment}`];
    }
    case "turn":
      return whole(event.total, 0, 180) ? [`n${event.total}`, ...left(event.left)] : [];
    case "bust":
      return ["bust", ...left(event.left)];
    case "require":
      return whole(event.left, 1, 180) ? ["require", `n${event.left}`] : [];
    case "left":
      return left(event.left);
    case "win":
    case "next":
    case "yours":
    case "check":
      return [event.type];
    case "aim": {
      const { segment, multiplier = 1, require } = event;
      const what = require ? clipsFor({ type: "require", left: require }) : segment ? clipsFor({ type: "dart", segment, multiplier: multiplier as 1 | 2 | 3 }) : [];
      return [...(event.next ? ["next"] : []), ...what];
    }
    case "correction":
      return event.total !== undefined && whole(event.total, 0, 180)
        ? ["correction", `n${event.total}`, ...left(event.left)]
        : ["correction"];
  }
}

export function createVoiceCaller(options: VoiceCallerOptions): VoiceCaller {
  let enabled = options.enabled ?? true;
  let mode: CallerMode = options.mode ?? "darts-and-turns";
  let volume = clamp(options.volume ?? 1);
  let context: AudioContext | null = null;
  let gain: GainNode | null = null;
  let current: AudioBufferSourceNode | null = null;
  let playing = false;
  let spans: [number, number][] = []; // when the last few clips started and ended
  let disposed = false;
  let generation = 0; // raised to abandon whatever is playing
  let calls: Call[] = [];
  const packs = new Map<string, Promise<Map<string, ArrayBuffer>>>();
  const decoded = new Map<string, Promise<AudioBuffer>>();

  function loadPack(file: string) {
    let pack = packs.get(file);
    if (!pack) {
      pack = fetch(options.packUrl + file)
        .then((response) => {
          if (!response.ok) throw new Error(`caller pack: HTTP ${response.status}`);
          return response.arrayBuffer();
        })
        .then(parsePack);
      packs.set(file, pack);
      pack.catch(() => packs.delete(file)); // try again next time
    }
    return pack;
  }

  function clip(name: string) {
    let buffer = decoded.get(name);
    if (!buffer) {
      buffer = loadPack(/^l\d+$/.test(name) ? LEFT_PACK : MAIN_PACK).then((clips) => {
        const bytes = clips.get(name);
        if (!bytes || !context) throw new Error(`caller clip missing: ${name}`);
        return context.decodeAudioData(bytes.slice(0)); // decoding empties the buffer it is given
      });
      decoded.set(name, buffer);
      buffer.catch(() => decoded.delete(name));
    }
    return buffer;
  }

  function silence() {
    generation++;
    calls = [];
    try {
      current?.stop();
    } catch {
      // already ended
    }
    current = null;
    spans = spans.map(([a, b]) => [a, Math.min(b, performance.now())]);
  }

  function play(buffer: AudioBuffer) {
    return new Promise<void>((resolve) => {
      if (!context || !gain) return resolve();
      const source = context.createBufferSource();
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      // If iPhone interrupts the sound (a phone call), "ended" may never come.
      const timer = setTimeout(finish, buffer.duration * 1000 + 700);
      source.buffer = buffer;
      source.connect(gain);
      source.onended = finish;
      current = source;
      source.start(context.currentTime + GAP_S);
      spans = [...spans.slice(-30), [performance.now(), performance.now() + buffer.duration * 1000]];
    });
  }

  /** iPhone can put sound to sleep, such as when the microphone starts. Wake it, as a hands-free game has no taps. */
  async function awake() {
    if (context && context.state !== "running" && context.state !== "closed") {
      await within(context.resume(), 1_000);
    }
    return context?.state === "running";
  }

  async function drain() {
    if (playing) return;
    playing = true;
    try {
      while (calls.length && !disposed) {
        const call = calls.shift()!;
        const mine = generation;
        if (Date.now() - call.at > STALE_MS) continue;
        try {
          const buffers = call.clips.map((name) => within(clip(name), CLIP_WAIT_MS));
          for (const loading of buffers) {
            const buffer = await loading;
            if (mine !== generation || !enabled || !(await awake())) break;
            if (mine !== generation || !enabled) break;
            if (buffer) await play(buffer);
          }
        } catch (error) {
          console.warn("[voice-caller]", error);
        }
      }
    } finally {
      playing = false;
    }
  }

  function resume() {
    if (disposed || !context || context.state === "running" || context.state === "closed") return;
    context.resume().catch(() => {});
  }
  function onVisible() {
    if (document.visibilityState === "visible") resume();
  }

  async function unlock() {
    if (disposed) return false;
    // Everything up to resume() must stay synchronous, or iPhone no longer counts it as part of the tap.
    if (!context) {
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      // Voice control has its own setting, and with this one its microphone would hear nothing.
      if (session && session.type !== "play-and-record" && (options.ignoreSilentSwitch ?? true)) {
        try {
          session.type = "playback";
        } catch {
          // Older iOS: follows the silent switch.
        }
      }
      context = new AudioContext();
      gain = context.createGain();
      gain.gain.value = volume;
      gain.connect(context.destination);
      // After a phone call or a trip to another app, sound needs waking again, sometimes with a tap.
      document.addEventListener("visibilitychange", onVisible);
      document.addEventListener("pointerup", resume);
    }
    const target = context;
    // resume() can hang forever outside a tap, so do not wait on it alone.
    await Promise.race([target.resume().catch(() => {}), new Promise((r) => setTimeout(r, 1_000))]);
    loadPack(MAIN_PACK)
      .then(() => loadPack(LEFT_PACK))
      .catch((error) => console.warn("[voice-caller]", error));
    return target.state === "running";
  }

  return {
    unlock,

    announce(event) {
      if (!enabled || disposed || !context) return;
      const isDart = event.type === "dart";
      if (isDart && mode === "turns-only") return;
      const clips = clipsFor(event);
      if (!clips.length) return;
      if (event.type === "correction") silence(); // what is queued is now wrong
      // Keep up with fast throwers: a newer dart replaces one still waiting.
      if (isDart) calls = calls.filter((call) => !call.isDart);
      calls.push({ clips, at: Date.now(), isDart });
      void drain();
    },

    hush: silence,

    // Sound lingers in the room for a moment.
    spoke: (from, to) => spans.some(([a, b]) => to > a && from < b + 250),

    setEnabled(on) {
      enabled = on;
      if (!on) silence();
    },

    setMode(next) {
      mode = next;
      if (next === "turns-only") calls = calls.filter((call) => !call.isDart);
    },

    setVolume(next) {
      volume = clamp(next);
      if (gain) gain.gain.value = volume;
    },

    dispose() {
      disposed = true;
      silence();
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerup", resume);
      void context?.close().catch(() => {});
      decoded.clear();
      context = null;
    },
  };
}

/** Pack layout: header length (uint32, little endian), JSON { clip: [offset, length] }, then the MP3 bytes. */
export function parsePack(buffer: ArrayBuffer): Map<string, ArrayBuffer> {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength))) as Record<
    string,
    [number, number]
  >;
  const base = 4 + headerLength;
  return new Map(
    Object.entries(index).map(([name, [offset, length]]) => [name, buffer.slice(base + offset, base + offset + length)]),
  );
}

/** The result, or undefined if it fails or takes too long. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms, undefined);
    promise.then(resolve, (error) => { console.warn("[voice-caller]", error); resolve(undefined); }).finally(() => clearTimeout(timer));
  });
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}
