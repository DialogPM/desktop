import { describe, expect, it, vi } from "vitest";
import { callNotifies, messageNotifies, ringsWhileMuted } from "./notificationProfiles";
import type { Conversation, NotificationProfile } from "./types";

// Only the rules are tested here: no core behind them.
vi.mock("./api", () => ({ api: {} }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k, language: "en" } }));

const conv = (patch: Partial<Conversation> = {}) =>
  ({ kind: "direct", peer_account_id: "p", group_id: null, muted_until: null, ...patch }) as Conversation;
const group = (patch: Partial<Conversation> = {}) => conv({ kind: "group", peer_account_id: null, group_id: "g", ...patch });
const plain = { mentions_me: false, replies_to_me: false };
const mention = { mentions_me: true, replies_to_me: false };
const reply = { mentions_me: false, replies_to_me: true };
const off = { dnd: false, profile: null };
const profile = (patch: Partial<NotificationProfile> = {}): NotificationProfile => ({
  id: "w",
  name: "Work",
  allowed: ["peer:p"],
  calls_from_everyone: false,
  mentions: true,
  ...patch,
});

describe("message notifications", () => {
  it("do not disturb silences everything", () => {
    expect(messageNotifies(conv(), mention, { dnd: true, profile: null })).toBe(false);
    expect(messageNotifies(conv(), plain, off)).toBe(true);
  });

  it("muted chats keep their exceptions", () => {
    const muted = conv({ muted_until: -1 });
    expect(messageNotifies(muted, plain, off)).toBe(false);
    expect(messageNotifies(muted, mention, off)).toBe(true);
    expect(messageNotifies({ ...muted, notify_mentions: false }, mention, off)).toBe(false);
    expect(messageNotifies(muted, reply, off)).toBe(false);
    expect(messageNotifies({ ...muted, notify_replies: true }, reply, off)).toBe(true);
    expect(messageNotifies(conv({ muted_until: 1 }), plain, off, 2), "mute over").toBe(true);
  });

  it("a mention of everyone counts as a mention of us, unless turned off", () => {
    const everyone = { mentions_me: false, replies_to_me: false, everyone_alert: true };
    const muted = group({ muted_until: -1 });
    expect(messageNotifies(muted, everyone, off)).toBe(true);
    expect(messageNotifies({ ...muted, notify_everyone: false }, everyone, off)).toBe(false);
    expect(messageNotifies({ ...muted, notify_everyone: false }, mention, off), "our own mention stays").toBe(true);
    expect(messageNotifies({ ...muted, notify_mentions: false }, everyone, off), "its own switch").toBe(true);
    expect(messageNotifies(muted, { ...everyone, everyone_alert: false }, off), "too soon after the last one").toBe(false);
    expect(messageNotifies(group(), everyone, { dnd: true, profile: null })).toBe(false);
    expect(messageNotifies(group(), everyone, { dnd: false, profile: profile() })).toBe(true);
    expect(messageNotifies(group(), everyone, { dnd: false, profile: profile({ mentions: false }) })).toBe(false);
    expect(messageNotifies(group({ notify_everyone: false }), everyone, { dnd: false, profile: profile() })).toBe(false);
  });

  it("a profile lets only its chats through", () => {
    const ctx = { dnd: false, profile: profile() };
    expect(messageNotifies(conv(), plain, ctx)).toBe(true);
    expect(messageNotifies(group(), plain, ctx)).toBe(false);
    expect(messageNotifies(group(), mention, ctx)).toBe(true);
    expect(messageNotifies(group(), mention, { dnd: false, profile: profile({ mentions: false }) })).toBe(false);
    expect(messageNotifies(conv({ muted_until: -1 }), plain, ctx), "muted stays muted").toBe(false);
  });
});

describe("calls", () => {
  it("muted chats ring as before unless chosen", () => {
    expect(ringsWhileMuted(conv())).toBe(true);
    expect(ringsWhileMuted(group())).toBe(false);
    expect(callNotifies(group({ muted_until: -1 }), off)).toBe(false);
    expect(callNotifies(group({ muted_until: -1, ring_calls: true }), off)).toBe(true);
    expect(callNotifies(conv({ muted_until: -1, ring_calls: false }), off)).toBe(false);
  });

  it("a profile rings for its chats or for everyone", () => {
    expect(callNotifies(conv(), { dnd: false, profile: profile() })).toBe(true);
    expect(callNotifies(group(), { dnd: false, profile: profile() })).toBe(false);
    expect(callNotifies(null, { dnd: false, profile: profile({ calls_from_everyone: true }) })).toBe(true);
    expect(callNotifies(conv(), { dnd: true, profile: null })).toBe(false);
  });
});
