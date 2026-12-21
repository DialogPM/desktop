// What a copy or cut of selected text yields (lib/clipboard.ts), kept apart to be tested alone.

/** What copy/cut needs to know about a focused text field. */
export interface FieldSelection {
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  type?: string;
}

/**
 * The plain text a copy or cut yields: the focused field's selected text when it has one,
 * otherwise the page's selected text. `null` when there is nothing to copy, or for a password
 * field (left to the webview, which does not copy those).
 */
export function copiedText(field: FieldSelection | null, selectionText: string): string | null {
  if (field) {
    if (field.type === "password") return null;
    const { selectionStart: start, selectionEnd: end } = field;
    if (start !== null && end !== null && end > start) return field.value.slice(start, end);
  }
  return selectionText.length > 0 ? selectionText : null;
}
