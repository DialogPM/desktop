// The dial pad of "Start a call" (features/calls/DialPad.tsx): what is typed, pasted or tapped
// becomes the digits of an account number (16 digits, shown as four groups of four).

import { formatAccountNumber } from "./format";

/** Every account number has 16 digits. */
export const NUMBER_DIGITS = 16;

/** The digits of the number, grouped 4-4-4-4 as they are typed ("8978 6615 49"). */
export function formatDialed(digits: string): string {
  return formatAccountNumber(digits.slice(0, NUMBER_DIGITS));
}

/** One more digit, unless the number is already complete. */
export function pressDigit(digits: string, d: string): string {
  if (!/^\d$/.test(d) || digits.length >= NUMBER_DIGITS) return digits;
  return digits + d;
}

/** Text that is only a number: digits with spaces (any kind), dashes or dots between them. */
const NUMBER_TEXT = /^[\d\s\u00a0\u202f.\u2010-\u2015-]+$/;

/**
 * Pasted text: a whole number (16 digits, in any common form) replaces what was typed; a few
 * digits are added to it, up to 16. Anything else (a link, words, a phone number with "+")
 * gives null and leaves the number as it was.
 */
export function pasteNumber(digits: string, text: string): string | null {
  const t = text.trim();
  if (!t || !NUMBER_TEXT.test(t)) return null;
  const pasted = t.replace(/\D/g, "");
  if (!pasted) return null;
  if (pasted.length >= NUMBER_DIGITS) return pasted.length === NUMBER_DIGITS ? pasted : null;
  return (digits + pasted).slice(0, NUMBER_DIGITS);
}

/** All 16 digits are there. */
export function isComplete(digits: string): boolean {
  return digits.length === NUMBER_DIGITS;
}

/**
 * Whether a complete number can belong to an account at all: no account number starts with 0
 * (server-rs/src/ids.rs), so such a number is "not found" without asking the server.
 */
export function canExist(digits: string): boolean {
  return isComplete(digits) && !digits.startsWith("0");
}
