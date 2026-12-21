// What people we do not know yet may do: write to us (message requests, or every new chat
// accepted at once) and call us (everyone, or only accepted chats and contacts). Both rules live
// in the core (crates/chat-core/src/engine/requests.rs and engine/calls.rs) and are the same on
// all our devices: `messages_from` in the privacy settings, `calls_from` in the call settings.

import type { CallSettings, CallsFrom, MessagesFrom, PrivacySettings } from "./types";

export const MESSAGES_FROM: readonly MessagesFrom[] = ["requests", "everyone"];
export const CALLS_FROM: readonly CallsFrom[] = ["everyone", "accepted"];

/** "Messages from new people"; an older core (no field) or an unknown value means requests. */
export function messagesFromOf(p: Pick<PrivacySettings, "messages_from"> | null | undefined): MessagesFrom {
  return p?.messages_from === "everyone" ? "everyone" : "requests";
}

/** "Who can call you"; an older core (no field) or an unknown value means everyone. */
export function callsFromOf(s: Pick<CallSettings, "calls_from"> | null | undefined): CallsFrom {
  return s?.calls_from === "accepted" ? "accepted" : "everyone";
}
