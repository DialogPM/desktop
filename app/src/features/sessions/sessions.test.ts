import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ro from "../../locales/ro.json";
import type { Conversation, Session } from "../../lib/types";
import { autoTitle, dayGroup, groupSessions, messageInView, sessionsAllowed, sessionTitle, viewKey } from "./sessionLogic";

const t = ((key: string) => key) as unknown as TFunction;

function session(p: Partial<Session> = {}): Session {
  return {
    id: "s1",
    conversation_id: "c1",
    title: "",
    title_source: "auto",
    pinned: false,
    legacy: false,
    created_at: 0,
    updated_at: 0,
    message_count: 1,
    unread_count: 0,
    snippet: null,
    current: false,
    ...p,
  };
}

type ConvPart = Pick<Conversation, "kind" | "bot" | "sessions_enabled" | "session">;
const direct = (p: Partial<ConvPart> = {}): ConvPart => ({ kind: "direct", bot: null, sessions_enabled: false, session: null, ...p });

describe("sessions: automatic title", () => {
  it("keeps a short first message whole, on one line", () => {
    expect(autoTitle("Fix the backup script")).toBe("Fix the backup script");
    expect(autoTitle("  two\nlines  ")).toBe("two lines");
    expect(autoTitle("a".repeat(38))).toBe("a".repeat(38));
  });

  it("cuts at 38 characters on a word boundary with an ellipsis", () => {
    const text = "Am un query care durează 4 secunde pe tabela comenzi";
    const title = autoTitle(text);
    expect(title).toBe("Am un query care durează 4 secunde pe…");
    expect(title.length).toBeLessThanOrEqual(39);
    // The 38th character ends a word: that word stays.
    expect(autoTitle(`${"abcd ".repeat(7)}abc defgh`)).toBe(`${"abcd ".repeat(7)}abc…`);
  });

  it("cuts a single long word where it reaches the limit", () => {
    expect(autoTitle("x".repeat(60))).toBe(`${"x".repeat(38)}…`);
  });

  it("shows the legacy and untitled names while the title is empty", () => {
    expect(sessionTitle(session({ title: "Backup" }), t)).toBe("Backup");
    expect(sessionTitle(session({ legacy: true }), t)).toBe("sessions.legacy");
    expect(sessionTitle(session(), t)).toBe("sessions.untitled");
  });
});

describe("sessions: grouping by day", () => {
  // Noon, so that "hours ago" stay on the same calendar day.
  const now = new Date(2026, 11, 1, 12, 0).getTime();
  const daysAgo = (d: number, hour = 10) => new Date(2026, 11, 1 - d, hour, 0).getTime();

  it("puts times in Today, Yesterday, This week, This month, Older", () => {
    expect(dayGroup(daysAgo(0, 1), now)).toBe("today");
    expect(dayGroup(daysAgo(1, 23), now)).toBe("yesterday");
    expect(dayGroup(daysAgo(2), now)).toBe("week");
    expect(dayGroup(daysAgo(6), now)).toBe("week");
    expect(dayGroup(daysAgo(7), now)).toBe("month");
    expect(dayGroup(daysAgo(30), now)).toBe("month");
    expect(dayGroup(daysAgo(31), now)).toBe("older");
  });

  it("groups pinned sessions first, only without a search, newest first in each group", () => {
    const list = [
      session({ id: "pin", pinned: true, updated_at: daysAgo(9) }),
      session({ id: "a", updated_at: daysAgo(0, 9) }),
      session({ id: "b", updated_at: daysAgo(0, 11) }),
      session({ id: "y", updated_at: daysAgo(1) }),
      session({ id: "old", updated_at: daysAgo(90) }),
    ];
    const plain = groupSessions(list, false, now);
    expect(plain.map((g) => g.key)).toEqual(["pinned", "today", "yesterday", "older"]);
    expect(plain[1].items.map((s) => s.id)).toEqual(["b", "a"]);
    const searching = groupSessions(list, true, now);
    expect(searching.map((g) => g.key)).toEqual(["today", "yesterday", "month", "older"]);
    expect(searching[2].items.map((s) => s.id)).toEqual(["pin"]);
    expect(groupSessions([], false, now)).toEqual([]);
  });

  it("every group heading and every string of the panel exists in English and Romanian", () => {
    const keys = ["enable", "disable", "title", "count", "new", "newShort", "search", "none", "rename", "renamePlaceholder", "pin", "unpin", "untitled", "legacy", "emptyBody", "firstPlaceholder", "showPanel", "hidePanel", "gPinned", "gToday", "gYesterday", "gWeek", "gMonth", "gOlder"];
    for (const k of keys) {
      expect((en.sessions as Record<string, string>)[k], k).toBeTruthy();
      expect((ro.sessions as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});

describe("sessions: which messages the conversation shows", () => {
  const cur = session({ id: "s2" });
  const legacy = session({ id: "s0", legacy: true });

  it("shows everything with sessions off (or no current session)", () => {
    expect(messageInView({ session_id: "s9" }, direct())).toBe(true);
    expect(messageInView({ session_id: null }, direct({ sessions_enabled: true, session: null }))).toBe(true);
    expect(messageInView({ session_id: "s9" }, undefined)).toBe(true);
  });

  it("shows only the current session's messages with sessions on", () => {
    const on = direct({ sessions_enabled: true, session: cur });
    expect(messageInView({ session_id: "s2" }, on)).toBe(true);
    expect(messageInView({ session_id: "s1" }, on)).toBe(false);
    expect(messageInView({ session_id: null }, on)).toBe(false);
    expect(messageInView({}, on)).toBe(false);
  });

  it("the legacy session also holds messages without a session", () => {
    const on = direct({ sessions_enabled: true, session: legacy });
    expect(messageInView({ session_id: null }, on)).toBe(true);
    expect(messageInView({}, on)).toBe(true);
    expect(messageInView({ session_id: "s0" }, on)).toBe(true);
    expect(messageInView({ session_id: "s2" }, on)).toBe(false);
  });

  it("bots and groups never have sessions; the view key follows the current session", () => {
    expect(sessionsAllowed({ kind: "group", bot: null })).toBe(false);
    expect(sessionsAllowed({ kind: "direct", bot: { username: "x" } as Conversation["bot"] })).toBe(false);
    expect(sessionsAllowed({ kind: "direct", bot: null })).toBe(true);
    const botOn = { ...direct({ sessions_enabled: true, session: cur }), bot: { username: "x" } as Conversation["bot"] };
    expect(messageInView({ session_id: "s1" }, botOn)).toBe(true);
    expect(viewKey(direct())).toBe("");
    expect(viewKey(direct({ sessions_enabled: true, session: cur }))).toBe("s2");
    expect(viewKey(botOn)).toBe("");
  });
});
