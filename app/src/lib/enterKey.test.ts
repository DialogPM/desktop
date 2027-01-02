import { describe, expect, it } from "vitest";
import { pressSends } from "./enterKey";

const press = (over: Partial<{ key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => ({
  key: "Enter",
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  ...over,
});

describe("the Enter key in the message field", () => {
  it("sends by default, and Shift+Enter never does", () => {
    expect(pressSends(press(), true, false)).toBe(true);
    expect(pressSends(press({ shiftKey: true }), true, false)).toBe(false);
    expect(pressSends(press({ shiftKey: true, ctrlKey: true }), false, false)).toBe(false);
    expect(pressSends(press({ key: "a" }), true, false)).toBe(false);
  });

  it("starts a new line when the setting is off, and Ctrl or Cmd with Enter still sends", () => {
    expect(pressSends(press(), false, false)).toBe(false);
    expect(pressSends(press({ ctrlKey: true }), false, false)).toBe(true);
    expect(pressSends(press({ metaKey: true }), false, false)).toBe(true);
  });

  it("starts a new line on a phone's keyboard whatever the setting", () => {
    expect(pressSends(press(), true, true)).toBe(false);
    expect(pressSends(press({ ctrlKey: true }), true, true)).toBe(true);
  });
});
