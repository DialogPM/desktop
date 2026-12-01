// Pure rules of sessions in direct conversations (features/sessions): which messages the
// conversation shows, the automatic title, the day groups of the sessions panel.
// Shared by the store (app.ts), the panel and the mock backend.

import type { TFunction } from "i18next";
import { startOfDay } from "../../lib/format";
import type { Conversation, Message, Session } from "../../lib/types";

/** Longest automatic title before it is cut on a word boundary (as in the design). */
export const AUTO_TITLE_MAX = 38;
/** Longest title typed by the user (the core's limit). */
export const TITLE_MAX = 80;

/** Sessions exist only in direct chats with an ordinary account (not Bot API bots, not groups). */
export function sessionsAllowed(conv: Pick<Conversation, "kind" | "bot">): boolean {
  return conv.kind === "direct" && !conv.bot;
}

/** Sessions are on and a current session is known: the conversation shows only that session. */
export function sessionsOn(conv: Pick<Conversation, "kind" | "bot" | "sessions_enabled" | "session"> | undefined): boolean {
  return !!conv && sessionsAllowed(conv) && !!conv.sessions_enabled && !!conv.session;
}

/**
 * What the message list of a conversation shows: "" for the whole history, else the id of the
 * current session. A change means the loaded messages belong to another view and are reloaded.
 */
export function viewKey(conv: Pick<Conversation, "kind" | "bot" | "sessions_enabled" | "session"> | undefined): string {
  return conv && sessionsOn(conv) ? conv.session!.id : "";
}

/**
 * Whether a message belongs in the visible list of its conversation: always with sessions off;
 * with sessions on, only the current session's (the legacy session also holds messages that
 * carry no session: they were written before sessions, or while they were off).
 */
export function messageInView(
  m: Pick<Message, "session_id">,
  conv: Pick<Conversation, "kind" | "bot" | "sessions_enabled" | "session"> | undefined,
): boolean {
  if (!conv || !sessionsOn(conv)) return true;
  const s = conv.session!;
  if (m.session_id === s.id) return true;
  return s.legacy && !m.session_id;
}

/**
 * The title a session gets from its first message: one line, cut at 38 characters on a word
 * boundary with "…". A single word longer than that is cut where it reaches the limit.
 */
export function autoTitle(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= AUTO_TITLE_MAX) return one;
  const cut = one.slice(0, AUTO_TITLE_MAX);
  // The character after the cut is a space: the last word is whole.
  if (one[AUTO_TITLE_MAX] === " ") return `${cut.trimEnd()}…`;
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** The title shown: the stored one, else "Earlier conversation" for the legacy session or "New session". */
export function sessionTitle(s: Pick<Session, "title" | "legacy">, t: TFunction): string {
  if (s.title.trim()) return s.title;
  return t(s.legacy ? "sessions.legacy" : "sessions.untitled");
}

export type SessionGroupKey = "pinned" | "today" | "yesterday" | "week" | "month" | "older";

/** Locale keys of the group headings. */
export const GROUP_LABEL: Record<SessionGroupKey, string> = {
  pinned: "sessions.gPinned",
  today: "sessions.gToday",
  yesterday: "sessions.gYesterday",
  week: "sessions.gWeek",
  month: "sessions.gMonth",
  older: "sessions.gOlder",
};

const DAY = 86_400_000;
const ORDER: SessionGroupKey[] = ["pinned", "today", "yesterday", "week", "month", "older"];

/** The day group of a time: calendar days before today (this week: < 7 days, this month: < 31). */
export function dayGroup(ts: number, now = Date.now()): Exclude<SessionGroupKey, "pinned"> {
  // Rounded: a day with a daylight saving change is 23 or 25 hours long.
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return "week";
  if (days < 31) return "month";
  return "older";
}

export interface SessionGroup {
  key: SessionGroupKey;
  items: Session[];
}

/**
 * The groups of the sessions panel: Pinned (only without a search), then by the time of the
 * latest message, newest first within a group (while searching, a pinned session sits among
 * the others of its day).
 */
export function groupSessions(sessions: Session[], searching: boolean, now = Date.now()): SessionGroup[] {
  const map = new Map<SessionGroupKey, Session[]>();
  for (const s of sessions) {
    const key: SessionGroupKey = s.pinned && !searching ? "pinned" : dayGroup(s.updated_at, now);
    const items = map.get(key) ?? [];
    items.push(s);
    map.set(key, items);
  }
  return ORDER.filter((k) => map.has(k)).map((key) => ({ key, items: map.get(key)!.sort((a, b) => b.updated_at - a.updated_at) }));
}
