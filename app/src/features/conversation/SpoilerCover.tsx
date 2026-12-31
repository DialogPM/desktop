import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import type { Message } from "../../lib/types";
import { attempt } from "../../store/actions";
import { upsertMessage } from "../../store/app";

/** Uncovers the photos and videos of a message on this device. */
export async function revealSpoiler(messageId: string): Promise<Message | undefined> {
  const m = await attempt(() => api.revealSpoiler({ message_id: messageId }));
  if (m) upsertMessage(m);
  return m;
}

/** What shows over a photo or video behind a spoiler. `small`: a thumbnail, the sign alone. */
export function SpoilerCover({ small }: { small?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="spoiler-cover" data-small={small} data-testid="spoiler-cover" aria-label={small ? t("spoiler.show") : undefined}>
      <Icon name="eyeoff" size={small ? 18 : 26} />
      {!small && <small>{t("spoiler.show")}</small>}
    </span>
  );
}

/** The covered tile of a photo or video in a bubble: only the colours of its thumbnail pass. */
export function CoveredTile({ message, thumbnail, style }: { message: Message; thumbnail: string | null; style?: React.CSSProperties }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="image-tile spoiler-tile"
      style={style}
      aria-label={t("spoiler.show")}
      onClick={(e) => {
        e.stopPropagation();
        void revealSpoiler(message.id);
      }}
    >
      {thumbnail && <img src={thumbnail} alt="" className="covered" draggable={false} />}
      <SpoilerCover />
    </button>
  );
}
