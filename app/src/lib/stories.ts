// Stories: rules and small calculations shared by the list, the viewer and the composer
// (features/stories). The posts themselves come from the core
// (crates/chat-core/src/engine/stories.rs); the store is store/stories.ts.

import type { Story, StoryAuthor, StoryFeed } from "./types";

/** Longest text of a text story, and longest caption of a photo, in Unicode characters. */
export const STORY_TEXT_MAX = 500;
/** Longest link a story carries. */
export const STORY_LINK_MAX = 2048;
/** Backgrounds of a text story, all dark enough for white text (the same ones as on the phone). */
export const STORY_BACKGROUNDS = ["#0b6b52", "#1f4e79", "#5b3a8c", "#8c2f4b", "#7a4a12", "#2b2f33"] as const;
/** Image types the core sends as they are; anything else is converted first. */
export const STORY_PHOTO_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/** Stands for ourselves where an author id is expected. */
export const ME = "me";

export const EMPTY_FEED: StoryFeed = { supported: false, mine: [], authors: [] };

const live = (posts: Story[], now: number) => posts.filter((s) => s.expires_at > now);

/** What is shown: nothing expired, nobody blocked, no author left without posts. */
export function visibleFeed(feed: StoryFeed, blocked: (accountId: string) => boolean, now: number): StoryFeed {
  return {
    ...feed,
    mine: live(feed.mine, now),
    authors: feed.authors
      .filter((a) => !blocked(a.account_id))
      .map((a) => {
        const stories = live(a.stories, now);
        return { ...a, stories, has_new: stories.some((s) => !s.seen), public: stories.some((s) => s.public) };
      })
      .filter((a) => a.stories.length > 0),
  };
}

export type StorySection = { label: "stories.public" | "stories.new" | "stories.seen"; authors: StoryAuthor[] };

/** The parts of the list that have somebody: whoever posts for everybody, then the friends with
 *  something new, then the others. Each keeps the core's order. */
export function storySections({ authors }: StoryFeed): StorySection[] {
  const sections: StorySection[] = [
    { label: "stories.public", authors: authors.filter((a) => a.public) },
    { label: "stories.new", authors: authors.filter((a) => !a.public && a.has_new) },
    { label: "stories.seen", authors: authors.filter((a) => !a.public && !a.has_new) },
  ];
  return sections.filter((s) => s.authors.length > 0);
}

const NONE: number[] = [];

/** How long a story for everybody may last (seconds); empty when we may not post one. */
export const publicDurations = (feed: StoryFeed): number[] => (feed.can_post_public && feed.public_durations) || NONE;

/** Somebody else's, and not a public one. */
export const canLike = (s: Story): boolean => s.can_like ?? !s.is_me;

/** People with a story we have not seen (the badge of the Stories entry). */
export const newAuthors = (feed: StoryFeed): StoryAuthor[] => feed.authors.filter((a) => a.has_new);

/** Account id -> whether something of theirs is new, for everybody with a story (the rings around
 *  the avatars of the chats). */
export function storyRings(feed: StoryFeed): Record<string, boolean> {
  return Object.fromEntries(feed.authors.map((a) => [a.account_id, a.has_new]));
}

/** When the next post of somebody else expires, or null. */
export function nextExpiry(feed: StoryFeed): number | null {
  const all = feed.authors.flatMap((a) => a.stories.map((s) => s.expires_at));
  return all.length ? Math.min(...all) : null;
}

/** The posts of an author (oldest first), or ours. */
export function postsOf(feed: StoryFeed, author: string): Story[] {
  return author === ME ? feed.mine : (feed.authors.find((a) => a.account_id === author)?.stories ?? []);
}

/** Where watching an author starts: the first post not seen yet, else the first one. */
export function firstPost(feed: StoryFeed, author: string): Story | undefined {
  const posts = postsOf(feed, author);
  return posts.find((s) => !s.seen) ?? posts[0];
}

export interface StoryPosition {
  author: string;
  storyId: string;
}

/**
 * The post after (`dir` 1) or before (-1) a position. Past the ends of an author the viewer goes
 * on with the next one of `order` (at the first post not seen), or back to the last post of the
 * one before. null: there is nothing further that way.
 */
export function step(feed: StoryFeed, order: string[], at: StoryPosition, dir: 1 | -1): StoryPosition | null {
  const posts = postsOf(feed, at.author);
  const i = posts.findIndex((s) => s.id === at.storyId);
  const near = i < 0 ? undefined : posts[i + dir];
  if (near) return { author: at.author, storyId: near.id };
  for (let a = order.indexOf(at.author) + dir; a >= 0 && a < order.length; a += dir) {
    const next = dir === 1 ? firstPost(feed, order[a]) : postsOf(feed, order[a]).at(-1);
    if (next) return { author: order[a], storyId: next.id };
  }
  return null;
}

/** A video is over after this many seconds, whatever its file says: 30, and the second by which the
 *  core lets a received one run over. */
export const STORY_VIDEO_MAX = 31;

/** How much of a video was played, 0 to 1, from its player's position and length (seconds). The
 *  length is not a number until it is known. */
export function videoProgress(at: number, length: number): number {
  const all = length > 0 ? Math.min(length, STORY_VIDEO_MAX) : STORY_VIDEO_MAX;
  return Math.min(1, Math.max(0, at / all));
}

/** How long a photo or a text stays on screen (ms): longer for a longer text. */
export function storyDuration(text: string): number {
  return Math.min(12_000, 5000 + [...text].length * 40);
}

/** Text size of a text story: the shorter, the larger. */
export function storyTextSize(text: string): number {
  const n = [...text].length;
  return n < 80 ? 30 : n < 200 ? 24 : 19;
}

/** The link of a story as it may be opened, or null: http(s) to a named host, nothing else. */
export function storyLink(raw: string | null | undefined): URL | null {
  let s = raw?.trim() ?? "";
  if (!s || s.length > STORY_LINK_MAX || /\s/.test(s)) return null;
  if (!s.includes("://")) s = `https://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  return /^[^.]+(\.[^.]+)+$/.test(url.hostname) ? url : null;
}

/** A background sent by somebody's app: a plain colour, or the first of ours. */
export function storyBackground(raw: string | null | undefined): string {
  return raw && /^#[0-9a-f]{6}$/i.test(raw) ? raw : STORY_BACKGROUNDS[0];
}

/** Whether text on this background must be dark. */
export function darkInk(background: string): boolean {
  const n = Number.parseInt(background.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160;
}

export type StoryKindLabel = "stories.link" | "kinds.photo" | "kinds.video" | "annotate.text";

/** What a post is, for the list. */
export function storyKind(s: Pick<Story, "kind" | "link">): { icon: "link" | "image" | "video" | "text"; label: StoryKindLabel } {
  if (s.link) return { icon: "link", label: "stories.link" };
  if (s.kind === "video") return { icon: "video", label: "kinds.video" };
  return s.kind === "photo" ? { icon: "image", label: "kinds.photo" } : { icon: "text", label: "annotate.text" };
}

type Span = { key: string; count: number };

const DAY_MIN = 24 * 60;

/** "12 min ago", "3 days ago". */
export function storyAgo(createdAt: number, now: number): Span {
  const min = Math.floor(Math.max(0, now - createdAt) / 60_000);
  if (min < 1) return { key: "stories.agoNow", count: 0 };
  if (min < 60) return { key: "stories.agoMin", count: min };
  return min < DAY_MIN ? { key: "stories.agoHour", count: Math.floor(min / 60) } : { key: "stories.agoDay", count: Math.floor(min / DAY_MIN) };
}

/** "disappears in 23 h"; in days from two of them on. */
export function storyLeft(expiresAt: number, now: number): Span {
  const min = Math.max(1, Math.ceil((expiresAt - now) / 60_000));
  if (min < 60) return { key: "stories.leftMin", count: min };
  return min < 2 * DAY_MIN ? { key: "stories.leftHour", count: Math.floor(min / 60) } : { key: "stories.leftDay", count: Math.floor(min / DAY_MIN) };
}

const WEEK = 7 * 86_400;

/** "48 hours", "7 days": a choice of publicDurations. */
export function storyDurationLabel(seconds: number): Span {
  return seconds === WEEK ? { key: "disappearing.d7", count: 7 } : { key: "stories.hours", count: Math.floor(seconds / 3600) };
}

/** "Visible for 48 hours". */
export function storyVisibleFor(seconds: number): Span {
  return seconds === WEEK ? { key: "stories.visibleWeek", count: 7 } : { key: "stories.visibleHours", count: Math.floor(seconds / 3600) };
}

/** The feed with one post replaced by a newer copy of it (unchanged when it is not there). */
export function withStory(feed: StoryFeed, story: Story): StoryFeed {
  const put = (list: Story[]) => (list.some((s) => s.id === story.id) ? list.map((s) => (s.id === story.id ? story : s)) : list);
  return {
    ...feed,
    mine: put(feed.mine),
    authors: feed.authors.map((a) => {
      const stories = put(a.stories);
      return stories === a.stories ? a : { ...a, stories, has_new: stories.some((s) => !s.seen) };
    }),
  };
}

/** Who posted it: an author id, ME, or null when it is not here (any more). */
export function authorOf(feed: StoryFeed, storyId: string): string | null {
  if (feed.mine.some((s) => s.id === storyId)) return ME;
  return feed.authors.find((a) => a.stories.some((s) => s.id === storyId))?.account_id ?? null;
}
