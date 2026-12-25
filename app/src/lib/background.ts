// Running in the background (desktop app): closing the window hides it, and an icon in the menu
// bar / system tray brings it back, locks the app or quits (src-tauri/src/tray.rs). The choice
// is kept on this computer; the native side gets it here, with the menu texts in the current
// language and whether the app can be locked now.

import { create } from "zustand";
import { BRAND_NAME } from "../brand";
import i18n from "../i18n";
import { IS_TAURI } from "./api";
import { useAppLock } from "./appLock";
import { invoke, listen } from "./ipc";
import { getNotifyPrefs } from "./notifyPrefs";
import { showNotification } from "./platform";

const KEY = "chatapp-run-in-background";
/** The one-time "still running" notification was shown (Windows and Linux). */
const HINT_KEY = "chatapp-run-in-background-hint";

interface BackgroundState {
  /** Closing the window keeps the app running. */
  enabled: boolean;
  /** False where it is not possible (the web client, a Linux desktop without a tray). */
  available: boolean;
}

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export const useBackground = create<BackgroundState>()(() => ({ enabled: load(), available: false }));

export function setRunInBackground(enabled: boolean) {
  try {
    if (enabled) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "0");
  } catch {
    /* ignore */
  }
  useBackground.setState({ enabled });
  push();
}

function push() {
  const { enabled, locked } = useAppLock.getState();
  void invoke<boolean>("tray_update", {
    update: {
      background: useBackground.getState().enabled,
      can_lock: enabled && !locked,
      open: i18n.t("tray.open"),
      lock: i18n.t("lock.now"),
      quit: i18n.t("tray.quit"),
    },
  })
    .then((available) => useBackground.setState({ available }))
    .catch((e: unknown) => console.warn("tray", e));
}

/** The first time the window hides, say that the app still runs. On macOS apps always work so. */
function hintOnce() {
  if (/Mac/.test(navigator.userAgent) || !getNotifyPrefs().desktop) return;
  try {
    if (localStorage.getItem(HINT_KEY)) return;
    localStorage.setItem(HINT_KEY, "1");
  } catch {
    return;
  }
  void showNotification(BRAND_NAME, i18n.t("tray.stillRunning"));
}

/** Keeps the tray up to date while the app runs; `onLock` is its "Lock now". Returns the function that stops it. */
export function startBackground(onLock: () => void): () => void {
  if (!IS_TAURI) return () => undefined;
  push();
  const stopLockState = useAppLock.subscribe((s, prev) => {
    if (s.enabled !== prev.enabled || s.locked !== prev.locked) push();
  });
  i18n.on("languageChanged", push);
  const subs = [
    listen<null>("tray_lock", onLock),
    listen<boolean>("main_window_hidden", ({ payload }) => {
      if (payload && useBackground.getState().enabled) hintOnce();
    }),
  ];
  return () => {
    stopLockState();
    i18n.off("languageChanged", push);
    for (const s of subs) void s.then((un) => un());
  };
}
