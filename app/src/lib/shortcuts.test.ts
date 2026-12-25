import { describe, expect, it } from "vitest";
import { neighbour, shortcutFor, type ShortcutKeys } from "./shortcuts";

const press = (key: string, code: string, mods = ""): ShortcutKeys => ({
  key,
  code,
  ctrlKey: mods.includes("c"),
  metaKey: mods.includes("m"),
  altKey: mods.includes("a"),
  shiftKey: mods.includes("s"),
});
const pc = { mac: false, web: false, typing: false };
const mac = { mac: true, web: false, typing: false };

describe("navigation shortcuts", () => {
  it("uses Ctrl on a PC and Cmd on a Mac", () => {
    expect(shortcutFor(press("k", "KeyK", "c"), pc)).toBe("searchChats");
    expect(shortcutFor(press("k", "KeyK", "m"), pc)).toBeNull();
    expect(shortcutFor(press("k", "KeyK", "m"), mac)).toBe("searchChats");
    // Ctrl+K deletes to the end of the line in a Mac text field.
    expect(shortcutFor(press("k", "KeyK", "c"), mac)).toBeNull();
    expect(shortcutFor(press("l", "KeyL", "m"), mac)).toBe("lock");
  });

  it("moves between chats", () => {
    expect(shortcutFor(press("Tab", "Tab", "c"), mac)).toBe("nextChat");
    expect(shortcutFor(press("Tab", "Tab", "cs"), pc)).toBe("prevChat");
    expect(shortcutFor(press("ArrowDown", "ArrowDown", "a"), pc)).toBe("nextChat");
    expect(shortcutFor(press("ArrowUp", "ArrowUp", "a"), { ...pc, typing: true })).toBe("prevChat");
    expect(shortcutFor(press("ArrowUp", "ArrowUp", "a"), { ...mac, typing: true })).toBeNull();
    expect(shortcutFor(press("&", "Digit1", "c"), pc)).toBe("chat1");
    expect(shortcutFor(press("0", "Digit0", "c"), pc)).toBeNull();
  });

  it("leaves typing, formatting and AltGr alone", () => {
    expect(shortcutFor(press("k", "KeyK"), pc)).toBeNull();
    for (const [key, code, mods] of [["b", "KeyB", "c"], ["i", "KeyI", "c"], ["X", "KeyX", "cs"], ["M", "KeyM", "cs"], ["P", "KeyP", "cs"], ["ł", "KeyL", "ca"], ["a", "KeyA", "c"], ["v", "KeyV", "c"]]) {
      expect(shortcutFor(press(key, code, mods), pc)).toBeNull();
    }
  });

  it("works on a Cyrillic keyboard, and not by position on a Latin one", () => {
    expect(shortcutFor(press("л", "KeyK", "c"), pc)).toBe("searchChats");
    expect(shortcutFor(press("t", "KeyK", "c"), pc)).toBeNull();
  });

  it("leaves the browser its own keys", () => {
    const web = { ...pc, web: true };
    expect(shortcutFor(press("Tab", "Tab", "c"), web)).toBeNull();
    expect(shortcutFor(press("1", "Digit1", "c"), web)).toBeNull();
    expect(shortcutFor(press("n", "KeyN", "c"), web)).toBeNull();
    expect(shortcutFor(press("l", "KeyL", "c"), web)).toBeNull();
    expect(shortcutFor(press("k", "KeyK", "c"), web)).toBe("searchChats");
    expect(shortcutFor(press("/", "Slash", "c"), web)).toBe("help");
  });

  it("goes round the list", () => {
    expect(neighbour(["a", "b", "c"], "c", 1)).toBe(0);
    expect(neighbour(["a", "b", "c"], "a", -1)).toBe(2);
    expect(neighbour(["a", "b", "c"], null, 1)).toBe(0);
    expect(neighbour([], "a", 1)).toBe(-1);
  });
});
