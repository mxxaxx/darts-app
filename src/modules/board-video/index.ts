/**
 * Live video of the thrower's board between 2 to 4 phones, peer to peer.
 *
 * Rules this module keeps, because camera scoring uses the same track:
 *  - it never stops, clones or re-constrains the shared camera track
 *  - it downsizes inside the video encoder, and only the current thrower's phone encodes
 */

export interface SignalChannel {
  send(message: unknown): void | Promise<unknown>;
  subscribe(callback: (message: unknown) => void): () => void;
}

/** connecting: setting up. connected: ready. unavailable: no route to that player, so show scores only. left: they turned video off. */
export type PeerStatus = "connecting" | "connected" | "unavailable" | "left";
export type VideoQuality = "normal" | "low" | "paused";

export interface RemoteEvent {
  playerId: string;
  /** null when that player's video has gone. */
  stream: MediaStream | null;
}
export interface StatusEvent {
  playerId: string;
  status: PeerStatus;
}
export interface FlowEvent {
  playerId: string;
  /** Whether pictures are arriving. A connected player with the camera off sends none. */
  flowing: boolean;
}
interface Events {
  remote: RemoteEvent;
  flow: FlowEvent;
  status: StatusEvent;
}

export interface BoardVideoOptions {
  /** The shared camera stream. null means this player only watches. */
  stream: MediaStream | null;
  gameId: string;
  selfId: string;
  signal: SignalChannel;
  /** A list, or a function that fetches one (for relay credentials that expire). */
  iceServers?: RTCIceServer[] | (() => Promise<RTCIceServer[]>);
  /** "relay" forces the relay server. Only for testing. */
  iceTransportPolicy?: RTCIceTransportPolicy;
  /** How long to try before a player's video is called unavailable. */
  connectTimeoutMs?: number;
}

export interface BoardVideo {
  start(): Promise<void>;
  stop(): void;
  /** Call on every turn change. null means nobody is throwing, so nobody sends. */
  setThrower(playerId: string | null): void;
  /** Use "low" or "paused" if scoring falls behind on this phone. */
  setQuality(quality: VideoQuality): void;
  replaceStream(stream: MediaStream | null): void;
  on<K extends keyof Events>(event: K, callback: (value: Events[K]) => void): () => void;
}

type Body =
  | { kind: "hello"; knows: string[] }
  | { kind: "bye" }
  | { kind: "desc"; desc: RTCSessionDescriptionInit }
  | { kind: "ice"; candidates: RTCIceCandidateInit[] }
  | { kind: "restart" };

type Message = Body & {
  gameId: string;
  from: string;
  session: string;
  /** Session of the one phone this is for. Missing means everyone. */
  to?: string;
};

interface Peer {
  id: string;
  session: string;
  pc: RTCPeerConnection;
  offerer: boolean;
  sender: RTCRtpSender | null;
  status: PeerStatus | null;
  pendingIn: RTCIceCandidateInit[];
  pendingOut: RTCIceCandidateInit[];
  flushTimer?: ReturnType<typeof setTimeout>;
  retryTimer?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  /** Runs signalling steps for this peer one at a time. */
  chain: Promise<void>;
  /** Runs encoder changes one at a time, so the last one wins. */
  sendChain: Promise<void>;
  /** Pictures received so far, and when the last one came. */
  frames: number;
  frameAt: number;
  flowing: boolean;
  closed: boolean;
}

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

const MAX_PEERS = 3;
const HELLO_EVERY_MS = 20_000;
const FLOW_STOPPED_MS = 2_500;
const ICE_REFRESH_MS = 60 * 60_000;
const PROFILES = {
  normal: { longEdge: 640, fps: 15, bitrate: 500_000 },
  low: { longEdge: 320, fps: 8, bitrate: 150_000 },
} as const;

export function createBoardVideo(options: BoardVideoOptions): BoardVideo {
  const { gameId, selfId, signal } = options;
  const connectTimeoutMs = options.connectTimeoutMs ?? 20_000;

  let stream = options.stream;
  let thrower: string | null | undefined; // undefined until the app first says who throws
  let quality: VideoQuality = "normal";
  let session = "";
  let running = false;
  let unsubscribe: (() => void) | null = null;
  let helloTimers: ReturnType<typeof setTimeout>[] = [];
  let helloInterval: ReturnType<typeof setInterval> | undefined;
  let flowInterval: ReturnType<typeof setInterval> | undefined;
  let iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  let iceFetchedAt = 0;
  const peers = new Map<string, Peer>();
  const listeners: { [K in keyof Events]: Set<(value: Events[K]) => void> } = {
    remote: new Set(),
    flow: new Set(),
    status: new Set(),
  };

  function emit<K extends keyof Events>(event: K, value: Events[K]) {
    for (const callback of [...listeners[event]]) {
      try {
        callback(value);
      } catch (error) {
        console.error("[board-video] listener failed", error);
      }
    }
  }

  function post(body: Body, to?: string) {
    const message: Message = { ...body, gameId, from: selfId, session, ...(to ? { to } : {}) };
    try {
      Promise.resolve(signal.send(message)).catch((e) => console.warn("[board-video] signal send failed", e));
    } catch (e) {
      console.warn("[board-video] signal send failed", e);
    }
  }

  function hello(to?: string) {
    if (running) post({ kind: "hello", knows: [...peers.values()].map((p) => p.session) }, to);
  }

  async function loadIceServers() {
    if (typeof options.iceServers !== "function") {
      iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
      return;
    }
    if (iceFetchedAt && Date.now() - iceFetchedAt < ICE_REFRESH_MS) return;
    try {
      const fetched = await withTimeout(options.iceServers(), 5_000);
      iceServers = fetched.length ? fetched : DEFAULT_ICE_SERVERS;
      iceFetchedAt = Date.now();
    } catch (error) {
      // Direct connections still work without the relay.
      console.warn("[board-video] no relay credentials, using direct connections only", error);
    }
  }

  function setStatus(peer: Peer, status: PeerStatus) {
    if (peer.status === status) return;
    peer.status = status;
    emit("status", { playerId: peer.id, status });
  }

  function setFlowing(peer: Peer, flowing: boolean) {
    if (peer.flowing === flowing) return;
    peer.flowing = flowing;
    emit("flow", { playerId: peer.id, flowing });
  }

  /** Counted from the connection itself, because a <video> cannot say that nothing is coming. */
  async function checkFlow(peer: Peer) {
    if (peer.pc.connectionState !== "connected") return;
    let frames = peer.frames;
    (await peer.pc.getStats()).forEach((s) => {
      if (s.type === "inbound-rtp" && s.kind === "video") frames = s.framesDecoded ?? s.framesReceived ?? s.packetsReceived ?? 0;
    });
    if (peer.closed) return;
    if (frames !== peer.frames) {
      peer.frames = frames;
      peer.frameAt = Date.now();
      setFlowing(peer, true);
    } else if (Date.now() - peer.frameAt > FLOW_STOPPED_MS) setFlowing(peer, false);
  }

  function videoTrack() {
    return stream?.getVideoTracks().find((t) => t.readyState === "live") ?? null;
  }

  function encoding() {
    const profile = quality === "low" ? PROFILES.low : PROFILES.normal;
    const settings = videoTrack()?.getSettings();
    const longEdge = Math.max(settings?.width ?? 0, settings?.height ?? 0) || 1280;
    const viewers = Math.max(1, peers.size);
    return {
      active: quality !== "paused" && (thrower === undefined || thrower === selfId),
      scaleResolutionDownBy: Math.max(1, longEdge / profile.longEdge),
      maxFramerate: profile.fps,
      // Share the upload between viewers so a team game costs about the same as 1v1.
      maxBitrate: Math.round(Math.max(profile.bitrate / viewers, 120_000)),
    };
  }

  function applySending(peer: Peer) {
    peer.sendChain = peer.sendChain.then(async () => {
      const { sender } = peer;
      if (!sender || peer.closed) return;
      const wanted = encoding();
      const track = videoTrack();
      try {
        const params = sender.getParameters();
        if (!params.encodings?.length) throw new Error("no encodings yet");
        Object.assign(params.encodings[0], wanted);
        await sender.setParameters(params);
        if (sender.track !== track) await sender.replaceTrack(track);
      } catch {
        // Browser refused the encoder settings. Detaching the track still guarantees we only send on our turn.
        if (peer.closed) return;
        await sender.replaceTrack(wanted.active ? track : null).catch(() => {});
      }
    });
  }

  function applySendingToAll() {
    for (const peer of peers.values()) applySending(peer);
  }

  function addPeer(id: string, peerSession: string): Peer | null {
    if (peers.size >= MAX_PEERS) return null;
    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: options.iceTransportPolicy ?? "all",
      bundlePolicy: "max-bundle",
    });
    const peer: Peer = {
      id,
      session: peerSession,
      pc,
      // Exactly one side ever makes offers, so offers can never collide.
      offerer: selfId < id,
      sender: null,
      status: null,
      pendingIn: [],
      pendingOut: [],
      chain: Promise.resolve(),
      sendChain: Promise.resolve(),
      frames: 0,
      frameAt: 0,
      flowing: false,
      closed: false,
    };
    peers.set(id, peer);

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || peer.closed) return;
      peer.pendingOut.push(candidate.toJSON());
      // Batched to save signalling messages.
      peer.flushTimer ??= setTimeout(() => flushCandidates(peer), 100);
    };
    pc.ontrack = ({ track }) => {
      if (!peer.closed) emit("remote", { playerId: id, stream: new MediaStream([track]) });
    };
    pc.onconnectionstatechange = () => onConnectionState(peer);

    setStatus(peer, "connecting");
    armDeadline(peer);
    if (peer.offerer) {
      const transceiver = pc.addTransceiver("video", { direction: "sendrecv", sendEncodings: [encoding()] });
      peer.sender = transceiver.sender;
      preferHardwareCodec(transceiver);
      const track = videoTrack();
      if (track) queue(peer, () => transceiver.sender.replaceTrack(track));
      queue(peer, () => offer(peer, false));
    }
    applySendingToAll(); // the per-viewer bitrate changed
    return peer;
  }

  function removePeer(peer: Peer, status: PeerStatus | null) {
    if (peer.closed) return;
    peer.closed = true;
    clearTimeout(peer.flushTimer);
    clearTimeout(peer.retryTimer);
    clearTimeout(peer.deadline);
    peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close(); // does not stop the shared camera track
    if (peers.get(peer.id) === peer) peers.delete(peer.id);
    setFlowing(peer, false);
    emit("remote", { playerId: peer.id, stream: null });
    if (status) setStatus(peer, status);
  }

  function queue(peer: Peer, step: () => Promise<unknown>) {
    peer.chain = peer.chain.then(async () => {
      if (peer.closed) return;
      try {
        await step();
      } catch (error) {
        if (peer.closed) return;
        console.warn("[board-video] connection step failed", error);
        scheduleRetry(peer, 2_000);
      }
    });
  }

  function flushCandidates(peer: Peer) {
    peer.flushTimer = undefined;
    if (peer.closed || !peer.pendingOut.length) return;
    post({ kind: "ice", candidates: peer.pendingOut.splice(0) }, peer.session);
  }

  async function offer(peer: Peer, iceRestart: boolean) {
    const { pc } = peer;
    // An answer that got lost leaves us waiting. Undo that offer and send a new one.
    if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
    await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
    if (!peer.closed && pc.localDescription) {
      post({ kind: "desc", desc: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } }, peer.session);
    }
  }

  async function onDescription(peer: Peer, desc: RTCSessionDescriptionInit) {
    const { pc } = peer;
    if (desc.type === "answer" && pc.signalingState !== "have-local-offer") return; // late duplicate
    await pc.setRemoteDescription(desc);
    for (const candidate of peer.pendingIn.splice(0)) await addCandidate(peer, candidate);
    if (desc.type === "offer") {
      const transceiver = pc.getTransceivers()[0];
      if (!peer.sender && transceiver) {
        transceiver.direction = "sendrecv";
        preferHardwareCodec(transceiver);
        peer.sender = transceiver.sender;
        await transceiver.sender.replaceTrack(videoTrack());
      }
      await pc.setLocalDescription(await pc.createAnswer());
      if (!peer.closed && pc.localDescription) {
        post({ kind: "desc", desc: { type: "answer", sdp: pc.localDescription.sdp } }, peer.session);
      }
    }
    applySending(peer);
  }

  async function addCandidate(peer: Peer, candidate: RTCIceCandidateInit) {
    try {
      await peer.pc.addIceCandidate(candidate);
    } catch {
      // One unusable address is normal. Others may still work.
    }
  }

  function onConnectionState(peer: Peer) {
    if (peer.closed) return;
    switch (peer.pc.connectionState) {
      case "connected":
        clearTimeout(peer.deadline);
        clearTimeout(peer.retryTimer);
        peer.deadline = peer.retryTimer = undefined;
        setStatus(peer, "connected");
        applySending(peer);
        break;
      case "disconnected":
        // Often a short Wi-Fi blip that heals by itself.
        scheduleRetry(peer, 4_000);
        break;
      case "failed":
        scheduleRetry(peer, 500);
        break;
    }
  }

  function armDeadline(peer: Peer) {
    if (peer.deadline) return;
    peer.deadline = setTimeout(() => {
      peer.deadline = undefined;
      if (!peer.closed && peer.pc.connectionState !== "connected") setStatus(peer, "unavailable");
    }, connectTimeoutMs);
  }

  function scheduleRetry(peer: Peer, delay: number) {
    if (peer.closed || peer.retryTimer) return;
    armDeadline(peer);
    if (peer.status === "connected") setStatus(peer, "connecting");
    // Once a player is unavailable keep trying, but rarely.
    const wait = peer.status === "unavailable" ? 30_000 : delay;
    peer.retryTimer = setTimeout(() => {
      peer.retryTimer = undefined;
      if (!peer.closed && peer.pc.connectionState !== "connected") restart(peer);
    }, wait);
  }

  function restart(peer: Peer) {
    if (!peer.offerer) {
      post({ kind: "restart" }, peer.session);
      scheduleRetry(peer, 8_000);
      return;
    }
    queue(peer, async () => {
      await loadIceServers();
      if (peer.closed) return;
      peer.pc.setConfiguration({ ...peer.pc.getConfiguration(), iceServers });
      await offer(peer, true);
    });
    scheduleRetry(peer, 8_000);
  }

  function onMessage(raw: unknown) {
    const message = raw as Message;
    if (!running || !message || typeof message !== "object") return;
    if (message.gameId !== gameId || message.from === selfId || typeof message.from !== "string") return;
    if (typeof message.session !== "string" || (message.to && message.to !== session)) return;

    let peer = peers.get(message.from);
    if (message.kind === "bye") {
      if (peer?.session === message.session) removePeer(peer, "left");
      return;
    }
    // Only a hello or an offer may open a connection. Anything else from an unknown session is stale.
    const opens = message.kind === "hello" || (message.kind === "desc" && message.desc?.type === "offer");
    if (peer && peer.session !== message.session) {
      if (!opens) return;
      removePeer(peer, null); // they reloaded the page
      peer = undefined;
    }
    if (!peer) {
      if (!opens) return;
      peer = addPeer(message.from, message.session) ?? undefined;
      if (!peer) return;
    }
    const target = peer;

    switch (message.kind) {
      case "hello":
        if (!message.knows?.includes(session)) hello(target.session);
        break;
      case "desc":
        if (message.desc?.type === "offer" && target.offerer) return;
        queue(target, () => onDescription(target, message.desc));
        break;
      case "ice":
        queue(target, async () => {
          for (const candidate of message.candidates ?? []) {
            if (target.pc.remoteDescription) await addCandidate(target, candidate);
            else target.pendingIn.push(candidate);
          }
        });
        break;
      case "restart":
        if (target.offerer && target.pc.connectionState !== "connected") {
          queue(target, () => offer(target, true));
        }
        break;
    }
  }

  /** iPhone freezes the page in the background, which drops connections. */
  function onWake() {
    if (!running || document.visibilityState !== "visible") return;
    hello();
    for (const peer of peers.values()) {
      if (peer.pc.connectionState === "connected") continue;
      clearTimeout(peer.retryTimer);
      peer.retryTimer = undefined;
      if (peer.pc.connectionState !== "new" && peer.pc.connectionState !== "connecting") restart(peer);
    }
  }

  function onPageHide(event: PageTransitionEvent) {
    if (!event.persisted) post({ kind: "bye" });
  }

  return {
    async start() {
      if (running) return;
      running = true;
      const mine = (session = randomId());
      await loadIceServers();
      if (!running || session !== mine) return; // stopped while loading
      unsubscribe = signal.subscribe(onMessage);
      document.addEventListener("visibilitychange", onWake);
      window.addEventListener("online", onWake);
      window.addEventListener("pagehide", onPageHide);
      hello();
      // Repeated in case the channel was not ready or the message was lost.
      helloTimers = [1_500, 5_000].map((ms) => setTimeout(() => hello(), ms));
      helloInterval = setInterval(() => hello(), HELLO_EVERY_MS);
      flowInterval = setInterval(() => {
        // Nobody else sends while this phone's player throws.
        if (thrower !== selfId) for (const peer of peers.values()) checkFlow(peer).catch(() => {});
      }, 500);
    },

    stop() {
      if (!running) return;
      post({ kind: "bye" });
      running = false;
      helloTimers.forEach(clearTimeout);
      clearInterval(helloInterval);
      clearInterval(flowInterval);
      unsubscribe?.();
      unsubscribe = null;
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("online", onWake);
      window.removeEventListener("pagehide", onPageHide);
      for (const peer of [...peers.values()]) removePeer(peer, null);
    },

    setThrower(playerId) {
      if (thrower === playerId) return;
      thrower = playerId;
      applySendingToAll();
    },

    setQuality(next) {
      if (quality === next) return;
      quality = next;
      applySendingToAll();
    },

    replaceStream(next) {
      stream = next;
      applySendingToAll();
    },

    on(event, callback) {
      listeners[event].add(callback);
      return () => void listeners[event].delete(callback);
    },
  };
}

/** Shows a remote stream in a <video>. Muted and inline, so iPhone plays it without a tap or full screen. */
export function attachVideo(element: HTMLVideoElement, stream: MediaStream | null) {
  element.muted = true;
  element.autoplay = true;
  element.playsInline = true;
  element.setAttribute("playsinline", "");
  if (element.srcObject !== stream) element.srcObject = stream;
  if (stream) element.play().catch(() => {}); // autoplay retries when frames arrive
}

/** Minimal shape of a Supabase Realtime channel, so this file needs no dependency. */
interface BroadcastChannelLike {
  send(message: { type: "broadcast"; event: string; payload: unknown }): Promise<unknown>;
  on(type: "broadcast", filter: { event: string }, callback: (message: { payload?: unknown }) => void): unknown;
}

/** Wraps a Supabase Realtime channel. Create it once per channel. */
export function supabaseSignal(channel: BroadcastChannelLike, event = "board-video"): SignalChannel {
  const callbacks = new Set<(message: unknown) => void>();
  channel.on("broadcast", { event }, ({ payload }) => callbacks.forEach((callback) => callback(payload)));
  return {
    send: (payload) => channel.send({ type: "broadcast", event, payload }),
    subscribe(callback) {
      callbacks.add(callback);
      return () => void callbacks.delete(callback);
    },
  };
}

/** iPhones encode H.264 in hardware, which leaves the processor free for scoring. */
function preferHardwareCodec(transceiver: RTCRtpTransceiver) {
  try {
    const codecs = RTCRtpReceiver.getCapabilities("video")?.codecs;
    if (!codecs || !transceiver.setCodecPreferences) return;
    const isH264 = (c: { mimeType: string }) => c.mimeType.toLowerCase() === "video/h264";
    transceiver.setCodecPreferences([...codecs.filter(isH264), ...codecs.filter((c) => !isH264(c))]);
  } catch {
    // The browser's own order still works.
  }
}

function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
