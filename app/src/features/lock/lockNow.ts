import { notifications } from "@mantine/notifications";
import { modals } from "@mantine/modals";
import i18n from "../../i18n";
import { lockNow } from "../../lib/appLock";
import { useCall } from "../../store/calls";
import { inGroupCall } from "../../store/groupCalls";

/** "Lock now": the button, the shortcut and the tray menu. Not during a call, like the lock
 *  after inactivity: nothing of the session is shown while locked, so nobody could hang up. */
export function lockAppNow() {
  if (useCall.getState().call !== null || inGroupCall()) {
    notifications.show({ message: i18n.t("lock.inCall") });
    return;
  }
  // Dialogs live outside the main layout and would stay over the lock screen.
  if (lockNow()) modals.closeAll();
}
