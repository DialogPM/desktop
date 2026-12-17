// The call links we are in (crates/chat-core/src/engine/call_links.rs), shown in the Calls tab.
// Reloaded while the tab is open, whenever one of their groups changes.

import { create } from "zustand";
import { api, onEvent } from "../lib/api";
import type { CallLink } from "../lib/types";

interface CallLinksStore {
  links: CallLink[];
  /** The core knows call links (an older one does not: no section, no button). */
  supported: boolean;
}

export const useCallLinks = create<CallLinksStore>(() => ({ links: [], supported: true }));

let loads = 0;

export async function loadCallLinks() {
  const n = ++loads;
  try {
    const links = await api.listCallLinks();
    if (n === loads) useCallLinks.setState({ links, supported: true });
  } catch (e) {
    console.warn("call links", e);
    if (n === loads) useCallLinks.setState({ links: [], supported: false });
  }
}

/** Puts a call link just made or changed in the list (before the next reload). */
export function putCallLink(link: CallLink) {
  useCallLinks.setState((s) => {
    const rest = s.links.filter((l) => l.conversation_id !== link.conversation_id);
    return { links: [link, ...rest] };
  });
}

export function dropCallLink(conversationId: string) {
  useCallLinks.setState((s) => ({ links: s.links.filter((l) => l.conversation_id !== conversationId) }));
}

/** Keeps the list current while `active` (the Calls tab is open). Returns the cleanup. */
export function watchCallLinks(): () => void {
  void loadCallLinks();
  let timer = 0;
  const later = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void loadCallLinks(), 300);
  };
  const subs = [onEvent("group_updated", later), onEvent("conversation_removed", later)];
  return () => {
    window.clearTimeout(timer);
    for (const s of subs) void s.then((off) => off());
  };
}
