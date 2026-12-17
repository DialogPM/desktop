// Reading without receipts (crates/chat-core/src/engine/chat_alerts.rs): while it is on, the chat
// says so, with the button that turns it off (the chat is then read as usual).

import { IconEyeOff } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { setReadIncognito } from "../../store/actions";

export function IncognitoBanner({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  return (
    <div className="join-banner" role="status" style={{ cursor: "default" }}>
      <IconEyeOff size={18} aria-hidden />
      <span className="flex1">
        <strong>{t("chat.incognito.banner")}</strong>
        <span className="hint" style={{ display: "block", fontSize: 12.5 }}>
          {t("chat.incognito.bannerHint")}
        </span>
      </span>
      <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => void setReadIncognito(conversationId, false)}>
        {t("chat.incognito.turnOff")}
      </button>
    </div>
  );
}
