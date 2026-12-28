// @mention helpers for the composer: finding the "@query" being typed, and turning the
// members picked from the suggestions into ranges (UTF-16, "@" included) when sending.

import type { Contact, EveryoneMention, GroupInfo, GroupMember, Mention, Message } from "./types";

export interface MentionPick {
  accountId: string;
  name: string;
}

export const MAX_SUGGESTIONS = 8;

/** Stands for "everyone in the group" where an account id is expected; it is never sent. */
export const EVERYONE = "everyone";

/** The "@query" right before the caret, if the user is typing one. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{M}\p{N}_.\- ]{0,30})$/u.exec(text.slice(0, caret));
  if (!m) return null;
  const query = m[2];
  // A space is allowed only inside a name being typed ("@Ana M"), never twice or at the start.
  if (query.startsWith(" ") || query.includes("  ")) return null;
  return { start: caret - query.length - 1, query };
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** Whether "@query" may be the start of "@everyone", in our language or in English. */
export function matchesEveryone(word: string, query: string): boolean {
  const q = fold(query.trim());
  return [word, "everyone", "all"].some((w) => fold(w).startsWith(q));
}

/** Candidates whose name (or any word of it) starts with the query. */
export function filterCandidates<T extends { name: string }>(list: T[], query: string): T[] {
  const q = fold(query.trim());
  const hits = list.filter((c) => {
    const n = fold(c.name);
    return !q || n.startsWith(q) || n.split(/\s+/).some((w) => w.startsWith(q));
  });
  return hits.slice(0, MAX_SUGGESTIONS);
}

/**
 * The mention ranges for `text`: every "@Name" of a picked member that still stands as a
 * whole word. Longer names win where names overlap ("@Ana Maria" over "@Ana").
 */
export function collectMentions(text: string, picks: MentionPick[]): Mention[] {
  const out: Mention[] = [];
  const seen = new Set<string>();
  const sorted = [...picks].sort((a, b) => b.name.length - a.name.length);
  for (const p of sorted) {
    if (!p.name || seen.has(`${p.accountId}\u0000${p.name}`)) continue;
    seen.add(`${p.accountId}\u0000${p.name}`);
    const needle = `@${p.name}`;
    let from = 0;
    for (;;) {
      const i = text.indexOf(needle, from);
      if (i < 0) break;
      from = i + needle.length;
      const before = text[i - 1];
      const after = text[i + needle.length];
      if (before && /[\p{L}\p{N}_]/u.test(before)) continue;
      if (after && /[\p{L}\p{N}_]/u.test(after)) continue;
      const end = i + needle.length;
      if (out.some((m) => i < m.start + m.length && end > m.start)) continue;
      out.push({ account_id: p.accountId, start: i, length: needle.length });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * What a message carries for the ranges of `collectMentions`: the mentions of members, and the
 * mention of everyone (the first one: a message has at most one).
 */
export function splitMentions(ranges: Mention[]): { mentions: Mention[]; everyone?: EveryoneMention } {
  const mentions = ranges.filter((m) => m.account_id !== EVERYONE);
  const all = ranges.find((m) => m.account_id === EVERYONE);
  return all ? { mentions, everyone: { start: all.start, length: all.length } } : { mentions };
}

/** Every range to highlight in a message's text: its mentions, and the mention of everyone. */
export function shownMentions(m: Pick<Message, "mentions" | "everyone">): Mention[] {
  const mentions = m.mentions ?? [];
  return m.everyone ? [...mentions, { account_id: EVERYONE, ...m.everyone }] : mentions;
}

/** What we know of a mentioned account, or null when it is neither a member nor a contact. */
export function knownPerson(group: GroupInfo | undefined, contacts: Record<string, Contact>, accountId: string): { member?: GroupMember; contact?: Contact; firstNames: boolean } | null {
  const member = group?.members.find((m) => m.account_id === accountId);
  const firstNames = group?.settings.member_names === "first_name";
  const contact = contacts[accountId];
  // First-name groups: someone who is not a member is not told apart as one of our contacts.
  if (!member && (!contact || firstNames)) return null;
  return { member, contact, firstNames };
}

/** The picks behind existing mentions (editing a message keeps its mentions). */
export function picksFromMentions(text: string, mentions: Mention[]): MentionPick[] {
  return mentions
    .map((m) => ({ accountId: m.account_id, name: text.slice(m.start + 1, m.start + m.length) }))
    .filter((p) => p.name.length > 0);
}

/** Wraps the selection (or the word at the caret) with a formatting marker. */
export function wrapSelection(text: string, start: number, end: number, mark: string): { text: string; start: number; end: number } {
  if (start === end) {
    const next = text.slice(0, start) + mark + mark + text.slice(end);
    return { text: next, start: start + mark.length, end: start + mark.length };
  }
  const sel = text.slice(start, end);
  // Toggle: unwrap when the selection is already wrapped.
  if (sel.length > 2 * mark.length && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(mark.length, sel.length - mark.length);
    return { text: text.slice(0, start) + inner + text.slice(end), start, end: start + inner.length };
  }
  if (text.slice(start - mark.length, start) === mark && text.slice(end, end + mark.length) === mark) {
    return {
      text: text.slice(0, start - mark.length) + sel + text.slice(end + mark.length),
      start: start - mark.length,
      end: end - mark.length,
    };
  }
  // Markers must touch the text: keep surrounding spaces outside.
  const lead = sel.length - sel.trimStart().length;
  const trail = sel.length - sel.trimEnd().length;
  const s = start + lead;
  const e = end - trail;
  const next = text.slice(0, s) + mark + text.slice(s, e) + mark + text.slice(e);
  return { text: next, start: s + mark.length, end: e + mark.length };
}
