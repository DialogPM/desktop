// "Rate the call quality": after a one-to-one call the app now and then asks how it was and
// sends the answer to the server (features/calls/CallFeedbackPrompt.tsx shows the dialog,
// store/calls.ts reports the calls, lib/callFeedback.ts holds the rule). The answer is
// anonymous: stars, audio or video, what went wrong and the app's version; never who the call
// was with.
//
// The count of calls and the time of the last ask are kept on this device (like the other
// small preferences). After a call that could not connect or dropped the dialog comes anyway,
// at most once a day (its own time, `troubleAskedAt`).
//
// The last call's technical statistics (lib/callStats.ts) are kept here too, in memory only:
// Settings shows them, and the dialog offers to attach them to the rating.

import { create } from "zustand";
import { api } from "../lib/api";
import type { CallSummary } from "../lib/callStats";
import {
  afterCall,
  askAfterTrouble,
  INITIAL_ASK_STATE,
  ISSUES_MAX_STARS,
  issuesFor,
  MIN_CALL_MS,
  type AskState,
  type CallIssue,
} from "../lib/callFeedback";

const KEY = "chatapp-call-feedback";

type Saved = AskState & { troubleAskedAt?: number | null };

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    if (raw && typeof raw === "object") {
      return {
        calls: typeof raw.calls === "number" && raw.calls >= 0 ? Math.floor(raw.calls) : 0,
        askedAt: typeof raw.askedAt === "number" ? raw.askedAt : null,
        troubleAskedAt: typeof raw.troubleAskedAt === "number" ? raw.troubleAskedAt : null,
      };
    }
  } catch {
    /* start over */
  }
  return INITIAL_ASK_STATE;
}

function save(state: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

interface Store {
  /** The call the dialog asks about (null: no dialog), with its statistics if any; `trouble`:
   *  it could not connect or dropped. */
  pending: { video: boolean; trouble: boolean; stats: CallSummary | null } | null;
}

export const useCallFeedback = create<Store>(() => ({ pending: null }));

/** The statistics of the last one-to-one call on this device since the app started. */
export const useLastCallStats = create<{ last: CallSummary | null }>(() => ({ last: null }));

/**
 * A one-to-one call ended (store/calls.ts). `connectedMs` is how long it was connected (0:
 * never); `busy`: another call is ringing or active, or this one goes on as a group call;
 * `trouble`: it could not connect or its connection was lost; `stats`: its statistics.
 * Opens the dialog when it is time to ask.
 */
export function callFinished(call: { video: boolean; connectedMs: number; busy: boolean; trouble?: boolean; stats?: CallSummary | null }) {
  if (call.stats) useLastCallStats.setState({ last: call.stats });
  if (call.busy) return;
  const stats = call.stats ?? null;
  const saved = load();
  const now = Date.now();
  if (call.trouble) {
    if (!askAfterTrouble(saved.troubleAskedAt ?? null, now)) return;
    save({ ...saved, troubleAskedAt: now });
    useCallFeedback.setState({ pending: { video: call.video, trouble: true, stats } });
    return;
  }
  if (call.connectedMs < MIN_CALL_MS) return;
  const next = afterCall(saved, now);
  // Saved before the dialog shows: however it is closed, we have asked.
  save({ ...next.state, troubleAskedAt: saved.troubleAskedAt ?? null });
  if (next.ask) useCallFeedback.setState({ pending: { video: call.video, trouble: false, stats } });
}

export function closeCallFeedback() {
  if (useCallFeedback.getState().pending) useCallFeedback.setState({ pending: null });
}

/** Sends the rating, with the call's statistics when `withStats`. The dialog closes at once
 *  and a failure is never shown: nothing depends on it. */
export function sendCallFeedback(stars: number, issues: CallIssue[], withStats = false) {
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
      stats: withStats && pending.stats ? pending.stats : undefined,
    })
    .catch(() => undefined);
}
