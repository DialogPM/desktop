// A locked chat (Conversation.locked, engine/chat_lock.rs) opens only after the account password.
// One chat at a time is open that way, and it locks again when it is left or the window is hidden.
// It hides the chat from someone using an unlocked computer; it is not another layer of encryption.

import { create } from "zustand";
import type { Conversation } from "./types";
import { getApp, useApp } from "../store/app";
import { useAppLock } from "./appLock";

/** The locked chat that was unlocked and is on screen. In memory only. */
export const useChatLock = create<{ openId: string | null }>()(() => ({ openId: null }));

/** Locked, and not unlocked now: nothing of what was written in it may show. */
export function isChatHidden(conv: Pick<Conversation, "id" | "locked"> | null | undefined): boolean {
  return !!conv?.locked && useChatLock.getState().openId !== conv.id;
}

/** `isChatHidden` of a chat, followed by a component. */
export function useChatHidden(conversationId: string | null): boolean {
  const locked = useApp((s) => !!conversationId && !!s.conversations[conversationId]?.locked);
  const openId = useChatLock((s) => s.openId);
  return locked && openId !== conversationId;
}

/** The chat was unlocked (or is locked while it is on screen: it stays open until it is left). */
export function keepChatOpen(conversationId: string) {
  useChatLock.setState({ openId: conversationId });
}

export function relockChat() {
  if (useChatLock.getState().openId) useChatLock.setState({ openId: null });
}

/** Whether the open chat is what the window shows (it is not under Settings or Stories). */
function chatOnScreen(): boolean {
  const { activeId, sidebar } = getApp();
  if (activeId !== useChatLock.getState().openId) return false;
  if (sidebar === "settings" || sidebar === "stories") return false;
  // A phone shows one pane at a time.
  return sidebar === "chats" || !window.matchMedia("(max-width: 767px)").matches;
}

/** Choosing a file hides the page on a phone; the chat stays open that long at most. */
const PICKER_MS = 60_000;

/** Locks the open chat again when it is left, the window is hidden or the app locks.
 *  `onRelock` closes what was drawn over the chat. */
export function startChatLockWatcher(onRelock: () => void = () => undefined): () => void {
  let pickerUntil = 0;
  let timer = 0;
  const check = () => {
    window.clearTimeout(timer);
    if (!useChatLock.getState().openId) return;
    if (useAppLock.getState().locked || !chatOnScreen()) return relockChat();
    if (document.visibilityState !== "hidden") return;
    const wait = pickerUntil - Date.now();
    if (wait > 0) timer = window.setTimeout(check, wait);
    else relockChat();
  };
  const isPicker = (e: Event) => e.target instanceof HTMLInputElement && e.target.type === "file";
  const onClick = (e: Event) => {
    if (isPicker(e)) pickerUntil = Date.now() + PICKER_MS;
  };
  const onPicked = (e: Event) => {
    if (isPicker(e)) pickerUntil = 0;
  };
  const stops = [
    useApp.subscribe((s, prev) => {
      if (s.activeId !== prev.activeId || s.sidebar !== prev.sidebar) check();
    }),
    useAppLock.subscribe(check),
    useChatLock.subscribe((s, prev) => {
      if (prev.openId && prev.openId !== s.openId) onRelock();
    }),
  ];
  document.addEventListener("visibilitychange", check);
  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onPicked, true);
  document.addEventListener("cancel", onPicked, true);
  return () => {
    window.clearTimeout(timer);
    stops.forEach((stop) => stop());
    document.removeEventListener("visibilitychange", check);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("change", onPicked, true);
    document.removeEventListener("cancel", onPicked, true);
  };
}
