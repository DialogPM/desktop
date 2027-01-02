import { describe, expect, it, vi } from "vitest";
import { applyCallSettings, callRules, callRulesOf, callsRelayOnly, DEFAULT_CALL_RULES, ownRelayOnly, relayOnly, relayPolicyOf } from "./callSettings";
import type { CallSettings } from "./types";

vi.mock("./api", () => ({ api: {} }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k, language: "en" } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: () => {} } }));

const base: CallSettings = { allow_calls: true, relay_only: false, low_data: "mobile" };

describe("the server's rules for calls", () => {
  it("are the app's own unless it says off", () => {
    expect(callRulesOf({})).toEqual(DEFAULT_CALL_RULES);
    expect(callRulesOf({ rules: { prepare_ringing: null, no_capture: 0 } as never })).toEqual(DEFAULT_CALL_RULES);
    applyCallSettings({ ...base, rules: { early_candidates: false } });
    expect(callRules()).toEqual({ prepare_ringing: true, early_candidates: false, no_capture: true });
    applyCallSettings(base);
    expect(callRules()).toEqual(DEFAULT_CALL_RULES);
  });
});

describe("the server's relay policy for calls", () => {
  it("is the user's choice when missing or unknown", () => {
    expect(relayPolicyOf({})).toBe("user");
    expect(relayPolicyOf({ relay_policy: "sometimes" as never })).toBe("user");
    expect(relayPolicyOf({ relay_policy: "direct" })).toBe("direct");
    expect(relayPolicyOf({ relay_policy: "relay" })).toBe("relay");
  });

  it("decides whether the relay-only choice counts", () => {
    for (const relay_only of [false, true]) {
      expect(callsRelayOnly({ relay_only })).toBe(relay_only);
      expect(callsRelayOnly({ relay_only, relay_policy: "user" })).toBe(relay_only);
      expect(callsRelayOnly({ relay_only, relay_policy: "direct" })).toBe(false);
      expect(callsRelayOnly({ relay_only, relay_policy: "relay" })).toBe(true);
    }
  });

  it("applies to calls, not to direct file transfers", () => {
    applyCallSettings({ ...base, relay_only: true, relay_policy: "direct" });
    expect([relayOnly(), ownRelayOnly()]).toEqual([false, true]);
    applyCallSettings({ ...base, relay_policy: "relay" });
    expect([relayOnly(), ownRelayOnly()]).toEqual([true, false]);
    applyCallSettings({ ...base, relay_only: true });
    expect([relayOnly(), ownRelayOnly()]).toEqual([true, true]);
  });
});
