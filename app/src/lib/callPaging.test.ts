import { describe, expect, it } from "vitest";
import { gridTileHeight, pageCount, pageOf, STRIP_VIDEOS, visibleTiles } from "./callPaging";

describe("tiles of large calls", () => {
  it("pages", () => {
    const keys = Array.from({ length: 20 }, (_, i) => `k${i}`);
    expect(pageCount(0)).toBe(1);
    expect(pageCount(9)).toBe(1);
    expect(pageCount(10)).toBe(2);
    expect(pageCount(20)).toBe(3);
    expect(pageOf(keys, 0)).toEqual(keys.slice(0, 9));
    expect(pageOf(keys, 2)).toEqual(["k18", "k19"]);
    // A page that no longer exists (people left): the last one.
    expect(pageOf(keys, 7)).toEqual(["k18", "k19"]);
    expect(pageOf(keys, -1)).toEqual(keys.slice(0, 9));
  });

  it("asks only for videos on screen, sized to their tiles", () => {
    expect(gridTileHeight(1, 700, 2)).toBe(1400);
    expect(gridTileHeight(4, 700, 1)).toBe(350);
    expect(gridTileHeight(9, 900, 1)).toBe(300);
    const grid = visibleTiles({ layout: "grid", shown: ["me", "a", "b", "c"], main: null, withVideo: (k) => k !== "b" && k !== "me", viewportHeight: 1000, dpr: 1 });
    expect(grid).toEqual({ a: 350, c: 350 });
    const strip = Array.from({ length: 10 }, (_, i) => `s${i}`);
    const speaker = visibleTiles({ layout: "speaker", shown: strip, main: "m", withVideo: () => true, viewportHeight: 1000, dpr: 2 });
    expect(speaker.m).toBe(1400);
    expect(Object.keys(speaker)).toHaveLength(1 + STRIP_VIDEOS);
    expect(speaker.s0).toBe(220);
    expect(speaker.s9).toBeUndefined();
  });
});
