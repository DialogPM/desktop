// A click on a system notification opens its chat (lib/notificationOpen.ts decides when).

import { IS_TAURI } from "../lib/api";
import { useAppLock } from "../lib/appLock";
import { invoke, listen } from "../lib/ipc";
import { createNotificationOpener, type NotificationChat } from "../lib/notificationOpen";
import { onNotificationClick } from "../lib/platform";
import { sessionReady } from "../lib/sessionReady";
import { useSetup } from "../lib/setup";
import { openConversation } from "./actions";
import { getApp, setApp, useApp } from "./app";
import { useCall } from "./calls";
import { openCallChat } from "./callView";
import { useGroupCall } from "./groupCalls";

/** The chat goes in front; a call in progress goes on in the call bar. One still ringing keeps
 *  its screen, to be answered. */
function show(conversationId: string) {
  const call = useCall.getState().call;
  const group = useGroupCall.getState().call;
  const ringing = call?.phase === "incoming" || group?.phase === "incoming";
  if ((call || group) && !ringing) {
    openCallChat(conversationId);
    return;
  }
  setApp({ sidebar: "chats", settingsSection: null });
  openConversation(conversationId);
}

/** Follows notification clicks while the app runs. Returns the function that stops it. */
export function startNotificationClicks(): () => void {
  const opener = createNotificationOpener({
    // `details` comes together with the list of chats (loadSession).
    openAccount: () => (sessionReady() && getApp().details ? (getApp().appState?.account?.account_id ?? null) : null),
    take: () => (IS_TAURI ? invoke<NotificationChat | null>("take_notification_chat") : Promise.resolve(null)),
    hasConversation: (id) => !!getApp().conversations[id],
    open: show,
  });
  const drain = () => void opener.drain();
  const stops = [
    useApp.subscribe(drain),
    useAppLock.subscribe(drain),
    useSetup.subscribe(drain),
    onNotificationClick((chat) => void opener.clickedChat(chat)),
  ];
  const native = IS_TAURI ? listen<null>("notification_clicked", () => void opener.clicked()) : null;
  drain();
  return () => {
    stops.forEach((stop) => stop());
    void native?.then((un) => un());
  };
}
