import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "../../lib/hooks";
import { newAuthors, storyAgo, storyLeft, visibleFeed } from "../../lib/stories";
import type { Conversation, Story, StoryFeed } from "../../lib/types";
import { useApp } from "../../store/app";
import { useStories } from "../../store/stories";

/** The stories to show now: expired ones leave within a minute, blocked people at once. */
export function useStoryFeed(): StoryFeed {
  const feed = useStories((s) => s.feed);
  const contacts = useApp((s) => s.contacts);
  const now = useNow(60_000);
  return useMemo(() => visibleFeed(feed, (id) => !!contacts[id]?.blocked, now), [feed, contacts, now]);
}

/** People with a new story, or -1 when the server has stories off (no entry at all). */
export function useNewStories(): number {
  const feed = useStoryFeed();
  return feed.supported ? newAuthors(feed).length : -1;
}

/** Whether the other person of a direct chat has a new story: false when all were seen, undefined
 *  when there is none to show (always so in a group, or for somebody blocked). */
export function usePeerStory(conv: Conversation): boolean | undefined {
  const id = conv.kind === "direct" && !conv.note_to_self && !conv.blocked ? conv.peer_account_id : null;
  const blocked = useApp((s) => !!id && !!s.contacts[id]?.blocked);
  const fresh = useStories((s) => (id ? s.rings[id] : undefined));
  return blocked ? undefined : fresh;
}

/** "12 min ago" and "disappears in 23 h" of a post. */
export function useStoryTimes(): { ago: (s: Story) => string; left: (s: Story) => string } {
  const { t } = useTranslation();
  const now = useNow();
  return {
    ago: (s) => {
      const { key, count } = storyAgo(s.created_at, now);
      return t(key, { count });
    },
    left: (s) => {
      const { key, count } = storyLeft(s.expires_at, now);
      return t(key, { count });
    },
  };
}
