// Share / stop sharing our screen, in 1:1 and group calls. Where the computer's sound can go
// with it (lib/screenSound.ts) the button asks which of the two.

import { Menu } from "@mantine/core";
import { IconVolume } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { screenSoundSupported } from "../../lib/screenSound";
import { screenShareSupported } from "../../store/calls";

export function ScreenShareButton({ on, disabled, small, start, stop }: { on: boolean; disabled: boolean; small?: boolean; start: (sound: boolean) => void; stop: () => void }) {
  const { t } = useTranslation();
  if (!screenShareSupported()) return null;
  const label = on ? t("call.stopSharing") : t("call.shareScreen");
  const ask = !on && screenSoundSupported();
  const button = (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-size={small ? "sm" : undefined}
      data-on={on}
      onClick={ask ? undefined : on ? stop : () => start(false)}
      disabled={disabled}
      aria-pressed={on}
      aria-label={label}
    >
      <Icon name="screen" size={small ? 20 : 24} />
      <span>{label}</span>
    </button>
  );
  if (!ask) return button;
  return (
    <Menu position="top" withinPortal zIndex={1000} shadow="md" disabled={disabled}>
      <Menu.Target>{button}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<Icon name="screen" size={18} />} onClick={() => start(false)}>
          {t("call.shareScreen")}
        </Menu.Item>
        <Menu.Item leftSection={<IconVolume size={18} />} onClick={() => start(true)}>
          {t("call.shareScreenSound")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
