import { describe, expect, it } from "vitest";
import { authorOf, canLike, darkInk, firstPost, ME, newAuthors, publicDurations, step, storyAgo, storyBackground, storyDuration, storyDurationLabel, storyKind, storyLeft, storyLink, storySections, storyVisibleFor, videoProgress, visibleFeed, withStory } from "./stories";
import type { Story, StoryFeed } from "./types";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const post = (id: string, extra: Partial<Story> = {}): Story => ({
  id,
  author_id: "x",
  is_me: false,
  kind: "text",
  text: id,
  background: null,
  link: null,
  photo: null,
  created_at: NOW - HOUR,
  expires_at: NOW + HOUR,
  seen: false,
  liked: false,
  state: null,
  views: 0,
  likes: 0,
  ...extra,
});
const author = (account_id: string, stories: Story[]) => ({ account_id, name: account_id, avatar_path: null, has_new: stories.some((s) => !s.seen), stories });
const feed: StoryFeed = {
  supported: true,
  mine: [post("m1", { is_me: true, seen: true })],
  authors: [author("ana", [post("a1", { seen: true }), post("a2"), post("a3")]), author("ion", [post("i1", { seen: true }), post("i2", { seen: true })])],
};

describe("what is shown", () => {
  it("leaves out expired posts, authors without any left and blocked people", () => {
    const old = { expires_at: NOW - 1 };
    const f = { ...feed, authors: [author("ana", [post("a1", { seen: true }), post("a2", old)]), author("ion", [post("i1", old)]), author("bad", [post("b1")])] };
    const v = visibleFeed(f, (id) => id === "bad", NOW);
    expect(v.authors.map((a) => [a.account_id, a.stories.map((s) => s.id), a.has_new])).toEqual([["ana", ["a1"], false]]);
  });

  it("counts the people with something new", () => expect(newAuthors(feed).map((a) => a.account_id)).toEqual(["ana"]));

  it("finds whose story it is", () => {
    expect([authorOf(feed, "m1"), authorOf(feed, "i2"), authorOf(feed, "gone")]).toEqual([ME, "ion", null]);
  });

  it("replaces a post by a newer copy", () => {
    const after = withStory(withStory(feed, post("a2", { seen: true })), post("a3", { seen: true, liked: true }));
    expect(after.authors[0].has_new).toBe(false);
    expect(after.authors[0].stories[2].liked).toBe(true);
    expect(after.authors[1]).toBe(feed.authors[1]);
  });
});

describe("stories for everybody", () => {
  it("are a part of the list of their own, first, in the core's order", () => {
    const pub = (id: string, extra: Partial<Story> = {}) => post(id, { public: true, can_like: false, ...extra });
    const f = visibleFeed({ ...feed, authors: [author("old", [pub("o1", { seen: true })]), author("news", [pub("n1")]), author("over", [pub("v1", { expires_at: NOW - 1 }), post("v2")]), ...feed.authors] }, () => false, NOW);
    expect(storySections(f).map((s) => [s.label, s.authors.map((a) => a.account_id)])).toEqual([
      ["stories.public", ["old", "news"]],
      ["stories.new", ["over", "ana"]],
      ["stories.seen", ["ion"]],
    ]);
  });
  it("have no likes; an older core says nothing about it", () => {
    expect([canLike(post("a", { can_like: false })), canLike(post("a")), canLike(post("m", { is_me: true }))]).toEqual([false, true, false]);
  });
  it("can be posted only with the right to it", () => {
    expect(publicDurations(feed)).toEqual([]);
    expect(publicDurations({ ...feed, can_post_public: true, public_durations: [86_400] })).toEqual([86_400]);
    expect(publicDurations({ ...feed, can_post_public: false, public_durations: [86_400] })).toEqual([]);
    expect([172_800, 604_800].map((s) => [storyDurationLabel(s), storyVisibleFor(s)])).toEqual([
      [{ key: "stories.hours", count: 48 }, { key: "stories.visibleHours", count: 48 }],
      [{ key: "disappearing.d7", count: 7 }, { key: "stories.visibleWeek", count: 7 }],
    ]);
  });
});

describe("going through the stories", () => {
  const order = ["ana", "ion"];
  it("starts at the first one not seen, else at the first", () => {
    expect(firstPost(feed, "ana")?.id).toBe("a2");
    expect(firstPost(feed, "ion")?.id).toBe("i1");
  });
  it("goes on with the next author and back to the last post of the one before", () => {
    expect(step(feed, order, { author: "ana", storyId: "a2" }, 1)).toEqual({ author: "ana", storyId: "a3" });
    expect(step(feed, order, { author: "ana", storyId: "a3" }, 1)).toEqual({ author: "ion", storyId: "i1" });
    expect(step(feed, order, { author: "ion", storyId: "i1" }, -1)).toEqual({ author: "ana", storyId: "a3" });
  });
  it("ends at both ends", () => {
    expect(step(feed, order, { author: "ion", storyId: "i2" }, 1)).toBeNull();
    expect(step(feed, order, { author: "ana", storyId: "a1" }, -1)).toBeNull();
    expect(step(feed, [ME], { author: ME, storyId: "m1" }, 1)).toBeNull();
  });
  it("skips an author who has nothing left, and leaves a post that is gone", () => {
    expect(step(feed, ["ana", "nobody", "ion"], { author: "ana", storyId: "a3" }, 1)?.author).toBe("ion");
    expect(step(feed, order, { author: "ana", storyId: "deleted" }, 1)).toEqual({ author: "ion", storyId: "i1" });
  });
});

describe("links", () => {
  it("opens only web addresses of a named host", () => {
    expect(storyLink(" example.org/a ")?.href).toBe("https://example.org/a");
    expect(storyLink("http://example.org")?.protocol).toBe("http:");
    for (const bad of ["", null, "javascript:alert(1)", "javascript://example.org/%0aalert(1)", "file:///etc/passwd", "https://user:pw@example.org", "localhost", "two words.org", `https://example.org/${"a".repeat(2048)}`]) {
      expect(storyLink(bad), String(bad)).toBeNull();
    }
  });
});

describe("texts and colours", () => {
  it("keeps a post longer on screen for a longer text, within limits", () => {
    expect([storyDuration(""), storyDuration("a".repeat(50)), storyDuration("a".repeat(500))]).toEqual([5000, 7000, 12_000]);
  });
  it("takes only a plain colour from outside", () => {
    expect(storyBackground("#ffffff")).toBe("#ffffff");
    expect(storyBackground("url(https://example.org/x)")).toBe("#0b6b52");
    expect([darkInk("#ffffff"), darkInk("#0b6b52")]).toEqual([true, false]);
  });
  it("names the kind and the times", () => {
    expect(storyKind({ kind: "photo", link: "https://example.org" }).icon).toBe("link");
    expect(storyKind({ kind: "photo", link: null }).label).toBe("kinds.photo");
    expect(storyKind({ kind: "video", link: null })).toEqual({ icon: "video", label: "kinds.video" });
    expect(storyAgo(NOW + 5000, NOW).key).toBe("stories.agoNow");
    expect(storyAgo(NOW - 12 * 60_000, NOW)).toEqual({ key: "stories.agoMin", count: 12 });
    expect(storyAgo(NOW - 5 * HOUR, NOW)).toEqual({ key: "stories.agoHour", count: 5 });
    expect(storyLeft(NOW + 23 * HOUR + 60_000, NOW)).toEqual({ key: "stories.leftHour", count: 23 });
    expect(storyLeft(NOW + 47 * HOUR, NOW)).toEqual({ key: "stories.leftHour", count: 47 });
    expect(storyLeft(NOW + 48 * HOUR, NOW)).toEqual({ key: "stories.leftDay", count: 2 });
    expect(storyLeft(NOW + 167 * HOUR, NOW)).toEqual({ key: "stories.leftDay", count: 6 });
    expect(storyAgo(NOW - 25 * HOUR, NOW)).toEqual({ key: "stories.agoDay", count: 1 });
    expect(storyLeft(NOW + 1000, NOW)).toEqual({ key: "stories.leftMin", count: 1 });
  });
});

describe("the bar of a video", () => {
  it("is as long as the video", () => {
    expect(videoProgress(0, 8)).toBe(0);
    expect(videoProgress(2, 8)).toBe(0.25);
    expect(videoProgress(8.02, 8)).toBe(1);
  });

  it("ends at the limit when the file is longer, or its length is not known", () => {
    expect(videoProgress(15.5, 600)).toBe(0.5);
    expect(videoProgress(31, 600)).toBe(1);
    expect(videoProgress(15.5, Number.NaN)).toBe(0.5);
    expect(videoProgress(15.5, Number.POSITIVE_INFINITY)).toBe(0.5);
  });
});
