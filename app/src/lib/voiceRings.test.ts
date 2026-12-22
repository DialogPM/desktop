import { describe, expect, it } from "vitest";
import { LEVEL_FLOOR, LEVEL_FULL, RING_COUNT, RING_LIFE_MS, smoothStrength, STILL_SCALE, strengthOf, VoiceRings } from "./voiceRings";

const FRAME = 16;
const run = (r: VoiceRings, level: number, ms: number) => {
  for (let t = 0; t < ms; t += FRAME) r.step(level, FRAME);
};

describe("strengthOf", () => {
  it("is nothing up to the noise floor and for a broken reading", () => {
    for (const v of [0, LEVEL_FLOOR / 2, LEVEL_FLOOR, -1, NaN]) expect(strengthOf(v)).toBe(0);
  });
  it("grows with the voice and stops at 1", () => {
    expect(strengthOf(0.03)).toBeGreaterThan(0);
    expect(strengthOf(0.08)).toBeGreaterThan(strengthOf(0.03));
    expect(strengthOf(LEVEL_FULL)).toBeCloseTo(1);
    expect(strengthOf(1)).toBe(1);
  });
});

describe("smoothStrength", () => {
  it("rises fast and falls slowly", () => {
    expect(smoothStrength(0, 1, 100)).toBeGreaterThan(0.75);
    expect(smoothStrength(1, 0, 100)).toBeGreaterThan(0.75);
  });
  it("does not depend on the frame rate", () => {
    expect(smoothStrength(smoothStrength(0, 1, 20), 1, 20)).toBeCloseTo(smoothStrength(0, 1, 40));
  });
  it("ends at exactly 0 in silence", () => {
    let s = 1;
    for (let i = 0; i < 200; i++) s = smoothStrength(s, 0, FRAME);
    expect(s).toBe(0);
  });
});

describe("VoiceRings", () => {
  it("draws nothing in silence or room noise", () => {
    const r = new VoiceRings();
    run(r, LEVEL_FLOOR * 0.9, 3000);
    expect(r.rings()).toEqual([]);
    expect(r.still()).toEqual([]);
  });
  it("starts a ring at the avatar's edge as soon as the voice starts", () => {
    const r = new VoiceRings();
    r.step(0.1, FRAME);
    expect(r.rings()).toHaveLength(1);
    expect(r.rings()[0].scale).toBe(1);
  });
  it("keeps up to three rings, the older the wider and fainter", () => {
    const r = new VoiceRings();
    for (let t = 0; t < RING_LIFE_MS * 3; t += FRAME) {
      r.step(0.1, FRAME);
      expect(r.rings().length).toBeLessThanOrEqual(RING_COUNT);
    }
    const [a, b] = r.rings();
    expect(a.scale).toBeGreaterThan(b.scale);
    expect(a.opacity).toBeLessThan(b.opacity);
  });
  it("goes further and is more visible with a louder voice", () => {
    const quiet = new VoiceRings();
    const loud = new VoiceRings();
    run(quiet, 0.02, 600);
    run(loud, 0.15, 600);
    expect(loud.rings()[0].scale).toBeGreaterThan(quiet.rings()[0].scale);
    expect(loud.rings()[0].opacity).toBeGreaterThan(quiet.rings()[0].opacity);
  });
  it("never pulls a ring back when the voice drops, and ends in silence", () => {
    const r = new VoiceRings();
    run(r, 0.15, 500);
    let last = r.rings()[0].scale;
    for (let t = 0; t < 800; t += FRAME) {
      r.step(0, FRAME);
      const now = r.rings()[0].scale;
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
    run(r, 0, 2000);
    expect(r.rings()).toEqual([]);
  });
  it("has one ring in place for reduced motion", () => {
    const r = new VoiceRings();
    run(r, 0.05, 300);
    const [a] = r.still();
    run(r, 0.15, 300);
    const [b] = r.still();
    expect([a.scale, b.scale]).toEqual([STILL_SCALE, STILL_SCALE]);
    expect(b.opacity).toBeGreaterThan(a.opacity);
  });
});
