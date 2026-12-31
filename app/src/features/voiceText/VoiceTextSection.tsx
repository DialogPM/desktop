// Settings → Voice transcription: turning it on (which gets the first language and tries the
// computer out), what it is used for, and the languages on this computer.

import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import type { AsrPack } from "../../lib/backend";
import {
  deletePack,
  downloadLang,
  forgetSlow,
  isBusy,
  isCapable,
  isTextOnly,
  langName,
  loadVoiceText,
  otherLangs,
  packOf,
  preferredLang,
  retryDictation,
  setVoiceTextPrefs,
  stopDownload,
  suggestedLangs,
  turnOff,
  turnOn,
  usedLang,
  useVoiceText,
  type SpeechLang,
} from "../../store/voiceText";
import { openLicences } from "../settings/Licences";
import { sayVoiceTextResult } from "./EnableDialog";
import { SpokenLangMenu } from "./SpokenLangMenu";

export function VoiceTextSection() {
  const { t } = useTranslation();
  const loaded = useVoiceText((s) => s.loaded);
  const capable = useVoiceText(isCapable);
  useEffect(() => void loadVoiceText(), []);
  if (!loaded) return null;
  return (
    <>
      {capable ? <Settings /> : <Unable />}
      <div className="list-card">
        <button type="button" className="list-card-row" onClick={openLicences}>
          <div className="flex1 list-card-title">{t("voiceText.licences")}</div>
          <span className="list-card-chev">
            <Icon name="chevron" size={17} />
          </span>
        </button>
      </div>
    </>
  );
}

async function toggle(t: (key: string, o?: Record<string, unknown>) => string, locale: string) {
  const s = useVoiceText.getState();
  if (s.prefs.on) return turnOff();
  if (isBusy(s)) return;
  const start = () => void turnOn().then(sayVoiceTextResult);
  if (s.packs.some((p) => p.installed)) return start();
  const code = preferredLang(s);
  modals.openConfirmModal({
    title: t("voiceText.downloadTitle", { name: langName(s, code) }),
    children: t("voiceText.downloadBody", { size: formatBytes(packOf(s, code)?.size ?? 0, locale) }),
    labels: { confirm: t("message.download"), cancel: t("common.cancel") },
    onConfirm: start,
  });
}

/** What the speed test measured; nothing before the first one. */
function Speed() {
  const { t } = useTranslation();
  const { full, live } = useVoiceText((s) => s.prefs);
  if (full === null || live === null) return null;
  const times = (v: number) => v.toFixed(v < 10 ? 1 : 0);
  return <div className="hint voice-text-speed">{t("voiceText.speed", { full: times(full), live: times(live) })}</div>;
}

/** The computer cannot do it: why, and what is left to do about it. */
function Unable() {
  const { t } = useTranslation();
  const locale = useLocale();
  const missing = useVoiceText((s) => s.missing);
  return (
    <>
      <div className="voice-text-notice" data-tone="muted">
        <Icon name="info" size={19} />
        <span>{t("voiceText.slow")}</span>
      </div>
      {missing ? <div className="hint voice-text-speed mono">{missing}</div> : <Speed />}
      {!missing && (
        <button
          type="button"
          className="btn btn-secondary"
          data-size="sm"
          onClick={() => {
            // The result of the test is not the last word: the computer may have been busy.
            forgetSlow();
            void toggle(t, locale);
          }}
        >
          {t("profile.cameraRetry")}
        </button>
      )}
      <Installed />
    </>
  );
}

function Settings() {
  const { t } = useTranslation();
  const locale = useLocale();
  const prefs = useVoiceText((s) => s.prefs);
  const busy = useVoiceText(isBusy);
  const testing = useVoiceText((s) => s.testing);
  const textOnly = useVoiceText(isTextOnly);
  const lang = useVoiceText(usedLang);
  const name = useVoiceText((s) => langName(s, lang));
  return (
    <>
      <div className="voice-text-notice">
        <Icon name="monitor" size={19} />
        <span>{t("voiceText.intro")}</span>
      </div>
      <div className="list-card">
        <ToggleRow
          icon={<Icon name="transcript" size={19} />}
          label={t("voiceText.on")}
          sub={testing ? t("voiceText.checking") : t("voiceText.onHint")}
          on={prefs.on}
          disabled={busy && !prefs.on}
          onToggle={() => void toggle(t, locale)}
        />
      </div>
      <Speed />
      {prefs.on && (
        <div className="list-card">
          <ToggleRow label={t("voiceText.auto")} sub={t("voiceText.autoHint")} on={prefs.auto} onToggle={() => setVoiceTextPrefs({ auto: !prefs.auto })} />
          {textOnly ? (
            <div className="list-card-row">
              <div className="flex1">
                <div className="list-card-title">{t("voiceText.dictation")}</div>
                <div className="list-card-sub">{t("voiceText.noDictation")}</div>
              </div>
              <button type="button" className="chip-btn" disabled={busy} onClick={() => void retryDictation()}>
                {t("profile.cameraRetry")}
              </button>
            </div>
          ) : (
            <ToggleRow
              label={t("voiceText.dictation")}
              sub={t("voiceText.dictationHint")}
              on={prefs.dictation}
              onToggle={() => setVoiceTextPrefs({ dictation: !prefs.dictation })}
            />
          )}
          <div className="list-card-row">
            <div className="flex1">
              <div className="list-card-title">{t("voiceText.lang")}</div>
              <div className="list-card-sub">{t("voiceText.langHint")}</div>
            </div>
            <SpokenLangMenu selected={lang} onPick={(code) => setVoiceTextPrefs({ lang: code })}>
              <button type="button" className="dictation-lang">
                {name}
                <Icon name="chevron" size={14} style={{ transform: "rotate(90deg)" }} />
              </button>
            </SpokenLangMenu>
          </div>
        </div>
      )}
      <Installed />
      <Others />
    </>
  );
}

/** The languages on this computer, each pack with a button that deletes it. */
function Installed() {
  const { t } = useTranslation();
  const locale = useLocale();
  const packs = useVoiceText((s) => s.packs);
  const busy = useVoiceText(isBusy);
  const lang = useVoiceText(usedLang);
  const here = packs.filter((p) => p.installed);
  if (!here.length) return null;
  const namesOf = (p: AsrPack) => p.langs.map((l) => l.name).join(", ");
  const remove = (p: AsrPack) =>
    modals.openConfirmModal({
      title: t("voiceText.remove", { name: namesOf(p) }),
      labels: { confirm: t("message.delete"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => void deletePack(p.id),
    });
  return (
    <>
      <div className="eyebrow">
        {t("voiceText.here")} · {formatBytes(here.reduce((n, p) => n + p.on_disk, 0), locale)}
      </div>
      <div className="list-card">
        {here.map((p) => (
          <div key={p.id} className="list-card-row">
            <span className="voice-text-check">
              <Icon name="check" size={18} strokeWidth={2.2} />
            </span>
            <div className="flex1">
              <div className="list-card-title">{namesOf(p)}</div>
              <div className="list-card-sub">{formatBytes(p.on_disk, locale)}</div>
            </div>
            {p.langs.some((l) => l.code === lang) && <span className="badge-soft">{t("voiceText.isDefault")}</span>}
            <button
              type="button"
              className="icon-btn"
              data-tone="muted"
              disabled={busy}
              title={t("voiceText.remove", { name: namesOf(p) })}
              aria-label={t("voiceText.remove", { name: namesOf(p) })}
              onClick={() => remove(p)}
            >
              <Icon name="trash" size={18} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function Others() {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const state = useVoiceText();
  const others = otherLangs(state);
  const shown = all ? others : suggestedLangs(state);
  if (!others.length) return null;
  return (
    <>
      <div className="eyebrow">{t("voiceText.others")}</div>
      <div className="list-card">
        {shown.map((l) => (
          <DownloadRow key={l.code} lang={l} />
        ))}
        {!all && others.length > shown.length && (
          <button type="button" className="list-card-row voice-text-all" onClick={() => setAll(true)}>
            {t("voiceText.all")}
          </button>
        )}
      </div>
    </>
  );
}

function DownloadRow({ lang }: { lang: SpeechLang }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const packs = useVoiceText((s) => s.packs);
  const pack = packOf({ packs }, lang.code);
  const downloading = useVoiceText((s) => s.downloading !== null && s.downloading === pack?.id);
  const received = useVoiceText((s) => (downloading ? s.received : 0));
  const total = useVoiceText((s) => (downloading ? s.total : 0));
  const busy = useVoiceText(isBusy);
  if (!pack) return null;
  const others = pack.langs.filter((l) => l.code !== lang.code).map((l) => l.name);
  const size = formatBytes(pack.size, locale);
  return (
    <div className="list-card-row">
      <span className="ic">
        <Icon name="globe" size={19} />
      </span>
      <div className="flex1">
        <div className="list-card-title">{lang.name}</div>
        {downloading ? (
          <>
            <div className="list-card-sub">{t("voiceText.progress", { done: formatBytes(received, locale), total: formatBytes(total, locale) })}</div>
            <div className="voice-text-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((received / Math.max(1, total)) * 100)}>
              <span style={{ width: `${(received / Math.max(1, total)) * 100}%` }} />
            </div>
          </>
        ) : (
          <div className="list-card-sub">{others.length ? `${size} · ${t("voiceText.with", { names: others.join(", ") })}` : size}</div>
        )}
      </div>
      {downloading ? (
        <button type="button" className="icon-btn" data-tone="muted" title={t("voiceText.stopDownload")} aria-label={t("voiceText.stopDownload")} onClick={stopDownload}>
          <Icon name="x" size={18} />
        </button>
      ) : (
        <button type="button" className="chip-btn" disabled={busy} onClick={() => void downloadLang(lang.code).then(sayVoiceTextResult)}>
          <Icon name="download" size={15} />
          {t("message.download")}
        </button>
      )}
    </div>
  );
}
