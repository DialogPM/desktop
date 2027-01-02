// Calls without captures (the core's engine/call_privacy.rs keeps where each call stands): what
// this computer can do, what the call screen says, and the "always ask" setting. The call store
// (store/calls.ts) sends the signals and holds the window's content protection.

import { create } from "zustand";
import { IS_TAURI } from "./api";
import type { CallPrivacy, GroupCallInfo } from "./backend";
import { callRules } from "./callSettings";
import { platformOf } from "./callVideo";
import { IS_WEB } from "./ipc";

/** In `caps`: this device can keep the call out of captures. */
export const CAPTURE_CAP = "no_capture";

export const NO_PRIVACY: CallPrivacy = { asked_by_me: false, asked_by_peer: false, peer_can: null };

/** Windows and macOS can leave a window out of screenshots and recordings; Linux has no such
 *  thing, and a browser page has no say in it. */
export function captureBlockable(native = IS_TAURI && !IS_WEB, ua = typeof navigator === "undefined" ? "" : (navigator.userAgent ?? "")): boolean {
  const platform = platformOf(ua);
  return native && (platform === "apple" || platform === "windows");
}

/** What we say in a call: that we can, when the server's operator has these calls offered, and in
 *  a call that is kept out of captures already whatever they say. */
export function saysNoCapture(inProtectedCall: boolean, can = captureBlockable()): boolean {
  return can && (inProtectedCall || callRules().no_capture);
}

/** The "always ask" setting, while such calls are offered. */
export function alwaysAsk(): boolean {
  return callRules().no_capture && useCallPrivacyPrefs.getState().always;
}

/** What the core said, on top of what is known here: a request is never taken back. */
export function mergePrivacy(now: CallPrivacy, next: CallPrivacy | null | undefined): CallPrivacy {
  if (!next) return now;
  return {
    asked_by_me: now.asked_by_me || next.asked_by_me,
    asked_by_peer: now.asked_by_peer || next.asked_by_peer,
    peer_can: next.peer_can ?? now.peer_can,
  };
}

/** Either side asked: this call is kept out of captures until it ends. */
export function isProtected(p: CallPrivacy): boolean {
  return p.asked_by_me || p.asked_by_peer;
}

/** The line of the call screen. "off": the button that asks; "on": asked, nothing more to say
 *  (not answered yet, or a device here that cannot); "blocked": on both sides; "peer_cannot":
 *  only for the side that asked. */
export function privacyLine(p: CallPrivacy, meCan: boolean): "off" | "on" | "blocked" | "peer_cannot" {
  if (!isProtected(p)) return "off";
  if (p.asked_by_me && p.peer_can === false) return "peer_cannot";
  return meCan && p.peer_can === true ? "blocked" : "on";
}

/** A group call and captures. */
export interface GroupPrivacy {
  protected: boolean;
  askedByMe: boolean;
  /** A conference: the organiser was asked and has not answered. */
  asking: boolean;
  /** Asking turns it on here; else (a conference) the organiser is asked. */
  decides: boolean;
  /** The other devices in the call that cannot block captures, by the name of their person. */
  cannot: string[];
  /** Every other device said that it can. */
  allCan: boolean;
}

export const NO_GROUP_PRIVACY: GroupPrivacy = { protected: false, askedByMe: false, asking: false, decides: true, cannot: [], allCan: true };

/** From the core's participant list, on top of what was asked here (never taken back; in a
 *  conference it is the organiser's to say, so there only the core's word counts). A device that cannot take part in a large call gets nothing of it: it does not count. */
export function groupPrivacyOf(now: GroupPrivacy, info: Pick<GroupCallInfo, "privacy" | "participants" | "recording_rule" | "joined">, nameOf: (accountId: string) => string): GroupPrivacy {
  const others = info.participants.filter((p) => !p.me && !p.outdated);
  const before = info.recording_rule && info.joined ? NO_GROUP_PRIVACY : now;
  return {
    protected: before.protected || (info.privacy?.protected ?? false),
    askedByMe: before.askedByMe || (info.privacy?.asked_by_me ?? false),
    asking: info.privacy?.asking ?? false,
    decides: info.privacy?.decides ?? true,
    cannot: others.filter((p) => p.no_capture === false).map((p) => nameOf(p.account_id)),
    allCan: others.every((p) => p.no_capture === true),
  };
}

/** The line of the group call screen, as `privacyLine`; "cannot": only for those who asked. */
export function groupPrivacyLine(p: GroupPrivacy, meCan: boolean): "off" | "asking" | "on" | "blocked" | "cannot" {
  if (!p.protected) return p.asking ? "asking" : "off";
  if (p.askedByMe && p.cannot.length > 0) return "cannot";
  return meCan && p.allCan ? "blocked" : "on";
}

const PREFS_KEY = "chatapp-call-no-capture";

/** "Always ask for calls without captures", kept on this device; off by default. */
export const useCallPrivacyPrefs = create<{ always: boolean; setAlways: (on: boolean) => void }>()((set) => ({
  always: (() => {
    try {
      return localStorage.getItem(PREFS_KEY) === "1";
    } catch {
      return false;
    }
  })(),
  setAlways: (always) => {
    set({ always });
    try {
      if (always) localStorage.setItem(PREFS_KEY, "1");
      else localStorage.removeItem(PREFS_KEY);
    } catch {
      /* ignore */
    }
  },
}));
