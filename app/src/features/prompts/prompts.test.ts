import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ro from "../../locales/ro.json";
import { promptOptionLabel, promptPreview, promptState } from "./promptText";

const t = ((key: string) => key) as unknown as TFunction;

describe("structured requests", () => {
  it("labels: the sender's words, or ours for an unlabeled approve / deny", () => {
    expect(promptOptionLabel({ id: "approve", label: "" }, t)).toBe("prompt.approve");
    expect(promptOptionLabel({ id: "deny", label: "" }, t)).toBe("prompt.deny");
    expect(promptOptionLabel({ id: "approve", label: "Pay" }, t)).toBe("Pay");
    expect(promptOptionLabel({ id: "eu", label: "Europe" }, t)).toBe("Europe");
  });

  it("an open request past its deadline is expired", () => {
    expect(promptState({ state: "open", expires_at: null }, 100)).toBe("open");
    expect(promptState({ state: "open", expires_at: 200 }, 100)).toBe("open");
    expect(promptState({ state: "open", expires_at: 100 }, 100)).toBe("expired");
    expect(promptState({ state: "answered", expires_at: 50 }, 100)).toBe("answered");
    expect(promptState({ state: "cancelled", expires_at: 50 }, 100)).toBe("cancelled");
  });

  it("one line for the chat list and notifications", () => {
    expect(promptPreview("Pay invoice 1042?\n200 lei", t)).toBe("prompt.label: Pay invoice 1042? 200 lei");
    expect(promptPreview(null, t)).toBe("prompt.label");
  });

  it("has its words in the locales", () => {
    for (const l of [en, ro]) {
      expect(Object.keys(l.prompt.state).sort()).toEqual(["answered", "cancelled", "expired", "waiting", "youAnswered"]);
      expect(l.prompt.expires).toContain("{{when}}");
    }
  });
});
