// Call privacy settings: "allow calls" and "calls only through the Dialog server" (relay-only,
// hides our IP address). They live in the core (crates/chat-core/src/engine/call_settings.rs)
// and are synced to our other devices; this store mirrors them for the call buttons and the
// call stores.

import { notifications } from "@mantine/notifications";
import { create } from "zustand";
import i18n from "../i18n";
import { api } from "./api";
import { callsFromOf } from "./newPeople";
import type { CallRules, CallSettings, RelayPolicy } from "./types";

export const DEFAULT_CALL_RULES: CallRules = { prepare_ringing: true, early_candidates: true, no_capture: true };

export const DEFAULT_CALL_SETTINGS: CallSettings = { allow_calls: true, relay_only: false, low_data: "mobile", calls_from: "everyone", relay_strangers: false, relay_policy: "user", rules: DEFAULT_CALL_RULES };

export const useCallSettings = create<CallSettings>(() => ({ ...DEFAULT_CALL_SETTINGS }));

export function applyCallSettings(s: CallSettings) {
  // An older core has no "less data" setting: the default.
  // An older core, or a server that does not ask for it: calls with strangers are not relayed.
  // An older core has no "calls from" either: everyone may call.
  useCallSettings.setState({
    allow_calls: s.allow_calls,
    relay_only: s.relay_only,
    low_data: s.low_data ?? "mobile",
    calls_from: callsFromOf(s),
    relay_strangers: s.relay_strangers === true,
    relay_policy: relayPolicyOf(s),
    rules: callRulesOf(s),
  });
}

/** The server's rules for calls: on unless it says off (an older core or server does not say). */
export function callRulesOf(s: Pick<CallSettings, "rules">): CallRules {
  const r = s.rules;
  return { prepare_ringing: r?.prepare_ringing !== false, early_candidates: r?.early_candidates !== false, no_capture: r?.no_capture !== false };
}

export const callRules = (): CallRules => callRulesOf(useCallSettings.getState());

/** The server's relay policy; missing (an older core) or unknown = the user decides. */
export function relayPolicyOf(s: Pick<CallSettings, "relay_policy">): RelayPolicy {
  return s.relay_policy === "direct" || s.relay_policy === "relay" ? s.relay_policy : "user";
}

/** Whether calls are relay-only: the user's own choice, unless the server's policy decides (the
 *  core's `calls_relay_only`). */
export function callsRelayOnly(s: Pick<CallSettings, "relay_only" | "relay_policy">): boolean {
  const policy = relayPolicyOf(s);
  return policy === "user" ? s.relay_only : policy === "relay";
}

export function callsAllowed(): boolean {
  return useCallSettings.getState().allow_calls;
}

/** Every call of ours goes through the TURN relay only (our choice or the server's policy). */
export function relayOnly(): boolean {
  return callsRelayOnly(useCallSettings.getState());
}

/** Our own relay-only choice, whatever the server's policy for calls: direct file transfers
 *  follow it. */
export function ownRelayOnly(): boolean {
  return useCallSettings.getState().relay_only;
}

/** The server's operator has calls with people who are not our contacts go through the TURN
 *  relay only (the core's `relay_strangers`, from the server's settings; off by default). */
export function relayStrangers(): boolean {
  return useCallSettings.getState().relay_strangers === true;
}

/** "Use less data for calls" (applied by the call stores as bitrate caps). */
export function lowData(): CallSettings["low_data"] {
  return useCallSettings.getState().low_data;
}

export async function setCallSettings(patch: Partial<CallSettings>) {
  applyCallSettings(await api.setCallSettings(patch));
}

export async function loadCallSettings() {
  try {
    applyCallSettings(await api.getCallSettings());
  } catch {
    /* older core: the defaults */
  }
}

/** Calls are turned off here: explains where to turn them on. True when the call must not start. */
export function blockedByCallSettings(): boolean {
  if (callsAllowed()) return false;
  notifications.show({ color: "orange", message: i18n.t("call.callsOffHint") });
  return true;
}

/** Keeps only relay candidates (relay-only calls; the core filters them again). */
export function relayCandidate(c: RTCIceCandidateInit): boolean {
  return / typ relay( |$)/.test(c.candidate ?? "");
}
