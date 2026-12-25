import { expect, it, vi } from "vitest";

vi.mock("./api", () => ({ api: {} }));
vi.mock("./media", () => ({}));

import { frameSize, frameTime } from "./videoFrame";

it("looks one second in, or halfway through a short clip", () => {
  expect(frameTime(60)).toBe(1);
  expect(frameTime(0.8)).toBe(0.4);
  // A recording without a length in its header.
  expect(frameTime(Infinity)).toBe(1);
  expect(frameTime(NaN)).toBe(1);
});

it("keeps the proportions, never enlarging", () => {
  expect(frameSize(1920, 1080)).toEqual({ width: 320, height: 180 });
  expect(frameSize(1080, 1920)).toEqual({ width: 180, height: 320 });
  expect(frameSize(200, 100)).toEqual({ width: 200, height: 100 });
  expect(frameSize(5000, 2)).toEqual({ width: 320, height: 1 });
});
