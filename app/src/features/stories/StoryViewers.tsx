// Who saw one of our stories, and who liked it.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { modals } from "@mantine/modals";
import { Icon } from "../../components/Icon";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import type { StoryViewers as Viewers } from "../../lib/types";
import { attempt } from "../../store/actions";
import { useStories } from "../../store/stories";

export function openStoryViewers(storyId: string) {
  modals.open({ title: i18n.t("stories.viewers"), children: <StoryViewers storyId={storyId} />, size: 440 });
}

function StoryViewers({ storyId }: { storyId: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [data, setData] = useState<Viewers | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Read again when somebody else sees or likes it.
  const counts = useStories((s) => {
    const post = s.feed.mine.find((x) => x.id === storyId);
    return `${post?.views}/${post?.likes}`;
  });
  useEffect(() => {
    let alive = true;
    void attempt(() => api.storyViewers({ story_id: storyId })).then((v) => {
      if (!alive) return;
      if (v) setData(v);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [storyId, counts]);

  if (!loaded) return <div className="story-viewers" />;
  return (
    <div className="story-viewers">
      {data && !data.receipts && (
        <div className="story-viewers-note">
          <Icon name="eye" size={18} />
          <div>
            <div className="row-title">{t("settings.privacy.readReceipts")}</div>
            <div className="row-sub">{t("settings.privacy.readReceiptsHint")}</div>
          </div>
        </div>
      )}
      <div className="story-viewers-counts">
        <Counts views={data?.views ?? 0} likes={data?.likes ?? 0} />
      </div>
      {data?.viewers.map((v) => (
        <div key={v.account_id} className="story-viewer-row">
          <UserAvatar name={v.name} path={v.avatar_path} seed={v.account_id} size={42} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="row-title truncate">{v.name}</div>
            {v.viewed_at !== null && <div className="row-sub">{formatDateTime(v.viewed_at, locale)}</div>}
          </div>
          {v.liked && (
            <span className="story-viewer-like">
              <Icon name="heartfill" size={18} aria-label={t("stories.like")} />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** "👁 12 ♥ 3", drawn with the app's icons. */
export function Counts({ views, likes }: { views: number; likes: number }) {
  return (
    <>
      <Icon name="eye" size={20} />
      <span>{views}</span>
      {likes > 0 && (
        <>
          <Icon name="heartfill" size={18} />
          <span>{likes}</span>
        </>
      )}
    </>
  );
}
