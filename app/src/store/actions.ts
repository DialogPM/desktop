// High level actions: call the core and update the store.

import { isChatHidden } from "../lib/chatLock";
import { connectionEventCount } from "./events";
import { notifications } from "@mantine/notifications";
import i18n from "../i18n";
import { api, parseError } from "../lib/api";
import { isUnread } from "../lib/format";
import { initAppLock } from "../lib/appLock";
import { loadHiddenClose } from "../lib/hiddenClose";
import { takeJustOpened } from "../lib/profiles";
import { loadCallSettings } from "../lib/callSettings";
import { loadAutoAnswer } from "../lib/autoAnswer";
import { loadMediaRetention } from "../lib/mediaRetention";
import { loadChatBackgrounds } from "../lib/chatBackground";
import { loadMediaSettings } from "../lib/mediaSettings";
import { loadDefaultTimer } from "../lib/defaultTimer";
import { loadChatFolders } from "../lib/chatFolders";
import { loadDnd } from "../lib/dnd";
import { loadProfiles } from "../lib/notificationProfiles";
import { loadNotices } from "./notices";
import { loadCallLog } from "./callLog";
import { loadStories, storiesBack, useStories } from "./stories";
import { loadTranslateChats } from "./translate";
import { ensureNotificationPermission } from "../lib/platform";
import { viewKey } from "../features/sessions/sessionLogic";
import type { ConversationSettingsPatch, EveryoneMention, LoggedOutEvent, Mention, Message } from "../lib/types";
import {
  addMessagePage,
  getApp,
  resetSession,
  setApp,
  setComposing,
  setConvLoading,
  upsertContact,
  upsertConversation,
  conversationMap,
  upsertMessage,
  type SettingsSection,
} from "./app";

const PAGE = 40;

export function errorText(err: unknown): string {
  const { code, message } = parseError(err);
  return i18n.t(`errors.${code}`, { defaultValue: message || i18n.t("errors.internal") });
}

export function notifyError(err: unknown) {
  console.error(err);
  notifications.show({ color: "red", title: i18n.t("errors.title"), message: errorText(err) });
}

export function notifyOk(message: string) {
  notifications.show({ color: "teal", message });
}

/** Runs an async action and shows an error notification on failure. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    notifyError(e);
    return undefined;
  }
}

export async function bootstrap() {
  try {
    // Opened from the start screen with the password just now (lib/profiles.ts).
    const justOpened = takeJustOpened();
    // An account with "remember the password on this computer" opens by itself at app start
    // (once per run, never after "Switch account"). The app lock, if on, still applies.
    if (!justOpened) await api.autoOpenProfiles().catch((e) => console.error("auto open", e));
    const appState = await api.getState();
    setApp({ appState });
    if (appState.status === "ready") {
      // A saved session opened at app start: honour the app lock.
      initAppLock(appState.account?.account_id, !justOpened);
      await loadSession();
    }
  } catch (e) {
    notifyError(e);
    setApp({ appState: { status: "no_account", account: null, default_server_url: "", local_protected: false } });
  }
}

export async function loadSession() {
  const eventsBefore = connectionEventCount();
  const [details, profile, contacts, conversations, connection, temporaryMode] = await Promise.all([
    api.getAccountDetails(),
    api.getProfile(),
    api.listContacts(),
    api.listConversations(),
    api.getConnectionState(),
    api.getTemporaryMode().catch(() => false),
  ]);
  setApp({
    details,
    temporaryMode,
    profile,
    // A connection event that arrived while we waited is newer than this answer.
    ...(connectionEventCount() === eventsBefore ? { connection } : {}),
    contacts: Object.fromEntries(contacts.map((c) => [c.account_id, c])),
    conversations: conversationMap(conversations),
  });
  api
    .checkServer(details.account.server_url)
    .then((serverInfo) => setApp({ serverInfo }))
    .catch(() => undefined);
  void loadDnd();
  void loadProfiles();
  void loadCallSettings();
  void loadAutoAnswer();
  void loadMediaRetention();
  void loadMediaSettings();
  void loadChatBackgrounds(conversations.map((c) => c.id));
  void loadTranslateChats();
  void loadDefaultTimer();
  void loadChatFolders();
  void loadHiddenClose();
  void loadNotices();
  void loadCallLog();
  void loadStories();
  void ensureNotificationPermission();
}

/** Called after register/login/recover. */
export async function enterApp() {
  const appState = await api.getState();
  setApp({ appState, loggedOutReason: null });
  initAppLock(appState.account?.account_id, false);
  await loadSession();
}

export async function logout() {
  await api.logout();
  signedOut(null);
}

/** Returns to onboarding, optionally explaining why. */
export function signedOut(reason: LoggedOutEvent["reason"] | null) {
  const defaultServer = getApp().appState?.default_server_url ?? "";
  resetSession();
  setApp({
    loggedOutReason: reason,
    appState: { status: "no_account", account: null, default_server_url: defaultServer, local_protected: false },
  });
}

// ---------------------------------------------------------------------------
// navigation
// ---------------------------------------------------------------------------

/** The chat opened with "Peek" (read without receipts until it is left), if any. */
let peekedId: string | null = null;

export function openConversation(id: string | null) {
  const s = getApp();
  if (s.activeId === id) return;
  // Leaving a peeked chat ends its reading without receipts; it stays unread.
  if (peekedId && peekedId !== id) {
    const left = peekedId;
    peekedId = null;
    void api.setReadIncognito({ conversation_id: left, on: false }).catch(() => undefined);
  }
  setApp({ activeId: id, infoOpen: false, selection: null, highlightId: null });
  if (id) enterConversation(id);
}

/** Loads the chat that opened and marks it read; a locked one waits until it is unlocked. */
export function enterConversation(id: string) {
  const s = getApp();
  const c = s.conversations[id];
  if (isChatHidden(c)) return;
  if (!s.convMessages[id]?.loaded) void loadMessages(id);
  if (c && isUnread(c)) void api.markRead({ conversation_id: id }).catch(() => undefined);
  if (c?.kind === "direct" && c.peer_account_id) {
    void api.watchPresence({ account_ids: [c.peer_account_id] }).catch(() => undefined);
  }
  if (c?.kind === "group") void loadGroup(id);
}

/** "Mark as unread". The open chat is left first: it stays marked until it is opened again. */
export async function markUnread(id: string) {
  if (getApp().activeId === id) openConversation(null);
  await attempt(() => api.markUnread({ conversation_id: id }));
}

/**
 * Peek: opens a chat without sending read receipts or marking it read on our other devices;
 * leaving it ends that (a chat already read without receipts keeps the mode).
 */
export async function peekConversation(id: string) {
  const c = getApp().conversations[id];
  if (!c) return;
  if (!c.read_incognito) {
    const ok = await attempt(async () => {
      await api.setReadIncognito({ conversation_id: id, on: true });
      return true;
    });
    if (!ok) return;
    upsertConversation({ ...c, read_incognito: true });
  }
  if (getApp().activeId !== id) openConversation(id);
  if (!c.read_incognito) peekedId = id;
}

/** Reading without receipts on or off; turned off in the open chat, the chat is read now. */
export async function setReadIncognito(id: string, on: boolean) {
  const ok = await attempt(async () => {
    await api.setReadIncognito({ conversation_id: id, on });
    return true;
  });
  if (!ok) return;
  if (peekedId === id) peekedId = null;
  const c = getApp().conversations[id];
  if (c) upsertConversation({ ...c, read_incognito: on });
  if (!on && getApp().activeId === id && !isChatHidden(c)) void api.markRead({ conversation_id: id }).catch(() => undefined);
}

export function openSettings(section: SettingsSection | null = null) {
  setApp({ sidebar: "settings", settingsSection: section });
}

/** The Calls tab (a pane of the sidebar). */
export function openCalls() {
  setApp({ sidebar: "calls", settingsSection: null });
}

/** Notices from the server operator (a pane of the sidebar, like starred messages). */
export function openNotices() {
  setApp({ sidebar: "notices", settingsSection: null });
}

export async function openDirect(accountId: string) {
  const c = await attempt(() => api.openDirectConversation({ account_id: accountId }));
  if (!c) return;
  upsertConversation(c);
  setApp({ sidebar: "chats", chatFilter: c.archived ? "archived" : getApp().chatFilter === "archived" ? "all" : getApp().chatFilter });
  openConversation(c.id);
}

/** Reply privately: opens the direct chat with the author of a group message, quoting it. */
export async function replyPrivately(m: Message) {
  const c = await attempt(() => api.openDirectConversation({ account_id: m.sender_account_id }));
  if (!c) return;
  upsertConversation(c);
  setApp({ sidebar: "chats", chatFilter: c.archived ? "archived" : getApp().chatFilter === "archived" ? "all" : getApp().chatFilter });
  openConversation(c.id);
  setComposing(c.id, { replyTo: m, editing: null });
}

/** Opens "Note to Self", our conversation with ourselves (linked devices only). */
export async function openNoteToSelf() {
  const c = await attempt(() => api.openNoteToSelf());
  if (!c) return;
  upsertConversation(c);
  setApp({ sidebar: "chats", chatFilter: c.archived ? "archived" : getApp().chatFilter === "archived" ? "all" : getApp().chatFilter });
  openConversation(c.id);
}

// ---------------------------------------------------------------------------
// messages
// ---------------------------------------------------------------------------

/** The current session's id when the conversation shows one session (features/sessions). */
function sessionFilter(conversationId: string): { session_id?: string } {
  const key = viewKey(getApp().conversations[conversationId]);
  return key ? { session_id: key } : {};
}

/** The view changed while a page was loading (another session opened): the page is stale. */
function staleView(conversationId: string, key: string): boolean {
  return viewKey(getApp().conversations[conversationId]) !== key;
}

export async function loadMessages(conversationId: string) {
  const key = viewKey(getApp().conversations[conversationId]);
  setConvLoading(conversationId, true);
  try {
    const page = await api.getMessages({ conversation_id: conversationId, limit: PAGE, ...sessionFilter(conversationId) });
    if (staleView(conversationId, key)) return;
    addMessagePage(conversationId, page, page.length >= PAGE, true);
  } catch (e) {
    if (staleView(conversationId, key)) return;
    setConvLoading(conversationId, false);
    notifyError(e);
  }
}

export async function loadOlder(conversationId: string): Promise<number> {
  const s = getApp();
  const cm = s.convMessages[conversationId];
  if (!cm || cm.loading || !cm.hasMore) return 0;
  // The core pages by received_at (arrival order), the same order the list is shown in.
  const oldest = cm.ids.length ? s.messages[cm.ids[0]]?.received_at : undefined;
  const key = viewKey(s.conversations[conversationId]);
  setConvLoading(conversationId, true);
  try {
    const page = await api.getMessages({ conversation_id: conversationId, before: oldest, limit: PAGE, ...sessionFilter(conversationId) });
    if (staleView(conversationId, key)) return 0;
    addMessagePage(conversationId, page, page.length >= PAGE);
    return page.length;
  } catch (e) {
    if (staleView(conversationId, key)) return 0;
    setConvLoading(conversationId, false);
    notifyError(e);
    return 0;
  }
}

export async function sendText(conversationId: string, text: string, mentions: Mention[] = [], silent = false, everyone?: EveryoneMention) {
  const comp = getApp().composing[conversationId];
  if (comp?.editing) {
    const edited = await attempt(() => api.editMessage({ message_id: comp.editing!.id, text, mentions, ...(everyone ? { everyone } : {}) }));
    if (edited) upsertMessage(edited);
    setComposing(conversationId, { editing: null });
    return;
  }
  const replyTo = comp?.replyTo?.id;
  setComposing(conversationId, { replyTo: null });
  const m = await attempt(() => api.sendMessage({ conversation_id: conversationId, text, reply_to: replyTo, mentions, ...(everyone ? { everyone } : {}), ...(silent ? { silent } : {}) }));
  if (m) upsertMessage(m);
}

export async function sendMessage(req: Parameters<typeof api.sendMessage>[0]) {
  const comp = getApp().composing[req.conversation_id];
  const reply_to = req.reply_to ?? comp?.replyTo?.id;
  setComposing(req.conversation_id, { replyTo: null });
  const m = await attempt(() => api.sendMessage({ ...req, reply_to }));
  if (m) upsertMessage(m);
  return m;
}

/** Schedules a message (features/conversation/Scheduled); the quoted message as for sending. */
export async function scheduleMessage(req: Parameters<typeof api.scheduleMessage>[0]) {
  const comp = getApp().composing[req.conversation_id];
  const reply_to = req.reply_to ?? comp?.replyTo?.id;
  const s = await attempt(() => api.scheduleMessage({ ...req, reply_to }));
  if (s) setComposing(req.conversation_id, { replyTo: null });
  return s;
}

export async function react(m: Message, emoji: string | null) {
  const res = await attempt(() => api.react({ message_id: m.id, emoji }));
  if (res) upsertMessage(res);
}

export async function deleteMessages(ids: string[], forEveryone: boolean) {
  for (const id of ids) {
    await attempt(() => api.deleteMessage({ message_id: id, for_everyone: forEveryone }));
  }
}

// ---------------------------------------------------------------------------
// conversations
// ---------------------------------------------------------------------------

export async function patchConversation(conversationId: string, patch: ConversationSettingsPatch) {
  const c = await attempt(() => api.setConversationSettings({ conversation_id: conversationId, ...patch }));
  if (c) upsertConversation(c);
  return c;
}

export async function loadGroup(conversationId: string) {
  try {
    const g = await api.getGroupInfo({ conversation_id: conversationId });
    setApp((s) => ({ groups: { ...s.groups, [conversationId]: g } }));
    return g;
  } catch (e) {
    notifyError(e);
    return undefined;
  }
}

export async function setBlocked(accountId: string, blocked: boolean) {
  const c = await attempt(() => api.setBlocked({ account_id: accountId, blocked }));
  if (c) upsertContact(c);
}

export async function reloadConversations() {
  const list = await attempt(() => api.listConversations());
  if (list) setApp({ conversations: conversationMap(list) });
}

// ---------------------------------------------------------------------------
// back navigation (mobile back button, Escape key)
// ---------------------------------------------------------------------------

/** How many "back" steps are available from the current screen. */
export function navDepth(): number {
  const s = getApp();
  if (s.sidebar === "settings") return s.settingsSection === "blocked" ? 3 : s.settingsSection ? 2 : 1;
  if (s.sidebar === "stories") {
    const { open, composing } = useStories.getState();
    return open || composing ? 2 : 1;
  }
  if (s.sidebar !== "chats") return 1;
  if (s.activeId) return s.infoOpen || s.selection ? 2 : 1;
  return 0;
}

/** Goes one step back. Returns false when there is nothing to go back to. */
export function goBack(): boolean {
  const s = getApp();
  if (s.selection) {
    setApp({ selection: null });
    return true;
  }
  if (s.sidebar === "settings") {
    if (s.settingsSection === "blocked") setApp({ settingsSection: "privacy" });
    else if (s.settingsSection && window.matchMedia("(max-width: 767px)").matches) setApp({ settingsSection: null });
    else setApp({ sidebar: "chats", settingsSection: null });
    return true;
  }
  if (s.sidebar === "stories" && storiesBack()) return true;
  if (s.sidebar === "new_call") {
    setApp({ sidebar: "calls" });
    return true;
  }
  if (s.sidebar !== "chats") {
    setApp({ sidebar: "chats" });
    return true;
  }
  if (s.infoOpen) {
    setApp({ infoOpen: false });
    return true;
  }
  if (s.activeId) {
    openConversation(null);
    return true;
  }
  return false;
}

export function toggleSelect(conversationId: string, messageId: string) {
  const sel = getApp().selection;
  if (!sel || sel.conversationId !== conversationId) {
    setApp({ selection: { conversationId, ids: [messageId] } });
    return;
  }
  const ids = sel.ids.includes(messageId) ? sel.ids.filter((x) => x !== messageId) : [...sel.ids, messageId];
  setApp({ selection: ids.length ? { conversationId, ids } : null });
}

export async function refreshDetails() {
  const details = await attempt(() => api.getAccountDetails());
  if (details) setApp({ details });
}

export async function reloadContacts() {
  const list = await attempt(() => api.listContacts());
  if (list) setApp({ contacts: Object.fromEntries(list.map((c) => [c.account_id, c])) });
}
