// Auto-answer: a computer left somewhere on purpose (next to an elderly parent, on a TV) takes
// one-to-one calls from the people the user chose without anyone clicking Answer. The core
// decides per incoming offer (crates/chat-core/src/engine/auto_answer.rs, `auto_answer` on the
// `call_signal` event) and store/calls.ts obeys; this store mirrors the setting for the
// settings dialog and the small indicator in the chat list. The setting belongs to this device
// alone (never synced) and every change needs the account password.

import { create } from "zustand";
import { api } from "./api";
import { IS_WEB } from "./ipc";
import type { AutoAnswer, AutoAnswerPatch } from "./types";

/** Most accounts that may be chosen (the core refuses more). */
export const AUTO_ANSWER_MAX = 20;

export const DEFAULT_AUTO_ANSWER: AutoAnswer = { enabled: false, who: "listed", video: true, accounts: [] };

export const useAutoAnswer = create<AutoAnswer>(() => ({ ...DEFAULT_AUTO_ANSWER }));

/** The web client does not offer it: a browser tab can be closed, put to sleep or refused the
 *  camera at any moment, so nobody should rely on it answering. */
export const AUTO_ANSWER_AVAILABLE = !IS_WEB;

export function applyAutoAnswer(s: AutoAnswer) {
  useAutoAnswer.setState({ enabled: s.enabled, who: s.who, video: s.video, accounts: s.accounts ?? [] });
}

export async function loadAutoAnswer() {
  if (!AUTO_ANSWER_AVAILABLE) return;
  try {
    applyAutoAnswer(await api.getAutoAnswer());
  } catch {
    /* older core: off */
  }
}

export async function setAutoAnswer(patch: AutoAnswerPatch) {
  applyAutoAnswer(await api.setAutoAnswer(patch));
}
