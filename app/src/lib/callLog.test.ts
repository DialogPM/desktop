import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { callLogSubtitle, callLogTitle, isCallEntryId, missedCallNotification, withoutMessages } from "./callLog";
import type { CallLogEntry, MissedCallEvent } from "./types";

const t = ((key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key)) as unknown as TFunction;

const entry = (patch: Partial<CallLogEntry> = {}): CallLogEntry => ({
  id: "sys-call-1",
  message_ids: ["sys-call-1"],
  conversation_id: "c",
  group: false,
  peer_account_id: "p",
  direction: "incoming",
  status: "answered",
  video: false,
  at: 1,
  duration_ms: 0,
  count: 1,
  unseen: false,
  ...patch,
});

describe("call log rows", () => {
  it("say the direction, and how long a connected call was", () => {
    expect(callLogSubtitle(entry({ duration_ms: 125_000 }), t)).toBe("calls.incoming · 2:05");
    expect(callLogSubtitle(entry({ direction: "missed", duration_ms: 125_000 }), t)).toBe("calls.missed");
    expect(callLogSubtitle(entry({ direction: "outgoing" }), t)).toBe("calls.outgoing");
  });

  it("count grouped calls", () => {
    expect(callLogTitle("Ana", entry())).toBe("Ana");
    expect(callLogTitle("Ana", entry({ count: 3 }))).toBe("Ana (3)");
  });

  it("drop a row once all of its calls are deleted", () => {
    const rows = [entry({ id: "a", message_ids: ["a", "b"] }), entry({ id: "c", message_ids: ["c"] })];
    expect(withoutMessages(rows, new Set(["a"])).map((e) => e.id)).toEqual(["a", "c"]);
    expect(withoutMessages(rows, new Set(["a", "b"])).map((e) => e.id)).toEqual(["c"]);
    expect(isCallEntryId("sys-call-x") && isCallEntryId("sys-group-call-x") && !isCallEntryId("sys-x")).toBe(true);
  });
});

describe("missed call notification", () => {
  const ev: MissedCallEvent = { conversation_id: "c", account_id: "p", call_id: "x", video: false, at: 1 };
  const ctx = { name: "Ana", muted: false, dnd: false, notify: true, preview: true, brand: "Dialog" };

  it("names the caller and the kind of call", () => {
    expect(missedCallNotification(ev, ctx, t)).toEqual({ title: "Ana", body: "calls.missedFrom:Ana" });
    expect(missedCallNotification({ ...ev, video: true }, ctx, t)?.body).toBe("calls.missedVideoFrom:Ana");
  });

  it("is silenced like a message and hides the name without preview", () => {
    expect(missedCallNotification(ev, { ...ctx, dnd: true }, t)).toBeNull();
    expect(missedCallNotification(ev, { ...ctx, muted: true }, t)).toBeNull();
    expect(missedCallNotification(ev, { ...ctx, notify: false }, t)).toBeNull();
    expect(missedCallNotification(ev, { ...ctx, preview: false }, t)).toEqual({ title: "Dialog", body: "calls.missedCall" });
  });
});
