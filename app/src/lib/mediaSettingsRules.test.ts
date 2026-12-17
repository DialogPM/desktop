import { describe, expect, it } from "vitest";
import type { MediaSettings, Message } from "./types";
import { canReplyPrivately, mergeMediaSettings } from "./mediaSettingsRules";

const DEFAULT_MEDIA_SETTINGS: MediaSettings = {
  high_quality: false,
  auto_download: {
    photos: { wifi: true, cellular: true },
    videos: { wifi: false, cellular: false },
    voice: { wifi: true, cellular: true },
    files: { wifi: false, cellular: false },
  },
  metered: false,
};

describe("media settings", () => {
  it("applies a patch and keeps the rest", () => {
    const v = mergeMediaSettings(DEFAULT_MEDIA_SETTINGS, { auto_download: { videos: { wifi: true } } });
    expect(v.auto_download.videos).toEqual({ wifi: true, cellular: false });
    expect(v.auto_download.photos).toEqual({ wifi: true, cellular: true });
    expect(v.high_quality).toBe(false);
    expect(mergeMediaSettings(v, { high_quality: true }).auto_download.videos.wifi).toBe(true);
  });
});

describe("reply privately", () => {
  const m = (p: Partial<Message>) => ({ outgoing: false, deleted: false, view_once: null, kind: "text", ...p }) as Message;
  it("is offered on someone else's group message only", () => {
    expect(canReplyPrivately(m({}), "group")).toBe(true);
    expect(canReplyPrivately(m({}), "direct")).toBe(false);
    expect(canReplyPrivately(m({ outgoing: true }), "group")).toBe(false);
    expect(canReplyPrivately(m({ deleted: true }), "group")).toBe(false);
    expect(canReplyPrivately(m({ view_once: "unopened" }), "group")).toBe(false);
    expect(canReplyPrivately(m({ kind: "system" }), "group")).toBe(false);
  });
});
