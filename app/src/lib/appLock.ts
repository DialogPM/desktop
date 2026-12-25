// Optional app lock: a client-side setting (per account, kept in localStorage) that asks for the
// account password when the app starts and, if the user chose so, again after nothing was done
// in the app for a while (default: only at start, never while it keeps running).

import { create } from "zustand";

const KEY = "chatapp-app-lock:";
const RELOCK_KEY = "chatapp-app-lock-relock-ms";
/** Choices for "lock again when the app was not used for"; 0 = only when the app starts. */
export const RELOCK_CHOICES_MS = [0, 60_000, 5 * 60_000, 60 * 60_000] as const;

/** Time without activity after which the app locks again; 0 = never while it runs (only at start). */
export function relockAfterMs(): number {
  try {
    const v = Number(localStorage.getItem(RELOCK_KEY) ?? 0);
    return (RELOCK_CHOICES_MS as readonly number[]).includes(v) ? v : 0;
  } catch {
    return 0;
  }
}

export function setRelockAfterMs(ms: number) {
  try {
    if (ms > 0) localStorage.setItem(RELOCK_KEY, String(ms));
    else localStorage.removeItem(RELOCK_KEY);
  } catch {
    /* ignore */
  }
  useAppLock.setState({ relockMs: ms });
}

export function isLockEnabled(accountId: string | null | undefined): boolean {
  if (!accountId) return false;
  try {
    return localStorage.getItem(KEY + accountId) === "1";
  } catch {
    return false;
  }
}

export function setLockEnabled(accountId: string, enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(KEY + accountId, "1");
    else localStorage.removeItem(KEY + accountId);
  } catch {
    /* ignore */
  }
  useAppLock.setState({ enabled, locked: false });
}

interface AppLockState {
  /** Lock enabled for the signed-in account. */
  enabled: boolean;
  /** Lock screen currently shown. */
  locked: boolean;
  /** Relock after this much time without activity; 0 = only at app start. */
  relockMs: number;
}

export const useAppLock = create<AppLockState>()(() => ({ enabled: false, locked: false, relockMs: relockAfterMs() }));

/** Called when a session starts. `atStartup` locks right away (app launch with a saved session). */
export function initAppLock(accountId: string | null | undefined, atStartup: boolean) {
  const enabled = isLockEnabled(accountId);
  useAppLock.setState({ enabled, locked: enabled && atStartup });
}

/** "Lock now": the same state as after the inactivity time. False when the app lock is off. */
export function lockNow(): boolean {
  const { enabled, locked } = useAppLock.getState();
  if (!enabled || locked) return false;
  useAppLock.setState({ locked: true });
  return true;
}

export function unlockApp() {
  useAppLock.setState({ locked: false });
}

/** Something the person did in the window (a click, a key, moving the pointer). */
const ACTIVITY = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
const CHECK_EVERY_MS = 5_000;

/** Locks again when nothing was done in the app for longer than the chosen relock time, whether
 *  its window was hidden, behind other windows or in front (never with the default "only when
 *  the app starts"). A call in progress counts as using the app: `inCall` is asked on every
 *  check, and the time starts again when the call ends. */
export function startAppLockWatcher(inCall: () => boolean = () => false): () => void {
  let lastActive = Date.now();
  const active = () => {
    lastActive = Date.now();
  };
  const check = () => {
    if (inCall()) {
      active();
      return;
    }
    const { enabled, locked, relockMs } = useAppLock.getState();
    if (enabled && !locked && relockMs > 0 && Date.now() - lastActive > relockMs) {
      useAppLock.setState({ locked: true });
    }
  };
  // Timers barely run while the window is hidden: check as soon as it shows again, before
  // anything done in it counts as activity.
  const onVisibility = () => {
    if (document.visibilityState === "visible") check();
  };
  // Typing the password on the lock screen must not look like the app being used; the time
  // starts again when it unlocks.
  const onActivity = () => {
    if (!useAppLock.getState().locked) active();
  };
  const stopStore = useAppLock.subscribe((s, prev) => {
    if (prev.locked && !s.locked) active();
  });
  for (const name of ACTIVITY) window.addEventListener(name, onActivity, { capture: true, passive: true });
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", onVisibility);
  const timer = window.setInterval(check, CHECK_EVERY_MS);
  return () => {
    stopStore();
    for (const name of ACTIVITY) window.removeEventListener(name, onActivity, { capture: true });
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", onVisibility);
    window.clearInterval(timer);
  };
}
