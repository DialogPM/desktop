import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, string>();
vi.mock("./api", () => ({
  api: {
    localUiGet: async ({ key }: { key: string }) => kv.get(key) ?? null,
    localUiSet: async ({ key, value }: { key: string; value: string | null }) => void (value === null ? kv.delete(key) : kv.set(key, value)),
  },
}));
vi.stubGlobal("window", globalThis);

import { loadChatBackgrounds, parseBackground, parseStored, setChatBackground, useChatBackgrounds } from "./chatBackground";

beforeEach(() => kv.clear());

describe("chat backgrounds", () => {
  it("reads only what makes sense", () => {
    expect(parseBackground({ preset: "sand" })).toEqual({ preset: "sand" });
    expect(parseBackground({ preset: "image", blur: 99, dim: -3 })).toEqual({ preset: "image", blur: 20, dim: 0 });
    expect(parseBackground({ preset: "image" })).toEqual({ preset: "image", blur: 0, dim: 35 });
    expect(parseBackground({ preset: "plaid" })).toBeNull();
    expect(parseStored("{oops")).toEqual({ base: { preset: "none" }, chats: {} });
    expect(parseStored('{"base":{"preset":"sky"},"chats":{"a":{"preset":"dusk"},"b":7}}')).toEqual({ base: { preset: "sky" }, chats: { a: { preset: "dusk" } } });
  });

  it("keeps a choice per chat, and the reset takes it and its picture away", async () => {
    await loadChatBackgrounds([]);
    await setChatBackground("default", { preset: "mint" });
    await setChatBackground("a", { preset: "rose" });
    kv.set("chat_background_image:a", "x");
    await loadChatBackgrounds(["a"]);
    expect(useChatBackgrounds.getState()).toMatchObject({ available: true, base: { preset: "mint" }, chats: { a: { preset: "rose" } } });
    await setChatBackground("a", null);
    expect(useChatBackgrounds.getState().chats).toEqual({});
    expect([...kv.keys()]).toEqual(["chat_background"]);
  });

  it("forgets the chats that are gone", async () => {
    kv.set("chat_background", '{"base":{"preset":"none"},"chats":{"a":{"preset":"sky"},"b":{"preset":"sky"}}}');
    await loadChatBackgrounds(["b"]);
    expect(Object.keys(useChatBackgrounds.getState().chats)).toEqual(["b"]);
    expect(kv.get("chat_background")).not.toContain('"a"');
  });
});
