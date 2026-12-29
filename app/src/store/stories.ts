// Stories (features/stories): what the core holds, and what is open in the Stories tab. With a
// server that has them off (or an older core) `feed.supported` is false and nothing in the app
// mentions them.

import { create } from "zustand";
import { api } from "../lib/api";
import { authorOf, EMPTY_FEED, firstPost, ME, nextExpiry, postsOf, storyRings, storySections, visibleFeed, withStory, type StoryPosition } from "../lib/stories";
import type { Story, StoryFeed } from "../lib/types";
import { getApp, setApp, type SidebarView } from "./app";

export interface OpenStory extends StoryPosition {
  /** The authors watched one after the other. Fixed when opened: being seen reorders the list. */
  order: string[];
  /** Opened from a chat (a quoted story, a ringed avatar): the left pane closing goes back to. */
  back?: SidebarView;
}

interface Store {
  feed: StoryFeed;
  open: OpenStory | null;
  composing: boolean;
  /** Photos whose last download failed, by story id. */
  failed: Record<string, true>;
  /** Who has a story, and whether something in it is new (lib/stories storyRings). Made from the
   *  feed at each change of it and when a post expires, so that a chat row only looks itself up. */
  rings: Record<string, boolean>;
}

const EMPTY: Store = { feed: EMPTY_FEED, open: null, composing: false, failed: {}, rings: {} };

export const useStories = create<Store>(() => ({ ...EMPTY }));

let expiry: ReturnType<typeof setTimeout> | undefined;

function updateRings() {
  clearTimeout(expiry);
  const now = Date.now();
  // Blocked people are left out by the row itself, which follows the contact.
  const feed = visibleFeed(useStories.getState().feed, () => false, now);
  useStories.setState({ rings: storyRings(feed) });
  const next = nextExpiry(feed);
  if (next !== null) expiry = setTimeout(updateRings, next - now);
}

useStories.subscribe((s, before) => {
  if (s.feed !== before.feed) updateRings();
});

/** Bumped when the account changes: answers for the one before are dropped. */
let session = 0;
let reading: Promise<void> | null = null;
let again = false;
const downloading = new Set<string>();
const seen = new Set<string>();

export function resetStories() {
  session++;
  reading = null;
  again = false;
  downloading.clear();
  seen.clear();
  useStories.setState({ ...EMPTY });
}

/** The feed without what must not be shown now (expired, blocked people). */
export function shownStories(now = Date.now()): StoryFeed {
  const { contacts } = getApp();
  return visibleFeed(useStories.getState().feed, (id) => !!contacts[id]?.blocked, now);
}

export function applyStoryFeed(feed: StoryFeed) {
  if (feed.supported) {
    useStories.setState({ feed });
    return;
  }
  // Turned off by the operator: gone from the app at once, wherever the user is.
  useStories.setState({ ...EMPTY });
  if (getApp().sidebar === "stories") setApp({ sidebar: "chats" });
}

/** Reads the feed again (at sign-in and at each stories_changed). One read at a time: a change
 *  during a read is followed by one more. */
export function loadStories(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  const mine = session;
  const run = async () => {
    try {
      do {
        again = false;
        const feed = await api.storiesFeed();
        if (mine !== session) return;
        applyStoryFeed(feed);
      } while (again);
    } catch (e) {
      // An older core does not know them; otherwise what was read before stays.
      console.info("stories unavailable", e);
    } finally {
      if (mine === session) reading = null;
    }
  };
  reading = run();
  return reading;
}

/** The Stories tab, on its list. */
export function openStories() {
  if (!useStories.getState().feed.supported) return;
  if (getApp().sidebar !== "stories") useStories.setState({ open: null, composing: false });
  setApp({ sidebar: "stories", settingsSection: null });
}

/** Watches an author, then the others of the same part of the list (lib/stories storySections). */
export function watchStories(author: string) {
  const feed = shownStories();
  const first = firstPost(feed, author);
  if (!first) return;
  const part = storySections(feed).find((s) => s.authors.some((a) => a.account_id === author));
  const order = part ? part.authors.map((a) => a.account_id) : [author];
  useStories.setState({ open: { author, storyId: first.id, order }, composing: false });
}

/** Watches one person's stories from a chat; closing goes back to where we were. */
export function watchFromChat(author: string) {
  const first = firstPost(shownStories(), author);
  if (first) openFromChat({ author, storyId: first.id });
}

function openFromChat(at: StoryPosition) {
  useStories.setState({ open: { ...at, order: [at.author], back: getApp().sidebar }, composing: false });
  setApp({ sidebar: "stories", settingsSection: null });
}

/** Opens the story a message answered. false: it is no longer on this device. */
export async function openQuotedStory(storyId: string): Promise<boolean> {
  if (!authorOf(shownStories(), storyId)) await loadStories();
  const author = authorOf(shownStories(), storyId);
  if (!author) return false;
  openFromChat({ author, storyId });
  return true;
}

export function closeStory() {
  const back = useStories.getState().open?.back;
  useStories.setState({ open: null });
  if (back && getApp().sidebar === "stories") setApp({ sidebar: back });
}

export function setComposing(composing: boolean) {
  useStories.setState(composing ? { composing, open: null } : { composing });
}

/** Closes what is open over the list. false: nothing was. */
export function storiesBack(): boolean {
  const { open, composing } = useStories.getState();
  if (open) closeStory();
  else if (composing) setComposing(false);
  else return false;
  return true;
}

function put(story: Story) {
  useStories.setState((s) => ({ feed: withStory(s.feed, story) }));
}

/** Tells the author, once, that we saw a post (the core does it only with read receipts on). */
export function markStorySeen(story: Story) {
  if (story.is_me || story.seen || seen.has(story.id)) return;
  const mine = session;
  seen.add(story.id);
  api
    .storyMarkSeen({ story_id: story.id })
    .then(() => {
      if (mine === session) void loadStories();
    })
    .catch((e) => {
      seen.delete(story.id);
      console.warn("story seen", e);
    });
}

/** Asks the server how many saw a public story of ours; a new number comes with stories_changed. */
export function countStoryViews(story: Story) {
  if (!story.is_me || !story.public || story.state !== "sent") return;
  api.storyViewers({ story_id: story.id }).catch((e) => console.warn("story views", e));
}

/** Brings the photo of a post, once at a time. A failure is shown on the post itself. */
export async function downloadStory(story: Story): Promise<void> {
  if (!story.photo || story.photo.local_path || downloading.has(story.id)) return;
  const mine = session;
  downloading.add(story.id);
  useStories.setState((s) => {
    const failed = { ...s.failed };
    delete failed[story.id];
    return { failed };
  });
  try {
    const got = await api.storyDownload({ story_id: story.id });
    if (mine === session) put(got);
  } catch (e) {
    console.warn("story photo", e);
    if (mine === session) useStories.setState((s) => ({ failed: { ...s.failed, [story.id]: true } }));
  } finally {
    if (mine === session) downloading.delete(story.id);
  }
}

/** Throws when the core refuses (the caller shows the error and nothing changes). */
export async function likeStory(story: Story, liked: boolean): Promise<void> {
  const mine = session;
  const got = await api.storyLike({ story_id: story.id, liked });
  if (mine === session) put(got);
}

/** Deletes one of ours; the viewer goes on with the next one left, or closes. */
export async function deleteStory(story: Story): Promise<void> {
  const mine = session;
  const at = shownStories().mine.findIndex((s) => s.id === story.id);
  await api.storyDelete({ story_id: story.id });
  if (mine !== session) return;
  useStories.setState((s) => ({ feed: { ...s.feed, mine: s.feed.mine.filter((x) => x.id !== story.id) } }));
  const { open } = useStories.getState();
  if (open?.storyId !== story.id) return;
  const left = postsOf(shownStories(), ME);
  const next = left[Math.min(at, left.length - 1)];
  if (next) useStories.setState({ open: { ...open, storyId: next.id } });
  else closeStory();
}
