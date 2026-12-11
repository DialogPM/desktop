// Plain-text helpers for polls (chat list, notifications) and the share of each option.

import type { TFunction } from "i18next";
import type { PollView } from "../../lib/types";

export const MIN_POLL_OPTIONS = 2;
export const MAX_POLL_OPTIONS = 12;
export const MAX_POLL_QUESTION = 300;
export const MAX_POLL_OPTION = 100;

/** One line for the chat list and notifications: "Poll: Where do we eat?". */
export function pollPreview(question: string | null | undefined, t: TFunction): string {
  const q = (question ?? "").replace(/\s+/g, " ").trim();
  return q ? t("poll.preview", { question: q }) : t("poll.label");
}

/** Share of the voters who chose each option, in whole percent (0 when nobody voted). */
export function pollPercents(p: Pick<PollView, "options" | "voters">): number[] {
  return p.options.map((o) => (p.voters > 0 ? Math.round((o.votes * 100) / p.voters) : 0));
}

/** The options a poll may be sent with: trimmed, empty ones dropped. Null: not a poll yet. */
export function pollDraft(question: string, options: string[]): { question: string; options: string[] } | null {
  const q = question.trim();
  const opts = options.map((o) => o.trim()).filter((o) => o.length > 0);
  if (!q || opts.length < MIN_POLL_OPTIONS || opts.length > MAX_POLL_OPTIONS) return null;
  return { question: q, options: opts };
}

/** The next choice after a tap: one option at a time, or a set for a multiple-choice poll. */
export function toggleChoice(current: string[], id: string, multi: boolean, order: string[]): string[] {
  if (!multi) return current.length === 1 && current[0] === id ? [] : [id];
  const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
  return next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}
