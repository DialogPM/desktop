// Settings → Translation: what is translated by itself and into what, the languages the user reads,
// and the languages on this computer.

import { Menu } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { languageName, languageTitle } from "../../lib/languageNames";
import {
  deleteLang,
  isCapable,
  isTooSlow,
  loadTranslate,
  ownLangs,
  removeOwn,
  retrySpeed,
  setButton,
  stopLangDownload,
  targetOf,
  useTranslate,
} from "../../store/translate";
import { openLicences } from "../settings/Licences";
import { AutoTranslateRow, OwnChoices, TargetRow } from "./rows";

export function TranslateSection() {
  const { t } = useTranslation();
  const loaded = useTranslate((s) => s.loaded);
  const capable = useTranslate(isCapable);
  useEffect(() => void loadTranslate(), []);
  if (!loaded) return null;
  return (
    <>
      {capable ? <Settings /> : <Unable />}
      <Downloaded />
      <div className="list-card">
        <button type="button" className="list-card-row" onClick={openLicences}>
          <div className="flex1 list-card-title">{t("voiceText.licences")}</div>
          <span className="list-card-chev">
            <Icon name="chevron" size={17} />
          </span>
        </button>
      </div>
      {capable && (
        <div className="voice-text-notice">
          <Icon name="monitor" size={19} />
          <span>{t("translate.note")}</span>
        </div>
      )}
    </>
  );
}

/** Why not; the result of the speed test is not the last word. */
function Unable() {
  const { t } = useTranslation();
  const slow = useTranslate(isTooSlow);
  return (
    <>
      <div className="voice-text-notice" data-tone="muted">
        <Icon name="info" size={19} />
        <span>{t("translate.slow")}</span>
      </div>
      {slow && (
        <button type="button" className="btn btn-secondary" data-size="sm" onClick={retrySpeed}>
          {t("profile.cameraRetry")}
        </button>
      )}
    </>
  );
}

function Settings() {
  const { t } = useTranslation();
  const prefs = useTranslate((s) => s.prefs);
  const langs = useTranslate((s) => s.langs);
  const target = targetOf({ prefs, langs });
  return (
    <>
      <div className="list-card translate-card">
        <AutoTranslateRow />
        <TargetRow hint />
      </div>
      <div className="eyebrow">{t("translate.skip")}</div>
      <div className="list-card">
        {ownLangs({ prefs, langs }).map((l) => (
          <div key={l} className="list-card-row translate-own">
            <div className="flex1 list-card-title">{languageTitle(l)}</div>
            {l === target ? (
              <span className="list-card-sub">{t("translate.yours")}</span>
            ) : (
              <button
                type="button"
                className="icon-btn"
                data-tone="muted"
                title={t("message.delete")}
                aria-label={`${t("message.delete")}: ${languageTitle(l)}`}
                onClick={() => removeOwn(l)}
              >
                <Icon name="x" size={17} />
              </button>
            )}
          </div>
        ))}
        <Menu position="bottom-start" width={290} withinPortal closeOnItemClick={false}>
          <Menu.Target>
            <button type="button" className="list-card-row voice-text-all">
              <Icon name="plus" size={17} />
              {t("translate.add")}
            </button>
          </Menu.Target>
          <Menu.Dropdown className="translate-choices">
            <OwnChoices />
          </Menu.Dropdown>
        </Menu>
      </div>
      <div className="list-card">
        <ToggleRow label={t("translate.button")} sub={t("translate.buttonHint")} on={prefs.button} onToggle={() => setButton(!prefs.button)} />
      </div>
    </>
  );
}

/** The languages on this computer, with a button that deletes each, and the one on its way. */
function Downloaded() {
  const { t } = useTranslation();
  const locale = useLocale();
  const langs = useTranslate((s) => s.langs);
  const downloading = useTranslate((s) => s.downloading);
  const received = useTranslate((s) => s.received);
  const total = useTranslate((s) => s.total);
  const here = Object.keys(langs)
    .filter((l) => langs[l] > 0)
    .sort((a, b) => languageTitle(a).localeCompare(languageTitle(b), locale));
  if (!here.length && !downloading) return null;
  const part = Math.min(1, received / Math.max(1, total));
  const remove = (l: string) =>
    modals.openConfirmModal({
      title: t("voiceText.remove", { name: languageName(l) }),
      labels: { confirm: t("message.delete"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => void deleteLang(l),
    });
  return (
    <>
      <div className="eyebrow">{t("translate.downloaded")}</div>
      <div className="list-card">
        {here.map((l) => (
          <div key={l} className="list-card-row">
            <span className="voice-text-check">
              <Icon name="check" size={18} strokeWidth={2.2} />
            </span>
            <div className="flex1">
              <div className="list-card-title">{languageTitle(l)}</div>
              <div className="list-card-sub">{formatBytes(langs[l], locale)}</div>
            </div>
            <button
              type="button"
              className="icon-btn"
              data-tone="muted"
              disabled={downloading !== null}
              title={t("voiceText.remove", { name: languageName(l) })}
              aria-label={t("voiceText.remove", { name: languageName(l) })}
              onClick={() => remove(l)}
            >
              <Icon name="trash" size={18} />
            </button>
          </div>
        ))}
        {downloading && (
          <div className="list-card-row">
            <span className="ic">
              <Icon name="download" size={18} />
            </span>
            <div className="flex1">
              {/* English comes with every other language and has no files of its own. */}
              <div className="list-card-title">{languageTitle(downloading.from === "en" ? downloading.to : downloading.from)}</div>
              <div className="list-card-sub">{t("voiceText.progress", { done: formatBytes(received, locale), total: formatBytes(total, locale) })}</div>
              <div className="voice-text-bar" role="progressbar" aria-label={t("translate.getting")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}>
                <span style={{ width: `${part * 100}%` }} />
              </div>
            </div>
            <button type="button" className="icon-btn" data-tone="muted" title={t("voiceText.stopDownload")} aria-label={t("voiceText.stopDownload")} onClick={stopLangDownload}>
              <Icon name="x" size={18} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
