// Text leaving the app for the clipboard. In the desktop app it goes through the native command
// `clipboard_write_text` (src-tauri/src/clipboard.rs), which marks it so that clipboard history,
// cloud clipboard sync and clipboard monitoring (read by on-device assistants) leave it alone.
// Both the app's own "Copy" actions (copyText) and the person's copy/cut of selected text
// (installCopyGuard: Cmd/Ctrl+C, Cmd/Ctrl+X, the context menu) go that way. When the native write
// fails, the webview's own clipboard is used, so copying never stops working. In a browser (the
// web client, the mock preview) there is nothing to mark with: the webview's clipboard is used.

import { IS_TAURI } from "./api";
import { copiedText, type FieldSelection } from "./clipboardText";
import { invoke, IS_WEB } from "./ipc";

const NATIVE = IS_TAURI && !IS_WEB;

/** The last native write failed: copy events are left to the webview until one succeeds again. */
let nativeFailed = false;
/** Set while the fallback copies through the webview, so the copy guard lets that event through. */
let bypass = false;

async function writeNative(text: string): Promise<boolean> {
  try {
    await invoke("clipboard_write_text", { text });
    nativeFailed = false;
    return true;
  } catch (e) {
    console.warn("marked clipboard write failed", e);
    nativeFailed = true;
    return false;
  }
}

async function writePlain(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    bypass = true;
    try {
      return document.execCommand("copy");
    } finally {
      bypass = false;
      ta.remove();
    }
  }
}

/** Puts `text` on the clipboard (marked as private in the desktop app). */
export async function copyText(text: string): Promise<boolean> {
  if (NATIVE && (await writeNative(text))) return true;
  return writePlain(text);
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

function focusedField(): TextField | null {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
}

/** The selected text in a field, read safely (some input types have no selection and throw). */
function fieldSelection(el: TextField): FieldSelection {
  try {
    return { value: el.value, selectionStart: el.selectionStart, selectionEnd: el.selectionEnd, type: el.type };
  } catch {
    return { value: el.value, selectionStart: null, selectionEnd: null, type: el.type };
  }
}

/** Removes the field's selected text the way typing would (undo, React's onChange). */
function deleteSelection(el: TextField) {
  if (document.execCommand("delete")) return;
  try {
    el.setRangeText("", el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } catch {
    // An input type without a text selection: nothing was selected to cut.
  }
}

function onCopyOrCut(e: ClipboardEvent) {
  // Handlers that took the event already (e.g. the view-once viewer, which blocks copying).
  if (bypass || e.defaultPrevented || nativeFailed) return;
  const cut = e.type === "cut";
  const field = focusedField();
  const fieldSel = field ? fieldSelection(field) : null;
  if (fieldSel?.type === "password") return;
  // Cut only changes text fields; elsewhere it is left to the webview.
  const inField = !!fieldSel && fieldSel.selectionStart !== null && fieldSel.selectionEnd !== null && fieldSel.selectionEnd > fieldSel.selectionStart;
  if (cut && !inField) return;
  const text = copiedText(fieldSel, window.getSelection()?.toString() ?? "");
  if (text === null) return;
  e.preventDefault();
  if (cut && field && !field.readOnly && !field.disabled) deleteSelection(field);
  void writeNative(text).then((ok) => {
    if (!ok) void writePlain(text);
  });
}

let installed = false;

/** Routes the person's copy and cut of selected text through the marked write (desktop app). */
export function installCopyGuard() {
  if (!NATIVE || installed || typeof document === "undefined") return;
  installed = true;
  // Bubbling phase on the document: React's own onCopy/onCut handlers (on the root) run first.
  document.addEventListener("copy", onCopyOrCut);
  document.addEventListener("cut", onCopyOrCut);
}
