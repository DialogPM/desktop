// "Rate the call quality": after a one-to-one call the app now and then asks how it was and
// sends the answer to the server; after a call that could not connect or dropped, it asks at
// most once a day. Here: what can be answered and the rule for when to ask
// (no state; store/callFeedback.ts keeps the count and opens the dialog).

/** What can be ticked for a low rating; the server accepts exactly these. */
export const AUDIO_ISSUES = ["cut", "echo", "silent", "delay", "noise", "dropped", "slow"] as const;
export const VIDEO_ISSUES = ["frozen", "blurry"] as const;
export type CallIssue = (typeof AUDIO_ISSUES)[number] | (typeof VIDEO_ISSUES)[number];

/** The issues offered for a call: the picture ones only when it had video. */
export function issuesFor(video: boolean): readonly CallIssue[] {
  return video ? [...AUDIO_ISSUES, ...VIDEO_ISSUES] : AUDIO_ISSUES;
}

/** Issues are asked (and sent) only up to this many stars. */
export const ISSUES_MAX_STARS = 3;

/** Shorter calls say little about the quality: they are not counted. */
export const MIN_CALL_MS = 10_000;
/** After an ask, the next one comes at the earliest with this many calls later... */
export const ASK_EVERY_CALLS = 4;
/** ...and never sooner than this. */
export const ASK_EVERY_MS = 24 * 60 * 60 * 1000;

export interface AskState {
  /** Calls that counted since the last ask. */
  calls: number;
  /** When we last asked (null: never). "Not now" is an ask too. */
  askedAt: number | null;
}

export const INITIAL_ASK_STATE: AskState = { calls: 0, askedAt: null };

/**
 * One more call that counts has ended at `now`: the state to keep and whether to ask now.
 * The first such call asks; after that, every 4th call since the last ask, and only when a
 * day has passed (a call that comes too soon keeps the count, so the next one after the day
 * asks).
 */
export function afterCall(state: AskState, now: number): { state: AskState; ask: boolean } {
  const calls = state.calls + 1;
  // A time in the future (the clock was set back) must not silence the question for good.
  const longAgo = state.askedAt === null || state.askedAt > now || now - state.askedAt >= ASK_EVERY_MS;
  const ask = state.askedAt === null || (calls >= ASK_EVERY_CALLS && longAgo);
  return ask ? { state: { calls: 0, askedAt: now }, ask } : { state: { calls, askedAt: state.askedAt }, ask };
}

/** After a call that could not connect or dropped, the question comes whatever the count of
 *  calls, at most this often. */
export const ASK_AFTER_TROUBLE_MS = 24 * 60 * 60 * 1000;

/** A call that could not connect or dropped has ended at `now`; `askedAt` is when we last
 *  asked after such a call (null: never). Whether to ask now. */
export function askAfterTrouble(askedAt: number | null, now: number): boolean {
  return askedAt === null || askedAt > now || now - askedAt >= ASK_AFTER_TROUBLE_MS;
}

/** Whether "Include technical call statistics" is ticked: as the person set it by hand
 *  (`chosen`, kept while the dialog is open whatever the stars), otherwise ticked for a rating
 *  of ISSUES_MAX_STARS or less and for the question after a call that could not connect or
 *  dropped (`trouble`); unticked for a good rating and before any star. */
export function statsTicked(stars: number, trouble: boolean, chosen: boolean | null): boolean {
  return chosen ?? (trouble || (stars >= 1 && stars <= ISSUES_MAX_STARS));
}
