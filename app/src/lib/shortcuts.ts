// Navigation shortcuts of the desktop app (features/layout/useShortcuts.ts runs them, and
// ShortcutsDialog.tsx lists them). A browser keeps some of these keys for itself (switching
// tabs, a new window, the address bar), so the web client has only the others.

export type ShortcutAction =
  | "nextChat"
  | "prevChat"
  | "searchChats"
  | "searchInChat"
  | "newChat"
  | "settings"
  | "lock"
  | "help"
  | `chat${number}`;

export type ShortcutKeys = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** Actions whose keys belong to the browser. */
const DESKTOP_ONLY = new Set<ShortcutAction>(["newChat", "settings", "lock"]);

/** The letter typed, or the one at that place on a Latin keyboard (Cyrillic, Greek, Arabic…). */
function letter(e: ShortcutKeys): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return e.key.length === 1 && e.key > "\u007f" && e.code.startsWith("Key") ? e.code.slice(3).toLowerCase() : "";
}

/**
 * The action of a key press, or null. `typing`: the focus is in a text field that has text; on
 * a Mac, Option with the arrows moves the caret by paragraphs there.
 */
export function shortcutFor(e: ShortcutKeys, opts: { mac: boolean; web: boolean; typing: boolean }): ShortcutAction | null {
  const { mac, web, typing } = opts;
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (mac && typing) return null;
    return e.key === "ArrowDown" ? "nextChat" : "prevChat";
  }
  // Cmd+Tab switches apps on a Mac: Ctrl there too.
  if (e.key === "Tab" && e.ctrlKey && !e.altKey && !e.metaKey) return web ? null : e.shiftKey ? "prevChat" : "nextChat";
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  // "/" needs Shift on some keyboards.
  if (e.key === "/" || e.key === "?") return "help";
  if (e.shiftKey) return null;
  // By position: with a French keyboard the digits need Shift.
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit) return web ? null : `chat${Number(digit[1])}`;
  const k = letter(e);
  const action: ShortcutAction | null =
    k === "k" ? "searchChats" : k === "f" ? "searchInChat" : k === "n" ? "newChat" : k === "l" ? "lock" : e.key === "," ? "settings" : null;
  return action && web && DESKTOP_ONLY.has(action) ? null : action;
}

/** The chats in the order the list shows them, for "next chat" and "chat 1…9". */
let visible: string[] = [];
let scrollTo: ((index: number) => void) | null = null;

export function setVisibleChats(ids: string[], scroll: (index: number) => void) {
  visible = ids;
  scrollTo = scroll;
}

export function visibleChats(): string[] {
  return visible;
}

export function scrollToChat(index: number) {
  scrollTo?.(index);
}

/** The chat `step` places after (or before) `current`, going round; the first or the last one when none is open. */
export function neighbour(ids: string[], current: string | null, step: 1 | -1): number {
  if (ids.length === 0) return -1;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return step === 1 ? 0 : ids.length - 1;
  return (i + step + ids.length) % ids.length;
}
