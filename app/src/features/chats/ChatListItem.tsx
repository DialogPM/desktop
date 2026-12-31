import { BotBadge } from "../bots/BotBadge";
import { IconBan } from "@tabler/icons-react";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { OfficialBadge } from "../../components/OfficialBadge";
import { ContextMenu } from "../../components/Menus";
import { UserAvatar } from "../../components/UserAvatar";
import { formatListTime, isMuted, isUnread } from "../../lib/format";
import { useLocale, useLongPress } from "../../lib/hooks";
import { previewText, systemText } from "../../lib/messageText";
import { promptPreview } from "../prompts/promptText";
import { pollPreview } from "../polls/pollText";
import type { Conversation } from "../../lib/types";
import { openConversation, peekConversation } from "../../store/actions";
import { useApp } from "../../store/app";
import { usePeerOfficial } from "../../store/selectors";
import { viaAliasText } from "../../components/ViaAliasLine";
import { listActions } from "./dialogs";
import { isRequest } from "../conversation/requestActions";
import { disappearingLabel } from "../../lib/messageText";
import { PeerStoryButton } from "../stories/StoryRing";
import { usePeerStory } from "../stories/useStoryFeed";
import { AssistantListPill } from "../assistant/ConversationAssistant";

function useTypingText(conv: Conversation): string | null {
  const { t } = useTranslation();
  const typing = useApp((s) => s.typing[conv.id]);
  const names = typing ? Object.values(typing).map((x) => x.name) : [];
  if (!names.length) return null;
  if (conv.kind === "direct") return conv.peer_assistant ? t("assistant.peer.typing") : t("presence.typing");
  if (names.length === 1) return t("presence.typingName", { name: names[0] });
  return t("presence.typingMany", { count: names.length });
}

export const ChatListItem = memo(function ChatListItem({ conv, active }: { conv: Conversation; active: boolean }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const verified = useApp((s) => (conv.peer_account_id ? (s.contacts[conv.peer_account_id]?.verified ?? false) : false));
  const official = usePeerOfficial(conv);
  const typing = useTypingText(conv);
  const story = usePeerStory(conv);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const long = useLongPress((x, y) => setMenu({ x, y }));
  const muted = isMuted(conv);
  const last = conv.last_message;
  // View-once state: from the preview when the core sends it, else from the loaded message.
  const lastViewOnce = useApp((s) => !!last && (last.view_once === true || !!s.messages[last.id]?.view_once));
  // Our virtual assistant's reply: "Assistant: " before the text (from the preview, else the loaded message).
  const lastByAssistant = useApp((s) => !!last && last.outgoing && (last.assistant === "reply" || s.messages[last.id]?.assistant === "reply"));
  // The assistant's opening notice: a short line instead of the long text (both sides).
  const lastIsNotice = useApp((s) => !!last && (last.assistant === "notice" || s.messages[last.id]?.assistant === "notice"));
  const assistantMode = conv.kind === "direct" ? (conv.assistant_mode ?? null) : null;
  const unread = conv.unread_count;

  let preview: React.ReactNode = null;
  let lead: React.ReactNode = null;
  if (conv.locked) {
    // Neither what was written nor who is writing now.
    lead = (
      <span className="chat-row-icon" style={{ color: "var(--faint)" }}>
        <Icon name="lock" size={14} />
      </span>
    );
    preview = <span data-testid="chat-locked">{t("chatLock.locked")}</span>;
  } else if (typing) {
    preview = <span className="typing">{typing}</span>;
  } else if (conv.draft && !active) {
    preview = (
      <>
        <span className="draft-label">{t("chat.draft")}</span> {conv.draft}
      </>
    );
  } else if (last) {
    const text = last.deleted
      ? last.outgoing
        ? t("message.deletedByYou")
        : t("message.deleted")
      : last.kind === "system"
        ? (last.system && systemText(last.system, t)) || t("message.groupEvent")
        : lastIsNotice
          ? last.outgoing
            ? t("assistant.list.notice")
            : t("assistant.label")
          : last.prompt
            ? promptPreview(last.text, t)
            : last.poll
              ? pollPreview(last.text, t)
            : previewText(last.kind, last.text, t, lastViewOnce ? "view_once" : last.media_expired ? "expired" : null, last.note);
    const prefix =
      conv.kind === "group" && !last.deleted && last.kind !== "system" && !last.outgoing && last.sender_name
        ? `${last.sender_name.split(" ")[0]}: `
        : lastByAssistant && !last.deleted
          ? `${t("assistant.list.prefix")}: `
          : "";
    if (last.outgoing && !last.deleted && last.kind !== "system") {
      if (last.status === "failed") {
        lead = (
          <span className="chat-row-icon" style={{ color: "var(--danger)" }} aria-label={t("status.failed")}>
            <Icon name="alert" size={15} />
          </span>
        );
      } else {
        lead = (
          <span className="chat-row-icon" style={{ color: last.status === "read" ? "var(--accent-text)" : "var(--faint)" }} aria-label={t(`status.${last.status}`)}>
            <Icon name={last.status === "pending" ? "clock" : last.status === "sent" ? "check" : "checks"} size={last.status === "pending" ? 14 : 16} />
          </span>
        );
      }
    }
    preview = (
      <span style={last.deleted ? { fontStyle: "italic" } : undefined}>
        {prefix && <span className="chat-row-prefix">{prefix}</span>}
        {text}
      </span>
    );
  }

  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };

  return (
    <div className="chat-row-box">
      <button
        type="button"
        className="chat-row"
        data-active={active}
        data-assistant={assistantMode ?? undefined}
        data-menu-open={!!menu}
        onClick={(e) => {
          if (long.consumeClick()) return;
          // Alt+click: peek (read without receipts until the chat is left).
          if (e.altKey && !conv.note_to_self) void peekConversation(conv.id);
          else openConversation(conv.id);
        }}
        onContextMenu={openMenu}
        {...long.handlers}
      >
        <span className={story === undefined ? "chat-row-avatar" : "chat-row-avatar story-around"} data-new={story}>
          <UserAvatar name={conv.title} path={conv.avatar_path} seed={conv.id} size={50} group={conv.kind === "group"} bot={!!conv.bot} note={!!conv.note_to_self} />
          {conv.disappearing_seconds > 0 && (
            <span className="timer-badge" title={disappearingLabel(conv.disappearing_seconds, t)} aria-label={t("disappearing.title")}>
              <Icon name="timer" size={12} />
            </span>
          )}
        </span>
        <div className="chat-row-body">
          <div className="chat-row-top">
            <span className="chat-row-name">{conv.title}</span>
            {/* Aliases (direct chats): the alias of ours they found us by, else theirs we found them by. */}
            {conv.kind === "direct" && conv.via_alias ? (
              <bdi className="chat-row-alias" title={viaAliasText(t, conv.via_alias, conv.via_alias_name)}>
                {t("contact.viaAliasShort", { alias: conv.via_alias })}
              </bdi>
            ) : (
              conv.kind === "direct" && conv.found_alias && conv.title !== `@${conv.found_alias}` && <bdi className="chat-row-alias">@{conv.found_alias}</bdi>
            )}
            {conv.bot && <BotBadge small />}
            <OfficialBadge label={official} size={15} />
            {verified && (
              <span className="shield-mark" aria-label={t("safety.verified")}>
                <Icon name="shield" size={14} />
              </span>
            )}
            {last && (
              <span className="chat-row-time" data-unread={isUnread(conv)}>
                {formatListTime(last.sent_at, locale, t)}
              </span>
            )}
            {/* Not a <button>: the row is one already. Keyboard users have the context-menu key. */}
            <span
              className="chat-row-more"
              role="button"
              aria-label={t("common.more")}
              title={t("common.more")}
              aria-haspopup="menu"
              aria-expanded={!!menu}
              onClick={(e) => {
                e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ x: r.left, y: r.bottom + 4 });
              }}
            >
              <Icon name="chevron" size={16} />
            </span>
          </div>
          <div className="chat-row-bottom">
            {lead}
            {isRequest(conv) && (
              <span className="request-pill">{t(conv.kind === "group" ? "request.groupBadge" : "request.badge")}</span>
            )}
            <span className="chat-row-preview">{preview}</span>
            {conv.blocked && (
              <span className="chat-row-icon" aria-label={t("chat.block.blocked")}>
                <IconBan size={15} />
              </span>
            )}
            {muted && (
              <span className="chat-row-icon" aria-label={t("chat.muted")}>
                <Icon name="mute" size={15} />
              </span>
            )}
            {conv.pinned && !conv.archived && (
              <span className="chat-row-icon" aria-label={t("chat.pinned")}>
                <Icon name="pin" size={15} />
              </span>
            )}
            {unread > 0 && conv.unread_mentions > 0 && (
              <span className="unread-badge mention-badge" aria-label={t("mention.unread")}>
                @
              </span>
            )}
            {unread === 0 && conv.marked_unread && <span className="unread-badge unread-dot" data-muted={muted} role="img" aria-label={t("chat.unread")} data-testid="unread-dot" />}
            {unread > 0 && (
              <span className="unread-badge" data-muted={muted}>
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </div>
          {assistantMode && (
            <div className="chat-row-assistant">
              <AssistantListPill mode={assistantMode} />
            </div>
          )}
        </div>
      </button>
      {story !== undefined && (
        <PeerStoryButton conv={conv} fresh={story} onContextMenu={openMenu} onClickCapture={(e) => long.consumeClick() && e.stopPropagation()} {...long.handlers} />
      )}
      {menu && <ContextMenu position={menu} onClose={() => setMenu(null)} actions={listActions(conv, t)} title={conv.title} />}
    </div>
  );
});
