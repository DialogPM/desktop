// Message-level actions (menus, jump, selection helpers).

import { modals } from "@mantine/modals";
import { IconArrowBackUp, IconDownload, IconHistory, IconPinnedOff, IconRefresh, IconStar, IconStarOff } from "@tabler/icons-react";
import { OptionsDialog } from "../../components/OptionsDialog";
import type { TFunction } from "i18next";
import { EmojiPicker } from "../../components/EmojiPicker";
import { Icon } from "../../components/Icon";
import type { MenuAction } from "../../components/Menus";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { canReplyPrivately } from "../../lib/mediaSettings";
import { copyText } from "../../lib/platform";
import type { Message } from "../../lib/types";
import { attempt, notifyOk, react, replyPrivately, toggleSelect } from "../../store/actions";
import { getApp, setApp, setComposing, upsertMessage } from "../../store/app";
import { ask, canAsk, canPick, shownOf, toggle, translatableOf, useTranslate } from "../../store/translate";
import { openTranslateInto } from "../translate/TranslateInto";
import { saveAttachment } from "./attachmentActions";
import { EditHistoryList } from "./EditHistory";
import { isExpiredAttachment, useMessageDialogs } from "./uiStore";

export function openReactionPicker(m: Message) {
  modals.open({
    title: i18n.t("message.react"),
    size: "auto",
    children: (
      <EmojiPicker
        onPick={(e) => {
          modals.closeAll();
          void react(m, e);
        }}
      />
    ),
  });
}

/** Pin durations offered (seconds): 24 hours, 7 days, 30 days, until unpinned (0). */
const PIN_DURATIONS = [86_400, 604_800, 2_592_000, 0] as const;

export function openPinDialog(m: Message) {
  const t = i18n.t.bind(i18n);
  modals.open({
    title: t("pin.title"),
    children: (
      <OptionsDialog
        description={t("pin.hint")}
        initial={String(PIN_DURATIONS[1])}
        confirmLabel={t("pin.confirm")}
        options={[
          { value: String(PIN_DURATIONS[0]), label: t("pin.h24") },
          { value: String(PIN_DURATIONS[1]), label: t("pin.d7") },
          { value: String(PIN_DURATIONS[2]), label: t("pin.d30") },
          { value: String(PIN_DURATIONS[3]), label: t("pin.forever") },
        ]}
        onConfirm={(v) => void pinMessage(m, Number(v))}
      />
    ),
  });
}

export async function pinMessage(m: Message, seconds: number | null) {
  const res = await attempt(() => api.pinMessage({ message_id: m.id, seconds }));
  if (res) upsertMessage(res);
}

export async function starMessage(m: Message, starred: boolean) {
  const res = await attempt(() => api.starMessage({ message_id: m.id, starred }));
  if (res) upsertMessage(res);
}

export function openEditHistory(m: Message) {
  modals.open({ title: i18n.t("message.editHistory"), size: "md", children: <EditHistoryList id={m.id} /> });
}

export function jumpTo(messageId: string) {
  setApp({ highlightId: messageId });
}

/** We may pin in this chat (an older core does not say: yes). */
export function canPin(conversationId: string): boolean {
  return getApp().conversations[conversationId]?.can_pin !== false;
}

function canEdit(m: Message): boolean {
  return !m.view_once && !m.poll && !m.prompt && m.outgoing && !m.deleted && m.kind !== "system" && m.kind !== "voice" && m.kind !== "location" && m.status !== "failed";
}

export function messageActions(m: Message, t: TFunction): MenuAction[] {
  const conversationId = m.conversation_id;
  const dialogs = useMessageDialogs.getState();
  // View-once messages: never copied, quoted, forwarded, saved or edited (react, delete are fine).
  const viewOnce = !!m.view_once;
  // Media erased by the retention period: nothing to forward or save (the core refuses too).
  const mediaExpired = m.attachments.some(isExpiredAttachment);
  // What is copied is what is on screen: the message, or its translation.
  const translation = useTranslate.getState();
  const translated = shownOf(translation, m);
  const saveable = viewOnce || mediaExpired ? undefined : m.attachments.find((a) => a.local_path);
  return [
    {
      key: "retry",
      label: t("message.retry"),
      icon: <IconRefresh size={18} />,
      hidden: m.status !== "failed",
      onClick: () =>
        void attempt(async () => {
          upsertMessage(await api.retryMessage({ message_id: m.id }));
        }),
    },
    {
      key: "reply",
      label: t("message.reply"),
      icon: <IconArrowBackUp size={18} />,
      // A view-once message is never quoted (the core refuses it).
      hidden: m.deleted || viewOnce,
      onClick: () => setComposing(conversationId, { replyTo: m, editing: null }),
    },
    {
      key: "replyPrivately",
      label: t("message.replyPrivately"),
      icon: <Icon name="lock" size={18} />,
      // A group message of someone else: answered in the direct chat with its author (as a
      // message request if they do not have us as a contact). Never a view-once message.
      hidden: !canReplyPrivately(m, getApp().conversations[conversationId]?.kind),
      onClick: () => void replyPrivately(m),
    },
    {
      key: "copy",
      label: t("message.copy"),
      icon: <Icon name="copy" size={18} />,
      hidden: m.deleted || viewOnce || !m.text,
      onClick: () => void copyText(translated?.text ?? m.text ?? "").then((ok) => ok && notifyOk(t("common.copied"))),
    },
    {
      key: "translate",
      label: translated ? t("translate.original") : t("translate.do"),
      icon: <Icon name="translate" size={18} />,
      hidden: !translated && !canAsk(translation, m),
      onClick: () => {
        const text = translatableOf(m);
        if (text) void (translated ? toggle(text) : ask(text));
      },
    },
    {
      key: "translateInto",
      label: t("translate.into"),
      icon: <Icon name="translate" size={18} />,
      // Also where there is no button: the message may be in a language the user reads.
      hidden: !canPick(translation, m),
      onClick: () => {
        const text = translatableOf(m);
        if (text) openTranslateInto(text);
      },
    },
    {
      key: "forward",
      label: t("message.forward"),
      icon: <Icon name="forward" size={18} />,
      hidden: m.deleted || viewOnce || mediaExpired,
      onClick: () => dialogs.setForward([m.id]),
    },
    {
      key: "edit",
      label: t("message.edit"),
      icon: <Icon name="edit" size={18} />,
      hidden: !canEdit(m),
      onClick: () => setComposing(conversationId, { editing: m, replyTo: null }),
    },
    {
      key: "editHistory",
      label: t("message.editHistory"),
      icon: <IconHistory size={18} />,
      hidden: m.deleted || !m.edited_at,
      onClick: () => openEditHistory(m),
    },
    {
      key: "save",
      label: t("message.save"),
      icon: <IconDownload size={18} />,
      hidden: m.deleted || !saveable,
      onClick: () => saveable && void saveAttachment(m, saveable),
    },
    {
      key: "pin",
      label: m.pinned_until ? t("pin.unpin") : t("pin.action"),
      icon: m.pinned_until ? <IconPinnedOff size={18} /> : <Icon name="pin" size={18} />,
      // Pins are for everyone in the chat: hidden where we may not pin (canPin).
      hidden: m.deleted || m.kind === "system" || !canPin(conversationId),
      onClick: () => (m.pinned_until ? void pinMessage(m, null) : openPinDialog(m)),
    },
    {
      key: "star",
      label: m.starred ? t("star.unstar") : t("star.action"),
      icon: m.starred ? <IconStarOff size={18} /> : <IconStar size={18} />,
      hidden: m.deleted || m.kind === "system",
      onClick: () => void starMessage(m, !m.starred),
    },
    {
      key: "info",
      label: t("message.info"),
      icon: <Icon name="info" size={18} />,
      hidden: !m.outgoing || m.deleted,
      onClick: () => dialogs.setInfo(m.id),
    },
    {
      key: "select",
      label: t("message.select"),
      icon: <Icon name="check" size={18} />,
      onClick: () => toggleSelect(conversationId, m.id),
    },
    {
      key: "delete",
      label: t("message.delete"),
      icon: <Icon name="trash" size={18} />,
      color: "red",
      dividerBefore: true,
      onClick: () => dialogs.setDelete({ conversationId, ids: [m.id] }),
    },
  ];
}

/** Used by the selection bar. */
export function selectedMessages(): Message[] {
  const s = getApp();
  return (s.selection?.ids ?? []).map((id) => s.messages[id]).filter((m): m is Message => !!m).sort((a, b) => a.sent_at - b.sent_at);
}
