import { describe, expect, it } from "vitest";
import { CallDiagnostics, codecName, percentile, readStats, type StatsReading } from "./callStats";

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
      v: 1,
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
    expect(r).toEqual({ rtt: 0.08, jitter: 0.012, lost: 3, received: 97, freezes: 1, freezeSeconds: 0.5, relayed: true, audioCodec: "opus", videoCodec: null });
  });
});
