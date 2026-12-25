// Opening the chat of a clicked notification. The click can come while the app is locked, on the
// start screen or still loading: the chat waits until the session is open and unlocked, and is
// dropped if that session is another account's (a click never switches accounts). The wiring to
// the app is in store/notificationClicks.ts.

/** The chat a notification is about, and the account it belongs to. */
export interface NotificationChat {
  account_id: string;
  conversation_id: string;
}

export interface NotificationOpenDeps {
  /** The account whose session is loaded and unlocked, or null while there is none. */
  openAccount: () => string | null;
  /** Takes the clicked chat kept by the native side (it survives page reloads), if any. */
  take: () => Promise<NotificationChat | null>;
  hasConversation: (id: string) => boolean;
  open: (conversationId: string) => void;
}

export function createNotificationOpener(deps: NotificationOpenDeps) {
  // True at start: a click may have come before this page was loaded.
  let ask = true;
  let held: NotificationChat | null = null;

  /** Call on every change that may have opened or unlocked the session. */
  async function drain(): Promise<void> {
    if (deps.openAccount() === null) return;
    if (ask) {
      ask = false;
      held = (await deps.take().catch(() => null)) ?? held;
    }
    // Asked again: it may have been locked meanwhile.
    const account = deps.openAccount();
    if (!held || account === null) return;
    const chat = held;
    held = null;
    if (chat.account_id === account && deps.hasConversation(chat.conversation_id)) deps.open(chat.conversation_id);
  }

  return {
    drain,
    /** The native side reports a click (desktop app); it keeps the chat until it is taken. */
    clicked(): Promise<void> {
      ask = true;
      held = null;
      return drain();
    },
    /** A click reported in the page itself (web client). */
    clickedChat(chat: NotificationChat): Promise<void> {
      held = chat;
      return drain();
    },
  };
}
