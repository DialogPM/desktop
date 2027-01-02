// Call quality on bad networks (1:1 and group calls):
// - tuneAudioSdp: Opus in-band FEC on, and RED (RFC 2198, every packet also carries the previous
//   one) preferred when both sides support it, so lost packets do not cut the voice; Opus DTX
//   asked for, so the other side stops sending full-rate packets while it is silent or muted
//   (a phone's radio rests in the pauses; the listener hears comfort noise); 60 ms packets (fewer
//   headers on the wire, up to 120 ms where the stack allows it), at most 32 kbps, and constant
//   bitrate, so the size of the packets does not follow the speech (encrypted packets whose
//   sizes vary with the words can give away what is said);
// - prioritizeAudio: the voice gets the bandwidth first, video degrades before it; with caps it
//   also sets the senders' maxBitrate (the voice under congestion, "use less data for calls",
//   relayed calls);
// - AudioBitrate: lowers the voice toward 16 kbps while the connection is weak and restores it
//   after a few seconds of good connection;
// - QualityMeter: packet loss / round trip from getStats, for the "weak connection" notice and
//   the automatic camera stop of video calls.
// The mobile app does the same (mobile/lib/state/call_audio.dart).

import type { CallDiagnostics } from "./callStats";
import { isScreenTrack, tuneVideoSdp, codecPreferencesInSdp, videoEncoding } from "./callVideo";

/** Rewrites the audio sections of a local SDP (offer or answer) before it is applied. */
export function tuneAudioSdp(sdp: string): string {
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(eol);
  const out: string[] = [];
  let section: string[] = [];
  const flush = () => {
    out.push(...(section[0]?.startsWith("m=audio") ? tuneAudioSection(section) : section));
    section = [];
  };
  for (const line of lines) {
    if (line.startsWith("m=")) flush();
    section.push(line);
  }
  flush();
  return out.join(eol);
}

function payloadType(section: string[], codec: RegExp): string | null {
  for (const l of section) {
    const m = /^a=rtpmap:(\d+) ([^/]+)\//.exec(l);
    if (m && codec.test(m[2])) return m[1];
  }
  return null;
}

/** Highest Opus bitrate we ask for and send (bits/s); the voice under congestion goes down to
 *  AUDIO_MIN_BITRATE. */
export const AUDIO_MAX_BITRATE = 32_000;
export const AUDIO_MIN_BITRATE = 16_000;

/** The Opus parameters this file sets itself (the others, e.g. stereo, are kept). */
const OURS = /^(useinbandfec|usedtx|maxaveragebitrate|cbr)=/i;
const OPUS_PARAMS = ["useinbandfec=1", "usedtx=1", `maxaveragebitrate=${AUDIO_MAX_BITRATE}`, "cbr=1"];

function tuneAudioSection(section: string[]): string[] {
  const opus = payloadType(section, /^opus$/i);
  if (!opus) return section;
  // Packet time is for the whole section: our values replace any the stack wrote.
  const lines = section.filter((l) => !/^a=(max)?ptime:/.test(l));
  // Opus in-band forward error correction, discontinuous transmission (almost nothing while
  // silent), at most 32 kbps at a constant bitrate: what we ask the other side to send us.
  // Parameters a stack does not know are ignored by it (RFC 7587), so an older peer still talks.
  const fmtp = lines.findIndex((l) => l.startsWith(`a=fmtp:${opus} `));
  let at: number;
  if (fmtp >= 0) {
    const params = lines[fmtp].slice(`a=fmtp:${opus} `.length).split(";").filter((p) => p && !OURS.test(p.trim()));
    lines[fmtp] = `a=fmtp:${opus} ${[...params, ...OPUS_PARAMS].join(";")}`;
    at = fmtp + 1;
  } else {
    const rtpmap = lines.findIndex((l) => l.startsWith(`a=rtpmap:${opus} `));
    lines.splice(rtpmap + 1, 0, `a=fmtp:${opus} ${["minptime=10", ...OPUS_PARAMS].join(";")}`);
    at = rtpmap + 2;
  }
  // 60 ms packets (a stack that cannot keeps its own packet time; up to 120 ms allowed).
  lines.splice(at, 0, "a=ptime:60", "a=maxptime:120");
  // RED first in the codec list: the other side then sends redundant audio to us.
  const red = payloadType(lines, /^red$/i);
  if (red) {
    const parts = lines[0].split(" ");
    const pts = parts.slice(3).filter((p) => p !== red);
    lines[0] = [...parts.slice(0, 3), red, ...pts].join(" ");
    if (!lines.some((l) => l.startsWith(`a=fmtp:${red} `))) {
      const at = lines.findIndex((l) => l.startsWith(`a=rtpmap:${red} `));
      lines.splice(at + 1, 0, `a=fmtp:${red} ${opus}/${opus}`);
    }
  }
  return lines;
}

/** A local description with tuned audio (use it for setLocalDescription and the signal); where
 *  setCodecPreferences is missing, also our video codec order (lib/callVideo.ts). */
export function tuned(d: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  if (!d.sdp) return { type: d.type, sdp: d.sdp };
  const sdp = tuneAudioSdp(d.sdp);
  return { type: d.type, sdp: codecPreferencesInSdp() ? tuneVideoSdp(sdp) : sdp };
}

/** Bitrate limits of one peer connection (bits/s): the voice, and everything we send together. */
export interface SenderCaps {
  audio: number;
  total: number;
}

/** What one peer may get from us in all (bits/s): little with "use less data", less through
 *  the relay (it carries everyone's calls), otherwise enough for good video. */
export const PEER_LOW_BITRATE = 300_000;
export const PEER_RELAY_BITRATE = 1_000_000;
export const PEER_NORMAL_BITRATE = 2_000_000;

/** "Use less data for calls" (the core's call settings, synced to our devices). */
export type LowData = "always" | "mobile" | "never";

/** The total cap for one peer. `cellular`: this device is on mobile data now. */
export function peerBitrateCap(lowData: LowData, cellular: boolean, relayed: boolean): number {
  if (lowData === "always" || (lowData === "mobile" && cellular)) return PEER_LOW_BITRATE;
  return relayed ? PEER_RELAY_BITRATE : PEER_NORMAL_BITRATE;
}

/** maxBitrate of every sender: the voice gets its share first, the video senders (camera,
 *  screen) split the rest. Exported for the tests. */
export function senderBitrates(kinds: string[], caps: SenderCaps): number[] {
  const audio = Math.min(caps.audio, caps.total);
  const videos = kinds.filter((k) => k === "video").length;
  const video = videos ? Math.max(30_000, Math.floor((caps.total - audio * kinds.filter((k) => k === "audio").length) / videos)) : 0;
  return kinds.map((k) => (k === "audio" ? audio : video));
}

const prioritized = new WeakSet<RTCRtpSender>();
/** Senders whose engine refused a degradation preference. */
const noDegradation = new WeakSet<RTCRtpSender>();

/** The bitrate the caps leave for one video sender next to the voice. */
export function videoBudget(caps: SenderCaps): number {
  return senderBitrates(["audio", "video"], caps)[1];
}

/** Voice first: audio senders get high priority, video low (it degrades first). With caps,
 *  also the maxBitrate of each sender (see senderBitrates). With `video`, the video senders'
 *  resolution / frame rate step and degradation preference (lib/callVideo.ts: a screen keeps
 *  its resolution, a camera balances). Changes nothing that is already so. */
export async function prioritizeAudio(pc: RTCPeerConnection, caps?: SenderCaps, video?: { step: number }): Promise<void> {
  const senders = pc.getSenders().filter((x) => x.track?.kind);
  const rates = caps ? senderBitrates(senders.map((x) => x.track?.kind ?? ""), caps) : [];
  for (const [i, sender] of senders.entries()) {
    try {
      const p = sender.getParameters();
      if (!p.encodings?.length) continue;
      const priority: RTCPriorityType = sender.track?.kind === "audio" ? "high" : "low";
      // Always the first time; then only what changed (a browser that does not report a
      // priority back is not asked again every few seconds).
      let changed = !prioritized.has(sender);
      for (const e of p.encodings) {
        if ((e.priority ?? priority) !== priority || (e.networkPriority ?? priority) !== priority) changed = true;
        e.priority = priority;
        e.networkPriority = priority;
        if (caps && e.maxBitrate !== rates[i]) {
          e.maxBitrate = rates[i];
          changed = true;
        }
      }
      const pd = p as RTCRtpSendParameters & { degradationPreference?: string };
      if (video && sender.track?.kind === "video") {
        const v = videoEncoding(video.step, isScreenTrack(sender.track));
        const e = p.encodings[0];
        if (e.scaleResolutionDownBy !== v.scaleResolutionDownBy || e.maxFramerate !== v.maxFramerate) changed = true;
        e.scaleResolutionDownBy = v.scaleResolutionDownBy;
        e.maxFramerate = v.maxFramerate;
        if (!noDegradation.has(sender) && pd.degradationPreference !== v.degradationPreference) {
          pd.degradationPreference = v.degradationPreference;
          changed = true;
        }
      }
      if (changed) {
        try {
          await sender.setParameters(p);
        } catch (e) {
          // An engine that refuses the degradation preference: without it.
          if (pd.degradationPreference === undefined || noDegradation.has(sender)) throw e;
          noDegradation.add(sender);
          delete pd.degradationPreference;
          await sender.setParameters(p);
        }
      }
      prioritized.add(sender);
    } catch (e) {
      console.debug("call priority", e);
    }
  }
}

/** The voice's bitrate from the quality readings: down while the connection is weak (at once
 *  to the minimum when it is bad), back up to the maximum only after RESTORE_MS of good. */
export class AudioBitrate {
  static readonly STEP = 4_000;
  static readonly RESTORE_MS = 6_000;
  bitrate = AUDIO_MAX_BITRATE;
  private goodSince: number | null = null;

  /** One reading; returns the bitrate to send the voice with. */
  update(level: QualityLevel, now = Date.now()): number {
    if (level === "bad") {
      this.bitrate = AUDIO_MIN_BITRATE;
      this.goodSince = null;
    } else if (level === "poor") {
      this.bitrate = Math.max(AUDIO_MIN_BITRATE, this.bitrate - AudioBitrate.STEP);
      this.goodSince = null;
    } else if (this.bitrate < AUDIO_MAX_BITRATE) {
      this.goodSince ??= now;
      if (now - this.goodSince >= AudioBitrate.RESTORE_MS) {
        this.bitrate = AUDIO_MAX_BITRATE;
        this.goodSince = null;
      }
    }
    return this.bitrate;
  }
}

/** This device is on mobile data (browsers that tell; desktops never are). */
export function onCellular(): boolean {
  const c = (navigator as Navigator & { connection?: { type?: string } }).connection;
  return c?.type === "cellular";
}

export type QualityLevel = "good" | "poor" | "bad";

export interface Quality {
  level: QualityLevel;
  /** Whose connection looks weak: ours (what we send is lost), the peer's, or unknown. */
  who: "me" | "peer" | null;
  /** Estimated bandwidth we can send with (bits/s), when known. */
  outBitrate: number | null;
  /** The connection in use goes through a TURN relay (either end). */
  relayed: boolean;
  /** The processor holds back the video we send. */
  cpuLimited: boolean;
}

/** Turns successive getStats() samples into a smoothed quality reading. */
export class QualityMeter {
  private lost = 0;
  private received = 0;
  private pending: QualityLevel = "good";
  private pendingCount = 0;
  private level: QualityLevel = "good";

  /** `diag`: also gets the reading (the call's statistics, lib/callStats.ts). */
  async sample(pc: RTCPeerConnection, diag?: CallDiagnostics): Promise<Quality> {
    const stats = await pc.getStats();
    diag?.add(stats);
    let lost = 0;
    let received = 0;
    let outLoss = 0;
    let rtt: number | null = null;
    let outBitrate: number | null = null;
    let pairId: string | null = null;
    const relayIds = new Set<string>();
    let pairEnds: string[] = [];
    let cpuLimited = false;
    stats.forEach((r) => {
      if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
      if ((r.type === "local-candidate" || r.type === "remote-candidate") && r.candidateType === "relay") relayIds.add(r.id);
    });
    stats.forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        lost += r.packetsLost ?? 0;
        received += r.packetsReceived ?? 0;
      } else if (r.type === "remote-inbound-rtp" && r.kind === "audio") {
        outLoss = Math.max(outLoss, r.fractionLost ?? 0);
        if (typeof r.roundTripTime === "number") rtt = r.roundTripTime;
      } else if (r.type === "outbound-rtp" && r.kind === "video") {
        if (r.qualityLimitationReason === "cpu") cpuLimited = true;
      } else if (r.type === "candidate-pair" && (r.id === pairId || (!pairId && r.nominated && r.state === "succeeded"))) {
        if (typeof r.currentRoundTripTime === "number") rtt = r.currentRoundTripTime;
        if (typeof r.availableOutgoingBitrate === "number") outBitrate = r.availableOutgoingBitrate;
        pairEnds = [r.localCandidateId, r.remoteCandidateId];
      }
    });
    const dLost = Math.max(0, lost - this.lost);
    const dRecv = Math.max(0, received - this.received);
    this.lost = lost;
    this.received = received;
    const inLoss = dLost + dRecv > 0 ? dLost / (dLost + dRecv) : 0;
    const raw = classify(Math.max(inLoss, outLoss), rtt);
    // Two samples in a row before the shown level changes (no flicker).
    if (raw === this.pending) this.pendingCount++;
    else {
      this.pending = raw;
      this.pendingCount = 1;
    }
    if (this.pendingCount >= 2) this.level = raw;
    let who: Quality["who"] = null;
    if (outLoss > 0.03 && outLoss >= inLoss * 1.5) who = "me";
    else if (inLoss > 0.03) who = "peer";
    return { level: this.level, who, outBitrate, relayed: pairEnds.some((id) => relayIds.has(id)), cpuLimited };
  }
}

export function classify(loss: number, rtt: number | null): QualityLevel {
  const r = rtt ?? 0;
  if (loss > 0.1 || r > 0.7) return "bad";
  if (loss > 0.03 || r > 0.4) return "poor";
  return "good";
}

/** Below this sending bandwidth a video call stops our camera, so the voice stays clear. */
export const VIDEO_MIN_BITRATE = 120_000;
