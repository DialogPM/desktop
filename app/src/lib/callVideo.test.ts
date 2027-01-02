import { describe, expect, it } from "vitest";
import { validSdp } from "./callChecks";
import { cameraConstraints, CAMERA_STEPS, captureStepOf, denied, isScreenTrack, platformOf, tuneVideoSdp, VideoAdapter, videoCodecOrder, videoEncoding, type CodecLike } from "./callVideo";

const c = (mime: string, fmtp?: string): CodecLike => ({ mimeType: `video/${mime}`, clockRate: 90000, sdpFmtpLine: fmtp });

// The video codecs a current desktop engine lists (shortened to one of each kind).
const CAPS: CodecLike[] = [
  c("VP8"),
  c("rtx"),
  c("H264", "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f"),
  c("H264", "level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42001f"),
  c("H264", "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640034"),
  c("VP9", "profile-id=0"),
  c("VP9", "profile-id=2"),
  c("AV1", "level-idx=5;profile=0;tier=0"),
  c("H265", "level-id=180;profile-id=1;tier-flag=0;tx-mode=SRST"),
  c("red"),
  c("ulpfec"),
];

const names = (list: CodecLike[]) => list.map((x) => `${x.mimeType.slice(6)}${x.sdpFmtpLine ? ` ${x.sdpFmtpLine.match(/(profile-id|profile-level-id)=\w+/)?.[0] ?? ""}` : ""}`.trim());

describe("videoCodecOrder", () => {
  it("VP9 profile 0 first, then hardware H.264 on Apple / Android, then VP8", () => {
    expect(names(videoCodecOrder(CAPS, "apple"))).toEqual([
      "VP9 profile-id=0",
      "H264 profile-level-id=42001f",
      "H264 profile-level-id=640034",
      "VP8",
      "rtx",
      "red",
      "ulpfec",
    ]);
  });

  it("VP8 before software H.264 on Windows / Linux", () => {
    expect(names(videoCodecOrder(CAPS, "windows")).slice(0, 4)).toEqual(["VP9 profile-id=0", "VP8", "H264 profile-level-id=42001f", "H264 profile-level-id=640034"]);
  });

  it("leaves out AV1, H.265, VP9 profile 2 and H.264 packetization mode 0", () => {
    const out = videoCodecOrder(CAPS, "linux").map((x) => x.sdpFmtpLine ?? x.mimeType);
    expect(out.some((x) => /AV1|H265|profile-id=2|packetization-mode=0/.test(x))).toBe(false);
  });

  it("skips a denied encoder (old Android: no VP9)", () => {
    const ua = "Mozilla/5.0 (Linux; Android 8.1.0; SM-J530F) AppleWebKit/537.36";
    expect(platformOf(ua)).toBe("android");
    expect(denied("vp9", "android", ua)).toBe(true);
    expect(denied("vp9", "android", "Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBe(false);
    expect(names(videoCodecOrder(CAPS, "android", ua))[0]).toBe("H264 profile-level-id=42001f");
  });

  it("never ends up without a picture codec", () => {
    const only = [c("AV1"), c("rtx")];
    expect(videoCodecOrder(only, "apple")).toBe(only);
  });
});

const OFFER = [
  "v=0",
  "o=- 1 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0 1",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "a=setup:actpass",
  "a=fingerprint:sha-256 " + Array(32).fill("AB").join(":"),
  "a=rtpmap:111 opus/48000/2",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103 98 99 35 36 45 46 49 50 116 117 118",
  "a=setup:actpass",
  "a=rtpmap:96 VP8/90000",
  "a=rtcp-fb:96 nack pli",
  "a=rtpmap:97 rtx/90000",
  "a=fmtp:97 apt=96",
  "a=rtpmap:102 H264/90000",
  "a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f",
  "a=rtpmap:103 rtx/90000",
  "a=fmtp:103 apt=102",
  "a=rtpmap:98 VP9/90000",
  "a=fmtp:98 profile-id=0",
  "a=rtpmap:99 rtx/90000",
  "a=fmtp:99 apt=98",
  "a=rtpmap:35 VP9/90000",
  "a=fmtp:35 profile-id=2",
  "a=rtpmap:36 rtx/90000",
  "a=fmtp:36 apt=35",
  "a=rtpmap:45 AV1/90000",
  "a=fmtp:45 level-idx=5;profile=0;tier=0",
  "a=rtpmap:46 rtx/90000",
  "a=fmtp:46 apt=45",
  "a=rtpmap:49 H265/90000",
  "a=fmtp:49 level-id=180;profile-id=1;tier-flag=0;tx-mode=SRST",
  "a=rtpmap:50 rtx/90000",
  "a=fmtp:50 apt=49",
  "a=rtpmap:116 red/90000",
  "a=rtpmap:117 rtx/90000",
  "a=fmtp:117 apt=116",
  "a=rtpmap:118 ulpfec/90000",
  "",
].join("\r\n");

describe("tuneVideoSdp (no setCodecPreferences)", () => {
  it("reorders the video payload types only, keeping every line", () => {
    const out = tuneVideoSdp(OFFER, "apple", "");
    expect(out).toContain("m=video 9 UDP/TLS/RTP/SAVPF 98 102 96 97 103 99 36 46 50 116 117 118 35 45 49\r\n");
    expect(out).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n");
    expect(out.split("\r\n").length).toBe(OFFER.split("\r\n").length);
    expect(tuneVideoSdp(out, "apple", "")).toBe(out);
  });

  it("VP9 / H.264 / AV1 / H.265 formats pass the call checks", () => {
    expect(validSdp(OFFER)).toBe(true);
    expect(validSdp(tuneVideoSdp(OFFER, "windows", ""))).toBe(true);
    // The limits still hold: a third media section is refused.
    expect(validSdp(OFFER + "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n")).toBe(false);
  });
});

describe("VideoAdapter", () => {
  const good = { level: "good" as const, outBitrate: 2_000_000 };
  const poor = { level: "poor" as const, outBitrate: 2_000_000 };
  const big = 2_000_000;

  it("steps down on a bad reading, after two weak ones, and when the bandwidth is short", () => {
    const a = new VideoAdapter(0);
    expect(a.update({ level: "bad", outBitrate: null }, big, 0)).toBe(1);
    expect(a.update(poor, big, 2_000)).toBe(1);
    expect(a.update(poor, big, 4_000)).toBe(2);
    expect(a.reduced).toBe(true);
    const b = new VideoAdapter(0);
    b.update({ level: "good", outBitrate: 300_000 }, big, 0);
    expect(b.update({ level: "good", outBitrate: 300_000 }, big, 2_000)).toBe(1);
    expect(b.update({ level: "good", outBitrate: 300_000 }, big, 4_000)).toBe(1);
    expect(b.update({ level: "good", outBitrate: 300_000 }, big, 6_000)).toBe(2);
  });

  it("goes back up one step at a time, with hysteresis", () => {
    const a = new VideoAdapter(0);
    a.update({ level: "bad", outBitrate: null }, big, 0);
    a.update({ level: "bad", outBitrate: null }, big, 2_000);
    expect(a.step).toBe(2);
    let t = 2_000;
    while (a.step === 2) a.update(good, big, (t += 2_000));
    // Not before HOLD_MS after the last step down, and UP_MS of good readings.
    expect(t - 2_000).toBeGreaterThanOrEqual(VideoAdapter.HOLD_MS);
    const at = t;
    while (a.step === 1) a.update(good, big, (t += 2_000));
    expect(t - at).toBeGreaterThanOrEqual(VideoAdapter.UP_MS);
    expect(a.step).toBe(0);
    expect(a.reduced).toBe(false);
    expect(a.downs).toBe(2);
    expect(a.deepest).toBe(2);
    expect(a.reducedMs).toBeGreaterThan(20_000);
  });

  it("does not go up when the bandwidth has no room for the step above", () => {
    const a = new VideoAdapter(0);
    a.update({ level: "bad", outBitrate: null }, big, 0);
    for (let t = 2_000; t < 60_000; t += 2_000) a.update({ level: "good", outBitrate: CAMERA_STEPS[0].need }, big, t);
    expect(a.step).toBe(1);
  });

  it("'use less data' caps the step without counting as reduced", () => {
    const a = new VideoAdapter(0);
    expect(a.update(good, 268_000, 0)).toBe(2);
    expect(a.reduced).toBe(false);
    expect(a.downs).toBe(0);
    a.update({ level: "bad", outBitrate: null }, 268_000, 2_000);
    expect(a.step).toBe(3);
    expect(a.atBottom).toBe(true);
    expect(a.reduced).toBe(true);
  });

  it("idle time (camera off) is not counted", () => {
    const a = new VideoAdapter(0);
    a.update({ level: "bad", outBitrate: null }, big, 0);
    a.idle();
    a.update(good, big, 100_000);
    expect(a.reducedMs).toBe(0);
  });
});

describe("VideoAdapter and the processor", () => {
  const good = { level: "good" as const, outBitrate: 2_000_000 };
  const big = 2_000_000;
  let t = 0;
  const read = (a: VideoAdapter, cpuLimited: boolean) => a.update({ ...good, cpuLimited }, big, (t += 2_000));
  const down = (a: VideoAdapter) => [read(a, true), read(a, true), read(a, true)];
  /** Readings without it until the step changes; how long that took. */
  const waitUp = (a: VideoAdapter) => {
    const from = t;
    const step = a.step;
    while (a.step === step && t - from < 600_000) read(a, false);
    return t - from;
  };

  it("steps down after three readings in a row, not as a weak connection", () => {
    const a = new VideoAdapter(0);
    expect([read(a, true), read(a, true), read(a, false)]).toEqual([0, 0, 0]);
    expect(down(a)).toEqual([0, 0, 1]);
    expect([a.reduced, a.downs]).toEqual([false, 0]);
    for (let i = 0; i < 20; i++) read(a, true);
    expect(a.step).toBe(2);
  });

  it("goes back up after a while, twice as long when that was too early", () => {
    const a = new VideoAdapter(0);
    down(a);
    expect(waitUp(a)).toBe(VideoAdapter.CPU_UP_MS + 2_000);
    down(a);
    expect(waitUp(a)).toBe(VideoAdapter.CPU_UP_MS * 2 + 2_000);
    for (let i = 0; i < 6; i++) {
      down(a);
      waitUp(a);
    }
    down(a);
    expect(waitUp(a)).toBe(VideoAdapter.CPU_UP_MAX_MS + 2_000);
    expect(a.step).toBe(0);
  });

  it("a smaller camera starts at its own step and goes back to it", () => {
    const a = new VideoAdapter(1);
    expect(read(a, false)).toBe(1);
    expect(down(a)).toEqual([1, 1, 2]);
    waitUp(a);
    expect(a.step).toBe(1);
    const weak = new VideoAdapter(1);
    expect(weak.update({ level: "bad", outBitrate: null }, big, 0)).toBe(2);
    for (let at = 2_000; at < 60_000; at += 2_000) weak.update(good, big, at);
    expect([weak.step, weak.reduced]).toEqual([1, false]);
  });
});

describe("the camera's size", () => {
  it("is smaller where there is little memory or processor", () => {
    expect([captureStepOf(8, 8), captureStepOf(undefined, undefined), captureStepOf(4, 4)]).toEqual([0, 0, 0]);
    expect([captureStepOf(2, 8), captureStepOf(undefined, 2), captureStepOf(1, 4)]).toEqual([1, 1, 2]);
    expect(cameraConstraints(0)).toMatchObject({ width: { ideal: 1280 }, frameRate: { ideal: 30 } });
    expect(cameraConstraints(1)).toMatchObject({ height: { ideal: 480 }, frameRate: { ideal: 24 } });
  });
});

describe("videoEncoding", () => {
  it("counts from the size of the camera, not of a screen", () => {
    expect(videoEncoding(0, false, 1)).toMatchObject({ scaleResolutionDownBy: 1, maxFramerate: 24 });
    expect(videoEncoding(3, false, 2)).toMatchObject({ scaleResolutionDownBy: 2, maxFramerate: 10 });
    expect(videoEncoding(1, true, 1)).toMatchObject({ scaleResolutionDownBy: 1, maxFramerate: 15 });
  });

  it("a screen keeps its resolution, a camera scales down", () => {
    expect(videoEncoding(2, true, 0)).toEqual({ scaleResolutionDownBy: 1, maxFramerate: 5, degradationPreference: "maintain-resolution" });
    expect(videoEncoding(2, false, 0)).toEqual({ scaleResolutionDownBy: 2, maxFramerate: 15, degradationPreference: "balanced" });
    expect(videoEncoding(9, false, 0).scaleResolutionDownBy).toBe(4);
  });

  it("tells a screen track by its content hint", () => {
    expect(isScreenTrack({ kind: "video", contentHint: "detail" } as MediaStreamTrack)).toBe(true);
    expect(isScreenTrack({ kind: "video", contentHint: "" } as MediaStreamTrack)).toBe(false);
  });
});
