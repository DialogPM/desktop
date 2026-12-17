import { describe, expect, it } from "vitest";
import { AudioBitrate, AUDIO_MAX_BITRATE, AUDIO_MIN_BITRATE, classify, peerBitrateCap, senderBitrates, tuneAudioSdp } from "./callAudio";

const CHROME = [
  "v=0",
  "o=- 1 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 9 0 8 13 110 126",
  "c=IN IP4 0.0.0.0",
  "a=rtpmap:111 opus/48000/2",
  "a=rtcp-fb:111 transport-cc",
  "a=fmtp:111 minptime=10;useinbandfec=0",
  "a=rtpmap:63 red/48000/2",
  "a=fmtp:63 111/111",
  "a=rtpmap:9 G722/8000",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97",
  "a=rtpmap:96 VP8/90000",
  "a=rtpmap:97 red/90000",
  "",
].join("\r\n");

describe("tuneAudioSdp", () => {
  it("prefers RED and turns on Opus FEC in audio only", () => {
    const out = tuneAudioSdp(CHROME);
    expect(out).toContain("m=audio 9 UDP/TLS/RTP/SAVPF 63 111 9 0 8 13 110 126\r\n");
    expect(out).toContain("a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=32000;cbr=1\r\na=ptime:60\r\na=maxptime:120\r\n");
    expect(out).toContain("m=video 9 UDP/TLS/RTP/SAVPF 96 97\r\n");
    expect(out.endsWith("\r\n")).toBe(true);
  });

  it("adds what is missing and leaves SDPs without Opus alone", () => {
    const sdp = "v=0\nm=audio 9 RTP/SAVPF 111 63\na=rtpmap:111 opus/48000/2\na=rtpmap:63 red/48000/2\n";
    const out = tuneAudioSdp(sdp);
    expect(out).toContain("m=audio 9 RTP/SAVPF 63 111\n");
    expect(out).toContain("a=rtpmap:111 opus/48000/2\na=fmtp:111 minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=32000;cbr=1\na=ptime:60\na=maxptime:120\n");
    expect(out).toContain("a=rtpmap:63 red/48000/2\na=fmtp:63 111/111\n");
    const noOpus = "v=0\nm=audio 9 RTP/SAVPF 0\na=rtpmap:0 PCMU/8000\n";
    expect(tuneAudioSdp(noOpus)).toBe(noOpus);
    expect(tuneAudioSdp(tuneAudioSdp(CHROME))).toBe(tuneAudioSdp(CHROME));
  });
});

describe("Opus parameters", () => {
  it("replaces the stack's own values and keeps the parameters it does not set", () => {
    const sdp = "v=0\nm=audio 9 RTP/SAVPF 111\na=rtpmap:111 opus/48000/2\na=fmtp:111 stereo=1;maxaveragebitrate=510000;cbr=0;usedtx=0\na=ptime:20\na=maxptime:40\n";
    const out = tuneAudioSdp(sdp);
    expect(out).toContain("a=fmtp:111 stereo=1;useinbandfec=1;usedtx=1;maxaveragebitrate=32000;cbr=1\na=ptime:60\na=maxptime:120\n");
    expect(out.match(/a=ptime:/g)).toHaveLength(1);
    expect(out.match(/a=maxptime:/g)).toHaveLength(1);
    expect(tuneAudioSdp(out)).toBe(out);
  });
});

describe("bitrate caps", () => {
  it("less data, relay and normal", () => {
    expect(peerBitrateCap("always", false, false)).toBe(300_000);
    expect(peerBitrateCap("mobile", true, false)).toBe(300_000);
    expect(peerBitrateCap("mobile", false, false)).toBe(2_000_000);
    expect(peerBitrateCap("mobile", false, true)).toBe(1_000_000);
    expect(peerBitrateCap("never", true, false)).toBe(2_000_000);
    expect(peerBitrateCap("always", false, true), "less data wins over the relay cap").toBe(300_000);
  });

  it("the voice first, the video senders split the rest", () => {
    expect(senderBitrates(["audio", "video"], { audio: 32_000, total: 300_000 })).toEqual([32_000, 268_000]);
    expect(senderBitrates(["audio", "video", "video"], { audio: 16_000, total: 2_000_000 })).toEqual([16_000, 992_000, 992_000]);
    expect(senderBitrates(["audio"], { audio: 32_000, total: 300_000 })).toEqual([32_000]);
  });

  it("the voice goes down under congestion and back up after 6 s of good connection", () => {
    const a = new AudioBitrate();
    expect(a.update("good", 0)).toBe(AUDIO_MAX_BITRATE);
    expect(a.update("poor", 2_000)).toBe(28_000);
    expect(a.update("poor", 4_000)).toBe(24_000);
    expect(a.update("bad", 6_000)).toBe(AUDIO_MIN_BITRATE);
    expect(a.update("poor", 8_000)).toBe(AUDIO_MIN_BITRATE);
    expect(a.update("good", 10_000)).toBe(AUDIO_MIN_BITRATE);
    expect(a.update("good", 14_000)).toBe(AUDIO_MIN_BITRATE);
    expect(a.update("poor", 15_000), "a weak moment starts the wait again").toBe(AUDIO_MIN_BITRATE);
    expect(a.update("good", 16_000)).toBe(AUDIO_MIN_BITRATE);
    expect(a.update("good", 22_000)).toBe(AUDIO_MAX_BITRATE);
  });
});

describe("classify", () => {
  it("grades loss and round trip", () => {
    expect(classify(0.01, 0.1)).toBe("good");
    expect(classify(0.05, 0.1)).toBe("poor");
    expect(classify(0.2, 0.1)).toBe("bad");
    expect(classify(0, 0.5)).toBe("poor");
    expect(classify(0, null)).toBe("good");
  });
});
