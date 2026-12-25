import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("./api", () => ({ IS_TAURI: true }));
vi.stubGlobal("window", globalThis);

import { ShrinkJob, shrinkVideo, shrunkName, worthShrinking } from "./videoShrink";

const video = { name: "trip.to.sea.MOV", mime: "video/quicktime", size: 20 * 1024 * 1024, path: "picked-file:1", url: "" };
beforeEach(() => invoke.mockReset().mockResolvedValue(null));

it("compresses only large videos", () => {
  expect(worthShrinking(video)).toBe(true);
  expect(worthShrinking({ ...video, size: 1024 })).toBe(false);
  expect(worthShrinking({ ...video, mime: "application/zip" })).toBe(false);
  expect(shrunkName(video.name)).toBe("trip.to.sea.mp4");
});

it("returns the copy, or null when the original should go", async () => {
  invoke.mockResolvedValueOnce({ path: "picked-file:2", size: 5 });
  expect(await shrinkVideo(video, new ShrinkJob(), () => {})).toMatchObject({ path: "picked-file:2", name: "trip.to.sea.mp4", mime: "video/mp4" });
  expect(await shrinkVideo(video, new ShrinkJob(), () => {})).toBeNull();
  invoke.mockRejectedValueOnce("busy: x");
  expect(await shrinkVideo(video, new ShrinkJob(), () => {})).toBeNull();
});

it("drops a copy that arrives after the user stopped it", async () => {
  const job = new ShrinkJob();
  invoke.mockImplementationOnce(async () => {
    job.sendOriginal();
    return { path: "picked-file:3", size: 5 };
  });
  expect(await shrinkVideo(video, job, () => {})).toBeNull();
  expect(invoke).toHaveBeenCalledWith("video_shrink_forget", { path: "picked-file:3" });
});
