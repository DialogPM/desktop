import { describe, expect, it } from "vitest";
import { CallDiagnostics, codecName, computerOf, MAX_SETUP_MS, percentile, readStats, statsLabel, type StatsReading } from "./callStats";

const reading = (r: Partial<StatsReading>): StatsReading => ({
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
  ...r,
});

/** A getStats() report from plain entries. */
function report(entries: Record<string, unknown>[]): RTCStatsReport {
  const m = new Map(entries.map((e) => [e.id as string, e]));
  return m as unknown as RTCStatsReport;
}

describe("call statistics", () => {
  it("percentiles by nearest rank", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([30, 10, 20], 0.5)).toBe(20);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([5], 0.9)).toBe(5);
  });

  it("keeps only known codec names", () => {
    expect(codecName("audio/opus")).toBe("opus");
    expect(codecName("video/VP8")).toBe("vp8");
    expect(codecName("audio/speex")).toBeNull();
    expect(codecName(undefined)).toBeNull();
  });

  it("summarizes the readings of a call", () => {
    const d = new CallDiagnostics();
    d.addReading(reading({ rtt: 0.05, jitter: 0.01, lost: 0, received: 100, relayed: false, audioCodec: "opus" }));
    d.addReading(reading({ rtt: 0.1, jitter: 0.02, lost: 10, received: 190, relayed: true, videoCodec: "vp8", freezes: 2, freezeSeconds: 1.26 }));
    d.addReading(reading({ rtt: 0.3, jitter: 0.03, lost: 10, received: 290 }));
    const s = d.summary(95_400, "dropped", { downs: 2, deepest: 2, reducedMs: 12_400 });
    expect(s).toMatchObject({
      v: 3,
      duration_s: 95,
      rtt_p50: 100,
      rtt_p90: 300,
      jitter_p50: 20,
      loss_p90: 10,
      freezes: 2,
      freeze_s: 1.3,
      relayed: true,
      audio_codec: "opus",
      video_codec: "vp8",
      video_down: 2,
      video_step_max: 2,
      video_reduced_s: 12,
      end: "dropped",
      samples: 3,
    });
    // Nothing that could identify the call or an address.
    expect(Object.keys(s).sort()).toEqual(
      ["audio_codec", "duration_s", "end", "freeze_s", "freezes", "jitter_p50", "jitter_p90", "loss_p50", "loss_p90", "relayed", "rtt_p50", "rtt_p90", "samples", "v", "video_codec", "video_down", "video_reduced_s", "video_step_max"].sort(),
    );
  });

  it("an empty call has no readings", () => {
    expect(new CallDiagnostics().summary(0, "failed")).toMatchObject({ rtt_p50: null, loss_p90: null, relayed: null, samples: 0, end: "failed" });
  });

  it("reads a getStats report", () => {
    const r = readStats(
      report([
        { id: "T", type: "transport", selectedCandidatePairId: "P" },
        { id: "L", type: "local-candidate", candidateType: "relay", address: "192.0.2.1" },
        { id: "R", type: "remote-candidate", candidateType: "srflx" },
        { id: "P", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R", currentRoundTripTime: 0.08 },
        { id: "C", type: "codec", mimeType: "audio/opus" },
        { id: "A", type: "inbound-rtp", kind: "audio", codecId: "C", packetsLost: 3, packetsReceived: 97, jitter: 0.012 },
        { id: "V", type: "inbound-rtp", kind: "video", freezeCount: 1, totalFreezesDuration: 0.5 },
      ]),
    );
    expect(r).toMatchObject({
      rtt: 0.08,
      jitter: 0.012,
      lost: 3,
      received: 97,
      freezes: 1,
      freezeSeconds: 0.5,
      relayed: true,
      audioCodec: "opus",
      videoCodec: null,
      localCandidate: "relay",
      remoteCandidate: "srflx",
      relayProtocol: null,
    });
  });

  it("names the types of the connection in use, never its addresses", () => {
    const r = readStats(
      report([
        { id: "T", type: "transport", selectedCandidatePairId: "P" },
        { id: "L", type: "local-candidate", candidateType: "relay", relayProtocol: "tls", address: "192.0.2.1", port: 3478 },
        { id: "R", type: "remote-candidate", candidateType: "prflx", address: "198.51.100.7" },
        { id: "P", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R" },
      ]),
    );
    const d = new CallDiagnostics();
    d.addReading(r);
    const s = d.summary(1000, "local");
    expect(s).toMatchObject({ path: "relay", relay_proto: "tls", local_cand: "relay", remote_cand: "prflx" });
    expect(JSON.stringify(s)).not.toMatch(/192\.0\.2|198\.51/);
    // Direct: no relay protocol; an unknown type is left out.
    const direct = new CallDiagnostics();
    direct.addReading(
      readStats(
        report([
          { id: "L", type: "local-candidate", candidateType: "host", relayProtocol: "udp" },
          { id: "R", type: "remote-candidate", candidateType: "weird" },
          { id: "P", type: "candidate-pair", localCandidateId: "L", remoteCandidateId: "R", nominated: true, state: "succeeded" },
        ]),
      ),
    );
    const ds = direct.summary(1000, "local");
    expect(ds.path).toBe("direct");
    expect(ds.local_cand).toBe("host");
    expect("relay_proto" in ds).toBe(false);
    expect("remote_cand" in ds).toBe(false);
  });

  it("times the setup of the call, as the caller", () => {
    const t0 = 1_800_000_000_000;
    const d = new CallDiagnostics();
    d.started("caller", t0);
    d.network("wifi");
    d.answered(t0 + 4000);
    d.answered(t0 + 9000); // an ICE restart's answer: not the call's
    d.connected(t0 + 5200);
    d.disconnected();
    d.disconnected();
    d.connected(t0 + 9000);
    d.network("cellular");
    d.disconnected();
    d.connected(t0 + 12_000);
    const s = d.summary(30_000, "local", undefined, { model: "Mac", os: "macOS" });
    expect(s).toMatchObject({
      v: 3,
      role: "caller",
      ring_ms: 4000,
      setup_ms: 5200,
      ice_ms: 1200,
      reconnects: 2,
      net: "cellular",
      net_changed: true,
      device: "Mac",
      os: "macOS",
    });
  });

  it("the callee has no ringing time; times are kept within range", () => {
    const t0 = 1_800_000_000_000;
    const d = new CallDiagnostics();
    d.started("callee", t0);
    d.answered(t0 + 700);
    d.connected(t0 + 700 + 20 * 60_000);
    const s = d.summary(1000, "remote");
    expect(s.role).toBe("callee");
    expect("ring_ms" in s).toBe(false);
    expect(s.setup_ms).toBe(MAX_SETUP_MS);
    expect(s.ice_ms).toBe(MAX_SETUP_MS);
    // A clock set back gives no negative time.
    const back = new CallDiagnostics();
    back.started("caller", t0);
    back.answered(t0 - 5000);
    back.connected(t0 - 4000);
    expect(back.summary(0, "local")).toMatchObject({ ring_ms: 0, setup_ms: 0, ice_ms: 1000 });
  });

  it("what is not known is not sent", () => {
    const d = new CallDiagnostics();
    d.started("caller", 1000);
    d.network("satellite");
    const s = d.summary(0, "failed");
    expect(s.role).toBe("caller");
    for (const k of ["setup_ms", "ring_ms", "ice_ms", "reconnects", "path", "relay_proto", "local_cand", "remote_cand", "net", "net_changed", "device", "os"]) {
      expect(k in s, k).toBe(false);
    }
  });

  it("the steps of the setup, and what the picture and the sound were made with", () => {
    const at = (n: number, limited: string, width = 640) =>
      readStats(
        report([
          { id: "O", type: "outbound-rtp", kind: "video", encoderImplementation: "OpenH264", framesPerSecond: 14.6, frameWidth: width, frameHeight: 360, qualityLimitationReason: limited },
          { id: "V", type: "inbound-rtp", kind: "video", decoderImplementation: "libvpx <1>", framesPerSecond: 24, frameWidth: 854, frameHeight: 480 },
          { id: "A", type: "inbound-rtp", kind: "audio", packetsReceived: 50 * n, totalSamplesReceived: 48_000 * n, concealedSamples: 1000 * n, silentConcealedSamples: 40 * n },
          { id: "R", type: "remote-inbound-rtp", kind: "audio", fractionLost: 0.02 * n },
        ]),
      );
    const d = new CallDiagnostics();
    d.started("callee", 1000);
    d.waitedForServers(3);
    d.waitedForMedia(420);
    d.candidate(1600);
    d.candidate(1900);
    d.answered(1610);
    d.iceUp(1850);
    d.iceUp(9000);
    d.addReading(at(1, "cpu"));
    d.addReading(at(2, "bandwidth"));
    d.addReading(at(3, "cpu"));
    d.addReading(at(4, "none", 320));
    const s = d.summary(8000, "local");
    expect(s).toMatchObject({ ice_fetch_ms: 3, media_ms: 420, first_cand_ms: 600, answer_ms: 610, ice_up_ms: 850 });
    expect(s).toMatchObject({ limited_cpu: 50, limited_net: 25, encoder: "OpenH264", decoder: "libvpx 1" });
    // The pictures: the last ones.
    expect(s).toMatchObject({ sent_fps: 15, sent_w: 320, sent_h: 360, recv_fps: 24, recv_w: 854, recv_h: 480 });
    expect(s).toMatchObject({ concealed: 2, loss_out_p50: 4, loss_out_p90: 8 });
    // More fields than this are not sent (crates/chat-core/src/engine/calls.rs).
    expect(Object.keys(s).length).toBeLessThanOrEqual(60);
  });

  it("model and system names keep only plain characters", () => {
    expect(statsLabel("Pixel 8 Pro", 64)).toBe("Pixel 8 Pro");
    expect(statsLabel("SM-G991B/DS (5G)+", 64)).toBe("SM-G991B/DS (5G)+");
    expect(statsLabel("Ana's  phone™ <x>", 64)).toBe("Anas phone x");
    expect(statsLabel("ÿÿ", 64)).toBeNull();
    expect(statsLabel("A".repeat(80), 64)).toBe("A".repeat(64));
    expect(statsLabel(undefined, 64)).toBeNull();
    const s = new CallDiagnostics().summary(0, "failed", undefined, { model: "™", os: `Windows ${"x".repeat(40)}` });
    expect("device" in s).toBe(false);
    expect(s.os!.length).toBeLessThanOrEqual(32);
  });

  it("names the computer generically", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    expect(computerOf(mac)).toEqual({ model: "Mac", os: "macOS" });
    expect(computerOf(win, "15.0.0")).toEqual({ model: "PC", os: "Windows 11" });
    expect(computerOf(win, "10.0.0")).toEqual({ model: "PC", os: "Windows 10" });
    expect(computerOf(win)).toEqual({ model: "PC", os: "Windows" });
    expect(computerOf("Mozilla/5.0 (X11; Linux x86_64)")).toEqual({ model: "PC", os: "Linux" });
  });
});
