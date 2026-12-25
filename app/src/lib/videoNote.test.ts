import type { TFunction } from "i18next";
import { expect, it, vi } from "vitest";

vi.mock("./platform", () => ({}));
vi.mock("./videoFrame", () => ({}));

import { isVideoNote, kindLabel, previewText } from "./messageText";
import type { Message } from "./types";
import { noteFormat } from "./videoNote";

const t = ((k: string) => k) as unknown as TFunction;

it("records MP4 with H.264 and AAC wherever the webview can", () => {
  expect(noteFormat(() => true)).toBe("video/mp4;codecs=avc1.42E01F,mp4a.40.2");
  // A webview that does not know the codec names, only the container.
  expect(noteFormat((f) => f === "video/mp4" || f === "video/webm")).toBe("video/mp4");
  expect(noteFormat((f) => f.startsWith("video/webm"))).toBe("video/webm;codecs=vp8,opus");
  expect(noteFormat(() => false)).toBeNull();
});

it("a message is a video message when its first attachment is one", () => {
  const m = (...notes: (boolean | undefined)[]) => ({ attachments: notes.map((note) => ({ note })) }) as unknown as Message;
  expect(isVideoNote(m(true))).toBe(true);
  expect([m(), m(false), m(undefined), m(false, true)].some(isVideoNote)).toBe(false);
});

it("is named as such in previews", () => {
  expect(kindLabel("video", t, true)).toBe("kinds.videoNote");
  expect(kindLabel("video", t)).toBe("kinds.video");
  expect(previewText("video", null, t, null, true)).toBe("kinds.videoNote");
  expect(previewText("video", null, t, "expired", true)).toBe("retention.mediaExpired");
  expect(previewText("video", null, t, "view_once", true)).toBe("viewOnce.video");
});
