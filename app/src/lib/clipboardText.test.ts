import { describe, expect, it } from "vitest";
import { copiedText } from "./clipboardText";

const field = (value: string, start: number | null, end: number | null, type = "text") => ({
  value,
  selectionStart: start,
  selectionEnd: end,
  type,
});

describe("copiedText", () => {
  it("takes the page selection when no field is focused", () => {
    expect(copiedText(null, "hello there")).toBe("hello there");
  });

  it("yields nothing for an empty selection", () => {
    expect(copiedText(null, "")).toBeNull();
    expect(copiedText(field("abc", 1, 1), "")).toBeNull();
  });

  it("takes the selected part of a focused field", () => {
    expect(copiedText(field("account 1234", 8, 12), "")).toBe("1234");
    expect(copiedText(field("line one\nline two", 0, 17, "textarea"), "ignored")).toBe("line one\nline two");
  });

  it("falls back to the page selection when the focused field has none", () => {
    expect(copiedText(field("draft", 5, 5), "a message")).toBe("a message");
    expect(copiedText(field("12", null, null, "number"), "a message")).toBe("a message");
  });

  it("leaves password fields to the webview", () => {
    expect(copiedText(field("secret", 0, 6, "password"), "")).toBeNull();
    expect(copiedText(field("secret", 0, 6, "password"), "page text")).toBeNull();
  });
});
