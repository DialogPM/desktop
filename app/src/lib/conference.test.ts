import { describe, expect, it } from "vitest";
import { canStartCall, conferenceState, localInputs, localToMs, suggestedStart, utcOffsetLabel } from "./conference";

describe("conference times", () => {
  it("round-trips a local date and time", () => {
    const ms = new Date(2026, 10, 30, 15, 45).getTime();
    const { date, time } = localInputs(ms);
    expect(date).toBe("2026-11-30");
    expect(time).toBe("15:45");
    expect(localToMs(date, time)).toBe(ms);
  });

  it("refuses what is not a date or a time", () => {
    expect(localToMs("", "10:00")).toBeNull();
    expect(localToMs("2026-11-30", "")).toBeNull();
    expect(localToMs("2026-02-30", "10:00")).toBeNull();
    expect(localToMs("2026-11-30", "25:00")).toBeNull();
    expect(localToMs("30.11.2026", "10:00")).toBeNull();
  });

  it("suggests the next quarter of an hour, at least half an hour ahead", () => {
    const now = new Date(2026, 10, 30, 15, 2).getTime();
    expect(suggestedStart(now)).toBe(new Date(2026, 10, 30, 15, 45).getTime());
    const exact = new Date(2026, 10, 30, 15, 0).getTime();
    expect(suggestedStart(exact)).toBe(new Date(2026, 10, 30, 15, 30).getTime());
  });

  it("labels the offset of the device's zone", () => {
    const label = utcOffsetLabel(Date.UTC(2026, 10, 30));
    expect(label).toMatch(/^UTC([+−]\d{1,2}(:\d{2})?)?$/);
  });
});

describe("conference state", () => {
  const c = { cancelled: false, opens_at: 1_000, ends_at: 5_000, mine: false };

  it("follows the clock", () => {
    expect(conferenceState(c, 999)).toBe("upcoming");
    expect(conferenceState(c, 1_000)).toBe("open");
    expect(conferenceState(c, 5_000)).toBe("open");
    expect(conferenceState(c, 5_001)).toBe("ended");
    expect(conferenceState({ ...c, cancelled: true }, 2_000)).toBe("cancelled");
  });

  it("lets only the creator start before it opens, and nobody once cancelled", () => {
    expect(canStartCall(c, 999)).toBe(false);
    expect(canStartCall({ ...c, mine: true }, 999)).toBe(true);
    expect(canStartCall(c, 1_000)).toBe(true);
    // Still a group afterwards: its call works like any group call.
    expect(canStartCall(c, 9_000)).toBe(true);
    expect(canStartCall({ ...c, mine: true, cancelled: true }, 2_000)).toBe(false);
  });
});
