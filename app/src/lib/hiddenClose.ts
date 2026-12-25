// Hidden accounts close by themselves (back to the start screen) according to their own
// setting, kept in their encrypted data (chat-core engine/sensitive.rs): after some time with
// the app hidden (minimized, or on another desktop), when the app lock comes on, or only by
// hand. Listed accounts are never closed by this.

import { create } from "zustand";
import { api, IS_TAURI } from "./api";
import { useAppLock } from "./appLock";
import { listen } from "./ipc";
import { reloadAfterProfileSwitch } from "./profiles";
import type { HiddenClosePolicy } from "./types";

interface HiddenCloseState {
  /** The open account is saved on this computer and hidden from the start screen. */
  hidden: boolean;
  policy: HiddenClosePolicy;
  options: HiddenClosePolicy[];
}

export const useHiddenClose = create<HiddenCloseState>()(() => ({ hidden: false, policy: "bg60", options: [] }));

/** Reads whether the open account is hidden and its policy (at the start of a session, and
 *  after "Show this account on the start screen" changes). */
export async function loadHiddenClose() {
  try {
    const [current, hc] = await Promise.all([api.currentProfile(), api.getHiddenClose()]);
    useHiddenClose.setState({ hidden: current.registered && !current.visible, policy: hc.policy, options: hc.options });
  } catch (e) {
    console.error("hidden close", e);
  }
}

export async function setHiddenClosePolicy(policy: HiddenClosePolicy) {
  const hc = await api.setHiddenClose({ policy });
  useHiddenClose.setState({ policy: hc.policy, options: hc.options });
}

/** Seconds in the background after which the policy closes the account (null: not by time). */
export function backgroundSeconds(policy: HiddenClosePolicy): number | null {
  return policy === "bg0" ? 0 : policy === "bg60" ? 60 : policy === "bg300" ? 300 : null;
}

let closing = false;

/** Closes the open hidden account: back to the start screen (the account stays here, locked). */
export async function closeHiddenNow() {
  if (closing || !useHiddenClose.getState().hidden) return;
  closing = true;
  try {
    await api.closeProfile();
    reloadAfterProfileSwitch(false);
  } catch (e) {
    console.error("close hidden account", e);
    closing = false;
  }
}

/** Applies the policy while the app runs. Returns the function that stops it. */
export function startHiddenCloseWatcher(): () => void {
  let timer: number | null = null;
  const clear = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  // The window closed to the tray (lib/background.ts): not every system tells the page.
  let windowHidden = false;
  const onVisibility = () => {
    const { hidden, policy } = useHiddenClose.getState();
    if (document.visibilityState === "visible" && !windowHidden) {
      clear();
      return;
    }
    const secs = backgroundSeconds(policy);
    if (!hidden || secs === null) return;
    clear();
    if (secs === 0) void closeHiddenNow();
    else timer = window.setTimeout(() => void closeHiddenNow(), secs * 1000);
  };
  document.addEventListener("visibilitychange", onVisibility);
  const windowEvents = IS_TAURI
    ? listen<boolean>("main_window_hidden", ({ payload }) => {
        windowHidden = payload;
        onVisibility();
      })
    : null;
  // "When the app lock comes on": close instead of showing the lock screen over it.
  const stopLock = useAppLock.subscribe((s, prev) => {
    const { hidden, policy } = useHiddenClose.getState();
    if (s.locked && !prev.locked && hidden && policy === "lock") void closeHiddenNow();
  });
  return () => {
    clear();
    document.removeEventListener("visibilitychange", onVisibility);
    stopLock();
    void windowEvents?.then((un) => un());
  };
}
