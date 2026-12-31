// The menu with the languages on this computer, for the text of a voice message and for dictation.

import { Menu } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { openSettings } from "../../store/actions";
import { spokenLangs, usedLang, useVoiceText } from "../../store/voiceText";

export function SpokenLangMenu({ selected, onPick, children }: { selected: string; onPick: (code: string) => void; children: ReactNode }) {
  const { t } = useTranslation();
  const packs = useVoiceText((s) => s.packs);
  const usual = useVoiceText(usedLang);
  return (
    <Menu position="top-end" width={280} withinPortal>
      <Menu.Target>{children}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{t("voiceText.spoken")}</Menu.Label>
        {spokenLangs({ packs }).map(({ code, name }) => (
          <Menu.Item
            key={code}
            role="menuitemradio"
            aria-checked={code === selected}
            onClick={() => code !== selected && onPick(code)}
            rightSection={code === selected ? <Icon name="check" size={17} style={{ color: "var(--accent)" }} /> : undefined}
          >
            {name}
            {code === usual && <span className="voice-text-usual">{t("voiceText.isDefault")}</span>}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item leftSection={<Icon name="download" size={17} />} onClick={() => openSettings("voiceText")}>
          {t("voiceText.all")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
