import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import type { usePictureInPicture } from "./usePictureInPicture";

/** Puts the other side's video in the system's picture-in-picture window (usePictureInPicture.ts);
 *  hidden where the browser cannot. */
export function PipButton({ pip }: { pip: ReturnType<typeof usePictureInPicture> }) {
  const { t } = useTranslation();
  if (!pip.available) return null;
  const label = pip.active ? t("call.pipExit") : t("call.pip");
  return (
    <button type="button" className="call-btn" data-tone="soft" data-on={pip.active} onClick={pip.toggle} aria-pressed={pip.active} aria-label={label}>
      <Icon name="pip" size={24} />
      <span>{label}</span>
    </button>
  );
}
