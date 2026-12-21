import { describe, expect, it } from "vitest";
import { afterCall, askAfterTrouble, ASK_AFTER_TROUBLE_MS, ASK_EVERY_MS, INITIAL_ASK_STATE, issuesFor, statsTicked, type AskState } from "./callFeedback";

const HOUR = 60 * 60 * 1000;
const T0 = 1_800_000_000_000;

/** Runs calls at the given times and returns which of them asked. */
function run(times: number[], start: AskState = INITIAL_ASK_STATE): { asked: boolean[]; state: AskState } {
  let state = start;
  const asked = times.map((t) => {
    const r = afterCall(state, t);
    state = r.state;
    return r.ask;
  });
  return { asked, state };
}

describe("call feedback: when to ask", () => {
  it("asks after the first call", () => {
    const r = afterCall(INITIAL_ASK_STATE, T0);
    expect(r.ask).toBe(true);
    expect(r.state).toEqual({ calls: 0, askedAt: T0 });
  });

  it("then asks on every 4th call, a day apart", () => {
    const day = ASK_EVERY_MS;
    const times = [T0, T0 + day, T0 + 2 * day, T0 + 3 * day, T0 + 4 * day, T0 + 5 * day];
    expect(run(times).asked).toEqual([true, false, false, false, true, false]);
  });

  it("never asks twice within 24 hours, however many calls", () => {
    const times = Array.from({ length: 12 }, (_, i) => T0 + i * HOUR);
    expect(run(times).asked).toEqual([true, ...Array.from({ length: 11 }, () => false)]);
  });

  it("asks on the first call after the day when enough calls came sooner", () => {
    const { state } = run([T0, T0 + 1, T0 + 2, T0 + 3, T0 + 4, T0 + 5]);
    expect(state).toEqual({ calls: 5, askedAt: T0 });
    expect(afterCall(state, T0 + ASK_EVERY_MS - 1).ask).toBe(false);
    const r = afterCall(state, T0 + ASK_EVERY_MS);
    expect(r.ask).toBe(true);
    expect(r.state).toEqual({ calls: 0, askedAt: T0 + ASK_EVERY_MS });
  });

  it("a day alone is not enough: fewer than 4 calls do not ask", () => {
    const { asked } = run([T0, T0 + 10 * ASK_EVERY_MS, T0 + 20 * ASK_EVERY_MS]);
    expect(asked).toEqual([true, false, false]);
  });

  it("a last ask in the future (clock set back) does not block the question", () => {
    expect(afterCall({ calls: 3, askedAt: T0 + 5 * ASK_EVERY_MS }, T0).ask).toBe(true);
  });
});

describe("call feedback: issues", () => {
  it("offers the picture issues only for a video call", () => {
    expect(issuesFor(false)).toEqual(["cut", "echo", "silent", "delay", "noise", "dropped", "slow"]);
    expect(issuesFor(true)).toEqual(["cut", "echo", "silent", "delay", "noise", "dropped", "slow", "frozen", "blurry"]);
  });
});

describe("call feedback: after a failed or dropped call", () => {
  it("asks the first time, then at most once a day", () => {
    expect(askAfterTrouble(null, T0)).toBe(true);
    expect(askAfterTrouble(T0, T0 + HOUR)).toBe(false);
    expect(askAfterTrouble(T0, T0 + ASK_AFTER_TROUBLE_MS)).toBe(true);
    // A clock set back does not silence it for good.
    expect(askAfterTrouble(T0 + ASK_AFTER_TROUBLE_MS, T0)).toBe(true);
  });
});

describe("call feedback: the statistics box", () => {
  it("is ticked by default for a low rating and after a call that could not connect or dropped", () => {
    expect(statsTicked(0, false, null)).toBe(false);
    expect(statsTicked(0, true, null)).toBe(true);
    for (const n of [1, 2, 3]) expect(statsTicked(n, false, null)).toBe(true);
    expect(statsTicked(4, false, null)).toBe(false);
    expect(statsTicked(5, false, null)).toBe(false);
    expect(statsTicked(5, true, null)).toBe(true);
  });

  it("keeps the choice made by hand whatever the stars", () => {
    expect(statsTicked(2, true, false)).toBe(false);
    expect(statsTicked(5, false, true)).toBe(true);
  });
});
