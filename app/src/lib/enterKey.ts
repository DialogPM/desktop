// What the Enter key does in the message field: sends the message (the default) or starts a
// new line. Kept on this device. Ctrl+Enter (Cmd+Enter on a Mac) sends either way, and
// Shift+Enter always starts a new line.

import { create } from "zustand";

const KEY = "chatapp-enter-sends";

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export const useEnterSends = create<{ enterSends: boolean }>()(() => ({ enterSends: load() }));

export function setEnterSends(enterSends: boolean) {
  useEnterSends.setState({ enterSends });
  try {
    localStorage.setItem(KEY, enterSends ? "1" : "0");
  } catch {
    /* kept until the app closes */
  }
}

/** The shortcut that sends whatever the setting says, as the keys are named on this computer. */
export function sendShortcutLabel(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ Enter" : "Ctrl+Enter";
}

interface EnterPress {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/**
 * True when this key press sends the message. `onScreenKeys`: the text is typed on a phone's
 * on-screen keyboard, whose Enter key always starts a new line.
 */
export function pressSends(e: EnterPress, enterSends: boolean, onScreenKeys: boolean): boolean {
  if (e.key !== "Enter" || e.shiftKey) return false;
  if (e.ctrlKey || e.metaKey) return true;
  return enterSends && !onScreenKeys;
}
