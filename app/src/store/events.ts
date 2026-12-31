// Subscribes to core events and keeps the store in sync. Also drives desktop
// notifications and the unread counter in the document title.

import { isChatHidden } from "../lib/chatLock";
import { BRAND_NAME } from "../brand";
import { notifications } from "@mantine/notifications";
import i18n from "../i18n";
import { api, onEvent, type Unlisten } from "../lib/api";
import { getAppearance } from "../lib/appearance";
import { applyCallSettings } from "../lib/callSettings";
import { applyAutoAnswer } from "../lib/autoAnswer";
import { applyDnd, dndActive } from "../lib/dnd";
import { activeProfile, applyProfiles, callNotifies, messageNotifies } from "../lib/notificationProfiles";
import { applyMediaCheck, applyMediaRetention } from "../lib/mediaRetention";
import { applyMediaSettings } from "../lib/mediaSettings";
import { applyDefaultTimer } from "../lib/defaultTimer";
import { applyChatFolders } from "../lib/chatFolders";
import { isMuted, isUnread, unreadTotal } from "../lib/format";
import { isVideoNote, previewText } from "../lib/messageText";
import { promptPreview } from "../features/prompts/promptText";
import { pollPreview } from "../features/polls/pollText";
import { getNotifyPrefs } from "../lib/notifyPrefs";
import { setAppBadge, showNotification } from "../lib/platform";
import type { NotificationChat } from "../lib/notificationOpen";
import { playInChat, playIncoming } from "../lib/sounds";
import { openConversation, openNotices, reloadConversations } from "./actions";
import { applyNotice, applyNoticeProgress, applyNoticesUnread, markNoticesRead, useNotices } from "./notices";
import { applyCallEntriesDeleted, applyCallLogChanged } from "./callLog";
import { loadStories } from "./stories";
import { isCallEntryId, missedCallNotification } from "../lib/callLog";
import { serverName } from "./selectors";
import type { ConferenceReminder, MissedCallEvent, Notice } from "../lib/types";
import { handleCallSignal } from "./calls";
import { handleTransferSignal, initTransfers, restoreTransfers } from "./transfers";
import { handleGroupCall, handleGroupCallKey, handleGroupCallSignal } from "./groupCalls";
import { applyAssistantSettings, applyAssistantState } from "../features/assistant/store";
import { messageInView } from "../features/sessions/sessionLogic";
import { sessionsChanged } from "../features/sessions/store";
import {
  getApp,
  removeConversation,
  removeMessage,
  resetSession,
  setApp,
  setTyping,
  upsertContact,
  upsertConversation,
  upsertMessage,
  useApp,
} from "./app";

/** Counts "connection" events, so a slower state query never overwrites a newer event. */
let connectionEvents = 0;
export function connectionEventCount(): number {
  return connectionEvents;
}

const typingTimers = new Map<string, number>();
/** Accounts already warned about this session (identity_conflict). */
const warnedConflicts = new Set<string>();

function windowFocused() {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** The chat a click on a notification opens. */
function chatOf(conversationId: string): NotificationChat | undefined {
  const accountId = getApp().appState?.account?.account_id;
  return accountId ? { account_id: accountId, conversation_id: conversationId } : undefined;
}

function markActiveRead() {
  const { activeId, conversations } = getApp();
  if (activeId && conversations[activeId] && isUnread(conversations[activeId]) && !isChatHidden(conversations[activeId]) && windowFocused()) {
    void api.markRead({ conversation_id: activeId }).catch(() => undefined);
  }
}

// Store updates from core events are applied together, a few milliseconds late: the core can
// send hundreds in a row (deleting a long chat, history sync), and a render per event made React
// give up ("Maximum update depth exceeded", a blank window). Order is kept: one queue for all.
const queued: (() => void)[] = [];
let flushTimer = 0;

function later(op: () => void) {
  queued.push(op);
  if (!flushTimer) flushTimer = window.setTimeout(flushQueued, 16);
}

function flushQueued() {
  flushTimer = 0;
  // Updates made in one task are rendered together.
  for (const op of queued.splice(0)) op();
}

/** Longest notice text put in a toast or a system notification (the view shows all of it). */
const NOTICE_PREVIEW = 160;

function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > NOTICE_PREVIEW ? `${one.slice(0, NOTICE_PREVIEW - 1)}…` : one;
}

/**
 * A notice from the server operator arrived (already verified by the core). It is announced
 * like a new message, but titled as coming from the server, never like a chat: nobody wrote
 * it in a conversation and it cannot be answered.
 */
function onNotice(n: Notice) {
  const fresh = !useNotices.getState().notices.some((x) => x.id === n.id);
  applyNotice(n);
  if (!fresh || n.read) return;
  const focused = windowFocused();
  if (useNotices.getState().viewOpen && focused) {
    markNoticesRead();
    return;
  }
  const t = i18n.t.bind(i18n);
  const title = t("notices.notifyTitle", { server: serverName(getApp()) || BRAND_NAME });
  const text = clip(n.title) || clip(n.body);
  if (focused) {
    notifications.show({
      color: "teal",
      title,
      message: text,
      autoClose: 8000,
      style: { cursor: "pointer" },
      onClick: () => openNotices(),
    });
  }
  // Do not disturb silences notices like messages (they are still listed and counted).
  if (dndActive()) return;
  const prefs = getNotifyPrefs();
  if (focused) return;
  if (prefs.sound) playIncoming();
  if (!prefs.desktop) return;
  // "Notification preview" off: the OS may show it on the lock screen, so no content.
  void showNotification(title, getAppearance().notifPreview ? text : t("notices.hidden"));
}

/**
 * A conference we are in starts in ten minutes, or now. Shown in the app, and as a system
 * notification when the window is not in front; do not disturb silences the sound and the
 * system notification, never the line in the app.
 */
function onConferenceReminder(r: ConferenceReminder) {
  const t = i18n.t.bind(i18n);
  const title = t(r.kind === "start" ? "conference.reminderStart" : "conference.reminderSoon");
  // A locked chat: that something starts, not what.
  const locked = !!getApp().conversations[r.conversation_id]?.locked;
  notifications.show({
    color: "teal",
    title,
    message: locked ? t("chatLock.locked") : r.title,
    autoClose: r.kind === "start" ? false : 20_000,
    style: { cursor: "pointer" },
    onClick: () => {
      setApp({ sidebar: "chats" });
      openConversation(r.conversation_id);
    },
  });
  if (dndActive()) return;
  const prefs = getNotifyPrefs();
  if (prefs.sound) playIncoming();
  if (windowFocused() || !prefs.desktop) return;
  // "Notification preview" off: the OS may show it on the lock screen, so no title.
  if (getAppearance().notifPreview && !locked) void showNotification(title, r.title, chatOf(r.conversation_id));
  else void showNotification(BRAND_NAME, title, chatOf(r.conversation_id));
}

/**
 * A call nobody answered on any of our devices: a system notification "Missed call from Ana",
 * silenced like a message by do not disturb and a muted chat, and without the name when
 * notification preview is off. Nothing while the Calls tab is in front (it lists it).
 */
function onMissedCall(ev: MissedCallEvent) {
  const s = getApp();
  const conv = s.conversations[ev.conversation_id];
  if (windowFocused() && s.sidebar === "calls") return;
  const n = missedCallNotification(
    ev,
    {
      name: conv?.title ?? s.contacts[ev.account_id]?.display_name ?? null,
      // A muted chat whose calls do not ring, or a notification profile that does not allow it.
      muted: !callNotifies(conv, { dnd: false, profile: activeProfile() }),
      dnd: dndActive(),
      notify: getNotifyPrefs().desktop,
      preview: getAppearance().notifPreview && !conv?.locked,
      brand: BRAND_NAME,
    },
    i18n.t.bind(i18n),
  );
  if (n) void showNotification(n.title, n.body, chatOf(ev.conversation_id));
}

export function startEventBridge(): () => void {
  const subs: Promise<Unlisten>[] = [
    onEvent("conversation_updated", (c) => later(() => upsertConversation(c))),
    onEvent("conversation_removed", (p) => later(() => removeConversation(p.conversation_id))),
    onEvent("message", (ev) => later(() => {
      upsertMessage(ev.message);
      if (!ev.is_new_incoming) return;
      const s = getApp();
      const prefs = getNotifyPrefs();
      const conv = s.conversations[ev.conversation_id];
      // Do not disturb silences everything (the message still arrives and counts as unread);
      // muted chats keep their exceptions (@mentions, replies to us); a notification profile
      // lets only its chats through (lib/notificationProfiles.ts).
      const muted = !messageNotifies(conv, ev.message, { dnd: dndActive(), profile: activeProfile() });
      // With sessions on, a message of another session than the one open is announced like one
      // of another chat and stays unread (features/sessions).
      const active = s.activeId === ev.conversation_id && !isChatHidden(conv) && messageInView(ev.message, conv);
      if (active && windowFocused()) {
        void api.markRead({ conversation_id: ev.conversation_id }).catch(() => undefined);
        if (!muted && prefs.soundInChat && !ev.message.silent) playInChat();
        return;
      }
      if (muted) return;
      // Sent without sound: the notification shows (always silent itself), nothing plays.
      if (prefs.sound && !ev.message.silent) playIncoming();
      if (!prefs.desktop) return;
      const m = ev.message;
      const t = i18n.t.bind(i18n);
      // "Notification preview" off: neither the content nor who sent it (sender or group name)
      // goes into the notification, which the OS may show on the lock screen or keep in its history.
      // A locked chat is announced the same way.
      if (!getAppearance().notifPreview || conv?.locked) {
        void showNotification(BRAND_NAME, t("notifications.hidden"), chatOf(ev.conversation_id));
        return;
      }
      const body = m.deleted ? t("message.deleted") : m.prompt ? promptPreview(m.prompt.text, t) : m.poll ? pollPreview(m.poll.question, t) : previewText(m.kind, m.text, t, m.view_once, isVideoNote(m));
      const title = conv?.kind === "group" ? `${m.sender_name} @ ${conv.title}` : (conv?.title ?? m.sender_name);
      void showNotification(title, body, chatOf(ev.conversation_id));
    })),
    onEvent("message_deleted", (p) =>
      later(() => {
        removeMessage(p.conversation_id, p.message_id);
        // A call deleted in its chat or expired with the chat's timer leaves the call log.
        if (isCallEntryId(p.message_id)) applyCallEntriesDeleted([p.message_id]);
      }),
    ),
    onEvent("call_log", (p) => later(() => applyCallLogChanged(p.unseen))),
    onEvent("missed_call", (p) => later(() => onMissedCall(p))),
    onEvent("typing", (p) => {
      const key = `${p.conversation_id}/${p.account_id}`;
      window.clearTimeout(typingTimers.get(key));
      setTyping(p.conversation_id, p.account_id, p.sender_name, p.typing, p.status ?? null);
      if (p.typing) {
        // Safety net in case the "stopped typing" event never arrives.
        typingTimers.set(key, window.setTimeout(() => setTyping(p.conversation_id, p.account_id, "", false), 8000));
      }
    }),
    onEvent("presence", (p) => setApp((s) => ({ presence: { ...s.presence, [p.account_id]: p } }))),
    onEvent("connection", (connection) => {
      connectionEvents++;
      setApp({ connection });
      // Transfers left open by a restart go on as soon as the account is connected.
      if (connection === "online") void restoreTransfers();
    }),
    onEvent("contact_updated", upsertContact),
    onEvent("profile_updated", (profile) => setApp({ profile })),
    onEvent("dnd_changed", (p) => applyDnd(p.until)),
    onEvent("notification_profiles_changed", (p) => applyProfiles(p)),
    onEvent("call_settings_changed", applyCallSettings),
    onEvent("auto_answer_changed", applyAutoAnswer),
    onEvent("media_retention_changed", applyMediaRetention),
    onEvent("media_settings_changed", applyMediaSettings),
    onEvent("media_check", applyMediaCheck),
    onEvent("default_disappearing_changed", applyDefaultTimer),
    onEvent("chat_folders_changed", applyChatFolders),
    onEvent("devices_changed", () => setApp((s) => ({ devicesVersion: s.devicesVersion + 1 }))),
    onEvent("pins_changed", () => setApp((s) => ({ pinsVersion: s.pinsVersion + 1 }))),
    onEvent("sessions_changed", (p) => later(() => sessionsChanged(p.conversation_id))),
    onEvent("group_updated", (g) => setApp((s) => ({ groups: { ...s.groups, [g.conversation_id]: g } }))),
    onEvent("history_sync", (p) => {
      setApp({ historySync: p });
      if (p.done) {
        void reloadConversations();
        window.setTimeout(() => setApp({ historySync: null }), 2500);
      }
    }),
    onEvent("conversations_reset", () =>
      later(() => {
        setApp({ convMessages: {}, messages: {}, activeId: null, infoOpen: false, selection: null });
        void reloadConversations();
      }),
    ),
    onEvent("call_signal", (p) => void handleCallSignal(p)),
    onEvent("file_transfer_signal", (p) => void handleTransferSignal(p)),
    initTransfers(),
    onEvent("group_call", (p) => handleGroupCall(p)),
    onEvent("group_call_signal", (p) => void handleGroupCallSignal(p)),
    onEvent("group_call_key", (p) => handleGroupCallKey(p)),
    onEvent("conference_reminder", (p) => later(() => onConferenceReminder(p))),
    onEvent("identity_conflict", (p) => {
      // Shown once per session and account; the conversation keeps a permanent notice.
      if (warnedConflicts.has(p.account_id)) return;
      warnedConflicts.add(p.account_id);
      notifications.show({
        color: "red",
        autoClose: false,
        title: i18n.t("security.conflictTitle"),
        message: i18n.t(p.own_account ? "security.conflictOwn" : "security.conflictPeer", {
          name: p.conversation_id ? (getApp().conversations[p.conversation_id]?.title ?? "") : "",
        }),
      });
    }),
    onEvent("message_send_error", (p) => {
      // Show the real reason once per message (and again when it finally fails).
      if (p.attempt !== 1 && !p.final) return;
      // Explained by the identity_conflict notification and the notice in the chat.
      if (p.error.startsWith("untrusted_identity")) return;
      // Explained under the message itself ("has no connected device... will be sent later");
      // these waits are retried quietly, so a toast on every retry would only be noise.
      if (p.error.startsWith("no_devices") && !p.final) return;
      console.warn(`send failed (attempt ${p.attempt}${p.final ? ", giving up" : ""}): ${p.error}`);
      notifications.show({
        color: "red",
        autoClose: p.final ? false : 10_000,
        title: i18n.t(p.final ? "message.sendFailed" : "message.sendRetrying"),
        message: p.error,
      });
    }),
    onEvent("notice", (n) => later(() => onNotice(n))),
    onEvent("notices_changed", (p) => later(() => applyNoticesUnread(p.unread))),
    onEvent("notice_media_progress", (p) => later(() => applyNoticeProgress(p))),
    onEvent("stories_changed", () => later(() => void loadStories())),
    onEvent("assistant_state", (p) => later(() => applyAssistantState(p))),
    onEvent("assistant_settings", (p) => later(() => applyAssistantSettings(p))),
    onEvent("logged_out", (p) => {
      resetSession();
      setApp((s) => ({
        loggedOutReason: p.reason,
        appState: { status: "no_account", account: null, default_server_url: s.appState?.default_server_url ?? "", local_protected: false },
      }));
    }),
  ];

  const onFocus = () => markActiveRead();
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onFocus);

  // The system noticed a change of network. "offline" is only a reason to check too: on some
  // systems it is said while a connection still works.
  const onNetwork = () => void api.checkConnection().catch(() => undefined);
  window.addEventListener("online", onNetwork);
  window.addEventListener("offline", onNetwork);

  // Unread count in the document title.
  const updateTitle = () => {
    const convs = Object.values(getApp().conversations);
    const unread = convs.filter((c) => !c.archived && !isMuted(c)).reduce((n, c) => n + unreadTotal(c), 0);
    const title = unread > 0 ? `(${unread}) ${BRAND_NAME}` : BRAND_NAME;
    if (document.title !== title) document.title = title;
    void setAppBadge(getNotifyPrefs().badge ? unread : 0);
  };
  updateTitle();
  const unsubTitle = useApp.subscribe((s, prev) => {
    if (s.conversations !== prev.conversations) updateTitle();
  });

  return () => {
    // Updates of this session must not land in the next one (account switch, logout).
    window.clearTimeout(flushTimer);
    flushTimer = 0;
    queued.length = 0;
    subs.forEach((p) => void p.then((un) => un()));
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onFocus);
    window.removeEventListener("online", onNetwork);
    window.removeEventListener("offline", onNetwork);
    unsubTitle();
  };
}
