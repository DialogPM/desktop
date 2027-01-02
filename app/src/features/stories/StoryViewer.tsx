// The open story: a card on a dark stage, like the call screens. Posts follow each other by
// themselves, first one author's, then the next one's. The bar stands still while the pointer is
// on the card, a reply is being written, the photo is not here yet, or something covers it. A
// video lasts as long as it plays, with the pointer on it too.

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { Icon, type IconName } from "../../components/Icon";
import { AdaptiveMenu, type MenuAction } from "../../components/Menus";
import { OfficialBadge } from "../../components/OfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import { api } from "../../lib/api";
import { useIsMobile } from "../../lib/hooks";
import { useMediaSrc } from "../../lib/media";
import { openExternal } from "../../lib/platform";
import { canLike, darkInk, ME, postsOf, step, storyBackground, storyDuration, storyKind, storyLink, storyTextSize } from "../../lib/stories";
import type { Story } from "../../lib/types";
import { attempt, notifyOk } from "../../store/actions";
import { upsertMessage, useApp } from "../../store/app";
import { closeStory, countStoryViews, deleteStory, downloadStory, likeStory, loadStories, markStorySeen, shownStories, useStories, type OpenStory } from "../../store/stories";
import { confirmReportSpam } from "../chats/dialogs";
import { overlayOpen } from "../layout/overlay";
import { Counts, openStoryViewers } from "./StoryViewers";
import { PublicMark } from "./StoryRing";
import { StoryVideoPage } from "./StoryVideoPage";
import { useStoryFeed, useStoryTimes } from "./useStoryFeed";

/** A press longer than this holds the story instead of turning the page. */
const HOLD_MS = 300;

/** The sound of the videos is off; kept until the app is closed. */
let silent = false;

function go(dir: 1 | -1) {
  const { open } = useStories.getState();
  if (!open) return;
  const to = step(shownStories(), open.order, open, dir);
  if (to) useStories.setState({ open: { ...open, ...to } });
  else if (dir === 1) closeStory();
}

export function StoryViewer({ open }: { open: OpenStory }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const feed = useStoryFeed();
  const { ago, left } = useStoryTimes();
  const profile = useApp((s) => s.profile);
  const own = open.author === ME;
  const posts = postsOf(feed, open.author);
  const index = posts.findIndex((s) => s.id === open.storyId);
  const post = index < 0 ? undefined : posts[index];
  const author = feed.authors.find((a) => a.account_id === open.author);
  const name = own ? t("stories.mine") : (author?.name ?? "");

  const [hover, setHover] = useState(false);
  const [held, setHeld] = useState(false);
  const [replying, setReplying] = useState(false);
  const [muted, setMuted] = useState(silent);
  /** The photo on screen, by story id. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const pressed = useRef(0);

  // Expired, deleted or its author blocked while it was open: on to the next one.
  const id = post?.id;
  useEffect(() => {
    if (!id) go(1);
  }, [id]);

  useEffect(() => {
    if (!post) return;
    markStorySeen(post);
    countStoryViews(post);
    void downloadStory(post);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per post, not at each new copy of it
  }, [id]);

  // The next one is fetched while this one is watched, so that nobody waits between them.
  const here = !!post && (!post.photo || !!post.photo.local_path);
  useEffect(() => {
    const at = useStories.getState().open;
    const next = here && at ? step(shownStories(), at.order, at, 1) : null;
    const story = next && postsOf(shownStories(), next.author).find((s) => s.id === next.storyId);
    if (story) void downloadStory(story);
  }, [id, here]);

  const video = post?.kind === "video";
  const ready = !!post && (post.kind === "text" || drawn === post.id);
  const paused = !ready || hover || held || replying;
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const duration = storyDuration(post?.text ?? "");

  useEffect(() => {
    // The bar of a video follows its player.
    if (!id || video) return;
    let frame = 0;
    let last = performance.now();
    let elapsed = 0;
    const tick = (now: number) => {
      // Frames stop while the window is hidden: that time does not count either.
      const passed = Math.min(now - last, 100);
      last = now;
      if (!pausedRef.current && !document.hidden && !overlayOpen()) elapsed += passed;
      if (bar.current) bar.current.style.width = `${Math.min(100, (elapsed / duration) * 100)}%`;
      if (elapsed >= duration) go(1);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [id, duration, video]);

  const onVideoProgress = useCallback((part: number) => {
    if (bar.current) bar.current.style.width = `${part * 100}%`;
  }, []);
  const onVideoEnd = useCallback(() => go(1), []);
  const sound = (on: boolean) => {
    silent = !on;
    setMuted(!on);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || overlayOpen()) return;
      if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      const rtl = document.documentElement.dir === "rtl";
      go((e.key === "ArrowRight") !== rtl ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Where the mouse is, from what is really under it: the menu and the questions are drawn over
  // the card, and closing them under the mouse sends the card no "leave".
  useEffect(() => {
    const over = (e: globalThis.PointerEvent) => setHover(e.pointerType === "mouse" && e.target instanceof Node && !!card.current?.contains(e.target));
    const out = () => setHover(false);
    const root = document.documentElement;
    root.addEventListener("pointerover", over);
    root.addEventListener("pointerleave", out);
    return () => {
      root.removeEventListener("pointerover", over);
      root.removeEventListener("pointerleave", out);
    };
  }, []);

  const onDraft = useCallback((busy: boolean) => setReplying(busy), []);

  if (!post) return <div className="story-stage" />;

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    pressed.current = performance.now();
    setHeld(true);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!held) return;
    setHeld(false);
    if (performance.now() - pressed.current > HOLD_MS) return;
    // A click on the first third goes back, anywhere else goes on.
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const back = document.documentElement.dir === "rtl" ? x > 2 / 3 : x < 1 / 3;
    go(back ? -1 : 1);
  };

  const link = storyLink(post.link);
  return (
    <div className="story-stage">
      {!mobile && <Round icon="x" size={44} label={t("common.close")} className="story-close" onClick={closeStory} />}
      <div className="story-frame">
        {!mobile && <Round icon="chevron" size={48} label={t("lightbox.previous")} className="story-prev" onClick={() => go(-1)} disabled={!step(feed, open.order, open, -1)} />}
        <div
          className="story-card"
          data-testid="story-card"
          ref={card}
          onPointerLeave={() => setHeld(false)}
        >
          <div className="story-page" onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => setHeld(false)}>
            {post.kind === "video" ? (
              <StoryVideoPage key={post.id} post={post} paused={held || replying} muted={muted} onMuted={setMuted} onProgress={onVideoProgress} onEnd={onVideoEnd} />
            ) : post.kind === "photo" ? (
              <StoryPhotoPage post={post} onReady={setDrawn} />
            ) : (
              <StoryTextPage post={post} />
            )}
          </div>
          <div className="story-shade" data-at="top" />
          {post.kind !== "text" && <div className="story-shade" data-at="bottom" />}
          <div className="story-bars" role="img" aria-label={`${index + 1} / ${posts.length}`}>
            {posts.map((p, i) => (
              <span key={p.id}>
                <span ref={i === index ? bar : undefined} style={i === index ? undefined : { width: i < index ? "100%" : 0 }} />
              </span>
            ))}
          </div>
          <div className="story-head">
            {own ? <UserAvatar name={profile?.name || "?"} path={profile?.avatar_path} seed="me" size={36} /> : <UserAvatar name={name} path={author?.avatar_path} seed={open.author} size={36} />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="name-badges">
                <div className="story-name truncate">{name}</div>
                {!own && <OfficialBadge label={author?.official} />}
                {post.public && <PublicMark />}
              </div>
              <div className="story-time truncate">
                {ago(post)} · {left(post)}
              </div>
            </div>
            {video && (
              <button type="button" className="story-tool" onClick={() => sound(muted)} title={t(muted ? "stories.soundOn" : "stories.soundOff")} aria-label={t(muted ? "stories.soundOn" : "stories.soundOff")}>
                <Icon name={muted ? "speakeroff" : "speaker"} size={20} />
              </button>
            )}
            <AdaptiveMenu
              target={
                <button type="button" className="story-tool" aria-label={t("common.more")}>
                  <Icon name="more" size={20} />
                </button>
              }
              actions={own ? ownActions(post, t) : authorActions(open.author, t)}
            />
            {mobile && (
              <button type="button" className="story-tool" onClick={closeStory} aria-label={t("common.close")}>
                <Icon name="x" size={20} />
              </button>
            )}
          </div>
          <div className="story-bottom">
            {link && (
              <button type="button" className="story-link" title={link.href} onClick={() => void openExternal(link.href)}>
                <Icon name="link" size={15} />
                <span className="truncate" dir="ltr">
                  {link.hostname + (link.pathname === "/" ? "" : link.pathname)}
                </span>
              </button>
            )}
            {post.kind !== "text" && post.text && <p className="story-caption" dir="auto">{post.text}</p>}
          </div>
        </div>
        {!mobile && <Round icon="chevron" size={48} label={t("common.next")} className="story-next" onClick={() => go(1)} />}
      </div>
      {own ? <OwnFooter post={post} /> : <ReplyFooter key={post.id} post={post} name={name} onBusy={onDraft} />}
    </div>
  );
}

/** The menu of one of our own posts. */
function ownActions(post: Story, t: TFunction): MenuAction[] {
  return [{ key: "delete", label: t("message.delete"), icon: <Icon name="trash" size={18} />, color: "red", onClick: () => confirmDelete(post, t) }];
}

/** The menu of somebody else's posts. The author of a public one too, contact or not: blocking is
 *  how one stops seeing them. */
function authorActions(accountId: string, t: TFunction): MenuAction[] {
  return [{ key: "report", label: t("security.reportConfirm"), icon: <Icon name="alert" size={18} />, color: "red", onClick: () => confirmReportSpam(accountId) }];
}

function confirmDelete(post: Story, t: TFunction) {
  modals.openConfirmModal({
    title: t("stories.deleteTitle"),
    children: (
      <Text size="sm" c="dimmed" lineClamp={2}>
        {post.text || t(storyKind({ kind: post.kind, link: null }).label)}
      </Text>
    ),
    labels: { confirm: t("message.delete"), cancel: t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () => void attempt(() => deleteStory(post)),
  });
}

function StoryTextPage({ post }: { post: Story }) {
  const background = storyBackground(post.background);
  return (
    <div className="story-text" data-dark-ink={darkInk(background)} style={{ background, fontSize: storyTextSize(post.text) }}>
      <p dir="auto">{post.text}</p>
    </div>
  );
}

function StoryPhotoPage({ post, onReady }: { post: Story; onReady: (id: string) => void }) {
  const { t } = useTranslation();
  const src = useMediaSrc(post.photo?.local_path, "image/jpeg");
  const failed = useStories((s) => !!s.failed[post.id]);
  const thumb = post.photo?.thumbnail;
  return (
    <div className="story-photo">
      {thumb && <img className="story-photo-back" src={thumb} alt="" aria-hidden draggable={false} />}
      {src && <img key={post.id} className="story-photo-img" src={src} alt={post.text || t("kinds.photo")} draggable={false} onLoad={() => onReady(post.id)} />}
      {!src && failed && (
        <button type="button" className="story-again" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onClick={() => void downloadStory(post)}>
          <Icon name="refresh" size={18} />
          {t("profile.cameraRetry")}
        </button>
      )}
      {!src && !failed && <span className="story-wait" />}
    </div>
  );
}

function ReplyFooter({ post, name, onBusy }: { post: Story; name: string; onBusy: (busy: boolean) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [liking, setLiking] = useState(false);
  const busy = focused || sending || text.trim() !== "";
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    const m = await attempt(() => api.storyReply({ story_id: post.id, text: body }));
    setSending(false);
    if (!m) return;
    upsertMessage(m);
    setText("");
    notifyOk(t("status.sent"));
  };
  const like = async () => {
    setLiking(true);
    await attempt(() => likeStory(post, !post.liked));
    setLiking(false);
  };
  return (
    <form
      className="story-foot"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <input
        className="story-reply"
        data-own-escape
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
        placeholder={t("stories.replyTo", { name })}
        aria-label={t("stories.replyTo", { name })}
      />
      {canLike(post) && <Round icon={post.liked ? "heartfill" : "heart"} size={46} label={t("stories.like")} pressed={post.liked} disabled={liking} onClick={() => void like()} />}
      <button type="submit" className="story-round" data-tone="accent" style={{ width: 46, height: 46 }} disabled={!text.trim() || sending} aria-label={t("composer.send")}>
        <Icon name="send" size={20} />
      </button>
    </form>
  );
}

function OwnFooter({ post }: { post: Story }) {
  const { t } = useTranslation();
  return (
    <div className="story-foot">
      {post.state === "failed" || post.state === "sending" ? (
        <div className="story-state">
          <Icon name={post.state === "failed" ? "alert" : "clock"} size={18} />
          {t(post.state === "failed" ? "status.failed" : "status.pending")}
        </div>
      ) : post.public ? (
        // Who saw a public one is not known, only how many.
        <div className="story-state story-views" role="img" aria-label={`${t("stories.viewers")}: ${post.views}`}>
          <Counts views={post.views} likes={0} />
        </div>
      ) : (
        <button type="button" className="story-state story-views" onClick={() => openStoryViewers(post.id)} title={t("stories.viewers")} aria-label={`${t("stories.viewers")}: ${post.views}`}>
          <Counts views={post.views} likes={post.likes} />
        </button>
      )}
      {post.state === "failed" && (
        <Round icon="refresh" size={46} label={t("message.retry")} onClick={() => void attempt(() => api.storyRetry({ story_id: post.id })).then(() => loadStories())} />
      )}
    </div>
  );
}

interface RoundProps {
  icon: IconName;
  size: number;
  label: string;
  className?: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

function Round({ icon, size, label, className = "", pressed, disabled, onClick }: RoundProps) {
  return (
    <button type="button" className={`story-round ${className}`} style={{ width: size, height: size }} onClick={onClick} aria-label={label} aria-pressed={pressed} title={label} disabled={disabled}>
      <Icon name={icon} size={size === 48 ? 22 : 20} />
    </button>
  );
}
