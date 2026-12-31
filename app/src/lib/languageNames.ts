// The names of languages in the language of the app.

import i18n, { LANGUAGES } from "../i18n";

/** As written inside a sentence; the language's own name where the system does not know it. */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames([i18n.language], { type: "language" }).of(code);
    if (name && name !== code) return name;
  } catch {
    /* a language the system has no names in */
  }
  return LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

/** With a capital, where the script has them. */
export function capitalized(s: string): string {
  const [first = "", ...rest] = [...s];
  return first.toLocaleUpperCase(i18n.language) + rest.join("");
}

export const languageTitle = (code: string) => capitalized(languageName(code));
