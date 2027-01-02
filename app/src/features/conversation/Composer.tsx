import { offerFiles, TRANSFERS_AVAILABLE } from "../../store/transfers";
import { Popover, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmojiPicker } from "../../components/EmojiPicker";
import { UserAvatar } from "../../components/UserAvatar";
import { Icon } from "../../components/Icon";
import { AdaptiveMenu, ContextMenu } from "../../components/Menus";
import { api, IS_TAURI } from "../../lib/api";
import { pressSends, useEnterSends } from "../../lib/enterKey";
import { useIsMobile, useLocale } from "../../lib/hooks";
import {
  collectMentions,
  EVERYONE,
  filterCandidates,
  matchesEveryone,
  MAX_SUGGESTIONS,
  mentionQuery,
  picksFromMentions,
  shownMentions,
  splitMentions,
  wrapSelection,
  type MentionPick,
} from "../../lib/mentions";
import { isCovered } from "../../lib/spoiler";
import { disappearingLabel, isVideoNote, kindLabel } from "../../lib/messageText";
import { pickedFromFile, pickFiles, type PickedFile } from "../../lib/platform";
import type { Conversation, OutgoingAttachment } from "../../lib/types";
import { scheduleMessage, sendMessage, sendText } from "../../store/actions";
import { SendLaterDialog } from "./Scheduled";
import { getApp, setComposing, useApp } from "../../store/app";
import { memberName } from "../info/GroupInfoView";
import { ImageAnnotator } from "./ImageAnnotator";
import { LocationPicker } from "./LocationPicker";
import { CreatePollDialog } from "../polls/CreatePollDialog";
import { ViewOnceTextDialog } from "./ViewOnceTextDialog";
import { ViewOnceIcon } from "./ViewOnceViewer";
import { IconBellOff, IconCameraSelfie, IconChartBar, IconUsers } from "@tabler/icons-react";
import { imageAttachment, isImageFile, isVideoFile, rejectTooBig, releasePicked } from "./outgoingMedia";
import { ShareContactsDialog } from "./ShareContactsDialog";
import { QuoteBlock } from "./MessageBubble";
import { setVoiceDraft, useComposerImages, useSendMedia, useVoiceDrafts, type VoiceDraft } from "./uiStore";
import { VideoNoteDraftBar, VideoNoteRecorder } from "./VideoNoteRecorder";
import { VoiceDraftBar, VoiceRecorder } from "./VoiceRecorder";
import { HandBackButton } from "../assistant/ConversationAssistant";
import { sessionsOn } from "../sessions/sessionLogic";
import { commandQuery, matchingCommands } from "../bots/botText";
import { DictationPanel } from "../voiceText/DictationPanel";
import { dictationEnded } from "../voiceText/dictationSession";
import { MicButtons } from "../voiceText/MicButtons";

const TYPING_REFRESH_MS = 3000;
const TYPING_IDLE_MS = 4000;
const DRAFT_DELAY_MS = 800;

const nowMs = () => Date.now();
const NO_IMAGES: PickedFile[] = [];

export function Composer({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const enterSends = useEnterSends((s) => s.enterSends);
  const comp = useApp((s) => s.composing[conv.id]);
  const typingEnabled = useApp(
    (s) => s.details?.privacy.typing_indicators ?? true,
  );
  const openSendMedia = useSendMedia((s) => s.open);
  const locale = useLocale();
  // Pasted / dropped images waiting to be sent with the text (chips above the field).
  const images = useComposerImages((s) => s.byConv[conv.id]) ?? NO_IMAGES;
  // These images go behind a spoiler.
  const spoiler = useComposerImages((s) => !!s.spoiler[conv.id]);
  const [annotating, setAnnotating] = useState<PickedFile | null>(null);
  const [text, setText] = useState(conv.draft ?? "");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recording, setRecording] = useState<false | "voice" | "video" | "dictation">(false);
  // What was dictated so far: kept as the draft when the chat is left meanwhile.
  const dictated = useRef("");
  // A voice or video message recorded and kept to listen to before sending (kept when the chat is left).
  const voiceDraft = useVoiceDrafts((s) => s.byConv[conv.id]);
  const voiceSending = useRef(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number } | null>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [onceOpen, setOnceOpen] = useState(false);
  // "Send later" (features/conversation/Scheduled): right-click or long-press on Send.
  const [laterOpen, setLaterOpen] = useState(false);
  const longPress = useRef(0);
  const longPressed = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const typingTimer = useRef(0);
  const draftTimer = useRef(0);
  const latestText = useRef(text);

  // Entering / leaving edit mode swaps the input text (derived state, no effect needed).
  const editing = comp?.editing ?? null;
  const [editingId, setEditingId] = useState<string | null>(
    editing?.id ?? null,
  );
  const [beforeEdit, setBeforeEdit] = useState("");
  const [picks, setPicks] = useState<MentionPick[]>([]);
  const [beforeEditPicks, setBeforeEditPicks] = useState<MentionPick[]>([]);
  if ((editing?.id ?? null) !== editingId) {
    setEditingId(editing?.id ?? null);
    if (editing) {
      setBeforeEdit(text);
      setBeforeEditPicks(picks);
      setText(editing.text ?? "");
      setPicks(picksFromMentions(editing.text ?? "", shownMentions(editing)));
    } else {
      setText(beforeEdit);
      setPicks(beforeEditPicks);
    }
  }
  const mention = useMentionSuggestions(conv, inputRef);
  // The "/" commands an AI agent announced in a direct chat (features/agent), offered while the
  // text is a command being typed; like a bot's, a chosen command is sent as text.
  const agentCommands = conv.kind === "direct" && !conv.bot ? conv.commands : undefined;
  const [cmdActive, setCmdActive] = useState(0);
  const [cmdClosed, setCmdClosed] = useState(false);
  const cmdItems = useMemo(
    () => (agentCommands?.length && !cmdClosed && !editing ? matchingCommands(agentCommands, commandQuery(text)) : []),
    [agentCommands, cmdClosed, editing, text],
  );
  const cmdCurrent = Math.min(cmdActive, Math.max(cmdItems.length - 1, 0));
  const replyTo = comp?.replyTo ?? null;
  // "Send later" keeps only the id of the quoted message, which the core looks up in this
  // chat: a private reply (quoting a message of a group) cannot be scheduled.
  const canSchedule = !editing && !(replyTo && replyTo.conversation_id !== conv.id);
  // Sessions on and the current session is still empty: its first message becomes its title.
  const firstInSession = useApp((st) => sessionsOn(conv) && !!st.convMessages[conv.id]?.loaded && st.convMessages[conv.id].ids.length === 0);
  // Disappearing messages on: say so where the user types.
  const placeholder = firstInSession
    ? t("sessions.firstPlaceholder")
    : conv.disappearing_seconds > 0
      ? t("composer.placeholderTimed", { duration: disappearingLabel(conv.disappearing_seconds, t) })
      : t("composer.placeholder");

  useEffect(() => {
    latestText.current = text;
  }, [text]);

  // Selection to restore right after a programmatic text change (before any further typing).
  const pendingSel = useRef<[number, number] | null>(null);

  // Auto-grow the textarea up to 6 lines (max-height in CSS).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    // A scrollbar only once the text is taller than the field can grow. With the app zoomed,
    // heights round by a pixel and the field would otherwise show bars while empty.
    el.style.overflowY = el.scrollHeight > el.clientHeight + 2 ? "auto" : "hidden";
    if (pendingSel.current) {
      el.focus();
      el.setSelectionRange(...pendingSel.current);
      pendingSel.current = null;
    }
    // The placeholder counts too: the longer one of an empty session can wrap in a narrow window.
  }, [text, recording, placeholder]);

  useEffect(() => {
    if (replyTo || editing) inputRef.current?.focus();
  }, [replyTo, editing]);

  // Save the draft when leaving the conversation.
  useEffect(() => {
    const id = conv.id;
    return () => {
      window.clearTimeout(draftTimer.current);
      window.clearTimeout(typingTimer.current);
      if (getApp().composing[id]?.editing) return;
      const written = dictated.current || latestText.current;
      const draft = written.trim() ? written : null;
      void api.setDraft({ conversation_id: id, draft }).catch(() => undefined);
      if (lastTyping.current)
        void api
          .sendTyping({ conversation_id: id, typing: false })
          .catch(() => undefined);
    };
  }, [conv.id]);

  const stopTyping = () => {
    window.clearTimeout(typingTimer.current);
    if (lastTyping.current) {
      lastTyping.current = 0;
      void api
        .sendTyping({ conversation_id: conv.id, typing: false })
        .catch(() => undefined);
    }
  };

  const onChange = (value: string) => {
    setText(value);
    setCmdClosed(false);
    setCmdActive(0);
    if (!editing) {
      window.clearTimeout(draftTimer.current);
      draftTimer.current = window.setTimeout(() => {
        void api
          .setDraft({
            conversation_id: conv.id,
            draft: value.trim() ? value : null,
          })
          .catch(() => undefined);
      }, DRAFT_DELAY_MS);
    }
    if (!typingEnabled) return;
    const now = nowMs();
    if (value && now - lastTyping.current > TYPING_REFRESH_MS) {
      lastTyping.current = now;
      void api
        .sendTyping({ conversation_id: conv.id, typing: true })
        .catch(() => undefined);
    }
    window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(stopTyping, TYPING_IDLE_MS);
    if (!value) stopTyping();
  };

  /** `said`: a dictated text to send instead of what is in the field, which was empty. */
  const send = (silent = false, said?: string) => {
    const whole = said ?? text;
    const value = whole.trim();
    // Editing a message changes its text only; the images wait for the next message.
    const imgs = editing || said ? NO_IMAGES : images;
    if (!value && !imgs.length) return;
    if (imgs.length && rejectTooBig(imgs, t, locale)) return;
    // Mentions are computed on the untrimmed text, then shifted by the trimmed prefix.
    const lead = whole.length - whole.trimStart().length;
    const found = splitMentions(
      collectMentions(whole, picks)
        .map((m) => ({ ...m, start: m.start - lead }))
        .filter((m) => m.start >= 0 && m.start + m.length <= value.length),
    );
    // Too soon after the last mention of everyone: the text stays, to be sent later or changed.
    if (found.everyone && !editing && everyoneTooSoon(conv, t)) return;
    stopTyping();
    window.clearTimeout(draftTimer.current);
    setText("");
    setPicks([]);
    if (editing) setBeforeEdit("");
    if (imgs.length) {
      useComposerImages.getState().clear(conv.id);
      void sendImages(imgs, value, found, silent);
    } else void sendText(conv.id, value, found.mentions, silent, found.everyone);
    if (!editing)
      void api
        .setDraft({ conversation_id: conv.id, draft: null })
        .catch(() => undefined);
    inputRef.current?.focus();
  };

  /** Schedules what is in the composer (text and pasted images) instead of sending it now. */
  const scheduleAt = async (sendAt: number, silent: boolean) => {
    setLaterOpen(false);
    const value = text.trim();
    const imgs = images;
    if (editing || (!value && !imgs.length)) return;
    if (imgs.length && rejectTooBig(imgs, t, locale)) return;
    stopTyping();
    window.clearTimeout(draftTimer.current);
    const lead = text.length - text.trimStart().length;
    const found = splitMentions(
      collectMentions(text, picks)
        .map((m) => ({ ...m, start: m.start - lead }))
        .filter((m) => m.start >= 0 && m.start + m.length <= value.length),
    );
    const attachments: OutgoingAttachment[] = [];
    for (const f of imgs) attachments.push({ ...(await imageAttachment(f)), ...(spoiler ? { spoiler } : {}) });
    const s = await scheduleMessage({
      conversation_id: conv.id,
      text: value || undefined,
      ...(value ? found : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(silent ? { silent } : {}),
      send_at: sendAt,
    });
    if (!s) return;
    setText("");
    setPicks([]);
    if (imgs.length) {
      useComposerImages.getState().clear(conv.id);
      imgs.forEach(releasePicked);
    }
    void api.setDraft({ conversation_id: conv.id, draft: null }).catch(() => undefined);
    inputRef.current?.focus();
  };

  // Right-click or long-press on Send: without sound, or later.
  const laterHandlers = editing
    ? {}
    : {
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault();
          setSendMenu({ x: e.clientX, y: e.clientY });
        },
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === "mouse") return;
          longPressed.current = false;
          const at = { x: e.clientX, y: e.clientY };
          window.clearTimeout(longPress.current);
          longPress.current = window.setTimeout(() => {
            longPressed.current = true;
            setSendMenu(at);
          }, 500);
        },
        onPointerUp: () => window.clearTimeout(longPress.current),
        onPointerLeave: () => window.clearTimeout(longPress.current),
      };

  // One message with all the images, the text as caption (like SendMediaModal).
  const sendImages = async (files: PickedFile[], caption: string, found: ReturnType<typeof splitMentions>, silent: boolean) => {
    let sent = false;
    try {
      const attachments: OutgoingAttachment[] = [];
      for (const f of files) attachments.push({ ...(await imageAttachment(f)), ...(spoiler ? { spoiler } : {}) });
      sent = !!(await sendMessage({
        conversation_id: conv.id,
        text: caption || undefined,
        ...(caption ? found : {}),
        attachments,
        ...(silent ? { silent } : {}),
      }));
    } finally {
      // Not sent (the error was shown): give the images back to the composer.
      if (sent) files.forEach(releasePicked);
      else {
        useComposerImages.getState().add(conv.id, files);
        useComposerImages.getState().setSpoiler(conv.id, spoiler);
      }
    }
  };

  const removeImage = (f: PickedFile) => {
    useComposerImages.getState().remove(conv.id, f);
    releasePicked(f);
    inputRef.current?.focus();
  };

  const closeAnnotator = () => {
    setAnnotating(null);
    inputRef.current?.focus();
  };

  const insertEmoji = (e: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + e + text.slice(end);
    pendingSel.current = [start + e.length, start + e.length];
    onChange(next);
  };

  const attach = async (kind: "media" | "files") => {
    const files = await pickFiles({
      kind: kind === "media" ? "media" : "any",
      multiple: true,
    });
    if (files.length) openSendMedia(conv.id, files, kind);
  };

  const sendCommand = (command: string) => {
    stopTyping();
    window.clearTimeout(draftTimer.current);
    setText("");
    void sendText(conv.id, `/${command}`);
    void api.setDraft({ conversation_id: conv.id, draft: null }).catch(() => undefined);
    inputRef.current?.focus();
  };

  const pickMention = (c: MentionPick) => {
    const q = mention.query;
    const el = inputRef.current;
    if (!q || !el) return;
    if (c.accountId === EVERYONE && everyoneTooSoon(conv, t)) return;
    const caret = el.selectionStart ?? text.length;
    const insert = `@${c.name} `;
    const next = text.slice(0, q.start) + insert + text.slice(caret);
    setPicks((p) => [...p.filter((x) => x.accountId !== c.accountId || x.name !== c.name), c]);
    mention.dismiss(q.start);
    const pos = q.start + insert.length;
    pendingSel.current = [pos, pos];
    onChange(next);
    mention.close();
  };

  const format = (mark: string) => {
    const el = inputRef.current;
    if (!el) return;
    const r = wrapSelection(text, el.selectionStart ?? text.length, el.selectionEnd ?? text.length, mark);
    pendingSel.current = [r.start, r.end];
    onChange(r.text);
  };

  const sendDraft = (d: VoiceDraft) => {
    // Kept until it is sent: a refused send (attempt() says why) does not lose the recording.
    if (voiceSending.current) return;
    voiceSending.current = true;
    void sendMessage({ conversation_id: conv.id, attachments: [d.att], ...(d.viewOnce ? { view_once: true } : {}) })
      .then((m) => {
        if (m && useVoiceDrafts.getState().byConv[conv.id]?.att === d.att) setVoiceDraft(conv.id, null);
      })
      .finally(() => {
        voiceSending.current = false;
      });
  };

  /** Dictation is over: its text is in the message field, to be corrected and sent like any other. */
  const endDictation = (said: string, sendIt: boolean) => {
    dictated.current = "";
    setRecording(false);
    dictationEnded(said, sendIt, {
      send: (whole) => send(false, whole),
      fill: (whole) => {
        pendingSel.current = [whole.length, whole.length];
        onChange(whole);
      },
    });
  };

  const cancelPanel = () =>
    setComposing(conv.id, { replyTo: null, editing: null });

  return (
    <>
      {(replyTo || editing) && (
        <div className="composer-panel">
          {editing ? (
            <>
              <span style={{ color: "var(--accent-text)", display: "flex" }}>
                <Icon name="edit" size={19} />
              </span>
              <div className="reply-block">
                <div style={{ minWidth: 0 }}>
                  <div className="reply-who">{t("message.editing")}</div>
                  <div className="reply-text">{editing.text || kindLabel(editing.kind, t, isVideoNote(editing))}</div>
                </div>
              </div>
            </>
          ) : (
            replyTo && (
              <QuoteBlock
                mine={replyTo.outgoing}
                q={{
                  id: replyTo.id,
                  sender_name: replyTo.outgoing ? "You" : replyTo.sender_name,
                  kind: replyTo.kind,
                  note: isVideoNote(replyTo),
                  text: replyTo.text ?? replyTo.location?.name ?? null,
                  spoiler: isCovered(replyTo.attachments[0]),
                  thumbnail: isCovered(replyTo.attachments[0]) ? null : (replyTo.attachments[0]?.thumbnail ?? null),
                  // Reply privately: the group the quoted message comes from.
                  group_name: replyTo.conversation_id !== conv.id ? (getApp().conversations[replyTo.conversation_id]?.title ?? null) : null,
                }}
              />
            )
          )}
          <button type="button" className="icon-btn" data-tone="muted" onClick={cancelPanel} aria-label={t("common.cancel")}>
            <Icon name="x" size={19} />
          </button>
        </div>
      )}
      {images.length > 0 && !editing && !recording && !voiceDraft && (
        <div className="composer-chips" role="list" aria-label={t("composer.pastedImages")}>
          {images.map((f, i) => (
            <div key={f.url} className="composer-chip" role="listitem">
              <Tooltip label={t("composer.editImage")} openDelay={400}>
                <button type="button" className="composer-chip-img" onClick={() => setAnnotating(f)} aria-label={t("composer.openImage", { n: i + 1 })}>
                  <img src={f.url} alt="" draggable={false} />
                </button>
              </Tooltip>
              <button type="button" className="composer-chip-x" onClick={() => removeImage(f)} aria-label={t("composer.removeImage")}>
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
          <Tooltip label={t("spoiler.hint")} openDelay={400}>
            <button
              type="button"
              className="composer-chip-spoiler"
              aria-pressed={spoiler}
              aria-label={t("spoiler.hint")}
              onClick={() => useComposerImages.getState().setSpoiler(conv.id, !spoiler)}
            >
              <Icon name="eyeoff" size={16} />
              {t("spoiler.toggle")}
            </button>
          </Tooltip>
        </div>
      )}
      <div className="composer">
        {voiceDraft && !recording ? (
          voiceDraft.att.note ? (
            <VideoNoteDraftBar draft={voiceDraft} onDelete={() => setVoiceDraft(conv.id, null)} onSend={sendDraft} />
          ) : (
            <VoiceDraftBar draft={voiceDraft} onDelete={() => setVoiceDraft(conv.id, null)} onSend={sendDraft} />
          )
        ) : recording === "video" ? (
          <VideoNoteRecorder
            conversationId={conv.id}
            onCancel={() => setRecording(false)}
            onSend={(att) => {
              setRecording(false);
              void sendMessage({ conversation_id: conv.id, attachments: [att] });
            }}
          />
        ) : recording === "dictation" ? (
          <DictationPanel
            onText={(said) => {
              dictated.current = said;
            }}
            onDone={endDictation}
            onCancel={() => endDictation("", false)}
          />
        ) : recording ? (
          <VoiceRecorder
            conversationId={conv.id}
            onCancel={() => setRecording(false)}
            onSend={(att, viewOnce) => {
              setRecording(false);
              void sendMessage({ conversation_id: conv.id, attachments: [att], ...(viewOnce ? { view_once: true } : {}) });
            }}
          />
        ) : (
          <>
            <AdaptiveMenu
              position="top-start"
              target={
                <button type="button" className="composer-round" aria-label={t("composer.attach")}>
                  <Icon name="clip" size={20} />
                </button>
              }
              actions={[
                { key: "media", label: t("composer.photos"), icon: <Icon name="image" size={18} />, onClick: () => void attach("media") },
                { key: "file", label: t("composer.document"), icon: <Icon name="file" size={18} />, onClick: () => void attach("files") },
                // Files of any size, straight to the peer's device (store/transfers.ts).
                ...(TRANSFERS_AVAILABLE && conv.kind === "direct" && !conv.bot
                  ? [{ key: "transfer", label: t("transfer.menu"), icon: <Icon name="download" size={18} />, onClick: () => void offerFiles(conv.id) }]
                  : []),
                { key: "location", label: t("composer.location"), icon: <Icon name="mappin" size={18} />, onClick: () => setLocationOpen(true) },
                { key: "contact", label: t("composer.contact"), icon: <Icon name="user" size={18} />, onClick: () => setContactsOpen(true) },
                // Bots read text only.
                ...(conv.bot
                  ? []
                  : [
                      { key: "poll", label: t("poll.create"), icon: <IconChartBar size={18} />, onClick: () => setPollOpen(true) },
                      { key: "viewOnce", label: t("viewOnce.text"), icon: <ViewOnceIcon size={18} />, onClick: () => setOnceOpen(true) },
                    ]),
                // What is written (and the pasted images) goes at a chosen time (also by
                // right-click or long-press on Send).
                ...(!editing && (text.trim() || images.length)
                  ? [{ key: "silent", label: t("composer.sendSilent"), icon: <IconBellOff size={18} />, onClick: () => send(true) }]
                  : []),
                ...(canSchedule && (text.trim() || images.length)
                  ? [{ key: "later", label: t("scheduled.sendLater"), icon: <Icon name="clock" size={18} />, onClick: () => setLaterOpen(true) }]
                  : []),
              ]}
            />
            <div className="composer-field">
              {cmdItems.length > 0 && (
                <div className="mention-popup" role="listbox" aria-label={t("bots.commands")}>
                  {cmdItems.map((c, i) => (
                    <button
                      key={c.command}
                      type="button"
                      role="option"
                      aria-selected={i === cmdCurrent}
                      className="bot-cmd"
                      data-active={i === cmdCurrent}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setCmdActive(i)}
                      onClick={() => sendCommand(c.command)}
                    >
                      <span className="bot-cmd-name">/{c.command}</span>
                      <span className="bot-cmd-desc">{c.description}</span>
                    </button>
                  ))}
                </div>
              )}
              {mention.items.length > 0 && (
                <div className="mention-popup" role="listbox" aria-label={t("mention.suggestions")}>
                  {mention.items.map((c, i) => (
                    <button
                      key={c.accountId}
                      type="button"
                      role="option"
                      aria-selected={i === mention.active}
                      aria-disabled={(c.accountId === EVERYONE && !!mention.wait) || undefined}
                      className="mention-option"
                      data-active={i === mention.active}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => mention.setActive(i)}
                      onClick={() => pickMention(c)}
                    >
                      {c.accountId === EVERYONE ? (
                        <>
                          <span className="mention-everyone-icon">
                            <IconUsers size={16} />
                          </span>
                          <span style={{ flex: "none" }}>@{c.name}</span>
                          <span className="mention-option-hint">{mention.wait ?? t("mention.everyoneHint")}</span>
                        </>
                      ) : (
                        <>
                          <UserAvatar name={c.name} path={c.avatar} seed={c.accountId} size={28} />
                          <span className="truncate">{c.name}</span>
                        </>
                      )}
                    </button>
                  ))}
                </div>
              )}
              <textarea
                ref={inputRef}
                rows={1}
                // Escape closes the "/" menu, not the conversation (MainLayout's back navigation).
                data-own-escape={cmdItems.length > 0 || undefined}
                placeholder={placeholder}
                value={text}
                aria-label={placeholder}
                onChange={(e) => {
                  onChange(e.currentTarget.value);
                  mention.refresh();
                }}
                onSelect={mention.refresh}
                onBlur={() =>
                  window.setTimeout(() => {
                    mention.close();
                    setCmdClosed(true);
                  }, 150)
                }
                onFocus={() => setCmdClosed(false)}
                onKeyDown={(e) => {
                  if (cmdItems.length && !e.nativeEvent.isComposing) {
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      setCmdActive((cmdCurrent + (e.key === "ArrowDown" ? 1 : cmdItems.length - 1)) % cmdItems.length);
                      return;
                    }
                    if (e.key === "Tab") {
                      e.preventDefault();
                      onChange(`/${cmdItems[cmdCurrent].command} `);
                      return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendCommand(cmdItems[cmdCurrent].command);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setCmdClosed(true);
                      return;
                    }
                  }
                  if (mention.items.length && !e.nativeEvent.isComposing) {
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      mention.move(e.key === "ArrowDown" ? 1 : -1);
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      pickMention(mention.items[mention.active]);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (mention.query) mention.dismiss(mention.query.start);
                      return;
                    }
                  }
                  const mod = e.ctrlKey || e.metaKey;
                  if (mod && !e.altKey) {
                    const k = e.key.toLowerCase();
                    const mark = k === "b" && !e.shiftKey ? "*" : k === "i" && !e.shiftKey ? "_" : k === "x" && e.shiftKey ? "~" : k === "m" && e.shiftKey ? "`" : k === "p" && e.shiftKey ? "||" : null;
                    if (mark) {
                      e.preventDefault();
                      format(mark);
                      return;
                    }
                  }
                  if (!e.nativeEvent.isComposing && pressSends(e, enterSends, mobile && !IS_TAURI)) {
                    e.preventDefault();
                    send();
                  } else if (e.key === "Escape" && emojiOpen) {
                    e.stopPropagation();
                    setEmojiOpen(false);
                  } else if (e.key === "Escape" && (replyTo || editing)) {
                    e.stopPropagation();
                    cancelPanel();
                  } else if (e.key === "ArrowUp" && !text) {
                    // Edit the last own text message, like desktop messengers.
                    const s = getApp();
                    const ids = s.convMessages[conv.id]?.ids ?? [];
                    for (let i = ids.length - 1; i >= 0; i--) {
                      const m = s.messages[ids[i]];
                      if (m?.outgoing && m.kind === "text" && !m.deleted) {
                        e.preventDefault();
                        setComposing(conv.id, { editing: m, replyTo: null });
                        break;
                      }
                    }
                  }
                }}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files);
                  if (!files.length) return;
                  e.preventDefault();
                  const picked = files.map(pickedFromFile);
                  // Images become chips here (not while editing a message); anything else opens the dialog.
                  const imgs = editing ? [] : picked.filter(isImageFile);
                  const rest = picked.filter((f) => !imgs.includes(f));
                  if (imgs.length) useComposerImages.getState().add(conv.id, imgs);
                  if (rest.length) openSendMedia(conv.id, rest, rest.every((f) => isImageFile(f) || isVideoFile(f)) ? "media" : "files");
                }}
              />
              <Popover opened={emojiOpen} onChange={setEmojiOpen} position="top-end" withinPortal>
                <Popover.Target>
                  <button type="button" className="composer-emoji" onClick={() => setEmojiOpen((o) => !o)} aria-label={t("composer.emoji")}>
                    <Icon name="smile" size={20} />
                  </button>
                </Popover.Target>
                <Popover.Dropdown p={0}>
                  <EmojiPicker onPick={insertEmoji} />
                </Popover.Dropdown>
              </Popover>
              {/* A video message, next to the microphone and like it only while there is nothing to send. */}
              {!text.trim() && !editing && !images.length && (
                <Tooltip label={t("videoNote.record")}>
                  <button type="button" className="composer-emoji" onClick={() => setRecording("video")} aria-label={t("videoNote.record")}>
                    <IconCameraSelfie size={21} stroke={1.8} />
                  </button>
                </Tooltip>
              )}
            </div>
            {conv.assistant_mode === "human" && !editing && <HandBackButton conversationId={conv.id} />}
            {text.trim() || editing || images.length ? (
              <Tooltip label={editing ? t("common.save") : t("composer.send")}>
                <button
                  type="button"
                  className="composer-send"
                  onClick={() => {
                    // A long press opened the menu: not a send as well.
                    if (longPressed.current) longPressed.current = false;
                    else send();
                  }}
                  {...laterHandlers}
                  disabled={!text.trim() && (!!editing || !images.length)}
                  aria-label={editing ? t("common.save") : t("composer.send")}
                  aria-haspopup={editing ? undefined : "menu"}
                >
                  <Icon name={editing ? "check" : "send"} size={19} />
                </button>
              </Tooltip>
            ) : (
              <MicButtons onVoice={() => setRecording("voice")} onDictate={() => setRecording("dictation")} />
            )}
          </>
        )}
      </div>
      {sendMenu && (
        <ContextMenu
          position={sendMenu}
          onClose={() => setSendMenu(null)}
          actions={[
            { key: "silent", label: t("composer.sendSilent"), icon: <IconBellOff size={18} />, onClick: () => send(true) },
            { key: "later", label: t("scheduled.sendLater"), icon: <Icon name="clock" size={18} />, hidden: !canSchedule, onClick: () => setLaterOpen(true) },
          ]}
        />
      )}
      {laterOpen && <SendLaterDialog onPick={(at, silent) => void scheduleAt(at, silent)} onClose={() => setLaterOpen(false)} />}
      {locationOpen && <LocationPicker conversationId={conv.id} onClose={() => setLocationOpen(false)} />}
      {contactsOpen && <ShareContactsDialog conversationId={conv.id} onClose={() => setContactsOpen(false)} />}
      {pollOpen && <CreatePollDialog conversationId={conv.id} onClose={() => setPollOpen(false)} />}
      {onceOpen && <ViewOnceTextDialog conversationId={conv.id} onClose={() => setOnceOpen(false)} />}
      {annotating && (
        <ImageAnnotator
          file={annotating}
          onClose={closeAnnotator}
          onSave={(edited) => {
            useComposerImages.getState().replace(conv.id, annotating, edited);
            releasePicked(annotating);
            closeAnnotator();
          }}
        />
      )}
    </>
  );
}

interface Candidate extends MentionPick {
  avatar: string | null;
}

/** "Try again in 7 min", while everyone in the group was mentioned a short time ago. */
function everyoneWait(conv: Conversation, t: TFunction): string | null {
  const left = (conv.everyone_wait_until ?? 0) - Date.now();
  return left > 0 ? t("mention.everyoneWait", { minutes: Math.ceil(left / 60_000) }) : null;
}

/** Tells the user when everyone was mentioned too short a time ago to do it again. */
function everyoneTooSoon(conv: Conversation, t: TFunction): boolean {
  const wait = everyoneWait(conv, t);
  if (wait) notifications.show({ message: wait });
  return !!wait;
}

/** The @mention suggestion popup state (groups only). */
function useMentionSuggestions(conv: Conversation, inputRef: React.RefObject<HTMLTextAreaElement | null>) {
  const { t } = useTranslation();
  const group = useApp((s) => (conv.kind === "group" ? s.groups[conv.id] : undefined));
  const contacts = useApp((s) => s.contacts);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);

  const candidates = useMemo<Candidate[]>(() => {
    if (!group) return [];
    const firstNames = group.settings.member_names === "first_name";
    const out = new Map<string, Candidate>();
    for (const m of group.members) {
      if (m.is_me) continue;
      const contact = contacts[m.account_id];
      const name = firstNames ? memberName(m.display_name, t) : (contact?.display_name ?? m.display_name);
      out.set(m.account_id, { accountId: m.account_id, name, avatar: contact?.avatar_path ?? m.avatar_path });
    }
    // Hidden member list: suggest the people who wrote in the loaded history.
    if (group.members_hidden) {
      const s = getApp();
      for (const id of s.convMessages[conv.id]?.ids ?? []) {
        const msg = s.messages[id];
        if (!msg || msg.outgoing || msg.system || out.has(msg.sender_account_id)) continue;
        out.set(msg.sender_account_id, { accountId: msg.sender_account_id, name: msg.sender_name, avatar: null });
      }
    }
    return [...out.values()].filter((c) => c.name.trim()).sort((a, b) => a.name.localeCompare(b.name));
  }, [group, contacts, conv.id, t]);

  const open = query && query.start !== dismissed ? query.query : null;
  const items = open === null ? [] : filterCandidates(candidates, open);
  // Group admins may mention everyone. Last in the list, so that Enter never picks it by accident.
  const word = t("mention.everyone");
  if (open !== null && conv.can_mention_everyone && matchesEveryone(word, open)) {
    items.splice(MAX_SUGGESTIONS - 1);
    items.push({ accountId: EVERYONE, name: word, avatar: null });
  }

  const refresh = () => {
    const el = inputRef.current;
    if (el && !el.value) setDismissed(null);
    if (!el || (!candidates.length && !conv.can_mention_everyone)) return setQuery(null);
    const caret = el.selectionStart ?? 0;
    const q = el.selectionStart === el.selectionEnd ? mentionQuery(el.value, caret) : null;
    setQuery((old) => {
      if (old?.start !== q?.start || old?.query !== q?.query) setActive(0);
      return q;
    });
  };

  return {
    query,
    items,
    wait: everyoneWait(conv, t),
    active: Math.min(active, Math.max(0, items.length - 1)),
    setActive,
    move: (d: number) => setActive((a) => (a + d + items.length) % items.length),
    dismiss: (start: number) => setDismissed(start),
    close: () => setQuery(null),
    refresh,
  };
}
