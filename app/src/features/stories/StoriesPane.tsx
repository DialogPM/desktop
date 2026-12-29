// The Stories tab: our own stories first, then whoever posts for everybody, the people with
// something new, and those whose stories we have seen. Shown only while the server has stories on.

import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { OfficialBadge } from "../../components/OfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import { ME, publicDurations, storyKind, storySections } from "../../lib/stories";
import type { StoryAuthor } from "../../lib/types";
import { useApp } from "../../store/app";
import { setComposing, useStories, watchStories } from "../../store/stories";
import { PublicMark, StoryRing } from "./StoryRing";
import { useStoryFeed, useStoryTimes } from "./useStoryFeed";
import "./stories.css";

export function StoriesPane() {
  const { t } = useTranslation();
  const feed = useStoryFeed();
  const watched = useStories((s) => s.open?.author);
  const anyPublic = publicDurations(feed).length > 0 || feed.mine.some((s) => s.public) || feed.authors.some((a) => a.public);
  return (
    <>
      <div className="list-head">
        <div className="list-title" role="heading" aria-level={1}>
          {t("stories.title")}
        </div>
        <div className="list-head-actions">
          <button type="button" className="icon-btn" data-tone="primary" onClick={() => setComposing(true)} aria-label={t("stories.newTitle")} title={t("stories.newTitle")}>
            <Icon name="plus" size={21} />
          </button>
        </div>
      </div>
      <div className="pane-scroll">
        <MineRow active={watched === ME} />
        {feed.authors.length === 0 && feed.mine.length === 0 && <div className="stories-none">{t("stories.empty")}</div>}
        {storySections(feed).map(({ label, authors }) => (
          <Fragment key={label}>
            <div className="section-label">{t(label)}</div>
            {authors.map((a) => (
              <AuthorRow key={a.account_id} author={a} active={watched === a.account_id} />
            ))}
          </Fragment>
        ))}
        <div className="lock-note stories-note">
          <Icon name="lock" size={13} />
          <span>{t("stories.footer")}</span>
        </div>
        {anyPublic && (
          <div className="lock-note stories-note">
            <Icon name="globe" size={13} />
            <span>{t("stories.publicNote")}</span>
          </div>
        )}
      </div>
    </>
  );
}

function MineRow({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const { mine } = useStoryFeed();
  const { ago } = useStoryTimes();
  const profile = useApp((s) => s.profile);
  const last = mine.at(-1);
  const failed = mine.some((s) => s.state === "failed");
  const sending = mine.some((s) => s.state === "sending");
  const sub = !last ? t("stories.mineHint") : failed ? t("status.failed") : `${sending ? t("status.pending") : ago(last)} · ${mine.length}`;
  const avatar = (size: number) => <UserAvatar name={profile?.name || "?"} path={profile?.avatar_path} seed="me" size={size} />;
  return (
    <button type="button" className="row story-row" data-active={active} onClick={() => (last ? watchStories(ME) : setComposing(true))}>
      {last ? (
        <StoryRing count={mine.length} fresh={false}>
          {avatar(46)}
        </StoryRing>
      ) : (
        <span className="story-mine">
          {avatar(50)}
          <span className="story-mine-plus" aria-hidden>
            <Icon name="plus" size={12} strokeWidth={2.8} />
          </span>
        </span>
      )}
      <span className="story-row-text">
        <span className="row-title truncate">{t("stories.mine")}</span>
        <span className="story-row-sub" data-failed={failed || undefined}>
          <span className="truncate">{sub}</span>
          {mine.some((s) => s.public) && <PublicMark />}
        </span>
      </span>
    </button>
  );
}

function AuthorRow({ author, active }: { author: StoryAuthor; active: boolean }) {
  const { t } = useTranslation();
  const { ago } = useStoryTimes();
  const last = author.stories[author.stories.length - 1];
  const kind = storyKind(last);
  return (
    <button type="button" className="row story-row" data-active={active} data-new={author.has_new} onClick={() => watchStories(author.account_id)}>
      <StoryRing count={author.stories.length} fresh={author.has_new}>
        <UserAvatar name={author.name} path={author.avatar_path} seed={author.account_id} size={46} />
      </StoryRing>
      <span className="story-row-text">
        <span className="name-badges">
          <span className="row-title truncate">{author.name}</span>
          <OfficialBadge label={author.official} />
        </span>
        <span className="story-row-sub">
          <span className="truncate">{ago(last)}</span>
          <span aria-hidden>·</span>
          <Icon name={kind.icon} size={14} />
          <span className="truncate">{t(kind.label)}</span>
        </span>
      </span>
      <span className="story-count">{author.stories.length}</span>
    </button>
  );
}
