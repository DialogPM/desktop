import { describe, expect, it } from "vitest";
import { fit, megabytesPerMinute, PartWriter, recorderMime, recordingSupport, tileLayout, type Encoder, type RecordingSink } from "./callRecorder";

describe("what a webview can record", () => {
  it("picks the first container the webview encodes", () => {
    const chromium = (m: string) => m.includes("webm");
    expect(recorderMime("audio", chromium)).toBe("audio/webm;codecs=opus");
    expect(recorderMime("video", chromium)).toBe("video/webm;codecs=vp8,opus");
    const safari = (m: string) => m === "audio/mp4" || m === "video/mp4";
    expect(recorderMime("audio", safari)).toBe("audio/mp4");
    expect(recorderMime("video", safari)).toBe("video/mp4");
  });

  it("says so when it cannot record", () => {
    expect(recorderMime("audio", null)).toBeNull();
    expect(recorderMime("video", () => false)).toBeNull();
    expect(recordingSupport(null)).toEqual({ audio: false, video: false });
    expect(recordingSupport(() => false)).toEqual({ audio: false, video: false });
  });

  it("estimates the size", () => {
    // Audio stays far below the 100 MB attachment limit for hours; video does not.
    expect(megabytesPerMinute("audio")).toBeLessThan(0.5);
    expect(megabytesPerMinute("video")).toBeGreaterThan(3);
    expect(megabytesPerMinute("video")).toBeLessThan(5);
  });
});

describe("the picture of a video recording", () => {
  it("lays tiles out in a grid inside the frame", () => {
    for (let n = 1; n <= 9; n++) {
      const rects = tileLayout(n, 1280, 720);
      expect(rects).toHaveLength(n);
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(1280.001);
        expect(r.y + r.h).toBeLessThanOrEqual(720.001);
      }
      // No two tiles overlap.
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const [a, b] = [rects[i]!, rects[j]!];
          const apart = a.x + a.w <= b.x + 0.001 || b.x + b.w <= a.x + 0.001 || a.y + a.h <= b.y + 0.001 || b.y + b.h <= a.y + 0.001;
          expect(apart).toBe(true);
        }
      }
    }
    expect(tileLayout(0)).toEqual([]);
    // A last row that is not full is centered.
    const three = tileLayout(3, 1000, 500, 0);
    expect(three[2]!.x).toBeCloseTo(250);
  });

  it("crops a camera and shows a screen whole", () => {
    const r = { x: 0, y: 0, w: 400, h: 400 };
    const camera = fit(1280, 720, r, false);
    expect(camera.dw).toBe(400);
    expect(camera.dh).toBe(400);
    expect(camera.sw).toBeCloseTo(720);
    expect(camera.sx).toBeCloseTo(280);
    const screen = fit(1280, 720, r, true);
    expect(screen.dw).toBeCloseTo(400);
    expect(screen.dh).toBeCloseTo(225);
    expect(screen.dy).toBeCloseTo(87.5);
    expect(screen.sw).toBe(1280);
  });
});

class FakeEncoder implements Encoder {
  state = "inactive";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  start() {
    this.state = "recording";
  }
  emit(bytes: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
  stop() {
    // Like MediaRecorder: a last piece, then "stop".
    this.state = "inactive";
    this.emit(10);
    queueMicrotask(() => this.onstop?.());
  }
}

function fakeSink() {
  const log: string[] = [];
  const sizes = new Map<string, number>();
  let n = 0;
  const sink: RecordingSink = {
    async begin(mime, video) {
      const id = `part${++n}`;
      log.push(`begin ${id} ${mime} ${video}`);
      sizes.set(id, 0);
      return id;
    },
    async append(id, data) {
      // Slower than the encoder: the order must hold anyway.
      await new Promise((r) => setTimeout(r, 1));
      sizes.set(id, (sizes.get(id) ?? 0) + data.size);
      log.push(`append ${id} ${data.size}`);
    },
    async finish(id) {
      log.push(`finish ${id}`);
    },
  };
  return { sink, log, sizes };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("writing a recording in parts", () => {
  it("writes every piece in order and closes the part on stop", async () => {
    const { sink, log } = fakeSink();
    const encoders: FakeEncoder[] = [];
    const w = new PartWriter(sink, () => (encoders[encoders.length] = new FakeEncoder()), "audio/webm", false, (e) => {
      throw e;
    });
    await w.start();
    encoders[0]!.emit(100);
    encoders[0]!.emit(200);
    expect(await w.stop()).toEqual(["part1"]);
    expect(log).toEqual(["begin part1 audio/webm false", "append part1 100", "append part1 200", "append part1 10", "finish part1"]);
    expect(w.total).toBe(310);
  });

  it("starts a new part before one gets too large, losing no piece", async () => {
    const { sink, log, sizes } = fakeSink();
    const encoders: FakeEncoder[] = [];
    const w = new PartWriter(sink, () => (encoders[encoders.length] = new FakeEncoder()), "video/webm", true, (e) => {
      throw e;
    }, 250);
    await w.start();
    encoders[0]!.emit(100);
    encoders[0]!.emit(200); // 300 >= 250: the part is closed, another one opens
    await settle();
    expect(encoders).toHaveLength(2);
    expect(encoders[0]!.state).toBe("inactive");
    encoders[1]!.emit(50);
    expect(await w.stop()).toEqual(["part1", "part2"]);
    expect(sizes.get("part1")).toBe(310);
    expect(sizes.get("part2")).toBe(60);
    // Part 1 is finished before anything is written to part 2.
    expect(log.indexOf("finish part1")).toBeLessThan(log.indexOf("append part2 50"));
    expect(log.at(-1)).toBe("finish part2");
  });

  it("reports a failed write once and still stops", async () => {
    const errors: unknown[] = [];
    const sink: RecordingSink = {
      begin: async () => "p",
      append: async () => {
        throw new Error("disk full");
      },
      finish: async () => undefined,
    };
    const enc = new FakeEncoder();
    const w = new PartWriter(sink, () => enc, "audio/webm", false, (e) => errors.push(e));
    await w.start();
    enc.emit(5);
    enc.emit(5);
    await w.stop();
    expect(errors).toHaveLength(1);
  });
});
