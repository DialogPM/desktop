// Whether something asked from outside the window (a link, a clicked notification) can be shown:
// signed in, past the first-run screens and not locked.

import { useApp } from "../store/app";
import { useAppLock } from "./appLock";
import { useSetup } from "./setup";

export function sessionReady(): boolean {
  const s = useApp.getState().appState;
  if (!s || s.status !== "ready" || !s.account || !s.local_protected || s.pending_mnemonic?.length) return false;
  return !useAppLock.getState().locked && !useSetup.getState().pending.includes(s.account.account_id);
}
