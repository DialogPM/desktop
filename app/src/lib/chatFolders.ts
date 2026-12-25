// Chat folders: tabs of the chat list the user makes (next to "All"). The list lives in the core
// (crates/chat-core/src/engine/chat_folders.rs), which checks it and syncs it to our other
// devices; this store mirrors it, and the rules below decide which chats a folder shows (the
// phone has the same in mobile/lib/state/chat_folders.dart).

import { isUnread } from "./format";
import { create } from "zustand";
import { api } from "./api";
import type { ChatFolder, ChatFolders, Conversation } from "./types";

/** Folders the apps suggest (the list starts with Unread and Groups). */
export const FOLDER_PRESETS = ["unread", "direct", "groups"] as const;
export type FolderPreset = (typeof FOLDER_PRESETS)[number];
/** The most folders; the core says the same in `max`. */
export const MAX_FOLDERS = 10;
export const MAX_FOLDER_NAME = 32;

const DEFAULT_IDS = { unread: "00000000-0000-4000-8000-0000000f0001", groups: "00000000-0000-4000-8000-0000000f0002" };

export function presetFolder(preset: FolderPreset, id: string = newFolderId()): ChatFolder {
  return {
    id,
    name: "",
    emoji: null,
    preset,
    direct: preset !== "groups",
    groups: preset !== "direct",
    unread_only: preset === "unread",
    muted: true,
    include: [],
    exclude: [],
  };
}

/** What an account has before the list is ever changed (as the core gives it). */
export const DEFAULT_FOLDERS: ChatFolders = {
  folders: [presetFolder("unread", DEFAULT_IDS.unread), presetFolder("groups", DEFAULT_IDS.groups)],
  max: MAX_FOLDERS,
  untouched: true,
};

export const useChatFolders = create<ChatFolders>(() => ({ ...DEFAULT_FOLDERS }));

export function newFolderId(): string {
  return crypto.randomUUID();
}

export function applyChatFolders(f: ChatFolders) {
  useChatFolders.setState({ ...f });
}

export async function loadChatFolders() {
  try {
    applyChatFolders(await api.getChatFolders());
  } catch {
    /* older core: the starting folders */
  }
}

/** Saves the whole list (the core refuses a bad one; the caller shows the error). */
export async function saveChatFolders(folders: ChatFolder[]) {
  applyChatFolders(await api.setChatFolders({ folders }));
}

/** How a folder names a chat (the same on all our devices). */
export function chatRef(c: Pick<Conversation, "kind" | "peer_account_id" | "group_id">): string | null {
  if (c.kind === "group") return c.group_id ? `group:${c.group_id}` : null;
  return c.peer_account_id ? `peer:${c.peer_account_id}` : null;
}

export function isMuted(c: Pick<Conversation, "muted_until">, now = Date.now()): boolean {
  return c.muted_until != null && (c.muted_until === -1 || c.muted_until > now);
}

/**
 * Whether a chat is in a folder. Archived chats never are (they have their own tab). A chat
 * left out stays out; a chat picked one by one is in whatever its kind; "unread only" and
 * "muted off" apply to every chat.
 */
export function inFolder(f: ChatFolder, c: Conversation, now = Date.now()): boolean {
  if (c.archived) return false;
  const ref = chatRef(c);
  if (ref && f.exclude.includes(ref)) return false;
  const picked = !!ref && f.include.includes(ref);
  if (!picked && !(c.kind === "group" ? f.groups : f.direct)) return false;
  if (f.unread_only && !isUnread(c)) return false;
  if (!f.muted && isMuted(c, now)) return false;
  return true;
}

/**
 * Whether a chat belongs to a folder whatever its state right now: not left out, and picked
 * one by one or of a kind the folder takes. "Unread only", "muted off" and the archive only
 * decide whether it shows at the moment: "Add to folder" ticks and toggles this, so a chat
 * that is read or muted can still be taken out of such a folder.
 */
export function isFolderMember(f: ChatFolder, c: Pick<Conversation, "kind" | "peer_account_id" | "group_id" | "call_link">): boolean {
  if (c.call_link) return false;
  const ref = chatRef(c);
  if (ref && f.exclude.includes(ref)) return false;
  return (!!ref && f.include.includes(ref)) || (c.kind === "group" ? f.groups : f.direct);
}

/** Number of chats with unread messages in a folder (shown on its tab). */
export function folderUnread(f: ChatFolder, list: Conversation[], now = Date.now()): number {
  return list.filter((c) => isUnread(c) && inFolder(f, c, now)).length;
}

/** The name shown for a folder (a preset keeps its translated name until renamed). */
export function folderName(f: ChatFolder, t: (key: string) => string): string {
  if (f.name) return f.name;
  return f.preset ? t(`folders.preset.${f.preset}`) : "";
}

/** Suggested folders the list does not have yet. */
export function missingPresets(folders: ChatFolder[]): FolderPreset[] {
  return FOLDER_PRESETS.filter((p) => !folders.some((f) => f.preset === p));
}

/** The folder a `chatFilter` points to ("folder:<id>"), if it still exists. */
export function folderOfFilter(filter: string, folders: ChatFolder[]): ChatFolder | null {
  if (!filter.startsWith("folder:")) return null;
  const id = filter.slice(7);
  return folders.find((f) => f.id === id) ?? null;
}

/** The list with a chat put in (or taken out of) a folder. */
export function withChat(folders: ChatFolder[], folderId: string, ref: string, add: boolean): ChatFolder[] {
  return folders.map((f) => {
    if (f.id !== folderId) return f;
    const include = f.include.filter((r) => r !== ref);
    const exclude = f.exclude.filter((r) => r !== ref);
    return add ? { ...f, include: [...include, ref], exclude } : { ...f, include, exclude: [...exclude, ref] };
  });
}

/** Moves a folder one place up (-1) or down (+1). */
export function moveFolder(folders: ChatFolder[], id: string, by: -1 | 1): ChatFolder[] {
  const i = folders.findIndex((f) => f.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= folders.length) return folders;
  const out = [...folders];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
