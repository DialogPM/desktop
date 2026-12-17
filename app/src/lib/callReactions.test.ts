import { describe, expect, it } from "vitest";
import { cleanReaction, isSingleEmoji } from "./callChecks";
import { addReaction, burstOk, nextSpeaker, REACTION_SHOWN_MS, REACTIONS_PER_WINDOW, SPEAKER_HOLD_MS, SpeakingTracker } from "./callReactions";

describe("reactions", () => {
  it("are exactly one emoji, like the core", () => {
    for (const ok of ["👍", "❤️", "👍🏽", "👩‍💻", "🇷🇴", "1️⃣", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"]) expect(isSingleEmoji(ok)).toBe(true);
    for (const bad of ["", "a", "👍👍", "hi 👍", "🇷", "1", "😀".repeat(20)]) expect(isSingleEmoji(bad)).toBe(false);
    expect(cleanReaction({ emoji: "🎉", extra: 1 })).toBe("🎉");
    expect(cleanReaction({ emoji: 5 })).toBeNull();
    expect(cleanReaction(null)).toBeNull();
  });

  it("are limited per window", () => {
    const times: number[] = [];
    for (let i = 0; i < REACTIONS_PER_WINDOW; i++) expect(burstOk(times, 1000 + i)).toBe(true);
    expect(burstOk(times, 1100)).toBe(false);
    expect(burstOk(times, 3999)).toBe(false);
    expect(burstOk(times, 4000)).toBe(true);
  });

  it("count up when repeated while shown", () => {
    let list = addReaction([], "a", "👍", 0);
    list = addReaction(list, "a", "👍", 500);
    list = addReaction(list, "a", "👍", 900);
    list = addReaction(list, "b", "👍", 900);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ sender: "a", emoji: "👍", count: 3, until: 900 + REACTION_SHOWN_MS });
    // Gone once shown long enough: a new one starts at one.
    list = addReaction(list, "a", "👍", 900 + REACTION_SHOWN_MS + 1);
    expect(list).toHaveLength(1);
    expect(list[0].count).toBe(1);
  });

  it("never stack more than three per sender", () => {
    let list = addReaction([], "a", "1️⃣", 0);
    for (const e of ["2️⃣", "3️⃣", "4️⃣"]) list = addReaction(list, "a", e, 10);
    expect(list.map((r) => r.emoji)).toEqual(["2️⃣", "3️⃣", "4️⃣"]);
  });
});

describe("active speaker", () => {
  it("switches only after someone else has spoken a while", () => {
    const t = new SpeakingTracker();
    const present = new Set(["a", "b"]);
    t.update(["a"], 0);
    expect(nextSpeaker(null, t, present, 0)).toBe("a");
    // "a" pauses for good; "b" starts: "a" stays until "b" has spoken SPEAKER_HOLD_MS.
    let cur: string | null = "a";
    for (let now = 2000; now <= 2000 + SPEAKER_HOLD_MS + 600; now += 600) {
      t.update(["b"], now);
      cur = nextSpeaker(cur, t, present, now);
      if (now - 2000 < SPEAKER_HOLD_MS) expect(cur).toBe("a");
    }
    expect(cur).toBe("b");
    // Short pauses do not end a streak.
    t.update([], 4400);
    t.update(["b"], 5000);
    expect(t.streak("b", 5000)).toBeGreaterThan(SPEAKER_HOLD_MS);
    // Someone who left is not the speaker anymore.
    expect(nextSpeaker("b", t, new Set(["a"]), 5000)).toBe("a");
  });
});
