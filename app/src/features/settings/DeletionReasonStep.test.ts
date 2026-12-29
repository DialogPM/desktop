// The question before an account is deleted, drawn to HTML (there is no DOM here).

import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DELETION_REASONS } from "../../lib/types";

vi.mock("../../i18n", async () => {
  const { default: i18n } = await import("i18next");
  const { initReactI18next } = await import("react-i18next");
  const { default: en } = await import("../../locales/en.json");
  await i18n.use(initReactI18next).init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
  return { default: i18n };
});

import "../../i18n";
import { DeletionReasonStep, isAnswered, type DeletionAnswer } from "./DeletionReasonStep";

const locales = import.meta.glob<{ settings: { account: { deleteWhy: string; deleteWhyMore: string; deleteWhyNote: string; deleteReasons: Record<string, string> } } }>("../../locales/*.json", {
  eager: true,
  import: "default",
});

const draw = (answer: DeletionAnswer) => renderToStaticMarkup(createElement(MantineProvider, null, createElement(DeletionReasonStep, { answer, onChange: () => {}, onContinue: () => {} })));
const continueButton = (html: string) => /<button type="submit"[^>]*>/.exec(html)![0];

describe("the reason of a deletion", () => {
  it("has to be picked before going on", () => {
    const none = draw({ reason: null, comment: "" });
    expect(none).toContain("Why are you deleting your account?");
    expect(none.match(/role="radio"/g)).toHaveLength(DELETION_REASONS.length);
    expect(none).not.toContain('aria-checked="true"');
    expect(continueButton(none)).toContain("disabled");
    const picked = draw({ reason: "privacy", comment: "" });
    expect(picked.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(continueButton(picked)).not.toContain("disabled");
    expect(picked).toContain('maxLength="500"');
  });

  it("needs a few words when it is another one", () => {
    expect(continueButton(draw({ reason: "other", comment: " \n" }))).toContain("disabled");
    expect(continueButton(draw({ reason: "other", comment: "moving" }))).not.toContain("disabled");
    expect(isAnswered({ reason: null, comment: "moving" })).toBe(false);
  });

  it("is asked in every language", () => {
    expect(Object.keys(locales)).toHaveLength(46);
    const en = locales["../../locales/en.json"].settings.account;
    for (const [file, { settings }] of Object.entries(locales)) {
      const a = settings.account;
      expect(Object.keys(a.deleteReasons), file).toEqual([...DELETION_REASONS]);
      if (a === en) continue;
      for (const k of ["deleteWhy", "deleteWhyMore", "deleteWhyNote"] as const) expect(a[k] && a[k] !== en[k], `${file} ${k}`).toBe(true);
      for (const r of DELETION_REASONS) expect(a.deleteReasons[r] && a.deleteReasons[r] !== en.deleteReasons[r], `${file} ${r}`).toBe(true);
    }
  });
});
