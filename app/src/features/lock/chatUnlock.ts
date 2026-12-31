// Asking for the account password before something is done with a locked chat (lib/chatLock.ts).

import { askPassword } from "../../components/PasswordPrompt";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { isChatHidden } from "../../lib/chatLock";
import { reloadAfterProfileSwitch } from "../../lib/profiles";
import type { Conversation } from "../../lib/types";

/** Checks the password like the app lock does: the emergency password works here too and wrong
 *  ones are counted (chat-core guard.rs). */
export async function checkUnlock(password: string): Promise<boolean> {
  const r = await api.appLockUnlock({ password });
  // The open account was deleted: back to the start screen.
  if (r.closed) reloadAfterProfileSwitch(false);
  return r.unlocked && !r.closed;
}

/** True when nothing hides these chats, or once the password was given. */
export async function askUnlockChat(...convs: (Conversation | undefined)[]): Promise<boolean> {
  if (!convs.some(isChatHidden)) return true;
  const password = await askPassword({
    title: i18n.t("chatLock.unlockTitle"),
    confirmLabel: i18n.t("lock.unlock"),
    check: checkUnlock,
    plain: true,
  });
  return password !== null;
}
