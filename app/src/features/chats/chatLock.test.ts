// A locked chat in the list and in its place, and media behind a spoiler, drawn to HTML
// (there is no DOM here).

import { MantineProvider } from "@mantine/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, Conversation, Message } from "../../lib/types";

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

import "../../i18n";
import { isChatHidden, keepChatOpen, relockChat } from "../../lib/chatLock";
import { isCovered } from "../../lib/spoiler";
import { setApp } from "../../store/app";
import { ImageGrid, VideoAttachment } from "../conversation/Attachments";
import { QuoteBlock } from "../conversation/MessageBubble";
import { ChatLockView } from "../lock/ChatLockView";
import { ChatListItem } from "./ChatListItem";

const draw = (node: ReactNode) => renderToStaticMarkup(createElement(MantineProvider, null, node));

const chat = (extra: Partial<Conversation> = {}) =>
  ({
    id: "c1",
    kind: "direct",
    title: "Ana Pop",
    avatar_path: null,
    draft: "my unsent words",
    last_message: { id: "m1", kind: "text", text: "the secret", sender_name: "Ana Pop", outgoing: true, status: "read", sent_at: 1, deleted: false },
    unread_count: 2,
    unread_mentions: 0,
    disappearing_seconds: 0,
    muted_until: null,
    ...extra,
  }) as unknown as Conversation;

const photo = (extra: Partial<Attachment> = {}) =>
  ({ id: "a1", mime: "image/jpeg", file_name: "beach.jpg", size: 10, width: 4, height: 3, thumbnail: "data:image/jpeg;base64,AA", local_path: "/tmp/beach.jpg", download_state: "done", progress: null, ...extra }) as Attachment;
const message = { id: "m1", conversation_id: "c1" } as Message;

beforeEach(() => {
  relockChat();
  setApp({ conversations: { c1: chat() }, typing: {}, contacts: {}, messages: {} });
});

describe("a locked chat", () => {
  it("keeps its name and count in the list, never what was written", () => {
    const html = draw(createElement(ChatListItem, { conv: chat({ locked: true }), active: false }));
    expect(html).toContain("Ana Pop");
    expect(html).toContain("Locked chat");
    expect(html).toContain("unread-badge");
    expect(html).not.toContain("the secret");
    expect(html).not.toContain("my unsent words");
  });

  it("does not say who is typing", () => {
    setApp({ typing: { c1: { a: { name: "Ana", at: 1, status: null } } } } as never);
    expect(draw(createElement(ChatListItem, { conv: chat({ locked: true }), active: false }))).not.toContain("typing");
    expect(draw(createElement(ChatListItem, { conv: chat(), active: false }))).toContain("typing");
  });

  it("is hidden until it is unlocked, and again once it is left", () => {
    const conv = chat({ locked: true });
    expect(isChatHidden(chat())).toBe(false);
    expect(isChatHidden(conv)).toBe(true);
    keepChatOpen("c1");
    expect(isChatHidden(conv)).toBe(false);
    keepChatOpen("other");
    expect(isChatHidden(conv)).toBe(true);
  });

  it("shows the password in its place", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
    const html = draw(createElement(ChatLockView, { conversationId: "c1" }));
    expect(html).toContain("Ana Pop");
    vi.unstubAllGlobals();
    expect(html).toContain('type="password"');
    expect(html).not.toContain("the secret");
  });
});

describe("media behind a spoiler", () => {
  it("covers a photo until it is revealed", () => {
    const covered = draw(createElement(ImageGrid, { message, attachments: [photo({ spoiler: true })], locale: "en" }));
    expect(covered).toContain("Tap to show");
    expect(covered).toContain('class="covered"');
    expect(covered).not.toContain("beach.jpg");
    const shown = draw(createElement(ImageGrid, { message, attachments: [photo({ spoiler: true, revealed: true })], locale: "en" }));
    expect(shown).not.toContain("spoiler-cover");
  });

  it("covers a video too, without its player", () => {
    const html = draw(createElement(VideoAttachment, { message, a: photo({ mime: "video/mp4", spoiler: true }) }));
    expect(html).toContain("Tap to show");
    expect(html).not.toContain("<video");
  });

  it("covers the picture of a quote", () => {
    const html = draw(createElement(QuoteBlock, { mine: false, q: { id: "m1", sender_name: "Ana", kind: "image", text: null, thumbnail: "data:x", spoiler: true } }));
    expect(html).toContain("spoiler-cover");
    expect(html).not.toContain("data:x");
  });

  it("treats media of older cores as not covered", () => {
    expect(isCovered(photo())).toBe(false);
    expect(isCovered(undefined)).toBe(false);
  });
});
