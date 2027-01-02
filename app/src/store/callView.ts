// How the call in progress is shown: the full call screen, or (while the user reads or writes in
// a chat) the bar at the top of the window (features/calls/CallBar.tsx). Only what is drawn: the
// call itself (connection, sound, microphone, timer) lives in store/calls.ts and
// store/groupCalls.ts and does not depend on it.

import { create } from "zustand";
import { openConversation } from "./actions";
import { setApp } from "./app";
import { useCall } from "./calls";
import { useGroupCall } from "./groupCalls";

interface CallViewStore {
  /** The call screen is put away; the call bar stands for it. */
  minimized: boolean;
}

export const useCallView = create<CallViewStore>(() => ({ minimized: false }));

/** Opens the call's conversation and leaves the call running in the call bar. */
export function openCallChat(conversationId: string) {
  setApp({ sidebar: "chats", settingsSection: null });
  openConversation(conversationId);
  useCallView.setState({ minimized: true });
}

/** Back to the full call screen. */
export function showCallScreen() {
  useCallView.setState({ minimized: false });
}

// Every call starts on the full screen; so does a call that goes on as a group call. The peer's
// request to see our screen is answered on the call screen: it comes back for it.
useCall.subscribe((s, prev) => {
  if (s.call?.callId !== prev.call?.callId) showCallScreen();
  else if (s.call?.screenRequest && !prev.call?.screenRequest) showCallScreen();
});
useGroupCall.subscribe((s, prev) => {
  if (s.call?.callId !== prev.call?.callId) showCallScreen();
  // So is whether we agree to be recorded.
  else if (s.call?.consentTo.length && !prev.call?.consentTo.length) showCallScreen();
});
