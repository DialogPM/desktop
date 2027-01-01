// Rows that the settings page of translation and the quick settings of a message share.

import { Menu } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckBox, RadioDot, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { useLocale } from "../../lib/hooks";
import { languageName, languageTitle } from "../../lib/languageNames";
import { addOwn, isAuto, onlyFrom, ownLangs, removeOwn, setAuto, setTarget, targetOf, useTranslate } from "../../store/translate";

/** The switch "translate received messages by themselves". */
export function AutoTranslateRow({ onChange }: { onChange?: (on: boolean) => void }) {
  const { t } = useTranslation();
  const on = useTranslate(isAuto);
  const only = useTranslate(onlyFrom);
  return (
    <ToggleRow
      label={t("translate.auto")}
      sub={
        <>
          {t("translate.autoHint")}
          {only.length > 0 && <div>{t("translate.onlyFrom", { langs: only.map(languageName).join(", ") })}</div>}
        </>
      }
      on={on}
      onToggle={() => {
        setAuto(!on);
        onChange?.(!on);
      }}
    />
  );
}

/** A row with what is chosen at its end, which opens the choices (`children`: items of a menu). */
export function ValueRow({ title, sub, value, many, children }: { title: string; sub?: string; value: string; many?: boolean; children: ReactNode }) {
  return (
    <Menu position="bottom-end" width={290} withinPortal closeOnItemClick={!many} zIndex={400}>
      <Menu.Target>
        <button type="button" className="list-card-row translate-value-row">
          <div className="flex1">
            <div className="list-card-title">{title}</div>
            {sub && <div className="list-card-sub">{sub}</div>}
          </div>
          <span className="translate-value">
            <span>{value}</span>
            <Icon name="chevron" size={16} />
          </span>
        </button>
      </Menu.Target>
      <Menu.Dropdown className="translate-choices">{children}</Menu.Dropdown>
    </Menu>
  );
}

/** One of several choices. */
export function Choice({ on, title, onPick }: { on: boolean; title: string; onPick: () => void }) {
  return (
    <Menu.Item role="menuitemradio" aria-checked={on} leftSection={<RadioDot on={on} />} onClick={onPick}>
      {title}
    </Menu.Item>
  );
}

/** Every language there is, by its name. */
export function useLanguages(): string[] {
  const locale = useLocale();
  const langs = useTranslate((s) => s.langs);
  return Object.keys(langs).sort((a, b) => languageTitle(a).localeCompare(languageTitle(b), locale));
}

/** The language to translate into. */
export function TargetRow({ hint }: { hint?: boolean }) {
  const { t } = useTranslation();
  const target = useTranslate(targetOf);
  const langs = useLanguages();
  return (
    <ValueRow title={t("translate.to")} sub={hint ? t("translate.toHint") : undefined} value={target ? languageTitle(target) : "–"}>
      {langs.map((l) => (
        <Choice key={l} on={l === target} title={languageTitle(l)} onPick={() => setTarget(l)} />
      ))}
    </ValueRow>
  );
}

/** Any number of languages the user reads; the one translated into is always among them. */
export function OwnChoices() {
  const { t } = useTranslation();
  const prefs = useTranslate((s) => s.prefs);
  const target = useTranslate(targetOf);
  const langs = useLanguages();
  return langs.map((l) => {
    const mine = l === target;
    const on = mine || prefs.skip.includes(l);
    return (
      <Menu.Item
        key={l}
        role="menuitemcheckbox"
        aria-checked={on}
        disabled={mine}
        leftSection={<CheckBox on={on} />}
        rightSection={mine ? <span className="list-card-sub">{t("translate.yours")}</span> : undefined}
        onClick={() => (on ? removeOwn(l) : addOwn(l))}
      >
        {languageTitle(l)}
      </Menu.Item>
    );
  });
}

/** The languages the user reads, which are never translated. */
export function OwnLanguagesRow() {
  const { t } = useTranslation();
  const prefs = useTranslate((s) => s.prefs);
  const langs = useTranslate((s) => s.langs);
  return (
    <ValueRow many title={t("translate.skip")} value={ownLangs({ prefs, langs }).map(languageTitle).join(", ") || "–"}>
      <OwnChoices />
    </ValueRow>
  );
}
