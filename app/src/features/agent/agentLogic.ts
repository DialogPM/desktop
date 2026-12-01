// Pure rules of an AI agent's working status (features/agent), kept apart from the components
// so they can be tested without a DOM.

import type { TypingEntry } from "../../store/app";

/** Longest status shown (the core's limit too). */
export const STATUS_MAX = 120;

/**
 * The working status of a conversation: the newest typing entry that carries a status (an
 * agent working), or null when nobody does (people typing, or nothing). An empty status is
 * still "working" and shows the app's own word.
 */
export function workingStatus(entries: Record<string, TypingEntry> | undefined): string | null {
  if (!entries) return null;
  let best: TypingEntry | null = null;
  for (const e of Object.values(entries)) {
    if (e.status == null) continue;
    if (!best || e.at > best.at) best = e;
  }
  if (!best) return null;
  // One line: control characters and runs of spaces become single spaces.
  // eslint-disable-next-line no-control-regex
  return best.status!.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, STATUS_MAX);
}
