// Call statistics: a compact summary of how the connection of a one-to-one call was, built
// from the getStats() readings the quality meter takes every 2 s (lib/callAudio.ts) and from
// the moments of the call's setup (store/calls.ts). Held in memory only (store/callFeedback.ts
// keeps the last call's for Settings → Calls → "Call statistics"); sent only when "Include
// technical call statistics" is ticked in the rating of the call. No identifier and no address
// is ever part of it: numbers, the codecs' names, how long the call took to connect and each step
// of that, the types of the connection's ends (never their addresses), the type of network, the
// names of the video encoder and decoder, the size of the pictures, the kind of computer and its
// system, and how the call ended.
// The mobile app builds the same summary (mobile/lib/state/call_stats.dart).

import type { VideoAdaptation } from "./callVideo";

/** How a call ended: we hung up, the peer did, the connection was lost after it was up, or it
 *  never connected. */
export type CallEnd = "local" | "remote" | "dropped" | "failed";

/** Which side of the call this device was. */
export type CallRole = "caller" | "callee";
/** Types of the ends of a connection, how a relay is reached, types of network: the server
 *  accepts exactly these. */
export type CandidateType = "host" | "srflx" | "prflx" | "relay";
export type RelayProtocol = "udp" | "tcp" | "tls";
export type NetworkKind = "wifi" | "cellular" | "ethernet" | "other" | "none";
const CANDIDATE_TYPES: readonly CandidateType[] = ["host", "srflx", "prflx", "relay"];
const RELAY_PROTOCOLS: readonly RelayProtocol[] = ["udp", "tcp", "tls"];
const NETWORK_KINDS: readonly NetworkKind[] = ["wifi", "cellular", "ethernet", "other", "none"];

/** Times of the setup are kept up to this (ms); longer is sent as this. */
export const MAX_SETUP_MS = 600_000;
/** Reconnections counted up to this. */
export const MAX_RECONNECTS = 1000;

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  if (typeof v !== "string") return null;
  const s = v.toLowerCase();
  return (allowed as readonly string[]).includes(s) ? (s as T) : null;
}

/** A model or system name as a summary may carry it: only letters, digits, spaces and
 *  `-_.,()/+`, any other character left out, at most `max` characters; null when nothing is
 *  left. */
export function statsLabel(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const kept = v.replace(/[^A-Za-z0-9 \-_.,()/+]/g, "").replace(/ +/g, " ").trim();
  const cut = kept.length > max ? kept.slice(0, max).trim() : kept;
  return cut || null;
}

/** The kind of computer and its system ("Mac", "macOS"; "PC", "Windows 11"). */
export interface CallDevice {
  model?: string | null;
  os?: string | null;
}

/** The summary (also the `stats` of a rating, see server-rs/src/api/calls.rs CallStats). */
export interface CallSummary {
  /** Layout 3 (the core takes out what the server does not know). */
  v: 3;
  /** Connected time (s). */
  duration_s: number;
  /** Round trip (ms): median and 90th percentile; null without a reading. */
  rtt_p50: number | null;
  rtt_p90: number | null;
  /** Jitter of the audio we receive (ms). */
  jitter_p50: number | null;
  jitter_p90: number | null;
  /** Audio packets we receive that were lost (%). */
  loss_p50: number | null;
  loss_p90: number | null;
  /** Video freezes we saw, and how long they lasted in all (s). */
  freezes: number;
  freeze_s: number;
  /** The connection went through a TURN relay (null: unknown). */
  relayed: boolean | null;
  audio_codec: string | null;
  /** The video codec in use (what we send, else what we receive). */
  video_codec: string | null;
  /** Times the video we sent was stepped down (resolution / frame rate) because of the
   *  connection, the lowest step reached (0..3, lib/callVideo.ts) and the time spent reduced (s). */
  video_down: number;
  video_step_max: number;
  video_reduced_s: number;
  end: CallEnd;
  /** Readings taken. */
  samples: number;
  // Layout 2: each one only when known.
  role?: CallRole;
  /** From the start of the call on this side (placed / answer clicked) to connected (ms). */
  setup_ms?: number;
  /** Caller: placed to the peer's answer arriving (ms). */
  ring_ms?: number;
  /** The answer to connected (ms). */
  ice_ms?: number;
  /** Times the connection was lost and came back. */
  reconnects?: number;
  /** The connection in use at the end: straight between the two, or through the relay. */
  path?: "direct" | "relay";
  relay_proto?: RelayProtocol;
  local_cand?: CandidateType;
  remote_cand?: CandidateType;
  net?: NetworkKind;
  net_changed?: boolean;
  device?: string;
  os?: string;
  // Layout 3: each one only when known.
  /** How long the call waited for the list of servers, and for the microphone and camera (ms). */
  ice_fetch_ms?: number;
  media_ms?: number;
  /** From the start of the call on this side (ms): to our first candidate, to the answer, to a
   *  network path being up. */
  first_cand_ms?: number;
  answer_ms?: number;
  ice_up_ms?: number;
  /** Readings in which the processor / the bandwidth held back the video we sent (%). */
  limited_cpu?: number;
  limited_net?: number;
  encoder?: string;
  decoder?: string;
  /** The video sent and received at the end. */
  sent_fps?: number;
  sent_w?: number;
  sent_h?: number;
  recv_fps?: number;
  recv_w?: number;
  recv_h?: number;
  /** Received sound made up to fill gaps (%). */
  concealed?: number;
  /** Audio packets we sent that were lost (%), as the peer reported. */
  loss_out_p50?: number;
  loss_out_p90?: number;
}

/** Codecs a summary may name (the server accepts exactly these). */
const CODECS = ["opus", "red", "pcmu", "pcma", "g722", "vp8", "vp9", "h264", "h265", "av1"];

/** "audio/opus" -> "opus"; a codec not in the list is left out. */
export function codecName(mime: unknown): string | null {
  if (typeof mime !== "string") return null;
  const name = mime.replace(/^(audio|video)\//i, "").toLowerCase();
  return CODECS.includes(name) ? name : null;
}

/** The p-th percentile (0..1) of the values, nearest rank; null when there are none. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[rank];
}

const round = (v: number | null, digits = 0): number | null => {
  if (v === null) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/** At most this many readings are kept (one every 2 s: over an hour); then every other one. */
const MAX_SAMPLES = 2_000;

/** The video sent or received: frames per second and size. */
export interface CallPicture {
  fps: number | null;
  width: number;
  height: number;
}

function pictureOf(r: { framesPerSecond?: number; frameWidth?: number; frameHeight?: number }): CallPicture | null {
  if (!r.frameWidth || !r.frameHeight) return null;
  return { fps: typeof r.framesPerSecond === "number" ? r.framesPerSecond : null, width: r.frameWidth, height: r.frameHeight };
}

/** A reading of getStats() as the diagnostics need it (exported for the tests). */
export interface StatsReading {
  /** Round trip (s). */
  rtt: number | null;
  /** Jitter of the received audio (s). */
  jitter: number | null;
  /** Received audio packets lost and received so far (cumulative). */
  lost: number;
  received: number;
  freezes: number;
  freezeSeconds: number;
  relayed: boolean | null;
  audioCodec: string | null;
  videoCodec: string | null;
  /** Types of the two ends of the connection in use and, when ours is a relay, how we reach
   *  it. Never the addresses. */
  localCandidate: CandidateType | null;
  remoteCandidate: CandidateType | null;
  relayProtocol: RelayProtocol | null;
  /** Share of our audio packets the peer lost since its last report (0..1). */
  outLoss?: number | null;
  /** Received sound made up to fill gaps, and all of it (samples, cumulative). */
  concealed?: number;
  samples?: number;
  /** What holds back the video we send (cpu, bandwidth, none, other); null: we send none. */
  limitedBy?: string | null;
  encoder?: string | null;
  decoder?: string | null;
  sent?: CallPicture | null;
  got?: CallPicture | null;
}

/** Picks what the diagnostics keep out of a getStats() report. */
export function readStats(stats: RTCStatsReport): StatsReading {
  const out: StatsReading = {
    rtt: null,
    jitter: null,
    lost: 0,
    received: 0,
    freezes: 0,
    freezeSeconds: 0,
    relayed: null,
    audioCodec: null,
    videoCodec: null,
    localCandidate: null,
    remoteCandidate: null,
    relayProtocol: null,
  };
  let made = 0;
  let samples = 0;
  let pairId: string | null = null;
  const candidates = new Map<string, string>();
  const relayProtocols = new Map<string, unknown>();
  const codecs = new Map<string, string>();
  let inVideo: string | null = null;
  stats.forEach((r) => {
    if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
    if (r.type === "local-candidate" || r.type === "remote-candidate") candidates.set(r.id, r.candidateType);
    if (r.type === "local-candidate") relayProtocols.set(r.id, r.relayProtocol);
    if (r.type === "codec") codecs.set(r.id, r.mimeType);
  });
  stats.forEach((r) => {
    if (r.type === "inbound-rtp" && r.kind === "audio") {
      out.lost += r.packetsLost ?? 0;
      out.received += r.packetsReceived ?? 0;
      if (typeof r.jitter === "number") out.jitter = Math.max(out.jitter ?? 0, r.jitter);
      out.audioCodec ??= codecName(codecs.get(r.codecId));
      // Silence made up between words is no gap.
      made += Math.max(0, (r.concealedSamples ?? 0) - (r.silentConcealedSamples ?? 0));
      samples += r.totalSamplesReceived ?? 0;
    } else if (r.type === "inbound-rtp" && r.kind === "video") {
      out.freezes += r.freezeCount ?? 0;
      out.freezeSeconds += r.totalFreezesDuration ?? 0;
      inVideo ??= codecName(codecs.get(r.codecId));
      out.decoder ??= statsLabel(r.decoderImplementation, 64);
      out.got ??= pictureOf(r);
    } else if (r.type === "outbound-rtp" && r.kind === "video") {
      out.videoCodec ??= codecName(codecs.get(r.codecId));
      out.encoder ??= statsLabel(r.encoderImplementation, 64);
      out.sent ??= pictureOf(r);
      // A camera that is off keeps its sender, with no picture.
      if (out.sent) out.limitedBy ??= r.qualityLimitationReason ?? null;
    } else if (r.type === "remote-inbound-rtp" && r.kind === "audio") {
      if (out.rtt === null && typeof r.roundTripTime === "number") out.rtt = r.roundTripTime;
      if (typeof r.fractionLost === "number") out.outLoss ??= r.fractionLost;
    } else if (r.type === "candidate-pair" && (r.id === pairId || (!pairId && r.nominated && r.state === "succeeded"))) {
      if (typeof r.currentRoundTripTime === "number") out.rtt = r.currentRoundTripTime;
      const ends = [candidates.get(r.localCandidateId), candidates.get(r.remoteCandidateId)];
      if (ends.some((c) => c !== undefined)) out.relayed = ends.includes("relay");
      out.localCandidate = oneOf(ends[0], CANDIDATE_TYPES);
      out.remoteCandidate = oneOf(ends[1], CANDIDATE_TYPES);
      if (out.localCandidate === "relay") out.relayProtocol = oneOf(relayProtocols.get(r.localCandidateId), RELAY_PROTOCOLS);
    }
  });
  // The codec we send is the one negotiated by our order (lib/callVideo.ts); without our
  // video, the one we receive.
  out.videoCodec ??= inVideo;
  out.concealed = made;
  out.samples = samples;
  return out;
}

/** Collects the readings of one call and turns them into its summary. */
export class CallDiagnostics {
  private rtt: number[] = [];
  private jitter: number[] = [];
  private loss: number[] = [];
  private outLoss: number[] = [];
  private lost = 0;
  private received = 0;
  private freezes = 0;
  private freezeSeconds = 0;
  private relayed: boolean | null = null;
  private audioCodec: string | null = null;
  private videoCodec: string | null = null;
  private count = 0;
  private localCandidate: CandidateType | null = null;
  private remoteCandidate: CandidateType | null = null;
  private relayProtocol: RelayProtocol | null = null;
  private role: CallRole | null = null;
  private startAt: number | null = null;
  private answerAt: number | null = null;
  private ringMs: number | null = null;
  private setupMs: number | null = null;
  private iceMs: number | null = null;
  /** Seen connected at least once. */
  private up = false;
  private down = false;
  private reconnects = 0;
  private net: NetworkKind | null = null;
  private netChanged = false;
  private iceFetchMs: number | null = null;
  private mediaMs: number | null = null;
  private firstCandMs: number | null = null;
  private iceUpMs: number | null = null;
  private videoReadings = 0;
  private byCpu = 0;
  private byNet = 0;
  private concealed = 0;
  private samples = 0;
  private encoder: string | null = null;
  private decoder: string | null = null;
  private sent: CallPicture | null = null;
  private got: CallPicture | null = null;

  /** How long the call waited for the list of servers, and for the microphone and camera (ms). */
  waitedForServers(ms: number): void {
    this.iceFetchMs ??= clampMs(ms);
  }
  waitedForMedia(ms: number): void {
    this.mediaMs ??= clampMs(ms);
  }

  /** Our first candidate came at `at`. The first only, like the next one. */
  candidate(at: number): void {
    this.firstCandMs ??= this.sinceStart(at);
  }

  /** A network path to the peer was up at `at` (the media's keys come after it). */
  iceUp(at: number): void {
    this.iceUpMs ??= this.sinceStart(at);
  }

  private sinceStart(at: number): number | null {
    return this.startAt === null ? null : clampMs(at - this.startAt);
  }

  /** The call starts on this side at `at` (ms): placed (caller) or answer clicked (callee). */
  started(role: CallRole, at: number): void {
    this.role ??= role;
    this.startAt ??= at;
  }

  /** The answer at `at`: the peer's arrived (caller) or ours was sent (callee). The first only. */
  answered(at: number): void {
    if (this.answerAt !== null) return;
    this.answerAt = at;
    if (this.role === "caller" && this.startAt !== null) this.ringMs = clampMs(at - this.startAt);
  }

  /** The connection is up at `at`; after it was lost, it came back. */
  connected(at: number): void {
    if (!this.up) {
      this.up = true;
      if (this.startAt !== null) this.setupMs = clampMs(at - this.startAt);
      if (this.answerAt !== null) this.iceMs = clampMs(at - this.answerAt);
    } else if (this.down && this.reconnects < MAX_RECONNECTS) {
      this.reconnects++;
    }
    this.down = false;
  }

  /** The connection went down (it may come back). */
  disconnected(): void {
    if (this.up) this.down = true;
  }

  /** The network now (anything outside the list is ignored). */
  network(kind: unknown): void {
    const k = oneOf(kind, NETWORK_KINDS);
    if (!k) return;
    if (this.net !== null && this.net !== k) this.netChanged = true;
    this.net = k;
  }

  add(stats: RTCStatsReport): void {
    this.addReading(readStats(stats));
  }

  addReading(r: StatsReading): void {
    this.count++;
    if (r.rtt !== null) this.rtt.push(r.rtt * 1000);
    if (r.jitter !== null) this.jitter.push(r.jitter * 1000);
    const dLost = Math.max(0, r.lost - this.lost);
    const dRecv = Math.max(0, r.received - this.received);
    this.lost = r.lost;
    this.received = r.received;
    if (dLost + dRecv > 0) this.loss.push((dLost / (dLost + dRecv)) * 100);
    // Cumulative counters: a restarted connection may start them over, keep the largest.
    this.freezes = Math.max(this.freezes, r.freezes);
    this.freezeSeconds = Math.max(this.freezeSeconds, r.freezeSeconds);
    this.concealed = Math.max(this.concealed, r.concealed ?? 0);
    this.samples = Math.max(this.samples, r.samples ?? 0);
    if (typeof r.outLoss === "number") this.outLoss.push(Math.min(100, Math.max(0, r.outLoss * 100)));
    if (r.limitedBy) {
      this.videoReadings++;
      if (r.limitedBy === "cpu") this.byCpu++;
      if (r.limitedBy === "bandwidth") this.byNet++;
    }
    this.encoder = r.encoder ?? this.encoder;
    this.decoder = r.decoder ?? this.decoder;
    this.sent = r.sent ?? this.sent;
    this.got = r.got ?? this.got;
    if (r.relayed !== null) this.relayed = r.relayed || this.relayed === true;
    this.audioCodec = r.audioCodec ?? this.audioCodec;
    this.videoCodec = r.videoCodec ?? this.videoCodec;
    if (r.localCandidate || r.remoteCandidate) {
      this.localCandidate = r.localCandidate;
      this.remoteCandidate = r.remoteCandidate;
      this.relayProtocol = r.relayProtocol;
    }
    for (const list of [this.rtt, this.jitter, this.loss, this.outLoss]) {
      if (list.length > MAX_SAMPLES) list.splice(0, list.length, ...list.filter((_, i) => i % 2 === 0));
    }
  }

  /** `video`: how the video we sent was adapted (lib/callVideo.ts VideoAdapter); `device`: the
   *  kind of computer and its system. */
  summary(connectedMs: number, end: CallEnd, video?: VideoAdaptation, device?: CallDevice): CallSummary {
    const s: CallSummary = {
      v: 3,
      duration_s: Math.round(Math.max(0, connectedMs) / 1000),
      rtt_p50: round(percentile(this.rtt, 0.5)),
      rtt_p90: round(percentile(this.rtt, 0.9)),
      jitter_p50: round(percentile(this.jitter, 0.5), 1),
      jitter_p90: round(percentile(this.jitter, 0.9), 1),
      loss_p50: round(percentile(this.loss, 0.5), 2),
      loss_p90: round(percentile(this.loss, 0.9), 2),
      freezes: this.freezes,
      freeze_s: round(this.freezeSeconds, 1) ?? 0,
      relayed: this.relayed,
      audio_codec: this.audioCodec,
      video_codec: this.videoCodec,
      video_down: video?.downs ?? 0,
      video_step_max: video?.deepest ?? 0,
      video_reduced_s: Math.round((video?.reducedMs ?? 0) / 1000),
      end,
      samples: this.count,
    };
    if (this.role) s.role = this.role;
    if (this.setupMs !== null) s.setup_ms = this.setupMs;
    if (this.ringMs !== null) s.ring_ms = this.ringMs;
    if (this.iceMs !== null) s.ice_ms = this.iceMs;
    if (this.up) s.reconnects = this.reconnects;
    if (this.localCandidate || this.remoteCandidate) {
      s.path = this.localCandidate === "relay" || this.remoteCandidate === "relay" ? "relay" : "direct";
    }
    if (this.localCandidate === "relay" && this.relayProtocol) s.relay_proto = this.relayProtocol;
    if (this.localCandidate) s.local_cand = this.localCandidate;
    if (this.remoteCandidate) s.remote_cand = this.remoteCandidate;
    if (this.net) {
      s.net = this.net;
      s.net_changed = this.netChanged;
    }
    const model = statsLabel(device?.model, 64);
    const os = statsLabel(device?.os, 32);
    if (model) s.device = model;
    if (os) s.os = os;
    if (this.iceFetchMs !== null) s.ice_fetch_ms = this.iceFetchMs;
    if (this.mediaMs !== null) s.media_ms = this.mediaMs;
    if (this.firstCandMs !== null) s.first_cand_ms = this.firstCandMs;
    const answer = this.answerAt === null ? null : this.sinceStart(this.answerAt);
    if (answer !== null) s.answer_ms = answer;
    if (this.iceUpMs !== null) s.ice_up_ms = this.iceUpMs;
    if (this.videoReadings > 0) {
      s.limited_cpu = Math.round((this.byCpu / this.videoReadings) * 100);
      s.limited_net = Math.round((this.byNet / this.videoReadings) * 100);
    }
    if (this.encoder) s.encoder = this.encoder;
    if (this.decoder) s.decoder = this.decoder;
    const side = (v: number) => Math.min(16_384, v);
    if (this.sent) {
      if (this.sent.fps !== null) s.sent_fps = Math.min(1000, Math.round(this.sent.fps));
      s.sent_w = side(this.sent.width);
      s.sent_h = side(this.sent.height);
    }
    if (this.got) {
      if (this.got.fps !== null) s.recv_fps = Math.min(1000, Math.round(this.got.fps));
      s.recv_w = side(this.got.width);
      s.recv_h = side(this.got.height);
    }
    if (this.samples > 0) s.concealed = round(Math.min(100, (this.concealed / this.samples) * 100), 2) ?? 0;
    if (this.outLoss.length > 0) {
      s.loss_out_p50 = round(percentile(this.outLoss, 0.5), 2) ?? 0;
      s.loss_out_p90 = round(percentile(this.outLoss, 0.9), 2) ?? 0;
    }
    return s;
  }
}

const clampMs = (ms: number): number => Math.min(MAX_SETUP_MS, Math.max(0, Math.round(ms)));

/**
 * The kind of computer and its system for the summary, from the web view's user agent: "Mac"
 * with "macOS" (the web view does not tell the version), "PC" with "Windows 10" / "Windows 11"
 * (from `platformVersion` when the web view gives it, 13 and up being Windows 11) or "Linux".
 * Generic on purpose: never the computer's name, its owner or a serial.
 */
export function computerOf(ua: string, platformVersion?: string | null): CallDevice {
  if (/Mac OS X|Macintosh/i.test(ua)) return { model: "Mac", os: "macOS" };
  if (/Windows/i.test(ua)) {
    const major = Number.parseInt(platformVersion ?? "", 10);
    const os = Number.isFinite(major) && major > 0 ? (major >= 13 ? "Windows 11" : "Windows 10") : "Windows";
    return { model: "PC", os };
  }
  if (/Linux/i.test(ua)) return { model: "PC", os: "Linux" };
  return {};
}

/** This computer, as computerOf() names it; asked once. */
let computer: Promise<CallDevice> | null = null;
export function thisComputer(): Promise<CallDevice> {
  computer ??= (async () => {
    const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
    let version: string | null = null;
    try {
      // Chromium-based web views (Windows) tell the system's version this way; others do not.
      const data = (navigator as Navigator & { userAgentData?: { getHighEntropyValues?: (h: string[]) => Promise<{ platformVersion?: string }> } }).userAgentData;
      version = (await data?.getHighEntropyValues?.(["platformVersion"]))?.platformVersion ?? null;
    } catch {
      /* unknown */
    }
    return computerOf(ua, version);
  })();
  return computer;
}

/** The type of the network in use, when the web view tells it (most desktop ones do not). */
export function networkKind(): NetworkKind | null {
  const type = (typeof navigator === "undefined" ? undefined : (navigator as Navigator & { connection?: { type?: string } }).connection)?.type;
  if (type === undefined || type === "unknown") return null;
  return oneOf(type, NETWORK_KINDS) ?? "other";
}
