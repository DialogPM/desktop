// The languages to translate a single message into, picked from its menu or the quick settings. The
// message is then translated in its place; the default language stays as it is.

import { modals } from "@mantine/modals";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot } from "../../components/Field";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { languageTitle } from "../../lib/languageNames";
import { firstPicks, pick, targetOf, translationOf, useTranslate, type Translatable } from "../../store/translate";
import { useLanguages } from "./rows";

const MODAL_ID = "translate-into";

export function openTranslateInto(text: Translatable) {
  modals.open({
    modalId: MODAL_ID,
    size: 360,
    centered: true,
    withCloseButton: false,
    padding: 0,
    radius: 18,
    "aria-label": i18n.t("translate.intoThis"),
    children: <TranslateInto text={text} onClose={() => modals.close(MODAL_ID)} />,
  });
}

export function TranslateInto({ text, onClose }: { text: Translatable; onClose: () => void }) {
  const { t } = useTranslation();
  const prefs = useTranslate((s) => s.prefs);
  const langs = useTranslate((s) => s.langs);
  const target = useTranslate(targetOf);
  const now = useTranslate((s) => translationOf(s, text));
  const all = useLanguages();
  const first = firstPicks({ prefs, langs });
  const groups = [first, all.filter((l) => !first.includes(l))].filter((g) => g.length > 0);
  // The one the message is shown in.
  const on = now?.state === "done" && now.shown ? now.to : null;
  const focused = on ?? groups[0]?.[0];
  const list = useRef<HTMLDivElement>(null);
  // Opened from the quick settings it takes their place, and the keyboard would stay with them.
  useEffect(() => {
    const timer = setTimeout(() => list.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="translate-dialog translate-into">
      <div className="translate-dialog-top">
        <span className="translate-dialog-icon">
          <Icon name="translate" size={19} />
        </span>
        <h2 className="flex1">{t("translate.to")}</h2>
        <button type="button" className="icon-btn" data-tone="muted" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={20} />
        </button>
      </div>
      <div ref={list} className="translate-into-list" role="radiogroup" aria-label={t("translate.to")}>
        {groups.map((group) => (
          <div key={group[0]} className="translate-into-group">
            {group.map((l) => (
              <button
                type="button"
                key={l}
                className="option-row"
                role="radio"
                aria-checked={l === on}
                data-autofocus={l === focused || undefined}
                onClick={() => {
                  onClose();
                  void pick(text, l);
                }}
              >
                <RadioDot on={l === on} />
                <span className="flex1">{languageTitle(l)}</span>
                {l === target && <span className="list-card-sub">{t("translate.yours")}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
