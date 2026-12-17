import { describe, expect, it } from "vitest";
import { fromLocalInput, sendLaterPresets, toLocalInput, validSendAt } from "./scheduleTimes";

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe("send later presets", () => {
  it("offers tonight while it is ahead, tomorrow morning always", () => {
    const p = sendLaterPresets(at(2026, 12, 17, 10, 30));
    expect(p.tonight).toBe(at(2026, 12, 17, 20));
    expect(p.tomorrowMorning).toBe(at(2026, 12, 18, 8));
    expect(p.inOneHour).toBe(at(2026, 12, 17, 11, 30));
  });

  it("drops tonight once it is (almost) past", () => {
    expect(sendLaterPresets(at(2026, 12, 17, 19, 50)).tonight).toBeNull();
    expect(sendLaterPresets(at(2026, 12, 17, 22)).tonight).toBeNull();
    // Across the end of a month.
    expect(sendLaterPresets(at(2026, 12, 31, 22)).tomorrowMorning).toBe(at(2027, 1, 1, 8));
  });

  it("rounds an hour from now up to the minute", () => {
    const now = at(2026, 12, 17, 10, 30) + 25_000;
    expect(sendLaterPresets(now).inOneHour).toBe(at(2026, 12, 17, 11, 31));
  });
});

describe("custom time", () => {
  it("round-trips the datetime-local value", () => {
    const t = at(2027, 3, 5, 7, 45);
    expect(toLocalInput(t)).toBe("2027-03-05T07:45");
    expect(fromLocalInput("2027-03-05T07:45")).toBe(t);
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("2027-02-31T10:00")).toBeNull();
  });

  it("accepts a minute ahead up to a year", () => {
    const now = at(2026, 12, 17, 10);
    expect(validSendAt(now + 30_000, now)).toBe(false);
    expect(validSendAt(now + 60_000, now)).toBe(true);
    expect(validSendAt(now + 366 * 24 * 3600_000, now)).toBe(false);
    expect(validSendAt(null, now)).toBe(false);
  });
});
