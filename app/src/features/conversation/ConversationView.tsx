import { Dropzone } from "@mantine/dropzone";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { pickedFromFile } from "../../lib/platform";
import type { Conversation } from "../../lib/types";
import { useApp } from "../../store/app";
import { confirmBlock, confirmDeleteChat, confirmDeleteEnded } from "../chats/dialogs";
import { BotFooter, BotLanding } from "../bots/BotConversation";
import { useBackgroundProps } from "./ChatBackground";
import { ChatHeader } from "./ChatHeader";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { PinnedBar } from "./PinnedBar";
import { ScheduledBar } from "./Scheduled";
import { RequestBar } from "./RequestBar";
import { isRequest } from "./requestActions";
import { JoinRequestsBanner } from "../groups/InviteDialogs";
import { GroupCallBanner } from "../calls/GroupCallScreen";
import { ConferenceBanner } from "../conferences/Conferences";
import { LiveLocationChatBanner } from "./LiveLocation";
import { IncognitoBanner } from "./IncognitoBanner";
import { SelectionBar } from "./SelectionBar";
import { isImageFile, isVideoFile } from "./outgoingMedia";
import { useComposerImages, useSendMedia } from "./uiStore";
import { AssistantZone, HumanChip } from "../assistant/ConversationAssistant";
import { loadMessages } from "../../store/actions";
import { getApp } from "../../store/app";
import { sessionsOn, viewKey } from "../sessions/sessionLogic";
import { SessionEmpty } from "../sessions/SessionEmpty";
import { SessionsPanel } from "../sessions/SessionsPanel";
import { usePanel, useSessionsUi } from "../sessions/store";

/** Why the composer is replaced by a notice, or null when the user can write. */
function useWriteBlock(conv: Conversation | undefined): "blocked" | "left" | "admins" | "ended" | null {
  const blocked = useApp((s) =>
    conv?.peer_account_id ? (s.contacts[conv.peer_account_id]?.blocked ?? conv.blocked) : (conv?.blocked ?? false),
  );
  const onlyAdmins = useApp((s) => (conv ? (s.groups[conv.id]?.settings.only_admins_send ?? false) : false));
  const ended = useApp((s) => (conv ? !!s.groups[conv.id]?.ended : false));
  if (!conv) return null;
  if (conv.kind === "direct" && blocked) return "blocked";
  if (conv.kind === "group" && ended) return "ended";
  if (conv.kind === "group" && conv.left) return "left";
  if (conv.kind === "group" && onlyAdmins && !conv.is_admin) return "admins";
  return null;
}

/** An ended group: who ended it, and deleting it from this device. */
function EndedBar({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const end = useApp((s) => s.groups[conv.id]?.ended);
  if (!end) return null;
  return (
    <div className="composer-blocked" data-ended>
      <span>{end.by_name === "You" ? t("group.endedByYou") : t("group.endedBy", { name: end.by_name })}</span>
      <button type="button" className="link-btn" onClick={() => (conv.left ? confirmDeleteChat(conv) : confirmDeleteEnded(conv))}>
        {t("chat.delete.action")}
      </button>
    </div>
  );
}

export function ConversationView({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const conv = useApp((s) => s.conversations[conversationId]);
  const selecting = useApp((s) => s.selection?.conversationId === conversationId);
  const openSendMedia = useSendMedia((s) => s.open);
  const block = useWriteBlock(conv);
  // Sessions (features/sessions): the list shows the current session only; switching sessions
  // (or turning them on or off) drops the loaded messages, and they are loaded again here.
  const view = viewKey(conv);
  const sessions = sessionsOn(conv);
  const panelOpen = usePanel().open;
  const sessionEmpty = useApp((s) => {
    const cm = s.convMessages[conversationId];
    return sessions && !!cm?.loaded && cm.ids.length === 0;
  });
  // On a narrow window the panel covers the chat: each chat opens with it closed.
  useEffect(() => useSessionsUi.setState({ overlayOpen: false }), [conversationId]);
  useEffect(() => {
    const cm = getApp().convMessages[conversationId];
    if (!cm?.loaded && !cm?.loading) void loadMessages(conversationId);
  }, [conversationId, view]);

  const background = useBackgroundProps(conversationId);

  if (!conv) return null;
  // Message request / group invite from a stranger: accept (or not) before writing.
  const request = !block && isRequest(conv);
  // Our virtual assistant answers here (ai) or asked for help (escalated): its zone replaces
  // the composer until we take over (features/assistant).
  const assistant = conv.kind === "direct" && !conv.bot && !block ? (conv.assistant_mode ?? null) : null;

  const body = (
    <div className="conversation" {...background}>
      {selecting ? <SelectionBar conversationId={conv.id} /> : <ChatHeader conv={conv} />}
      <PinnedBar conv={conv} />
      <ScheduledBar conv={conv} />
      <LiveLocationChatBanner conversationId={conv.id} />
      {conv.read_incognito && <IncognitoBanner conversationId={conv.id} />}
      {conv.kind === "group" && !conv.left && <ConferenceBanner conversationId={conv.id} />}
      {conv.kind === "group" && !conv.left && <GroupCallBanner conversationId={conv.id} />}
      {conv.kind === "group" && !conv.left && <JoinRequestsBanner conversationId={conv.id} />}
      {conv.bot && conv.bot.state === "none" && !conv.bot.deleted ? (
        <BotLanding conv={conv} bot={conv.bot} />
      ) : sessionEmpty ? (
        <SessionEmpty conv={conv} />
      ) : (
        <MessageList key={view} conversationId={conv.id} group={conv.kind === "group"} />
      )}
      {conv.bot && !block ? (
        <BotFooter conv={conv} bot={conv.bot} />
      ) : block === "ended" ? (
        <EndedBar conv={conv} />
      ) : block ? (
        <div className="composer-blocked">
          <span>{t(`chat.cannotWrite.${block}`)}</span>
          {block === "blocked" && conv.peer_account_id && (
            <button type="button" className="link-btn" onClick={() => confirmBlock(conv.peer_account_id!, conv.title, false)}>
              {t("chat.block.unblock")}
            </button>
          )}
        </div>
      ) : request ? (
        <>
          {(assistant === "ai" || assistant === "escalated") && <AssistantZone conv={conv} mode={assistant} />}
          <RequestBar conv={conv} />
        </>
      ) : assistant === "ai" || assistant === "escalated" ? (
        <AssistantZone conv={conv} mode={assistant} />
      ) : (
        <>
          {conv.kind === "direct" && conv.peer_assistant && <HumanChip conversationId={conv.id} />}
          <Composer key={conv.id} conv={conv} />
        </>
      )}
      {!block && !request && !conv.bot && (
        <Dropzone.FullScreen
          active
          multiple
          onDrop={(files) => {
            const picked = files.map(pickedFromFile);
            // Images join the composer as chips (sent with the typed text); anything else opens the dialog.
            const imgs = picked.filter(isImageFile);
            const rest = picked.filter((f) => !isImageFile(f));
            if (imgs.length) useComposerImages.getState().add(conv.id, imgs);
            if (rest.length) openSendMedia(conv.id, rest, rest.every(isVideoFile) ? "media" : "files");
          }}
          zIndex={250}
        >
          <div className="drop-inner">
            <div className="logo-tile">
              <Icon name="clip" size={30} />
            </div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{t("composer.dropTitle")}</div>
            <div className="hint" style={{ fontSize: 14.5 }}>{t("composer.dropHint", { name: conv.title })}</div>
          </div>
        </Dropzone.FullScreen>
      )}
    </div>
  );
  if (!sessions) return body;
  return (
    <div className="sessions-shell">
      {panelOpen && <SessionsPanel conv={conv} />}
      {body}
    </div>
  );
}
