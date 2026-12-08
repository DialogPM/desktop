// "Rate the call quality": after a one-to-one call the app now and then asks how it was and
// sends the answer to the server (features/calls/CallFeedbackPrompt.tsx shows the dialog,
// store/calls.ts reports the calls, lib/callFeedback.ts holds the rule). The answer is
// anonymous: stars, audio or video, what went wrong and the app's version; never who the call
// was with.
//
// The count of calls and the time of the last ask are kept on this device (like the other
// small preferences).

import { create } from "zustand";
import { api } from "../lib/api";
import {
  afterCall,
  INITIAL_ASK_STATE,
  ISSUES_MAX_STARS,
  issuesFor,
  MIN_CALL_MS,
  type AskState,
  type CallIssue,
} from "../lib/callFeedback";

const KEY = "chatapp-call-feedback";

function load(): AskState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<AskState> | null;
    if (raw && typeof raw === "object") {
      return {
        calls: typeof raw.calls === "number" && raw.calls >= 0 ? Math.floor(raw.calls) : 0,
        askedAt: typeof raw.askedAt === "number" ? raw.askedAt : null,
      };
    }
  } catch {
    /* start over */
  }
  return INITIAL_ASK_STATE;
}

function save(state: AskState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

interface Store {
  /** The call the dialog asks about (null: no dialog). */
  pending: { video: boolean } | null;
}

export const useCallFeedback = create<Store>(() => ({ pending: null }));

/**
 * A one-to-one call ended (store/calls.ts). `connectedMs` is how long it was connected (0:
 * never); `busy`: another call is ringing or active, or this one goes on as a group call.
 * Opens the dialog when it is time to ask.
 */
export function callFinished(call: { video: boolean; connectedMs: number; busy: boolean }) {
  if (call.busy || call.connectedMs < MIN_CALL_MS) return;
  const next = afterCall(load(), Date.now());
  // Saved before the dialog shows: however it is closed, we have asked.
  save(next.state);
  if (next.ask) useCallFeedback.setState({ pending: { video: call.video } });
}

export function closeCallFeedback() {
  if (useCallFeedback.getState().pending) useCallFeedback.setState({ pending: null });
}

/** Sends the rating. The dialog closes at once and a failure is never shown: nothing depends on it. */
export function sendCallFeedback(stars: number, issues: CallIssue[]) {
  const pending = useCallFeedback.getState().pending;
  if (!pending) return;
  closeCallFeedback();
  const allowed = issuesFor(pending.video);
  void api
    .callFeedback({
      stars,
      video: pending.video,
      issues: stars <= ISSUES_MAX_STARS ? issues.filter((i) => allowed.includes(i)) : [],
      // Not defined outside the app's build (unit tests).
      version: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : undefined,
    })
    .catch(() => undefined);
}
