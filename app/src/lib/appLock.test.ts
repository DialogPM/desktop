import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setRelockAfterMs, startAppLockWatcher, unlockApp, useAppLock } from "./appLock";

const MIN = 60_000;

describe("app lock after inactivity", () => {
  let stop: () => void;
  let inCall = false;

  beforeEach(() => {
    vi.useFakeTimers();
    // No DOM in these tests: a window and a document that only carry events and timers.
    const win = Object.assign(new EventTarget(), {
      setInterval: (f: () => void, ms: number) => setInterval(f, ms),
      clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    inCall = false;
    setRelockAfterMs(5 * MIN);
    useAppLock.setState({ enabled: true, locked: false });
    stop = startAppLockWatcher(() => inCall);
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("locks when nothing was done for the chosen time, with the window in front", () => {
    vi.advanceTimersByTime(4 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    vi.advanceTimersByTime(MIN + 10_000);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it("a click or a key starts the time again", () => {
    vi.advanceTimersByTime(4 * MIN);
    window.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(4 * MIN);
    window.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(4 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    vi.advanceTimersByTime(2 * MIN);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it("never locks while it runs with 'only when the app starts', or with the lock off", () => {
    setRelockAfterMs(0);
    vi.advanceTimersByTime(120 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    setRelockAfterMs(MIN);
    useAppLock.setState({ enabled: false });
    vi.advanceTimersByTime(120 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
  });

  it("does not lock during a call, and counts from its end", () => {
    inCall = true;
    vi.advanceTimersByTime(30 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    inCall = false;
    vi.advanceTimersByTime(4 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    vi.advanceTimersByTime(2 * MIN);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it("typing on the lock screen is not activity; the time starts again at unlock", () => {
    vi.advanceTimersByTime(6 * MIN);
    expect(useAppLock.getState().locked).toBe(true);
    window.dispatchEvent(new Event("keydown"));
    unlockApp();
    vi.advanceTimersByTime(4 * MIN);
    expect(useAppLock.getState().locked).toBe(false);
    vi.advanceTimersByTime(2 * MIN);
    expect(useAppLock.getState().locked).toBe(true);
  });

  it("locks at once when the window comes back after too long", () => {
    // A hidden window's timers do not run: only the clock moves.
    vi.setSystemTime(Date.now() + 10 * MIN);
    window.dispatchEvent(new Event("focus"));
    expect(useAppLock.getState().locked).toBe(true);
  });
});
