// Dialogs and menu actions that apply to a whole conversation.
// Shared by the chat list (context menu) and the conversation header.

import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconArchive, IconArchiveOff, IconBan, IconBellCog, IconEraser, IconEyeOff, IconFileExport, IconFolderPlus, IconMail, IconPhoto, IconPinnedOff } from "@tabler/icons-react";
import { openAddToFolder } from "./folders";
import { Icon } from "../../components/Icon";
import type { TFunction } from "i18next";
import type { MenuAction } from "../../components/Menus";
import { OptionsDialog } from "../../components/OptionsDialog";
import { askPassword } from "../../components/PasswordPrompt";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { useChatBackgrounds } from "../../lib/chatBackground";
import { keepChatOpen } from "../../lib/chatLock";
import { isMuted, isUnread } from "../../lib/format";
import type { Conversation } from "../../lib/types";
import { attempt, loadMessages, markUnread, notifyOk, openConversation, patchConversation, peekConversation, setBlocked, setReadIncognito } from "../../store/actions";
import { askUnlockChat } from "../lock/chatUnlock";
import { openChatBackground } from "../conversation/ChatBackground";
import { MuteExceptions } from "./MuteExceptions";
import { getApp, setApp, upsertContact, upsertConversation } from "../../store/app";
import { openExportChat } from "./exportDialog";
import { ReportDialog } from "./ReportDialog";
import { RenameContactForm } from "./RenameContactForm";
import { DISAPPEARING_OPTIONS } from "../../lib/messageText";
import { sessionsAllowed, sessionsOn } from "../sessions/sessionLogic";
import { setSessionsEnabled } from "../sessions/store";
import { confirmDeleteSession } from "../sessions/deleteSession";

/** "Turn on sessions" / "Turn off sessions": direct chats with an ordinary account (features/sessions). */
function sessionsAction(conv: Conversation, t: TFunction): MenuAction {
  const on = !!conv.sessions_enabled;
  return {
    key: "sessions",
    label: t(on ? "sessions.disable" : "sessions.enable"),
    icon: <Icon name="panel" size={18} style={{ transform: "scaleX(-1)" }} />,
    hidden: !sessionsAllowed(conv),
    onClick: () => void setSessionsEnabled(conv, !on),
  };
}

const HOUR = 3_600_000;

/** Opens the "Edit name" dialog: a local name for a contact (only visible to us). */
export async function openRenameContact(accountId: string) {
  const contact = getApp().contacts[accountId] ?? (await attempt(() => api.getContact({ account_id: accountId })));
  if (!contact) return;
  upsertContact(contact);
  modals.open({ title: i18n.t("contact.rename"), children: <RenameContactForm contact={contact} />, size: 440 });
}

/**
 * "Add to contacts": someone who wrote to us (or whom we found) is not a contact until we save
 * them, and only contacts are offered when starting a new chat. Saving keeps their profile
 * name; "Edit name" can give them our own name afterwards.
 */
async function addToContacts(conv: Conversation) {
  const id = conv.peer_account_id;
  if (!id) return;
  const c = await attempt(() => api.renameContact({ account_id: id, name: null }));
  if (!c) return;
  upsertContact(c);
  // The conversation says whether its peer is a contact (this menu item goes away).
  const fresh = await api.getConversation({ conversation_id: conv.id }).catch(() => null);
  upsertConversation(fresh ?? { ...conv, peer_is_contact: true });
  notifyOk(i18n.t("contactCard.added"));
}

function addContactAction(conv: Conversation, t: TFunction): MenuAction {
  return {
    key: "addContact",
    label: t("contact.add"),
    icon: <Icon name="user" size={18} />,
    hidden: !canRename(conv) || !!conv.bot || conv.peer_is_contact !== false,
    onClick: () => void addToContacts(conv),
  };
}

/** True when the conversation is a direct chat with someone else (a contact that can be renamed). */
export function canRename(conv: Conversation): boolean {
  return conv.kind === "direct" && !!conv.peer_account_id && conv.peer_account_id !== getApp().details?.account.account_id;
}

export function openMuteDialog(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  modals.open({
    title: t("chat.mute.title"),
    children: (
      <OptionsDialog
        description={t("chat.mute.description")}
        initial="8h"
        options={[
          { value: "8h", label: t("chat.mute.h8") },
          { value: "1w", label: t("chat.mute.w1") },
          { value: "always", label: t("chat.mute.always") },
        ]}
        onConfirm={(v) => {
          const until = v === "always" ? -1 : Date.now() + (v === "8h" ? 8 * HOUR : 7 * 24 * HOUR);
          void patchConversation(conv.id, { muted_until: until });
        }}
      />
    ),
  });
}

/** A muted chat's exceptions: @mentions, replies to us, calls. */
export function openMuteExceptions(conv: Conversation) {
  modals.open({ title: i18n.t("chat.exceptions.title"), children: <MuteExceptions conversationId={conv.id} /> });
}

/** Locks the chat, after saying what that does and what it does not. */
export function confirmLockChat(conv: Conversation) {
  modals.openConfirmModal({
    title: i18n.t("chatLock.title"),
    children: <Text size="sm">{i18n.t("chatLock.body")}</Text>,
    labels: { confirm: i18n.t("chatLock.lock"), cancel: i18n.t("common.cancel") },
    onConfirm: () => {
      // The chat on screen stays open until it is left.
      if (getApp().activeId === conv.id && getApp().sidebar !== "settings") keepChatOpen(conv.id);
      void patchConversation(conv.id, { locked: true });
    },
  });
}

/** Turns the lock on (explained first) or off (only once unlocked). */
export async function toggleChatLock(conv: Conversation) {
  if (!conv.locked) confirmLockChat(conv);
  else if (await askUnlockChat(conv)) await patchConversation(conv.id, { locked: false });
}

function lockAction(conv: Conversation, t: TFunction): MenuAction {
  return {
    key: "lock",
    label: t(conv.locked ? "chatLock.turnOff" : "chatLock.lock"),
    icon: <Icon name="lock" size={18} />,
    onClick: () => void toggleChatLock(conv),
  };
}

function incognitoAction(conv: Conversation, t: TFunction): MenuAction {
  return {
    key: "incognito",
    label: conv.read_incognito ? t("chat.incognito.menuOff") : t("chat.incognito.turnOn"),
    icon: <IconEyeOff size={18} />,
    hidden: !!conv.note_to_self,
    onClick: () => void setReadIncognito(conv.id, !conv.read_incognito),
  };
}

function exceptionsAction(conv: Conversation, muted: boolean, t: TFunction): MenuAction {
  return {
    key: "exceptions",
    label: t("chat.exceptions.title"),
    icon: <IconBellCog size={18} />,
    hidden: !muted,
    onClick: () => openMuteExceptions(conv),
  };
}

export function openDisappearingDialog(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  modals.open({
    title: t("disappearing.title"),
    children: (
      <OptionsDialog
        description={t("disappearing.description")}
        initial={String(conv.disappearing_seconds)}
        options={DISAPPEARING_OPTIONS.map(([s, key]) => ({ value: String(s), label: t(`disappearing.${key}`) }))}
        onConfirm={(v) => void patchConversation(conv.id, { disappearing_seconds: Number(v) })}
      />
    ),
  });
}

/** An ended group: the member leaves it and its chat goes from this device. */
export function confirmDeleteEnded(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  modals.openConfirmModal({
    title: t("chat.delete.title", { name: conv.title }),
    children: <Text size="sm" c="dimmed">{t("chat.delete.body")}</Text>,
    labels: { confirm: t("chat.delete.confirm"), cancel: t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () =>
      void attempt(async () => {
        await api.deleteEndedGroup({ conversation_id: conv.id });
        if (getApp().activeId === conv.id) setApp({ activeId: null, infoOpen: false });
      }),
  });
}

export function confirmDeleteChat(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  const group = conv.kind === "group";
  // An active group can only be cleared: deleting it would lose the group.
  if (group && !conv.left) return confirmClearChat(conv);
  const self = conv.kind === "direct" && conv.peer_account_id === getApp().details?.account.account_id;
  const remove = async (everyone: boolean) => {
    // The choice in the dialog below is the confirmation, for the other side too: no password.
    await attempt(async () => {
      if (everyone) await api.deleteConversationForEveryone({ conversation_id: conv.id });
      else await api.deleteConversation({ conversation_id: conv.id });
      if (getApp().activeId === conv.id) setApp({ activeId: null, infoOpen: false });
    });
  };
  // Left groups and notes to self have nobody else to delete for.
  if ((group && conv.left) || self) {
    modals.openConfirmModal({
      title: t("chat.delete.title", { name: conv.title }),
      children: <Text size="sm" c="dimmed">{t("chat.delete.body")}</Text>,
      labels: { confirm: t("chat.delete.confirm"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => void remove(false),
    });
    return;
  }
  modals.open({
    title: t("chat.delete.title", { name: conv.title }),
    children: (
      <OptionsDialog
        initial="me"
        danger
        confirmLabel={t("chat.delete.confirm")}
        options={[
          { value: "me", label: t("chat.delete.forMe"), hint: t("chat.delete.body") },
          {
            value: "everyone",
            label: t("chat.delete.forBoth", { name: conv.title }),
            hint: t("chat.delete.forBothHint", { name: conv.title }),
          },
        ]}
        onConfirm={(v) => void remove(v === "everyone")}
      />
    ),
  });
}

export function confirmClearChat(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  const clear = async (everyone: boolean) => {
    const password = everyone ? await askPassword({ title: t("chat.clear.title"), confirmLabel: t("chat.clear.confirm") }) : null;
    if (everyone && password === null) return;
    await attempt(async () => {
      if (password !== null) await api.clearGroupForEveryone({ conversation_id: conv.id, password });
      else await api.clearConversation({ conversation_id: conv.id });
      // Clearing for everyone leaves a notice: reload instead of emptying the view.
      setApp((s) => ({
        convMessages: { ...s.convMessages, [conv.id]: { ids: [], hasMore: false, loading: false, loaded: !everyone } },
      }));
      if (everyone) await loadMessages(conv.id);
    });
  };
  const group = conv.kind === "group" && !conv.left;
  // Group admins can also clear the history for every member.
  if (group && getApp().groups[conv.id]?.my_role === "admin") {
    modals.open({
      title: t("chat.clear.title"),
      children: (
        <OptionsDialog
          initial="me"
          danger
          confirmLabel={t("chat.clear.confirm")}
          options={[
            { value: "me", label: t("chat.clear.forMe"), hint: t("chat.clear.groupBody") },
            { value: "everyone", label: t("chat.clear.forGroup"), hint: t("chat.clear.forGroupHint") },
          ]}
          onConfirm={(v) => void clear(v === "everyone")}
        />
      ),
    });
    return;
  }
  modals.openConfirmModal({
    title: t("chat.clear.title"),
    children: <Text size="sm" c="dimmed">{t(group ? "chat.clear.groupBody" : "chat.clear.body")}</Text>,
    labels: { confirm: t("chat.clear.confirm"), cancel: t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () => void clear(false),
  });
}

export function confirmBlock(accountId: string, name: string, block: boolean) {
  const t = i18n.t.bind(i18n);
  if (!block) {
    void setBlocked(accountId, false);
    return;
  }
  modals.openConfirmModal({
    title: t("chat.block.title", { name }),
    children: <Text size="sm" c="dimmed">{t("chat.block.body")}</Text>,
    labels: { confirm: t("chat.block.confirm"), cancel: t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () => void setBlocked(accountId, true),
  });
}

/** Asks why, then reports the account to the server for review and blocks it. */
export function confirmReportSpam(accountId: string) {
  modals.open({ title: i18n.t("security.reportTitle"), children: <ReportDialog accountId={accountId} />, size: 440 });
}

export function confirmLeaveGroup(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  modals.openConfirmModal({
    title: t("group.leave.title", { name: conv.title }),
    children: <Text size="sm" c="dimmed">{t("group.leave.body")}</Text>,
    labels: { confirm: t("group.leave.confirm"), cancel: t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () => void attempt(() => api.leaveGroup({ conversation_id: conv.id })),
  });
}

/** Opens the conversation with its details panel (contact or group info). */
function openInfo(conv: Conversation) {
  openConversation(conv.id);
  setApp({ infoOpen: true });
}

/** An exported chat can be read without any password: a locked one is unlocked first. */
async function exportOnceUnlocked(conv: Conversation) {
  if (await askUnlockChat(conv)) openExportChat(conv);
}

/** Actions for the chat list menu (the arrow on a row, right click, long press). */
export function listActions(conv: Conversation, t: TFunction): MenuAction[] {
  const muted = isMuted(conv);
  const group = conv.kind === "group";
  return [
    addContactAction(conv, t),
    {
      key: "rename",
      label: t("contact.renameShort"),
      icon: <Icon name="edit" size={18} />,
      hidden: !canRename(conv),
      onClick: () => void openRenameContact(conv.peer_account_id!),
    },
    {
      key: "archive",
      dividerBefore: canRename(conv),
      label: conv.archived ? t("chat.unarchive") : t("chat.archive"),
      icon: conv.archived ? <IconArchiveOff size={18} /> : <IconArchive size={18} />,
      onClick: () => void patchConversation(conv.id, { archived: !conv.archived, pinned: conv.archived ? conv.pinned : false }),
    },
    {
      key: "pin",
      label: conv.pinned ? t("chat.unpin") : t("chat.pin"),
      icon: conv.pinned ? <IconPinnedOff size={18} /> : <Icon name="pin" size={18} />,
      hidden: conv.archived,
      onClick: () => void patchConversation(conv.id, { pinned: !conv.pinned }),
    },
    {
      key: "folder",
      label: t("folders.addTo"),
      icon: <IconFolderPlus size={18} />,
      onClick: () => openAddToFolder(conv),
    },
    {
      key: "mute",
      label: muted ? t("chat.unmute") : t("chat.muteAction"),
      icon: muted ? <Icon name="bell" size={18} /> : <Icon name="mute" size={18} />,
      onClick: () => (muted ? void patchConversation(conv.id, { muted_until: null }) : openMuteDialog(conv)),
    },
    exceptionsAction(conv, muted, t),
    lockAction(conv, t),
    sessionsAction(conv, t),
    {
      key: "peek",
      label: t("chat.incognito.peek"),
      icon: <IconEyeOff size={18} />,
      hidden: conv.unread_count === 0 || !!conv.note_to_self || !!conv.read_incognito,
      onClick: () => void peekConversation(conv.id),
    },
    {
      key: "read",
      label: t("chat.markRead"),
      icon: <Icon name="check" size={18} />,
      // While reading without receipts the core marks nothing read (that is the mode): the
      // menu offers "Stop reading without receipts" instead of an action that would do nothing.
      // A mark set by hand can always be taken back.
      hidden: !conv.marked_unread && (conv.unread_count === 0 || !!conv.read_incognito),
      onClick: () => void attempt(() => api.markRead({ conversation_id: conv.id })),
    },
    {
      key: "unread",
      label: t("chat.markUnread"),
      icon: <IconMail size={18} />,
      hidden: isUnread(conv),
      onClick: () => void markUnread(conv.id),
    },
    {
      key: "block",
      label: conv.blocked ? t("chat.block.unblockName", { name: conv.title }) : t("chat.block.blockName", { name: conv.title }),
      icon: <IconBan size={18} />,
      // Not for groups, nor the notes to ourselves; a bot is stopped, not blocked.
      hidden: !canRename(conv) || !!conv.bot,
      onClick: () => confirmBlock(conv.peer_account_id!, conv.title, !conv.blocked),
    },
    {
      key: "info",
      dividerBefore: true,
      label: group ? t("group.info") : t("contact.info"),
      icon: <Icon name="info" size={18} />,
      onClick: () => openInfo(conv),
    },
    {
      key: "export",
      label: t("chat.export.action"),
      icon: <IconFileExport size={18} />,
      onClick: () => void exportOnceUnlocked(conv),
    },
    {
      key: "clear",
      label: t("chat.clear.action"),
      icon: <IconEraser size={18} />,
      color: group && !conv.left ? "red" : undefined,
      onClick: () => confirmClearChat(conv),
    },
    {
      key: "delete",
      label: t("chat.delete.action"),
      icon: <Icon name="trash" size={18} />,
      color: "red",
      // An active group can only be cleared: leave it first (from the group's info).
      hidden: group && !conv.left,
      onClick: () => confirmDeleteChat(conv),
    },
  ];
}

/** Actions for the conversation header "more" menu. */
export function headerActions(conv: Conversation, t: TFunction, blocked: boolean): MenuAction[] {
  const muted = isMuted(conv);
  return [
    {
      key: "info",
      label: conv.kind === "group" ? t("group.info") : t("contact.info"),
      icon: <Icon name="info" size={18} />,
      onClick: () => setApp({ infoOpen: true }),
    },
    addContactAction(conv, t),
    {
      key: "rename",
      label: t("contact.renameShort"),
      icon: <Icon name="edit" size={18} />,
      hidden: !canRename(conv),
      onClick: () => void openRenameContact(conv.peer_account_id!),
    },
    sessionsAction(conv, t),
    {
      key: "select",
      label: t("chat.selectMessages"),
      icon: <Icon name="check" size={18} />,
      onClick: () => setApp({ selection: { conversationId: conv.id, ids: [] } }),
    },
    {
      key: "mute",
      label: muted ? t("chat.unmute") : t("chat.muteAction"),
      icon: muted ? <Icon name="bell" size={18} /> : <Icon name="mute" size={18} />,
      onClick: () => (muted ? void patchConversation(conv.id, { muted_until: null }) : openMuteDialog(conv)),
    },
    exceptionsAction(conv, muted, t),
    {
      key: "background",
      label: t("chatBackground.title"),
      icon: <IconPhoto size={18} />,
      hidden: !useChatBackgrounds.getState().available,
      onClick: () => openChatBackground(conv),
    },
    incognitoAction(conv, t),
    lockAction(conv, t),
    {
      key: "disappearing",
      label: t("disappearing.title"),
      icon: <Icon name="clock" size={18} />,
      hidden: conv.left || (conv.kind === "group" && getApp().groups[conv.id]?.my_role !== "admin"),
      onClick: () => openDisappearingDialog(conv),
    },
    {
      key: "pin",
      label: conv.pinned ? t("chat.unpin") : t("chat.pin"),
      icon: conv.pinned ? <IconPinnedOff size={18} /> : <Icon name="pin" size={18} />,
      onClick: () => void patchConversation(conv.id, { pinned: !conv.pinned }),
    },
    {
      key: "archive",
      label: conv.archived ? t("chat.unarchive") : t("chat.archive"),
      icon: conv.archived ? <IconArchiveOff size={18} /> : <IconArchive size={18} />,
      onClick: () => void patchConversation(conv.id, { archived: !conv.archived }),
    },
    {
      key: "export",
      label: t("chat.export.action"),
      icon: <IconFileExport size={18} />,
      dividerBefore: true,
      onClick: () => void exportOnceUnlocked(conv),
    },
    {
      // The current session, while sessions are on (features/sessions).
      key: "deleteSession",
      label: t("sessions.delete"),
      icon: <Icon name="trash" size={18} />,
      color: "red",
      hidden: !sessionsOn(conv),
      onClick: () => confirmDeleteSession(conv.id, conv.session!.id),
    },
    {
      key: "clear",
      label: t("chat.clear.action"),
      icon: <IconEraser size={18} />,
      onClick: () => confirmClearChat(conv),
    },
    {
      key: "block",
      label: blocked ? t("chat.block.unblock") : t("chat.block.action"),
      icon: <IconBan size={18} />,
      color: blocked ? undefined : "red",
      hidden: conv.kind !== "direct" || !conv.peer_account_id,
      onClick: () => confirmBlock(conv.peer_account_id!, conv.title, !blocked),
    },
    {
      key: "report",
      label: t("security.reportSpam"),
      icon: <Icon name="alert" size={18} />,
      color: "red",
      hidden: conv.kind !== "direct" || !conv.peer_account_id,
      onClick: () => confirmReportSpam(conv.peer_account_id!),
    },
    {
      key: "leave",
      label: t("group.leave.action"),
      icon: <Icon name="logout" size={18} />,
      color: "red",
      hidden: conv.kind !== "group" || conv.left,
      onClick: () => confirmLeaveGroup(conv),
    },
    {
      key: "delete",
      label: t("chat.delete.action"),
      icon: <Icon name="trash" size={18} />,
      color: "red",
      // Groups: leave first (clearing is above).
      hidden: conv.kind === "group" && !conv.left,
      onClick: () => confirmDeleteChat(conv),
    },
  ];
}
