// "Block screenshots" privacy option: always on; the user can only pause it, for PAUSE_MS, after
// which the window is protected again on its own (also after a restart: the end of the pause is
// kept in localStorage). Applied to the window at startup and whenever it changes (platform.ts).

import { create } from "zustand";
import { setWindowContentProtected } from "./platform";

const KEY = "chatapp-content-protected-paused-until";
/** Key of the old on/off switch, removed: protection is no longer something to turn off for good. */
const LEGACY_KEY = "chatapp-content-protected";
export const PAUSE_MS = 60 * 60_000;

function loadPausedUntil(): number {
  try {
    localStorage.removeItem(LEGACY_KEY);
    const until = Number(localStorage.getItem(KEY) ?? 0);
    if (!Number.isFinite(until) || until <= Date.now()) return 0;
    // Never longer than one pause from now, whatever is stored (edited, or the clock was set back);
    // kept that way, or every restart would begin another whole pause.
    const latest = Date.now() + PAUSE_MS;
    if (until <= latest) return until;
    localStorage.setItem(KEY, String(latest));
    return latest;
  } catch {
    return 0;
  }
}

interface ScreenProtectionStore {
  /** Protection is on, i.e. not paused. */
  enabled: boolean;
  /** When the pause ends (ms since epoch), 0 when protected. */
  pausedUntil: number;
  /** Pauses the protection for PAUSE_MS. */
  pause: () => void;
  /** Ends a pause early. */
  resume: () => void;
}

let timer = 0;
/** What is on screen now and must stay protected whatever the setting says. */
let holds = 0;

function apply() {
  void setWindowContentProtected(holds > 0 || useScreenProtection.getState().enabled);
}

/** Protects the window (a view-once message, a call without captures) until the returned function
 *  is called; then the user's setting counts again. */
export function holdScreenProtection(): () => void {
  holds++;
  apply();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
    apply();
  };
}

export const useScreenProtection = create<ScreenProtectionStore>()((set) => {
  const change = (pausedUntil: number) => {
    try {
      if (pausedUntil) localStorage.setItem(KEY, String(pausedUntil));
      else localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    window.clearTimeout(timer);
    if (pausedUntil) timer = window.setTimeout(() => change(0), pausedUntil - Date.now());
    set({ pausedUntil, enabled: !pausedUntil });
  };
  const initial = loadPausedUntil();
  if (initial && typeof window !== "undefined") timer = window.setTimeout(() => change(0), initial - Date.now());
  return {
    enabled: !initial,
    pausedUntil: initial,
    pause: () => change(Date.now() + PAUSE_MS),
    resume: () => change(0),
  };
});

if (typeof window !== "undefined") {
  if (useScreenProtection.getState().enabled) void setWindowContentProtected(true);
  useScreenProtection.subscribe((s, prev) => {
    if (s.enabled !== prev.enabled) apply();
  });
}
