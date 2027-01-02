import { BotButtons } from "../bots/BotButtons";
import { PromptCard } from "../prompts/PromptCard";
import { PollCard } from "../polls/PollCard";
import { TransferCard } from "../transfers/TransferCard";
import { startCall } from "../../store/calls";
import { openPreJoin } from "../calls/PreJoin";
import { ContactCards } from "./ContactCards";
import { Popover } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconBan, IconBellOff, IconStarFilled } from "@tabler/icons-react";
import { createContext, lazy, memo, Suspense, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { QUICK_REACTIONS } from "../../components/emojiData";
import { CheckBox } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { ContextMenu } from "../../components/Menus";
import { StatusTicks } from "../../components/StatusTicks";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { hueFor } from "../../lib/appearance";
import { api } from "../../lib/api";
import { formatTime, isEmojiOnly, mapsUrl } from "../../lib/format";
import { parseBlocks, parseRich, plainText, type Seg } from "../../lib/richText";
import { EVERYONE, shownMentions } from "../../lib/mentions";
import { MarkdownBlocks } from "./Markdown";
import { useLocale, useLongPress } from "../../lib/hooks";
import { kindLabel, nameOfOther, quoteIsOurs, systemText } from "../../lib/messageText";
import { openExternal } from "../../lib/platform";
import type { Mention, Message, QuotedMessage, QuotedStory, Reaction } from "../../lib/types";
import { attempt, react, toggleSelect } from "../../store/actions";
import { upsertMessage, useApp } from "../../store/app";
import { authorOf, postsOf } from "../../lib/stories";
import { openQuotedStory, useStories } from "../../store/stories";
import { SpoilerCover } from "./SpoilerCover";
import { BackfillNote, ExpiredMedia, FileCard, ImageGrid, VideoAttachment } from "./Attachments";
import { openMentionProfile } from "./mentionProfile";
import { jumpTo, messageActions, openReactionPicker } from "./messageActions";
import { isExpiredAttachment, isImage, isVideo } from "./uiStore";
import { VideoNote } from "./VideoNote";
import { VoicePlayer } from "./VoicePlayer";
import { useMapInfo } from "./mapInfo";
import { LiveLocationStatus } from "./LiveLocation";
import { ViewOnceBody } from "./ViewOnceBubble";
import { openJoinLink } from "../groups/InviteDialogs";
import { isInviteLink } from "../../lib/inviteLinks";
import { AssistantChips, AssistantLabel, AssistantNotice, AssistantSystemRow } from "../assistant/ConversationAssistant";
import { isAssistantSystem } from "../assistant/logic";
import { TranslateLine, useShownTranslation } from "../translate/TranslateLine";

const LocationMap = lazy(() => import("./maps"));

// ---------------------------------------------------------------------------
// pieces
// ---------------------------------------------------------------------------

/** The group of the message a text belongs to, for opening the profile of a mentioned member. */
const MentionChat = createContext<string | null>(null);

/** An @mention: it opens that person's profile, from what this device knows. */
function MentionText({ text, accountId, me }: { text: string; accountId: string; me?: string }) {
  const chat = useContext(MentionChat);
  if (accountId === EVERYONE || !chat)
    return (
      <span className="mention" data-me={accountId === EVERYONE || accountId === me}>
        {text}
      </span>
    );
  const open = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMentionProfile(chat, accountId);
  };
  // Not a <button>: a long name must wrap with the text around it.
  return (
    <span
      className="mention mention-link"
      data-me={accountId === me}
      role="link"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter") open(e);
      }}
    >
      {text}
    </span>
  );
}

function Segs({ segs, me }: { segs: Seg[]; me?: string }) {
  return (
    <>
      {segs.map((g, i) => {
        switch (g.t) {
          case "text":
            return <span key={i}>{g.text}</span>;
          case "link":
            return (
              <a
                key={i}
                href={g.href}
                rel="noopener noreferrer"
                className={g.suspicious ? "link-suspicious" : undefined}
                title={g.suspicious ? `${i18n.t("message.suspiciousLink")}\n${g.href}` : g.href}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (isInviteLink(g.href)) openJoinLink(g.href);
                  else void openExternal(g.href);
                }}
              >
                {g.text}
              </a>
            );
          case "mention":
            return (
              <MentionText key={i} text={g.text} accountId={g.accountId} me={me} />
            );
          case "code":
            return (
              <code key={i} className="fmt-code">
                {g.text}
              </code>
            );
          case "pre":
            return (
              <pre key={i} className="fmt-pre">
                {g.text}
              </pre>
            );
          case "bold":
            return (
              <strong key={i}>
                <Segs segs={g.children} me={me} />
              </strong>
            );
          case "italic":
            return (
              <em key={i}>
                <Segs segs={g.children} me={me} />
              </em>
            );
          case "strike":
            return (
              <s key={i}>
                <Segs segs={g.children} me={me} />
              </s>
            );
          case "spoiler":
            return (
              <Spoiler key={i}>
                <Segs segs={g.children} me={me} />
              </Spoiler>
            );
        }
      })}
    </>
  );
}

/**
 * ||Hidden text||: covered until clicked (the click only reveals it, it never opens a link in
 * it). Revealed for as long as the bubble is shown; never remembered.
 */
function Spoiler({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  if (shown) return <span className="spoiler">{children}</span>;
  const reveal = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShown(true);
  };
  return (
    <span
      className="spoiler"
      data-hidden
      role="button"
      tabIndex={0}
      aria-label={i18n.t("message.showSpoiler")}
      title={i18n.t("message.showSpoiler")}
      onClickCapture={reveal}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") reveal(e);
      }}
    >
      {children}
    </span>
  );
}

/** Message text with formatting, Markdown, @mentions and links; or its translation, the same way. */
function RichText({ m }: { m: Message }) {
  const me = useApp((s) => s.details?.account.account_id);
  const { text, mentions, everyone } = m;
  const translated = useShownTranslation(m);
  const blocks = useMemo(
    () => (translated ? parseBlocks(translated.text, translated.mentions) : parseBlocks(text ?? "", shownMentions({ mentions, everyone }))),
    [translated, text, mentions, everyone],
  );
  // A plain message stays inline text, exactly as before Markdown.
  if (blocks.length === 1 && blocks[0].t === "para") return <Segs segs={blocks[0].segs} me={me} />;
  return <MarkdownBlocks blocks={blocks} inline={(segs) => <Segs segs={segs} me={me} />} />;
}

/**
 * A message text outside its bubble (a photo's caption in the viewer, a version in the edit
 * history): the same marks, links and ||spoilers|| (hidden until clicked), without Markdown blocks.
 */
export function InlineRichText({ text, mentions }: { text: string; mentions?: Mention[] }) {
  const me = useApp((s) => s.details?.account.account_id);
  const segs = useMemo(() => parseRich(text, mentions ?? []), [text, mentions]);
  return <Segs segs={segs} me={me} />;
}

/** A click on a quote: goes to the original, or says that it is gone. */
function openQuoted(q: QuotedMessage) {
  if (q.missing) notifications.show({ message: i18n.t("message.quoteMissing") });
  else jumpTo(q.id);
}

/** Quoted message inside a bubble, or above the composer (`mine`: whose message it is, when known). */
export function QuoteBlock({ q, mine, onClick }: { q: QuotedMessage; mine?: boolean; onClick?: () => void }) {
  const { t } = useTranslation();
  const you = useApp(
    (s) => mine ?? quoteIsOurs(q, s.messages[q.id], () => [...Object.values(s.contacts), ...Object.values(s.groups).flatMap((g) => g.members.filter((x) => !x.is_me))].some((c) => c.display_name === "You")),
  );
  // Without formatting markers, and never the text of a spoiler.
  const gone = q.missing ? t("message.quoteMissing") : q.deleted ? t("message.deleted") : null;
  const text = gone ?? ((q.text ? plainText(q.text) : "") || kindLabel(q.kind, t, q.note) || "");
  return (
    <div
      className="reply-block"
      style={onClick ? undefined : { cursor: "default" }}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick();
            }
          : undefined
      }
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        {/* Reply privately: where the quoted message was written (only while we are in that group). */}
        {q.group_name && (
          <div className="reply-text" style={{ fontSize: 11.5, opacity: 0.8 }}>
            {you ? t("message.privateReplyYours", { group: q.group_name }) : t("message.privateReplyTo", { group: q.group_name })}
          </div>
        )}
        {/* No author: a private quote of a message that is not on this device. */}
        {(you || q.sender_name) && <div className="reply-who">{you ? t("common.you") : nameOfOther(q.sender_name, t("common.you"))}</div>}
        <div className="reply-text" data-gone={gone ? true : undefined}>
          {text}
        </div>
      </div>
      {q.spoiler && (
        <span className="reply-thumb">
          <SpoilerCover small />
        </span>
      )}
      {q.thumbnail && !q.spoiler && <img className="reply-thumb" src={q.thumbnail} alt="" />}
    </div>
  );
}

/** The story a message answered: it opens again while it is still on this device. */
function StoryQuote({ story, disabled }: { story: QuotedStory; disabled: boolean }) {
  const { t } = useTranslation();
  const supported = useStories((s) => s.feed.supported);
  // Its picture, while it is here: the message itself carries none.
  const picture = useStories((s) => postsOf(s.feed, authorOf(s.feed, story.story_id) ?? "").find((p) => p.id === story.story_id)?.photo?.thumbnail ?? null);
  const open = async () => {
    if (!(await openQuotedStory(story.story_id))) notifications.show({ color: "gray", message: t("stories.gone") });
  };
  return (
    <div data-story-quote style={story.available ? undefined : { opacity: 0.6 }}>
      <QuoteBlock
        q={{ id: story.story_id, sender_name: t("stories.one"), kind: story.kind === "photo" ? "image" : story.kind, text: story.available ? story.text : t("stories.gone"), thumbnail: story.available ? picture : null }}
        mine={false}
        onClick={story.available && supported && !disabled ? () => void open() : undefined}
      />
    </div>
  );
}

function Meta({ m, overlay }: { m: Message; overlay?: boolean }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const failed = m.outgoing && m.status === "failed";
  return (
    <div className={`bubble-meta${overlay ? " bubble-meta-overlay" : ""}`}>
      {m.starred && (
        <span className="meta-mark" title={t("star.starred")} aria-label={t("star.starred")}>
          <IconStarFilled size={11} />
        </span>
      )}
      {m.pinned_until && (
        <span className="meta-mark" title={t("pin.pinned")} aria-label={t("pin.pinned")}>
          <Icon name="pin" size={12} />
        </span>
      )}
      {m.silent && !m.deleted && (
        <span className="meta-mark" title={t("message.sentSilent")} role="img" aria-label={t("message.sentSilent")}>
          <IconBellOff size={12} />
        </span>
      )}
      {m.expires_at && (
        <span style={{ display: "flex" }} title={t("disappearing.title")}>
          <Icon name="clock" size={12} />
        </span>
      )}
      {m.edited_at && !m.deleted && <span>{t("message.edited")}</span>}
      <span>{formatTime(m.sent_at, locale)}</span>
      {m.outgoing && !m.deleted && !failed && <StatusTicks status={m.status} size={15} />}
      {failed && <span className="failed">· {t("status.failed")}</span>}
    </div>
  );
}

/** Why an outgoing message is waiting (neutral) or failed for good (no retry). */
function StatusReason({ m }: { m: Message }) {
  const { t } = useTranslation();
  const name = useApp((s) => s.conversations[m.conversation_id]?.title ?? "");
  if (m.status === "pending" && m.status_reason === "no_devices") {
    return (
      <div className="status-reason">
        <Icon name="clock" size={13} /> {t("message.noDevices", { name: name || t("message.recipient") })}
      </div>
    );
  }
  if (m.status === "failed" && m.status_reason === "account_gone") {
    return (
      <div className="status-reason status-reason-error">
        <Icon name="alert" size={13} /> {t("message.accountGone")}
      </div>
    );
  }
  return null;
}

function QuickReactions({ m, onDone }: { m: Message; onDone: () => void }) {
  const { t } = useTranslation();
  const mine = m.reactions.find((r) => r.is_me)?.emoji;
  return (
    <div className="quick-reactions">
      {QUICK_REACTIONS.map((e) => (
        <button
          type="button"
          key={e}
          data-mine={mine === e}
          onClick={() => {
            onDone();
            void react(m, mine === e ? null : e);
          }}
          aria-label={e}
        >
          {e}
        </button>
      ))}
      <button
        type="button"
        className="more"
        onClick={() => {
          onDone();
          openReactionPicker(m);
        }}
        aria-label={t("message.moreReactions")}
      >
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}

/** Reaction pill hanging off the bottom right corner of the bubble ("👍 2"). */
function Reactions({ m }: { m: Message }) {
  const { t } = useTranslation();
  const groups = new Map<string, Reaction[]>();
  for (const r of m.reactions) groups.set(r.emoji, [...(groups.get(r.emoji) ?? []), r]);
  if (!groups.size) return null;
  const total = m.reactions.length;
  return (
    <Popover position="bottom" withinPortal>
      <Popover.Target>
        <button
          type="button"
          className="reactions-pill"
          data-mine={m.reactions.some((r) => r.is_me)}
          onClick={(e) => e.stopPropagation()}
          aria-label={t("message.reactions")}
        >
          <span>{[...groups.keys()].join("")}</span>
          {total > 1 && <span>{total}</span>}
        </button>
      </Popover.Target>
      <Popover.Dropdown p={8} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 210 }}>
          {m.reactions.map((r) => (
            <div key={r.account_id + r.emoji} style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 4px" }}>
              <UserAvatar name={r.sender_name} seed={r.account_id} size={28} />
              <div className="flex1">
                <div style={{ fontSize: 14, fontWeight: 600 }}>{r.is_me ? t("common.you") : r.sender_name}</div>
                {r.is_me && (
                  <button type="button" className="link-btn" style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500 }} onClick={() => void react(m, null)}>
                    {t("message.tapToRemove")}
                  </button>
                )}
              </div>
              <span style={{ fontSize: 20 }}>{r.emoji}</span>
            </div>
          ))}
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

function LocationBody({ m }: { m: Message }) {
  const { t } = useTranslation();
  const loc = m.location;
  const live = m.live_location ?? null;
  // Tiles come through our own server, which then learns the area (not who looks): only load
  // them when asked. Live locations too: the map follows the position once shown.
  const [showMap, setShowMap] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const info = useMapInfo();
  return (
    <div className="location-card">
      {(loc || live?.active) && (
        <div
          className="location-map"
          ref={(el) => {
            if (el && !size && el.clientWidth > 0) setSize({ w: el.clientWidth, h: el.clientHeight });
          }}
        >
          {!loc ? (
            <div className="location-map-note">{t("location.liveWaiting")}</div>
          ) : showMap && info && !info.available ? (
            <div className="location-map-note">{t("location.mapUnavailable")}</div>
          ) : showMap && info && size ? (
            <Suspense fallback={null}>
              <LocationMap lat={loc.lat} lng={loc.lng} info={info} width={size.w} height={size.h} />
            </Suspense>
          ) : (
            <button
              type="button"
              className="location-map-load"
              title={t("location.mapPrivacy")}
              onClick={(e) => {
                e.stopPropagation();
                setShowMap(true);
              }}
            >
              <Icon name="mappin" size={22} />
              <span>{t("location.showMap")}</span>
            </button>
          )}
        </div>
      )}
      <div className="location-info">
        {live ? (
          <LiveLocationStatus m={m} />
        ) : (
          <>
            <div className="location-title">{loc?.name || t("kinds.location")}</div>
            {loc && <div className="location-sub">{loc.address || `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`}</div>}
          </>
        )}
        {loc && (
          <button
            type="button"
            className="location-open"
            title={t("location.openInMapsHint")}
            onClick={(e) => {
              e.stopPropagation();
              void openExternal(mapsUrl(loc.lat, loc.lng));
            }}
          >
            <Icon name="external" size={15} />
            {t("location.openInMaps")}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// row
// ---------------------------------------------------------------------------

interface RowProps {
  id: string;
  /** First message of a run from the same sender (larger gap, shows the sender name). */
  first: boolean;
  group: boolean;
  selecting: boolean;
  selected: boolean;
  highlighted: boolean;
}

export const MessageRow = memo(function MessageRow({ id, first, group, selecting, selected, highlighted }: RowProps) {
  const { t } = useTranslation();
  const m = useApp((s) => s.messages[id]);
  // Votes on polls go out like messages: not where we cannot write (left the group, or only
  // admins write there and we are not one).
  const canVote = useApp((s) => {
    const conv = m ? s.conversations[m.conversation_id] : undefined;
    if (!conv || conv.kind !== "group") return true;
    return !conv.left && (!(s.groups[conv.id]?.settings.only_admins_send ?? false) || !!conv.is_admin);
  });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [reactOpen, setReactOpen] = useState(false);
  const long = useLongPress((x, y) => {
    if (!selecting) setMenu({ x, y });
  });

  if (!m) return null;

  if (m.kind === "system" && m.system) {
    // Virtual assistant history (our side): coloured like the design, with the time.
    if (isAssistantSystem(m.system.type)) return <AssistantSystemRow m={m} />;
    if (m.system.type === "group_call") {
      // Group call history: tap to call the group.
      // Not missed when one of our devices joined it, or when we declined it.
      const missed = !/"(joined|declined)":true/.test(m.system.value ?? "");
      return (
        <div className="sys-row" style={{ paddingBottom: 6 }}>
          <button type="button" className="sys-note sys-call" data-missed={missed} onClick={() => openPreJoin(m.conversation_id)}>
            <span>
              <Icon name="users" size={13} />
            </span>
            <span>{systemText(m.system, t)}</span>
          </button>
        </div>
      );
    }
    if (m.system.type === "file_transfer") return <TransferCard m={m} />;
    if (m.system.type === "call") {
      // Call history: tap to call back.
      const missed = m.system.actor_name !== "You" && !/"status":"answered"/.test(m.system.value ?? "");
      return (
        <div className="sys-row" style={{ paddingBottom: 6 }}>
          <button type="button" className="sys-note sys-call" data-missed={missed} onClick={() => void startCall(m.conversation_id)}>
            <span>
              <Icon name="phone" size={13} />
            </span>
            <span>{systemText(m.system, t)}</span>
          </button>
        </div>
      );
    }
    if (m.system.type === "message_pinned" && m.system.value) {
      // "Ana pinned a message": tap to go to it.
      const target = m.system.value;
      return (
        <div className="sys-row" style={{ paddingBottom: 6 }}>
          <button type="button" className="sys-note sys-call" onClick={() => jumpTo(target)}>
            <span>
              <Icon name="pin" size={13} />
            </span>
            <span>{systemText(m.system, t)}</span>
          </button>
        </div>
      );
    }
    const alert = m.system.type === "identity_mismatch";
    const capture = m.system.type === "screen_captured" || m.system.type === "screenshot_notices_changed";
    return (
      <div className="sys-row" style={{ paddingBottom: 6 }}>
        <div className="sys-note" data-alert={alert}>
          <span>
            <Icon name={alert ? "alert" : capture ? "camera" : m.system.type === "disappearing_changed" ? "clock" : "lock"} size={13} />
          </span>
          <span>{systemText(m.system, t)}</span>
        </div>
      </div>
    );
  }

  // The "you are talking to a virtual assistant" message: a centered note, not a bubble.
  if (m.assistant === "notice" && !m.deleted && m.kind === "text") return <AssistantNotice m={m} />;

  const out = m.outgoing;
  // A virtual assistant's reply (ours or the peer's): purple bubble, labelled above the first of a run.
  const ai = m.assistant === "reply" && !m.deleted;
  // Media erased by the retention period: one placeholder, no media and no actions.
  const expired = m.attachments.filter(isExpiredAttachment);
  const live = m.attachments.filter((a) => !isExpiredAttachment(a));
  const images = live.filter(isImage);
  const videos = live.filter(isVideo);
  const voice = m.kind === "voice" ? live[0] : undefined;
  const files = live.filter((a) => !isImage(a) && !isVideo(a) && a !== voice);
  const emojiOnly = m.kind === "text" && !m.deleted && !m.reply_to && !m.story && !!m.text && isEmojiOnly(m.text);
  const media = !m.deleted && !m.view_once && (images.length > 0 || videos.length > 0 || m.kind === "location");
  // A video message alone is a circle on the chat's background; with anything else to show (or to
  // say about it), the circle sits in an ordinary bubble.
  const noteOnly =
    media && videos.length === 1 && !!videos[0].note && m.attachments.length === 1 && !m.text && !(videos[0].backfill && !videos[0].local_path);
  const showName = group && !out && first;
  const overlayMeta = media && !m.text && m.kind !== "location";
  const hasReactions = !m.deleted && m.reactions.length > 0;

  const onRowClick = () => {
    if (long.consumeClick()) return;
    if (selecting) toggleSelect(m.conversation_id, m.id);
  };

  let body: React.ReactNode;
  if (m.deleted) {
    body = (
      <>
        <div className="bubble-deleted">
          <IconBan size={15} />
          {m.deleted_by
            ? m.deleted_by === "You"
              ? t("message.deletedByYouAsAdmin")
              : t("message.deletedByAdmin", { name: m.deleted_by })
            : out
              ? t("message.deletedByYou")
              : t("message.deleted")}
        </div>
        <Meta m={m} />
      </>
    );
  } else if (m.view_once) {
    // View-once media: a placeholder, never the media itself (ViewOnceBubble.tsx).
    body = (
      <>
        {m.reply_to && <QuoteBlock q={m.reply_to} onClick={selecting || m.reply_to.group_id ? undefined : () => openQuoted(m.reply_to!)} />}
        {m.story && <StoryQuote story={m.story} disabled={selecting} />}
        <ViewOnceBody m={m} selecting={selecting} />
        <div className="bpad">
          <Meta m={m} />
        </div>
      </>
    );
  } else {
    body = (
      <>
        {m.reply_to && (
          <div className={media ? "bpad" : undefined}>
            <QuoteBlock q={m.reply_to} onClick={selecting || m.reply_to.group_id ? undefined : () => openQuoted(m.reply_to!)} />
          </div>
        )}
        {m.story && (
          <div className={media ? "bpad" : undefined}>
            <StoryQuote story={m.story} disabled={selecting} />
          </div>
        )}
        {images.length > 0 && <ImageGrid message={m} attachments={images} locale={i18n.language} />}
        {videos.map((a) =>
          a.note ? <VideoNote key={a.id} message={m} a={a} selecting={selecting} /> : <VideoAttachment key={a.id} message={m} a={a} />,
        )}
        {voice && <VoicePlayer message={m} a={voice} selecting={selecting} />}
        {expired.length > 0 && (
          <div className="bpad" style={{ paddingTop: 6 }}>
            <ExpiredMedia attachments={expired} voice={m.kind === "voice"} />
          </div>
        )}
        {files.map((a) => (
          <FileCard key={a.id} message={m} a={a} />
        ))}
        {m.attachments.some((a) => a.backfill && !a.local_path) && (
          <div className="bpad">
            {m.attachments.map((a) => (
              <BackfillNote key={a.id} message={m} a={a} />
            ))}
          </div>
        )}
        {m.kind === "location" && (m.location || m.live_location) && <LocationBody m={m} />}
        {m.contacts.length > 0 && <ContactCards messageId={m.id} contacts={m.contacts} />}
        {m.prompt ? (
          <PromptCard message={m} disabled={selecting} />
        ) : m.poll ? (
          <PollCard message={m} disabled={selecting} canVote={canVote} />
        ) : m.text && (
          <div className={`bubble-text bpad${emojiOnly ? " bubble-text-emoji" : ""}`}>
            <MentionChat.Provider value={selecting ? null : m.conversation_id}>
              <RichText m={m} />
            </MentionChat.Provider>
          </div>
        )}
        {overlayMeta ? (
          <Meta m={m} overlay />
        ) : (
          <div className="bpad">
            {/* What a voice message says has the button with it (VoiceTranscript.tsx). */}
            {m.kind === "voice" ? (
              <Meta m={m} />
            ) : (
              <TranslateLine message={m} disabled={selecting}>
                <Meta m={m} />
              </TranslateLine>
            )}
          </div>
        )}
        {m.buttons && m.buttons.length > 0 && <BotButtons message={m} disabled={selecting} />}
      </>
    );
  }

  return (
    <div
      className="msg-row"
      data-out={out}
      data-cont={!first}
      data-reacted={hasReactions}
      data-selectable={selecting}
      data-selected={selected}
      data-highlight={highlighted}
      data-message-id={m.id}
      // The reaction bar opens in a portal above the row: on the way to it the pointer leaves
      // the row, and the buttons it hangs from must not go away with the hover.
      data-actions-open={reactOpen || undefined}
      onClick={onRowClick}
      onContextMenu={(e) => {
        if (selecting) return;
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      {...long.handlers}
    >
      {selecting && (
        <span className="msg-check" aria-label={t("message.select")}>
          <CheckBox on={selected} round />
        </span>
      )}
      <div className="bubble-wrap">
        {ai && first && <AssistantLabel />}
        {/* Themes know a bubble without a background as data-emoji. */}
        <div className="bubble" data-out={out} data-media={media} data-emoji={emojiOnly || noteOnly} data-note={noteOnly} data-ai={ai}>
          {showName && (
            <div className="bubble-sender name-color bpad" style={{ ["--h" as string]: hueFor(m.sender_account_id) }}>
              {m.sender_name}
              <SenderLabel m={m} />
            </div>
          )}
          {m.forwarded && !m.deleted && (
            <div className="bubble-forwarded bpad">
              <Icon name="forward" size={13} /> {t("message.forwarded")}
            </div>
          )}
          {body}
          {hasReactions && <Reactions m={m} />}
          {!selecting && !m.deleted && (
            <div className="bubble-actions" onClick={(e) => e.stopPropagation()}>
              <Popover opened={reactOpen} onChange={setReactOpen} position="top" withinPortal radius={999}>
                <Popover.Target>
                  <button type="button" className="icon-btn" onClick={() => setReactOpen((o) => !o)} aria-label={t("message.react")}>
                    <Icon name="smile" size={16} />
                  </button>
                </Popover.Target>
                <Popover.Dropdown p={4}>
                  <QuickReactions m={m} onDone={() => setReactOpen(false)} />
                </Popover.Dropdown>
              </Popover>
              <button
                type="button"
                className="icon-btn"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ x: r.left, y: r.bottom });
                }}
                aria-label={t("common.more")}
              >
                <Icon name="more" size={16} />
              </button>
            </div>
          )}
        </div>
        {ai && out && m.assistant_meta && <AssistantChips meta={m.assistant_meta} />}
        {out && <StatusReason m={m} />}
        {m.status === "failed" && out && m.status_reason !== "account_gone" && (
          <button
            type="button"
            className="retry-link"
            onClick={(e) => {
              e.stopPropagation();
              void attempt(async () => upsertMessage(await api.retryMessage({ message_id: m.id })));
            }}
          >
            <Icon name="alert" size={13} /> {t("message.notSent")}
          </button>
        )}
      </div>
      {menu && (
        <ContextMenu
          position={menu}
          onClose={() => setMenu(null)}
          header={!m.deleted ? <QuickReactions m={m} onDone={() => setMenu(null)} /> : undefined}
          actions={messageActions(m, t)}
        />
      )}
    </div>
  );
});

/** The sender's member label in a group ("🎤 Host"): the group's current list when it is
 * loaded (labels change), else the one that came with the message. */
function SenderLabel({ m }: { m: Message }) {
  const live = useApp((s) => s.groups[m.conversation_id]?.members.find((x) => x.account_id === m.sender_account_id)?.label);
  const label = live !== undefined ? live : m.sender_label;
  if (!label) return null;
  return <span className="member-label">{label}</span>;
}
