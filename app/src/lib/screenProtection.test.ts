import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "chatapp-content-protected-paused-until";
const NOW = 1_800_000_000_000;

vi.mock("./platform", () => ({ setWindowContentProtected: vi.fn(async () => undefined) }));

describe("the end of a pause read back at startup", () => {
  let stored: Map<string, string>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: NOW });
    stored = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    });
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const load = async (until: string) => {
    stored.set(KEY, until);
    return import("./screenProtection");
  };

  it("keeps a pause that is still running", async () => {
    const { useScreenProtection } = await load(String(NOW + 60_000));
    expect(useScreenProtection.getState()).toMatchObject({ enabled: false, pausedUntil: NOW + 60_000 });
  });

  it("cuts one that is too long to a single pause, also for the next start", async () => {
    const { useScreenProtection, PAUSE_MS } = await load(String(NOW + 10 * 365 * 86_400_000));
    expect(useScreenProtection.getState().pausedUntil).toBe(NOW + PAUSE_MS);
    expect(stored.get(KEY)).toBe(String(NOW + PAUSE_MS));
    vi.advanceTimersByTime(PAUSE_MS);
    expect(useScreenProtection.getState()).toMatchObject({ enabled: true, pausedUntil: 0 });
    expect(stored.has(KEY)).toBe(false);
  });

  it("stays protected during a pause while something on screen needs it", async () => {
    const { useScreenProtection, holdScreenProtection } = await load("0");
    const { setWindowContentProtected } = await import("./platform");
    const last = () => vi.mocked(setWindowContentProtected).mock.lastCall?.[0];
    const release = holdScreenProtection();
    useScreenProtection.getState().pause();
    expect(last()).toBe(true);
    const second = holdScreenProtection();
    second();
    second();
    expect(last()).toBe(true);
    release();
    expect(last()).toBe(false);
  });

  it("is protected after the end, and with a value that is not a time", async () => {
    expect((await load(String(NOW - 1))).useScreenProtection.getState().enabled).toBe(true);
    vi.resetModules();
    expect((await load("Infinity")).useScreenProtection.getState().enabled).toBe(true);
  });
});
