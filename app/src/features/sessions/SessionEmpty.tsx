// The empty state of a new session (design "ChatApp Boti Sesiuni", desktop). The design's
// three starter chips are sample content of a coding bot and are left out (shared contract).

import { useTranslation } from "react-i18next";
import { UserAvatar } from "../../components/UserAvatar";
import type { Conversation } from "../../lib/types";
import "./sessions.css";

export function SessionEmpty({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  return (
    <div className="message-list session-empty-wrap">
      <div className="session-empty">
        <UserAvatar name={conv.title} path={conv.avatar_path} seed={conv.id} size={64} />
        <div className="session-empty-title">{t("sessions.untitled")}</div>
        <div className="session-empty-body">{t("sessions.emptyBody")}</div>
      </div>
    </div>
  );
}
