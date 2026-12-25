// UI state of sessions (features/sessions): whether the sessions panel is open beside the chat
// (remembered on this computer) and a counter per conversation bumped by `sessions_changed`,
// which makes the open panel reload its list.

import { useMediaQuery } from "@mantine/hooks";
import { create } from "zustand";
import { api } from "../../lib/api";
import { isUnread } from "../../lib/format";
import type { Conversation, Session } from "../../lib/types";
import { attempt } from "../../store/actions";
import { getApp, upsertConversation } from "../../store/app";

const PANEL_KEY = "chatapp.sessions.panel";

/** Below this window width the panel lies over the chat instead of narrowing it. */
export const PANEL_OVERLAY_QUERY = "(max-width: 1099px)";

function matchesNow(query: string): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
}

function readPanel(): boolean {
  try {
    return localStorage.getItem(PANEL_KEY) !== "0";
  } catch {
    return true;
  }
}

interface SessionsUi {
  /** The panel beside the chat on a wide window (remembered). */
  panelOpen: boolean;
  /** The panel over the chat on a narrow window: closed whenever a chat opens, never remembered. */
  overlayOpen: boolean;
  /** Bumped by `sessions_changed` (and by our own changes) per conversation. */
  versions: Record<string, number>;
  setPanel: (open: boolean) => void;
}

export const useSessionsUi = create<SessionsUi>()((set) => ({
  panelOpen: readPanel(),
  overlayOpen: false,
  versions: {},
  setPanel: (open) => {
    try {
      localStorage.setItem(PANEL_KEY, open ? "1" : "0");
    } catch {
      /* private mode: remembered for this run only */
    }
    set({ panelOpen: open });
  },
}));

/**
 * Whether the sessions panel shows, and how: beside the chat on a wide window, over it on a
 * narrow one (where it starts closed). `setOpen` acts on the mode in use.
 */
export function usePanel(): { open: boolean; overlay: boolean; setOpen: (open: boolean) => void } {
  // Read on the first render: a panel shown beside the chat for one frame would squeeze the
  // composer, which measures its height when it mounts.
  const overlay = useMediaQuery(PANEL_OVERLAY_QUERY, matchesNow(PANEL_OVERLAY_QUERY), { getInitialValueInEffect: false }) ?? false;
  const wide = useSessionsUi((s) => s.panelOpen);
  const narrow = useSessionsUi((s) => s.overlayOpen);
  const setPanel = useSessionsUi((s) => s.setPanel);
  return {
    open: overlay ? narrow : wide,
    overlay,
    setOpen: (open) => (overlay ? useSessionsUi.setState({ overlayOpen: open }) : setPanel(open)),
  };
}

/** The sessions of a conversation changed: the panel reloads its list. */
export function sessionsChanged(conversationId: string) {
  useSessionsUi.setState((s) => ({ versions: { ...s.versions, [conversationId]: (s.versions[conversationId] ?? 0) + 1 } }));
}

/** "Turn on sessions" / "Turn off sessions" (chat list row and chat header menus). */
export async function setSessionsEnabled(conv: Conversation, enabled: boolean) {
  const c = await attempt(() => api.sessionsSetEnabled({ conversation_id: conv.id, enabled }));
  if (!c) return;
  upsertConversation(c);
  sessionsChanged(c.id);
}

/** "New session": the screen empties; nothing changes when the current session is already empty. */
export async function newSession(conversationId: string) {
  const c = await attempt(() => api.sessionNew({ conversation_id: conversationId }));
  if (!c) return;
  upsertConversation(c);
  sessionsChanged(conversationId);
}

/** Makes a session current; opening it marks the conversation read like opening a chat does. */
export async function openSession(conversationId: string, sessionId: string) {
  if (getApp().conversations[conversationId]?.session?.id === sessionId) return;
  const c = await attempt(() => api.sessionOpen({ conversation_id: conversationId, session_id: sessionId }));
  if (!c) return;
  upsertConversation(c);
  sessionsChanged(conversationId);
  if (isUnread(c) && getApp().activeId === conversationId) void api.markRead({ conversation_id: conversationId }).catch(() => undefined);
}

/** Keeps the header in step after a rename or a pin of the current session. */
function applyToCurrent(conversationId: string, s: Session) {
  const c = getApp().conversations[conversationId];
  if (c?.session?.id === s.id) upsertConversation({ ...c, session: { ...s, current: true } });
  sessionsChanged(conversationId);
}

export async function renameSession(conversationId: string, sessionId: string, title: string) {
  const s = await attempt(() => api.sessionRename({ session_id: sessionId, title }));
  if (s) applyToCurrent(conversationId, s);
}

export async function pinSession(conversationId: string, sessionId: string, pinned: boolean) {
  const s = await attempt(() => api.sessionPin({ session_id: sessionId, pinned }));
  if (s) applyToCurrent(conversationId, s);
}
