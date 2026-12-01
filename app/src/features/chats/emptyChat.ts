import type { Conversation } from "../../lib/types";

/**
 * A direct chat that holds nothing to show in the chat list: no message, no draft, not pinned.
 * Such rows are left behind when a chat is opened and never written to, when its messages
 * expire or are cleared, or when the other side deletes it. Groups and chats with sessions
 * are never empty in this sense.
 */
export function isEmptyChat(c: Conversation): boolean {
  return c.kind === "direct" && !c.last_message && !c.draft && !c.pinned && !c.sessions_enabled;
}
