// The call log of the Calls tab: what a row says and what a missed call notifies. Pure, so it can
// be tested; the state is in store/callLog.ts, the rows come from the core
// (crates/chat-core/src/engine/call_log.rs).

import type { TFunction } from "i18next";
import { formatDuration } from "./format";
import type { CallLogEntry, MissedCallEvent } from "./types";

/** Calls tab filter. */
export type CallLogFilter = "all" | "missed";

/** "Missed · 2:05" style line under the name: direction, and the length of a call that connected. */
export function callLogSubtitle(e: CallLogEntry, t: TFunction): string {
  const dir = t(`calls.${e.direction}`);
  const connected = (e.direction === "incoming" || e.direction === "outgoing") && e.duration_ms > 0;
  return connected ? `${dir} · ${formatDuration(e.duration_ms)}` : dir;
}

/** Name of the row with the number of calls it holds: "Ana (3)". */
export function callLogTitle(name: string, e: CallLogEntry): string {
  return e.count > 1 ? `${name} (${e.count})` : name;
}

/** The calls of a row that are not in `deleted` any more (after a deletion elsewhere). */
export function withoutMessages(entries: CallLogEntry[], deleted: ReadonlySet<string>): CallLogEntry[] {
  return entries.filter((e) => !e.message_ids.every((id) => deleted.has(id)));
}

/** A message id of a call entry (`sys-call-…` / `sys-group-call-…`, engine/calls.rs). */
export function isCallEntryId(id: string): boolean {
  return id.startsWith("sys-call-") || id.startsWith("sys-group-call-");
}

export interface MissedCallContext {
  /** Name of the caller (the chat's title), when known. */
  name: string | null;
  /** The chat is muted. */
  muted: boolean;
  /** Do not disturb is on. */
  dnd: boolean;
  /** System notifications are on. */
  notify: boolean;
  /** "Notification preview": names may be shown. */
  preview: boolean;
  /** The brand, the title when nothing may be shown. */
  brand: string;
}

/**
 * The system notification of a missed call, or null when there should be none: do not disturb
 * and a muted chat silence it like a message, and without preview it does not say who called.
 */
export function missedCallNotification(ev: MissedCallEvent, ctx: MissedCallContext, t: TFunction): { title: string; body: string } | null {
  if (ctx.dnd || ctx.muted || !ctx.notify) return null;
  if (!ctx.preview || !ctx.name) return { title: ctx.brand, body: t("calls.missedCall") };
  return { title: ctx.name, body: t(ev.video ? "calls.missedVideoFrom" : "calls.missedFrom", { name: ctx.name }) };
}
