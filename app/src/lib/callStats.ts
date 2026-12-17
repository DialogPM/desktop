// Call statistics: a compact summary of how the connection of a one-to-one call was, built
// from the getStats() readings the quality meter takes every 2 s (lib/callAudio.ts). Held in
// memory only (store/callStats.ts keeps the last call's for Settings → Calls → "Call
// statistics"); sent only when the person ticks "Include technical call statistics" in the
// rating of the call. No identifier and no address is ever part of it: numbers, the codecs'
// names, whether the connection was relayed and how the call ended.
// The mobile app builds the same summary (mobile/lib/state/call_stats.dart).

import type { VideoAdaptation } from "./callVideo";

/** How a call ended: we hung up, the peer did, the connection was lost after it was up, or it
 *  never connected. */
export type CallEnd = "local" | "remote" | "dropped" | "failed";

/** The summary (also the `stats` of a rating, see server-rs/src/api/calls.rs CallStats). */
export interface CallSummary {
  v: 1;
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
}

/** Picks what the diagnostics keep out of a getStats() report. */
export function readStats(stats: RTCStatsReport): StatsReading {
  const out: StatsReading = { rtt: null, jitter: null, lost: 0, received: 0, freezes: 0, freezeSeconds: 0, relayed: null, audioCodec: null, videoCodec: null };
  let pairId: string | null = null;
  const candidates = new Map<string, string>();
  const codecs = new Map<string, string>();
  let inVideo: string | null = null;
  stats.forEach((r) => {
    if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
    if (r.type === "local-candidate" || r.type === "remote-candidate") candidates.set(r.id, r.candidateType);
    if (r.type === "codec") codecs.set(r.id, r.mimeType);
  });
  stats.forEach((r) => {
    if (r.type === "inbound-rtp" && r.kind === "audio") {
      out.lost += r.packetsLost ?? 0;
      out.received += r.packetsReceived ?? 0;
      if (typeof r.jitter === "number") out.jitter = Math.max(out.jitter ?? 0, r.jitter);
      out.audioCodec ??= codecName(codecs.get(r.codecId));
    } else if (r.type === "inbound-rtp" && r.kind === "video") {
      out.freezes += r.freezeCount ?? 0;
      out.freezeSeconds += r.totalFreezesDuration ?? 0;
      inVideo ??= codecName(codecs.get(r.codecId));
    } else if (r.type === "outbound-rtp" && r.kind === "video") {
      out.videoCodec ??= codecName(codecs.get(r.codecId));
    } else if (r.type === "remote-inbound-rtp" && r.kind === "audio" && out.rtt === null) {
      if (typeof r.roundTripTime === "number") out.rtt = r.roundTripTime;
    } else if (r.type === "candidate-pair" && (r.id === pairId || (!pairId && r.nominated && r.state === "succeeded"))) {
      if (typeof r.currentRoundTripTime === "number") out.rtt = r.currentRoundTripTime;
      const ends = [candidates.get(r.localCandidateId), candidates.get(r.remoteCandidateId)];
      if (ends.some((c) => c !== undefined)) out.relayed = ends.includes("relay");
    }
  });
  // The codec we send is the one negotiated by our order (lib/callVideo.ts); without our
  // video, the one we receive.
  out.videoCodec ??= inVideo;
  return out;
}

/** Collects the readings of one call and turns them into its summary. */
export class CallDiagnostics {
  private rtt: number[] = [];
  private jitter: number[] = [];
  private loss: number[] = [];
  private lost = 0;
  private received = 0;
  private freezes = 0;
  private freezeSeconds = 0;
  private relayed: boolean | null = null;
  private audioCodec: string | null = null;
  private videoCodec: string | null = null;
  private count = 0;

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
    if (r.relayed !== null) this.relayed = r.relayed || this.relayed === true;
    this.audioCodec = r.audioCodec ?? this.audioCodec;
    this.videoCodec = r.videoCodec ?? this.videoCodec;
    for (const list of [this.rtt, this.jitter, this.loss]) {
      if (list.length > MAX_SAMPLES) list.splice(0, list.length, ...list.filter((_, i) => i % 2 === 0));
    }
  }

  /** `video`: how the video we sent was adapted (lib/callVideo.ts VideoAdapter). */
  summary(connectedMs: number, end: CallEnd, video?: VideoAdaptation): CallSummary {
    return {
      v: 1,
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
  }
}
