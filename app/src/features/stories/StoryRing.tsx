import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import type { Conversation } from "../../lib/types";
import { watchFromChat } from "../../store/stories";
import "./stories.css";

const R = 26;
const AROUND = 2 * Math.PI * R;

/** An avatar in a ring with one part per post: in the accent colour while something is new. */
export function StoryRing({ count, fresh, children }: { count: number; fresh: boolean; children: ReactNode }) {
  const part = AROUND / Math.max(1, count);
  const gap = count > 1 ? Math.min(5, part * 0.4) : 0;
  return (
    <span className="story-ring" data-new={fresh}>
      <svg width={56} height={56} viewBox="0 0 56 56" aria-hidden>
        <circle cx={28} cy={28} r={R} strokeWidth={2.5} strokeDasharray={`${part - gap} ${gap}`} strokeDashoffset={-gap / 2} />
      </svg>
      {children}
    </span>
  );
}

/** Says that a post is for everybody. */
export function PublicMark() {
  const { t } = useTranslation();
  return (
    <span className="story-public">
      <Icon name="globe" size={13} />
      {t("stories.public")}
    </span>
  );
}

interface PeerStoryButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  conv: Conversation;
  fresh: boolean;
}

/** Opens the stories of a chat's person. It lies over their avatar, which is inside a button of
 *  its own (the row, the header): a button cannot hold another one. The ring itself is drawn
 *  around the avatar (`.story-around`). */
export function PeerStoryButton({ conv, fresh, className = "", ...rest }: PeerStoryButtonProps) {
  const { t } = useTranslation();
  const label = t(fresh ? "stories.viewNew" : "stories.viewSeen", { name: conv.title });
  return (
    <button type="button" className={`story-over ${className}`} aria-label={label} title={label} onClick={() => conv.peer_account_id && watchFromChat(conv.peer_account_id)} {...rest} />
  );
}
