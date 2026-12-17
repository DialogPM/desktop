// Settings → Chats → Media: the quality photos are sent in and which received media download by
// themselves (lib/mediaSettings.ts; synced to our other devices). A computer is never on mobile
// data, so each kind has one switch here: its Wi-Fi rule (phones also have a mobile data one).

import { modals } from "@mantine/modals";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { OptionsDialog } from "../../components/OptionsDialog";
import { AUTO_MEDIA_KINDS, setMediaSettings, useMediaSettings } from "../../lib/mediaSettings";
import { attempt } from "../../store/actions";

export function MediaSettingsBlock() {
  const { t } = useTranslation();
  const high = useMediaSettings((s) => s.high_quality);
  const auto = useMediaSettings((s) => s.auto_download);
  const qualityLabel = (h: boolean) => (h ? t("mediaSettings.high") : t("mediaSettings.standard"));
  const chooseQuality = () =>
    modals.open({
      title: t("mediaSettings.quality"),
      size: 420,
      children: (
        <OptionsDialog
          options={[
            { value: "standard", label: t("mediaSettings.standard") },
            { value: "high", label: t("mediaSettings.high") },
          ]}
          initial={high ? "high" : "standard"}
          description={t("mediaSettings.qualityHint")}
          onConfirm={(v) => void attempt(() => setMediaSettings({ high_quality: v === "high" }))}
        />
      ),
    });
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("mediaSettings.section")}
      </div>
      <div className="list-card">
        <button type="button" className="list-card-row" onClick={chooseQuality}>
          <div className="flex1">
            <div className="list-card-title">{t("mediaSettings.quality")}</div>
            <div className="list-card-sub" style={{ marginTop: 0 }}>
              {qualityLabel(high)}
            </div>
          </div>
          <span className="list-card-chev">
            <Icon name="chevron" size={17} />
          </span>
        </button>
      </div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("mediaSettings.autoDownload")}
      </div>
      <div className="list-card">
        {AUTO_MEDIA_KINDS.map((k) => (
          <div key={k} className="list-card-row" style={{ padding: 0 }}>
            <ToggleRow
              label={t(`mediaSettings.${k}`)}
              on={auto[k].wifi}
              onToggle={() => void attempt(() => setMediaSettings({ auto_download: { [k]: { wifi: !auto[k].wifi } } }))}
            />
          </div>
        ))}
      </div>
      <div className="hint" style={{ fontSize: 12.5, margin: "6px 4px 0" }}>
        {t("mediaSettings.autoHint")}
      </div>
    </>
  );
}
