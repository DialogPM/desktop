// The Stories tab exists only while the server has stories on; what is open follows the feed.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Story, StoryFeed } from "../lib/types";

const api = vi.hoisted(() => ({
  storiesFeed: vi.fn(),
  storyMarkSeen: vi.fn(() => Promise.resolve()),
  storyDownload: vi.fn(),
  storyDelete: vi.fn(() => Promise.resolve()),
  storyViewers: vi.fn(() => Promise.resolve()),
}));
const app = vi.hoisted(() => ({ state: { sidebar: "chats", contacts: {} as Record<string, { blocked: boolean }> } }));
vi.mock("../lib/api", () => ({ api }));
vi.mock("./app", () => ({
  getApp: () => app.state,
  setApp: (p: object) => Object.assign(app.state, p),
}));

import { closeStory, countStoryViews, deleteStory, downloadStory, loadStories, markStorySeen, openQuotedStory, openStories, resetStories, setComposing, storiesBack, useStories, watchFromChat, watchStories } from "./stories";

const post = (id: string, extra: Partial<Story> = {}): Story => ({
  id,
  author_id: "x",
  is_me: false,
  kind: "text",
  text: id,
  background: null,
  link: null,
  photo: null,
  created_at: Date.now(),
  expires_at: Date.now() + 3_600_000,
  seen: false,
  liked: false,
  state: null,
  views: 0,
  likes: 0,
  ...extra,
});
const mine = (id: string) => post(id, { is_me: true, seen: true, state: "sent" });
const author = (account_id: string, ...stories: Story[]) => ({ account_id, name: account_id, avatar_path: null, has_new: stories.some((s) => !s.seen), stories });
const OFF: StoryFeed = { supported: false, mine: [], authors: [] };
const feed = (): StoryFeed => ({
  supported: true,
  mine: [mine("m1"), mine("m2")],
  authors: [author("ana", post("a1")), author("ion", post("i1", { seen: true })), author("eva", post("e1"))],
});

beforeEach(() => {
  resetStories();
  vi.clearAllMocks();
  app.state = { sidebar: "chats", contacts: {} };
  api.storiesFeed.mockImplementation(() => Promise.resolve(feed()));
});

describe("a server without stories", () => {
  it("never opens the tab", async () => {
    api.storiesFeed.mockResolvedValue(OFF);
    await loadStories();
    openStories();
    expect(useStories.getState().feed.supported).toBe(false);
    expect(app.state.sidebar).toBe("chats");
  });

  it("is the same with a core that does not know them", async () => {
    api.storiesFeed.mockRejectedValue(new Error("Command stories_feed not found"));
    await loadStories();
    expect(useStories.getState().feed.supported).toBe(false);
  });

  it("closes the tab and what is open in it when they are turned off", async () => {
    await loadStories();
    openStories();
    watchStories("ana");
    api.storiesFeed.mockResolvedValue(OFF);
    await loadStories();
    expect(app.state.sidebar).toBe("chats");
    expect(useStories.getState()).toMatchObject({ open: null, composing: false, feed: OFF });
  });

  it("leaves another tab alone, and brings the entry back when they are on again", async () => {
    app.state.sidebar = "settings";
    api.storiesFeed.mockResolvedValueOnce(OFF);
    await loadStories();
    expect(app.state.sidebar).toBe("settings");
    await loadStories();
    expect(useStories.getState().feed.supported).toBe(true);
  });
});

describe("reading the feed", () => {
  it("reads once more after a change that came during a read", async () => {
    await Promise.all([loadStories(), loadStories(), loadStories()]);
    expect(api.storiesFeed).toHaveBeenCalledTimes(2);
  });

  it("drops the answer meant for the account before", async () => {
    let answer: (f: StoryFeed) => void = () => undefined;
    api.storiesFeed.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const reading = loadStories();
    resetStories();
    answer(feed());
    await reading;
    expect(useStories.getState().feed.supported).toBe(false);
  });
});

describe("watching", () => {
  beforeEach(async () => {
    await loadStories();
    openStories();
  });

  it("goes through the people of the same part of the list", () => {
    watchStories("ana");
    expect(useStories.getState().open?.order).toEqual(["ana", "eva"]);
    watchStories("ion");
    expect(useStories.getState().open?.order).toEqual(["ion"]);
  });

  it("keeps who posts for everybody apart from the friends", async () => {
    api.storiesFeed.mockResolvedValue({ ...feed(), authors: [author("news", post("n1", { public: true })), author("old", post("o1", { public: true, seen: true })), ...feed().authors] });
    await loadStories();
    watchStories("old");
    expect(useStories.getState().open?.order).toEqual(["news", "old"]);
    watchStories("ana");
    expect(useStories.getState().open?.order).toEqual(["ana", "eva"]);
    watchStories("me");
    expect(useStories.getState().open?.order).toEqual(["me"]);
  });

  it("goes back one step at a time", () => {
    watchStories("ana");
    expect(storiesBack()).toBe(true);
    setComposing(true);
    expect(storiesBack()).toBe(true);
    expect(storiesBack()).toBe(false);
    expect(app.state.sidebar).toBe("stories");
  });

  it("opens a quoted story and returns to the chat", async () => {
    app.state.sidebar = "chats";
    expect(await openQuotedStory("e1")).toBe(true);
    expect(app.state.sidebar).toBe("stories");
    closeStory();
    expect(app.state.sidebar).toBe("chats");
  });

  it("says when a quoted story is gone, or its author is blocked", async () => {
    app.state.sidebar = "chats";
    expect(await openQuotedStory("gone")).toBe(false);
    app.state.contacts = { eva: { blocked: true } };
    expect(await openQuotedStory("e1")).toBe(false);
    expect(app.state.sidebar).toBe("chats");
  });

  it("shows the next of ours after a delete, and closes after the last", async () => {
    watchStories("me");
    api.storiesFeed.mockResolvedValue({ ...feed(), mine: [mine("m2")] });
    await deleteStory(mine("m1"));
    expect(useStories.getState().open?.storyId).toBe("m2");
    await deleteStory(mine("m2"));
    expect(useStories.getState().open).toBeNull();
  });
});

describe("the rings of the chats", () => {
  afterEach(() => vi.useRealTimers());

  it("say who has a story and whether it is new, and follow the feed", async () => {
    await loadStories();
    expect(useStories.getState().rings).toEqual({ ana: true, ion: false, eva: true });
    api.storiesFeed.mockResolvedValue({ ...feed(), authors: [author("ana", post("a1", { seen: true }))] });
    await loadStories();
    expect(useStories.getState().rings).toEqual({ ana: false });
    api.storiesFeed.mockResolvedValue(OFF);
    await loadStories();
    expect(useStories.getState().rings).toEqual({});
  });

  it("go when the last post expires, without a new feed", async () => {
    vi.useFakeTimers();
    const soon = Date.now() + 60_000;
    api.storiesFeed.mockResolvedValue({ ...OFF, supported: true, authors: [author("ana", post("a1", { expires_at: soon })), author("ion", post("i1", { seen: true }), post("i2", { expires_at: soon }))] });
    await loadStories();
    expect(useStories.getState().rings).toEqual({ ana: true, ion: true });
    vi.advanceTimersByTime(60_000);
    expect(useStories.getState().rings).toEqual({ ion: false });
  });

  it("open that person's stories at the first new one, and lead back to the same pane", async () => {
    api.storiesFeed.mockResolvedValue({ ...feed(), authors: [author("ana", post("a1", { seen: true }), post("a2")), author("eva", post("e1"))] });
    await loadStories();
    for (const pane of ["chats", "calls"]) {
      app.state.sidebar = pane;
      watchFromChat("ana");
      expect(app.state.sidebar).toBe("stories");
      expect(useStories.getState().open).toMatchObject({ author: "ana", storyId: "a2", order: ["ana"] });
      expect(storiesBack()).toBe(true);
      expect(app.state.sidebar).toBe(pane);
    }
  });

  it("open nothing when the story is gone or its author blocked", async () => {
    await loadStories();
    watchFromChat("nobody");
    app.state.contacts = { ana: { blocked: true } };
    watchFromChat("ana");
    expect(useStories.getState().open).toBeNull();
    expect(app.state.sidebar).toBe("chats");
  });
});

describe("telling the author", () => {
  it("reports a post seen once, and never one of ours", async () => {
    markStorySeen(post("a1"));
    markStorySeen(post("a1"));
    markStorySeen(mine("m1"));
    expect(api.storyMarkSeen).toHaveBeenCalledTimes(1);
  });
});

describe("the views of ours", () => {
  it("are asked for only when everybody sees it and it went out", () => {
    countStoryViews(mine("m1"));
    countStoryViews(post("a1", { public: true }));
    countStoryViews({ ...mine("m2"), public: true, state: "sending" });
    expect(api.storyViewers).not.toHaveBeenCalled();
    countStoryViews({ ...mine("m3"), public: true });
    expect(api.storyViewers).toHaveBeenCalledWith({ story_id: "m3" });
  });
});

describe("photos", () => {
  const photo = { width: 1, height: 1, size: 1, thumbnail: null, local_path: null, download_state: "pending" as const };
  it("remembers a failed download, and forgets it at the next try", async () => {
    api.storiesFeed.mockResolvedValue({ ...OFF, supported: true, authors: [author("ana", post("p", { kind: "photo", photo }))] });
    await loadStories();
    const p = useStories.getState().feed.authors[0].stories[0];
    api.storyDownload.mockRejectedValueOnce(new Error("offline"));
    await downloadStory(p);
    expect(useStories.getState().failed.p).toBe(true);
    api.storyDownload.mockResolvedValueOnce({ ...p, photo: { ...photo, local_path: "/media/p" } });
    await downloadStory(p);
    expect(useStories.getState().failed.p).toBeUndefined();
    expect(useStories.getState().feed.authors[0].stories[0].photo?.local_path).toBe("/media/p");
  });
});
