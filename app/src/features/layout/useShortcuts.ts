import { useEffect } from "react";
import { useAppLock } from "../../lib/appLock";
import { IS_TAURI } from "../../lib/api";
import { neighbour, scrollToChat, shortcutFor, visibleChats } from "../../lib/shortcuts";
import { goBack, openConversation, openSettings } from "../../store/actions";
import { getApp, setApp } from "../../store/app";
import { useChatSearch } from "../conversation/uiStore";
import { lockAppNow } from "../lock/lockNow";
import { overlayOpen } from "./overlay";
import { IS_MAC, openShortcuts } from "./ShortcutsDialog";

function goTo(index: number) {
  const id = visibleChats()[index];
  if (!id || !getApp().conversations[id]) return;
  setApp({ sidebar: "chats", settingsSection: null });
  openConversation(id);
  scrollToChat(index);
}

function focusChatSearch() {
  setApp({ sidebar: "chats", settingsSection: null });
  // On a narrow window the list is behind the open chat.
  if (getApp().activeId && window.matchMedia("(max-width: 767px)").matches) goBack();
  // After the list is on screen.
  window.requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-chat-search]")?.select());
}

/** Whether the key press goes to a field with text in it. */
function typingIn(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== "";
  return target instanceof HTMLElement && target.isContentEditable && target.textContent !== "";
}

/** The navigation shortcuts (lib/shortcuts.ts), while the main layout is shown. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const action = shortcutFor(e, { mac: IS_MAC, web: !IS_TAURI, typing: typingIn(e.target) });
      if (!action) return;
      if (action === "lock") {
        if (!useAppLock.getState().enabled) return;
        e.preventDefault();
        lockAppNow();
        return;
      }
      // A dialog, a menu or the photo viewer has the keyboard.
      if (overlayOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      const { activeId, sidebar } = getApp();
      switch (action) {
        case "nextChat":
        case "prevChat":
          goTo(neighbour(visibleChats(), activeId, action === "nextChat" ? 1 : -1));
          break;
        case "searchChats":
          focusChatSearch();
          break;
        case "searchInChat":
          if (activeId && sidebar !== "settings") useChatSearch.getState().setSearch(activeId);
          else focusChatSearch();
          break;
        case "newChat":
          setApp({ sidebar: "new_chat", settingsSection: null });
          break;
        case "settings":
          openSettings(getApp().settingsSection ?? "account");
          break;
        case "help":
          openShortcuts();
          break;
        default:
          goTo(Number(action.slice("chat".length)) - 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
