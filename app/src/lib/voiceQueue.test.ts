import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { nextVoiceId } from "./voiceQueue";

const voice = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "voice" as const,
  deleted: false,
  view_once: null,
  attachments: [{ id: `a-${id}` }] as never[],
  ...extra,
});

describe("continuous playback of voice messages", () => {
  const ids = ["v1", "v2", "t", "v3", "v4", "v5", "v6"];
  const messages = {
    v1: voice("v1"),
    v2: voice("v2"),
    t: { ...voice("t"), kind: "text" as const, attachments: [] },
    v3: voice("v3"),
    v4: voice("v4", { view_once: "unopened" }),
    v5: voice("v5", { deleted: true }),
    v6: voice("v6"),
  };

  it("plays the next message only if it is an unplayed voice message", () => {
    expect(nextVoiceId(ids, messages, "v1", new Set())).toBe("v2");
    // Already played in this run: the chain stops.
    expect(nextVoiceId(ids, messages, "v1", new Set(["v2"]))).toBeNull();
    // Something else in between: the chain stops.
    expect(nextVoiceId(ids, messages, "v2", new Set())).toBeNull();
    // View-once and deleted voice messages are never played on their own.
    expect(nextVoiceId(ids, messages, "v3", new Set())).toBeNull();
    expect(nextVoiceId(ids, messages, "v4", new Set())).toBeNull();
    // The last message, or one not in the chat.
    expect(nextVoiceId(ids, messages, "v6", new Set())).toBeNull();
    expect(nextVoiceId(ids, messages, "x", new Set())).toBeNull();
  });
});

describe("texts of spoilers and the voice recorder", () => {
  const dir = fileURLToPath(new URL("../locales/", import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const at = (o: unknown, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);

  it("exist in every language", () => {
    expect(files.length).toBe(46);
    const keys = [
      "format.spoiler",
      "message.showSpoiler",
      "voice.pauseRecording",
      "voice.resumeRecording",
      "voice.paused",
      "voice.review",
      "voice.discard",
      "voice.draft",
      "voice.slideToLock",
      "voice.slideToCancel",
    ];
    const en = JSON.parse(readFileSync(dir + "en.json", "utf8"));
    for (const f of files) {
      const t = JSON.parse(readFileSync(dir + f, "utf8"));
      for (const key of keys) {
        const v = at(t, key);
        expect(typeof v === "string" && v.trim().length > 0, `${f}: ${key}`).toBe(true);
        // Translated (the brand-like "Spoiler" may stay as it is).
        if (f !== "en.json" && key !== "format.spoiler") expect(v, `${f}: ${key}`).not.toBe(at(en, key));
      }
    }
  });
});
