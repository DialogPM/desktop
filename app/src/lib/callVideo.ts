// Video in calls (1:1 and group calls), next to lib/callAudio.ts:
// - videoCodecOrder / preferVideoCodecs: which video codecs we offer and answer, best first.
//   VP9 (profile 0) when both sides have it: about a third less bitrate than VP8 for the same
//   picture, and every engine we run on encodes it in real time. Then H.264 where a hardware
//   encoder is all but certain (Apple, Android: VideoToolbox / MediaCodec, cool and cheap on
//   the battery), then VP8 (every WebRTC stack has it), then H.264 in software elsewhere.
//   Each side orders its own offer or answer this way, so the codec that is used is the best
//   one both have (a side without VP9, or that has it on its denylist, simply does not list it).
//   AV1 is left out: few of the devices we run on decode it in hardware (recent Apple and
//   graphics chips only) and its software encoder costs several times VP9's processor time,
//   which a laptop or phone pays for the whole call; the gain does not cover that today.
//   H.265 and the other VP9 profiles are left out too (no common hardware support, and every
//   codec we drop makes the description smaller: it must stay under 16 KB, lib/callChecks.ts).
//   Where setCodecPreferences is missing the same order is written into the local description.
// - VIDEO_CODEC_DENYLIST: encoders known to misbehave on some devices, by platform / user agent.
// - VideoAdapter: steps the video we send down (resolution, frame rate) while the connection is
//   weak, before the camera is stopped (store/calls.ts), and back up with hysteresis.
// The mobile app does the same (mobile/lib/state/call_video.dart).

import type { Quality } from "./callAudio";

export type Platform = "apple" | "android" | "windows" | "linux" | "other";

/** The platform from a user agent (desktop webviews and browsers). */
export function platformOf(ua: string): Platform {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua)) return "apple";
  if (/Windows/i.test(ua)) return "windows";
  if (/Linux|X11|CrOS/i.test(ua)) return "linux";
  return "other";
}

/** A codec as RTCRtpReceiver.getCapabilities lists it. */
export interface CodecLike {
  mimeType: string;
  clockRate: number;
  channels?: number;
  sdpFmtpLine?: string;
}

/** An encoder not to use: the codec (lower case, e.g. "vp9"), where (platform and/or user
 *  agent; both when both are given), and why. */
export interface DenyRule {
  codec: string;
  platform?: Platform;
  ua?: RegExp;
  reason: string;
}

/** Known-bad video encoders. Add a line when a device class turns out to fail with a codec;
 *  that device then neither offers nor accepts it, and the call uses the next one. */
export const VIDEO_CODEC_DENYLIST: DenyRule[] = [
  { codec: "vp9", platform: "android", ua: /Android [4-8]\b/, reason: "older Android: software VP9 encoder too slow, video lags" },
];

export function denied(codec: string, platform: Platform, ua: string, rules: DenyRule[] = VIDEO_CODEC_DENYLIST): boolean {
  return rules.some((r) => r.codec === codec && (!r.platform || r.platform === platform) && (!r.ua || r.ua.test(ua)) && !!(r.platform || r.ua));
}

/** H.264 in hardware is all but certain here (VideoToolbox, MediaCodec). */
export function hardwareH264(platform: Platform): boolean {
  return platform === "apple" || platform === "android";
}

const fmtp = (line: string | undefined, key: string): string | null => {
  for (const p of (line ?? "").split(";")) {
    const [k, v] = p.trim().split("=");
    if (k?.toLowerCase() === key) return v ?? "";
  }
  return null;
};

/** Codecs that are not a picture format (retransmission, redundancy, error correction). */
const HELPERS = ["rtx", "red", "ulpfec", "flexfec-03"];

/** The rank of a codec (lower: preferred), or null to leave it out. */
function rank(c: CodecLike, platform: Platform, ua: string): number | null {
  const name = c.mimeType.replace(/^video\//i, "").toLowerCase();
  if (HELPERS.includes(name)) return 10;
  if (denied(name, platform, ua)) return null;
  switch (name) {
    case "vp9": {
      const profile = fmtp(c.sdpFmtpLine, "profile-id");
      return profile === null || profile === "0" ? 0 : null;
    }
    case "h264":
      // Packetization mode 1 only (mode 0 cannot carry a large frame in pieces).
      if (fmtp(c.sdpFmtpLine, "packetization-mode") !== "1") return null;
      return hardwareH264(platform) ? 1 : 3;
    case "vp8":
      return 2;
    default:
      return null;
  }
}

/** The codecs in our order (stable within a rank: the engine's own order of H.264 profiles is
 *  kept). Never empty of picture codecs: if everything would be left out, the list as given. */
export function videoCodecOrder<T extends CodecLike>(codecs: T[], platform: Platform, ua = ""): T[] {
  const ranked = codecs.map((c, i) => ({ c, i, r: rank(c, platform, ua) })).filter((x) => x.r !== null) as { c: T; i: number; r: number }[];
  if (!ranked.some((x) => x.r < 10)) return codecs;
  return ranked.sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c);
}

const ua = () => (typeof navigator === "undefined" ? "" : navigator.userAgent);

/** setCodecPreferences failed or does not exist: the order goes into the SDP (tuneVideoSdp). */
let sdpFallback = typeof RTCRtpTransceiver === "undefined" || !("setCodecPreferences" in RTCRtpTransceiver.prototype);

export function codecPreferencesInSdp(): boolean {
  return sdpFallback;
}

/** Sets our codec order on every video section of `pc`. Call before createOffer, and before
 *  createAnswer (after setRemoteDescription, when the sections exist). */
export function preferVideoCodecs(pc: RTCPeerConnection): void {
  if (sdpFallback) return;
  const caps = (RTCRtpReceiver.getCapabilities?.("video") ?? RTCRtpSender.getCapabilities?.("video"))?.codecs;
  if (!caps?.length) return;
  const order = videoCodecOrder(caps, platformOf(ua()), ua());
  for (const t of pc.getTransceivers()) {
    if (t.receiver.track?.kind !== "video" || t.currentDirection === "stopped") continue;
    try {
      t.setCodecPreferences(order);
    } catch (e) {
      console.debug("video codec preferences", e);
      sdpFallback = true;
    }
  }
}

/** The same order written into the video section of a local description (fallback). Only the
 *  order of the payload types changes; nothing is removed. */
export function tuneVideoSdp(sdp: string, platform: Platform = platformOf(ua()), agent = ua()): string {
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(eol);
  const start = lines.findIndex((l) => l.startsWith("m=video "));
  if (start < 0) return sdp;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("m="));
  if (end < 0) end = lines.length;
  const section = lines.slice(start, end);
  const codecs = new Map<string, CodecLike & { pt: string }>();
  for (const l of section) {
    const m = /^a=rtpmap:(\d+) ([^/]+)\/(\d+)/.exec(l);
    if (m) codecs.set(m[1], { pt: m[1], mimeType: `video/${m[2]}`, clockRate: Number(m[3]) });
  }
  for (const l of section) {
    const m = /^a=fmtp:(\d+) (.*)$/.exec(l);
    const c = m && codecs.get(m[1]);
    if (c) c.sdpFmtpLine = m[2];
  }
  const parts = section[0].split(" ");
  const pts = parts.slice(3);
  const known = pts.map((pt) => codecs.get(pt)).filter((c): c is CodecLike & { pt: string } => !!c);
  const ordered = videoCodecOrder(known, platform, agent);
  // Left out by the order (denied, AV1...): kept, at the end, so nothing the stack wrote is lost.
  const rest = pts.filter((pt) => !ordered.some((c) => c.pt === pt));
  section[0] = [...parts.slice(0, 3), ...ordered.map((c) => c.pt), ...rest].join(" ");
  return [...lines.slice(0, start), ...section, ...lines.slice(end)].join(eol);
}

// --- adaptation -------------------------------------------------------------------------

/** One step of the video we send: resolution divided by `scale`, at most `fps` frames per
 *  second; `need`: the sending bandwidth (bits/s) under which it is too much. */
export interface VideoStep {
  scale: number;
  fps: number;
  need: number;
}

/** The camera, best first. Below the last step the camera is stopped (store/calls.ts,
 *  VIDEO_MIN_BITRATE). 720p30 -> 480p24 -> 360p15 -> 180p10. */
export const CAMERA_STEPS: VideoStep[] = [
  { scale: 1, fps: 30, need: 600_000 },
  { scale: 1.5, fps: 24, need: 350_000 },
  { scale: 2, fps: 15, need: 180_000 },
  { scale: 4, fps: 10, need: 0 },
];

/** A shared screen keeps its resolution (text must stay readable) and loses frames instead. */
export const SCREEN_FPS = [15, 10, 5, 2];

/** The step this device's camera is opened at: 720p30, or smaller where the browser says it has
 *  little memory (a cheap phone or tablet with the web client; desktop web views have more, or do
 *  not say) or only two processor threads. The steps above it do not exist there. */
export function captureStepOf(memoryGb: number | undefined, threads: number | undefined): number {
  if (memoryGb !== undefined && memoryGb <= 1) return 2;
  return (memoryGb !== undefined && memoryGb <= 2) || (threads !== undefined && threads <= 2) ? 1 : 0;
}

export const CAPTURE_STEP =
  typeof navigator === "undefined" ? 0 : captureStepOf((navigator as Navigator & { deviceMemory?: number }).deviceMemory, navigator.hardwareConcurrency || undefined);

/** The camera as getUserMedia is asked for it. */
export function cameraConstraints(step = CAPTURE_STEP): MediaTrackConstraints {
  const [width, height, frameRate] = [[1280, 720, 30], [854, 480, 24], [640, 360, 15]][step];
  return { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate }, facingMode: "user" };
}

/** How a video sender is set at a step (encodings[0] and the degradation preference). The camera's
 *  picture is already smaller by the step of `capture`; a screen is captured whole everywhere. */
export function videoEncoding(step: number, screen: boolean, capture = CAPTURE_STEP): { scaleResolutionDownBy: number; maxFramerate: number; degradationPreference: RTCDegradationPreferenceLike } {
  const i = Math.max(0, Math.min(CAMERA_STEPS.length - 1, step));
  return screen
    ? { scaleResolutionDownBy: 1, maxFramerate: SCREEN_FPS[Math.max(0, i - capture)], degradationPreference: "maintain-resolution" }
    : { scaleResolutionDownBy: CAMERA_STEPS[Math.max(i, capture)].scale / CAMERA_STEPS[capture].scale, maxFramerate: CAMERA_STEPS[Math.max(i, capture)].fps, degradationPreference: "balanced" };
}

export type RTCDegradationPreferenceLike = "balanced" | "maintain-framerate" | "maintain-resolution";

/** A video track that is a shared screen (we set its contentHint when sharing starts). */
export function isScreenTrack(track: MediaStreamTrack | null | undefined): boolean {
  return track?.kind === "video" && (track.contentHint === "detail" || track.contentHint === "text");
}

/** What a call's statistics keep of the adaptation (lib/callStats.ts). */
export interface VideoAdaptation {
  /** Times the video was stepped down because of the connection. */
  downs: number;
  /** The lowest step reached (0: never reduced). */
  deepest: number;
  /** Time spent reduced by the connection (ms). */
  reducedMs: number;
}

/** The step of the video we send, from the quality readings (one every 2 s):
 *  - down one step at once on a bad reading, after two in a row when weak or when the
 *    bandwidth is under what the current step needs;
 *  - up one step only after UP_MS of good readings with room for the step above (25% more
 *    than it needs), and never within HOLD_MS of the last step down (no seesaw);
 *  - never above what "use less data for calls" / the relay leave for video (`budget`): that
 *    floor is a setting, not the connection, and does not count as reduced; nor above the step
 *    the camera was opened at.
 *  Apart from that, the processor: down one step after CPU_READINGS readings in a row in which it
 *  held the encoder back (never to the last step: the engine makes the picture smaller by itself
 *  too), up one after CPU_UP_MS without any. When a step up brings it back within that time, the
 *  next one waits twice as long, up to CPU_UP_MAX_MS. */
export class VideoAdapter implements VideoAdaptation {
  static readonly UP_MS = 10_000;
  static readonly HOLD_MS = 15_000;
  static readonly CPU_READINGS = 3;
  static readonly CPU_UP_MS = 30_000;
  static readonly CPU_UP_MAX_MS = 240_000;
  static readonly LAST = CAMERA_STEPS.length - 1;
  /** Step from the connection (0: full quality). */
  net = 0;
  /** Step from the bandwidth cap (settings, relay). */
  floor = 0;
  /** Step from the processor. */
  cpu = 0;
  private cpuHigh = 0;
  private cpuWait = VideoAdapter.CPU_UP_MS;
  private cpuFreeSince: number | null = null;
  private cpuUpAt = -Infinity;
  downs = 0;
  deepest = 0;
  reducedMs = 0;
  private weak = 0;
  private goodSince: number | null = null;
  private lastDown = -Infinity;
  private lastAt: number | null = null;

  /** `base`: the step the camera is opened at. */
  constructor(readonly base = CAPTURE_STEP) {}

  /** The step to send at. */
  get step(): number {
    return Math.max(this.base, this.net, this.floor, this.cpu);
  }

  /** Reduced because of the connection (the notice shows). */
  get reduced(): boolean {
    return this.net > Math.max(this.base, this.floor);
  }

  /** Nothing lower to step down to: next is stopping the camera. */
  get atBottom(): boolean {
    return this.step >= VideoAdapter.LAST;
  }

  /** We send no video now (camera off): the time until it is back does not count as reduced. */
  idle(): void {
    this.lastAt = null;
    this.weak = 0;
    this.goodSince = null;
    this.cpuHigh = 0;
    this.cpuFreeSince = null;
  }

  private updateCpu(limited: boolean, now: number): void {
    if (limited) {
      this.cpuFreeSince = null;
      if (++this.cpuHigh < VideoAdapter.CPU_READINGS) return;
      this.cpuHigh = 0;
      if (this.step >= VideoAdapter.LAST - 1) return;
      const again = now - this.cpuUpAt < this.cpuWait;
      this.cpuWait = again ? Math.min(this.cpuWait * 2, VideoAdapter.CPU_UP_MAX_MS) : VideoAdapter.CPU_UP_MS;
      this.cpuUpAt = -Infinity;
      this.cpu = this.step + 1;
      return;
    }
    this.cpuHigh = 0;
    if (this.cpu === 0) return;
    this.cpuFreeSince ??= now;
    if (now - this.cpuFreeSince < this.cpuWait) return;
    // A step the camera does not have is no step up.
    this.cpu = this.cpu - 1 > this.base ? this.cpu - 1 : 0;
    this.cpuUpAt = now;
    this.cpuFreeSince = now;
  }

  /** One reading. `budget`: bits/s the caps leave for this video sender. Returns the step. */
  update(q: Pick<Quality, "level" | "outBitrate"> & { cpuLimited?: boolean }, budget: number, now = Date.now()): number {
    if (this.lastAt !== null && this.reduced) this.reducedMs += Math.max(0, now - this.lastAt);
    this.lastAt = now;
    this.floor = CAMERA_STEPS.findIndex((s) => s.need <= budget);
    if (this.floor < 0) this.floor = VideoAdapter.LAST;
    this.updateCpu(q.cpuLimited === true, now);
    const need = CAMERA_STEPS[this.step].need;
    const short = q.outBitrate !== null && q.outBitrate < need;
    if (q.level === "bad" || ((q.level === "poor" || short) && ++this.weak >= 2)) {
      this.weak = 0;
      this.goodSince = null;
      if (this.step < VideoAdapter.LAST) {
        this.net = this.step + 1;
        this.downs++;
        this.deepest = Math.max(this.deepest, this.net);
        this.lastDown = now;
      }
      return this.step;
    }
    if (q.level !== "poor" && !short) this.weak = 0;
    const above = CAMERA_STEPS[Math.max(0, this.net - 1)].need * 1.25;
    if (this.net > 0 && q.level === "good" && (q.outBitrate === null || q.outBitrate >= above)) {
      this.goodSince ??= now;
      if (now - this.goodSince >= VideoAdapter.UP_MS && now - this.lastDown >= VideoAdapter.HOLD_MS) {
        this.net = this.net - 1 > this.base ? this.net - 1 : 0;
        this.goodSince = now;
      }
    } else {
      this.goodSince = null;
    }
    return this.step;
  }
}
