// The ring in a chat row, the list, an open story and a new one, drawn to HTML (there is no DOM here).

import { MantineProvider } from "@mantine/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation, Story } from "../../lib/types";

vi.mock("../../i18n", async () => {
  const { default: i18n } = await import("i18next");
  const { initReactI18next } = await import("react-i18next");
  const { default: en } = await import("../../locales/en.json");
  await i18n.use(initReactI18next).init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false, defaultVariables: { appName: "Dialog" } } });
  return { default: i18n };
});
// Drawing to HTML reads a store's first state: here that is the current one.
vi.mock("zustand", async (original) => {
  const z = await original<typeof import("zustand")>();
  const create = (init: Parameters<typeof z.createStore>[0]) => {
    const api = z.createStore(init);
    api.getInitialState = api.getState;
    return Object.assign((pick: (s: unknown) => unknown = (s) => s) => z.useStore(api, pick), api);
  };
  return { ...z, create: (init?: Parameters<typeof create>[0]) => (init ? create(init) : create) };
});
vi.mock("../../components/Menus", () => ({
  AdaptiveMenu: ({ actions }: { actions: { key: string }[] }) => createElement("i", { "data-menu": actions.map((a) => a.key).join() }),
  ContextMenu: () => null,
}));

import "../../i18n";
import { resetStories, useStories } from "../../store/stories";
import { ChatListItem } from "../chats/ChatListItem";
import { StoriesPane } from "./StoriesPane";
import { StoryComposer } from "./StoryComposer";
import { StoryViewer } from "./StoryViewer";

const post = (id: string, extra: Partial<Story> = {}): Story => ({
  id,
  author_id: "ana",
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
const conv = (extra: Partial<Conversation>) =>
  ({ id: "c1", kind: "direct", title: "Ana", peer_account_id: "ana", unread_count: 0, unread_mentions: 0, disappearing_seconds: 0, last_message: null, accepted: true, ...extra }) as Conversation;
const draw = (node: ReactNode) => renderToStaticMarkup(createElement(MantineProvider, null, node));
const row = (extra: Partial<Conversation> = {}) => draw(createElement(ChatListItem, { conv: conv(extra), active: false }));
const feed = (...stories: Story[]) =>
  useStories.setState({ feed: { supported: true, mine: [], authors: [{ account_id: "ana", name: "Ana", avatar_path: null, has_new: stories.some((s) => !s.seen), stories }] } });

beforeEach(() => resetStories());

describe("a chat row", () => {
  it("has a ring and a button only while there is a story", () => {
    expect(row()).not.toContain("story-");
    feed(post("a"), post("b", { seen: true }));
    expect(row()).toContain('story-around" data-new="true"');
    expect(row()).toContain('aria-label="View story: Ana (new story)"');
    feed(post("a", { seen: true }));
    expect(row()).toContain('story-around" data-new="false"');
    expect(row()).toContain('aria-label="View story: Ana (seen story)"');
  });

  it("has none in a group, for somebody blocked, or in the notes to oneself", () => {
    feed(post("a"));
    for (const extra of [{ kind: "group" as const }, { blocked: true }, { note_to_self: true }]) expect(row(extra)).not.toContain("story-");
  });
});

describe("the menu of a story", () => {
  beforeEach(() => vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) }));
  afterEach(() => vi.unstubAllGlobals());

  const viewer = (author: string, storyId: string) => draw(createElement(StoryViewer, { open: { author, storyId, order: [author] } }));

  it("deletes one of ours, and there is no other button for it", () => {
    useStories.setState({ feed: { supported: true, mine: [post("m", { is_me: true, seen: true, state: "sent" })], authors: [] } });
    expect(viewer("me", "m")).toContain('data-menu="delete"');
    expect(viewer("me", "m")).not.toContain('aria-label="Delete"');
  });

  it("reports somebody else's", () => {
    feed(post("a"));
    expect(viewer("ana", "a")).toContain('data-menu="report"');
  });
});

describe("stories for everybody", () => {
  beforeEach(() => vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) }));
  afterEach(() => vi.unstubAllGlobals());

  const news = post("n", { author_id: "news", public: true, can_like: false, expires_at: Date.now() + 50 * 3_600_000 });
  const ours = post("m", { is_me: true, seen: true, state: "sent", public: true, can_like: false, views: 41, expires_at: Date.now() + 50 * 3_600_000 });
  const state = (extra: object = {}) =>
    useStories.setState({
      feed: {
        supported: true,
        mine: [ours],
        authors: [
          { account_id: "news", name: "Harbor News", avatar_path: null, official: "News", public: true, has_new: true, stories: [news] },
          { account_id: "ana", name: "Ana", avatar_path: null, has_new: true, stories: [post("a")] },
        ],
        ...extra,
      },
    });
  const viewer = (author: string, storyId: string) => draw(createElement(StoryViewer, { open: { author, storyId, order: [author] } }));

  it("come first in the list, with the badge and why they are there", () => {
    state();
    const html = draw(createElement(StoriesPane));
    const at = ['section-label">Public<', "Harbor News", 'aria-label="Official account', 'section-label">New<', ">Ana<", "Public stories are not private"].map((s) => html.indexOf(s));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
  });

  it("are watched with the badge and without a like; the reply stays", () => {
    state();
    const html = viewer("news", "n");
    expect(html).toContain('aria-label="Official account');
    expect(html).toContain("story-public");
    expect(html).toContain("disappears in 2 days");
    expect(html).toContain("Reply to Harbor News");
    expect(html).not.toContain('aria-label="Like"');
    expect(html).toContain('data-menu="report"');
    expect(viewer("ana", "a")).toContain('aria-label="Like"');
  });

  it("of ours show how many saw them, and no list to open", () => {
    state();
    const html = viewer("me", "m");
    expect(html).toContain("<span>41</span>");
    expect(html).not.toMatch(/<button[^>]*story-views/);
    expect(html).toContain('data-menu="delete"');
  });

  it("are offered in a new story only to an account that may post them", () => {
    state();
    const plain = draw(createElement(StoryComposer));
    expect(plain).toContain("All friends");
    expect(plain).not.toContain('role="radio"');
    state({ can_post_public: true, public_durations: [86_400, 172_800] });
    const html = draw(createElement(StoryComposer));
    expect(html).toMatch(/aria-checked="true"[^]*All friends[^]*aria-checked="false"[^]*All \w+ users/);
    // Friends unless chosen: nothing more yet.
    expect(html).not.toContain("story-durations");
  });
});
