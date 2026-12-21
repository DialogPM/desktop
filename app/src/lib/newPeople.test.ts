import { describe, expect, it, vi } from "vitest";
import { callsFromOf, messagesFromOf } from "./newPeople";
import type { CallSettings } from "./types";

vi.mock("./api", () => ({ api: {} }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k, language: "en" } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: () => {} } }));

describe("messages from new people", () => {
  it("are requests unless the core says everyone", () => {
    expect(messagesFromOf({ messages_from: "everyone" })).toBe("everyone");
    expect(messagesFromOf({ messages_from: "requests" })).toBe("requests");
    // An older core sends no field; a newer one might send a value we do not know.
    expect(messagesFromOf({})).toBe("requests");
    expect(messagesFromOf({ messages_from: "contacts" as never })).toBe("requests");
    expect(messagesFromOf(null)).toBe("requests");
  });
});

describe("who can call", () => {
  it("is everyone unless the core says accepted", () => {
    expect(callsFromOf({ calls_from: "accepted" })).toBe("accepted");
    expect(callsFromOf({ calls_from: "everyone" })).toBe("everyone");
    expect(callsFromOf({})).toBe("everyone");
    expect(callsFromOf({ calls_from: "friends" as never })).toBe("everyone");
    expect(callsFromOf(undefined)).toBe("everyone");
  });

  it("the call settings store keeps it, with the default for an older core", async () => {
    const { applyCallSettings, useCallSettings } = await import("./callSettings");
    const base: CallSettings = { allow_calls: true, relay_only: false, low_data: "mobile" };
    applyCallSettings({ ...base, calls_from: "accepted" });
    expect(useCallSettings.getState().calls_from).toBe("accepted");
    applyCallSettings(base);
    expect(useCallSettings.getState().calls_from).toBe("everyone");
  });
});
