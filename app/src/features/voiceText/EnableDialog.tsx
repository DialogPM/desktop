// "Read voice messages": what the feature is, the language to get for it, and the button that
// turns it on. Opened from a voice message, or from the dictation button, while the feature is off.

import { NativeSelect } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BRAND_NAME } from "../../brand";
import { Icon, type IconName } from "../../components/Icon";
import i18n from "../../i18n";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { isBusy, otherLangs, packOf, spokenLangs, turnOn, usedLang, useVoiceText, type VoiceTextResult } from "../../store/voiceText";

const MODAL_ID = "voice-text-enable";

/** What a download that did not go well says. Nothing when the user stopped it. */
export function sayVoiceTextResult(r: VoiceTextResult) {
  const key = r === "slow" ? "slow" : r === "noSpace" ? "noSpace" : r === "failed" ? "downloadFailed" : null;
  if (key) notifications.show({ color: "red", message: i18n.t(`voiceText.${key}`) });
}

/** `onStart`: the user agreed, and the download is about to start. */
export function openEnableVoiceText(onStart?: () => void) {
  modals.open({
    modalId: MODAL_ID,
    size: 480,
    withCloseButton: false,
    padding: 0,
    "aria-label": i18n.t("voiceText.offerTitle"),
    children: (
      <EnableDialog
        onClose={() => modals.close(MODAL_ID)}
        onEnable={(code) => {
          modals.close(MODAL_ID);
          onStart?.();
          void turnOn(code).then(sayVoiceTextResult);
        }}
      />
    ),
  });
}

const POINTS: { icon: IconName; key: string }[] = [
  { icon: "transcript", key: "voiceText.offerRead" },
  { icon: "mic", key: "voiceText.offerDictate" },
  { icon: "monitor", key: "voiceText.offerLocal" },
];

export function EnableDialog({ onClose, onEnable }: { onClose: () => void; onEnable: (code: string) => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const packs = useVoiceText((s) => s.packs);
  const busy = useVoiceText(isBusy);
  const [code, setCode] = useState(() => usedLang(useVoiceText.getState()));
  const langs = [...spokenLangs({ packs }), ...otherLangs({ packs })].sort((a, b) => a.name.localeCompare(b.name, locale));
  const pack = packOf({ packs }, code);
  const name = langs.find((l) => l.code === code)?.name ?? code;
  return (
    <div className="voice-text-dialog">
      <div className="voice-text-dialog-top">
        <span className="voice-text-dialog-icon">
          <Icon name="transcript" size={26} strokeWidth={2} />
        </span>
        <button type="button" className="icon-btn" data-tone="muted" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={20} />
        </button>
      </div>
      <h2>{t("voiceText.offerTitle")}</h2>
      <p>{t("voiceText.offerBody", { appName: BRAND_NAME })}</p>
      <ul>
        {POINTS.map(({ icon, key }) => (
          <li key={key}>
            <span className="voice-text-dialog-tile">
              <Icon name={icon} size={18} />
            </span>
            {t(key)}
          </li>
        ))}
      </ul>
      <NativeSelect
        size="lg"
        label={t("voiceText.offerLang")}
        leftSection={<Icon name="globe" size={19} />}
        rightSection={<Icon name="chevron" size={17} style={{ transform: "rotate(90deg)" }} />}
        value={code}
        onChange={(e) => setCode(e.currentTarget.value)}
        data={langs.map((l) => ({ value: l.code, label: l.name }))}
      />
      {pack && !pack.installed && <div className="voice-text-once">{t("voiceText.once", { name, size: formatBytes(pack.size, locale) })}</div>}
      <div className="voice-text-dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          {t("backups.skip")}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onEnable(code)}>
          {t("voiceText.enable")}
        </button>
      </div>
    </div>
  );
}
