import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PasswordField } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { UserAvatar } from "../../components/UserAvatar";
import { keepChatOpen } from "../../lib/chatLock";
import { useIsMobile } from "../../lib/hooks";
import { enterConversation, errorText, goBack } from "../../store/actions";
import { useApp } from "../../store/app";
import { checkUnlock } from "./chatUnlock";

/** In the place of a locked chat: its name and the password that opens it. */
export function ChatLockView({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const conv = useApp((s) => s.conversations[conversationId]);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!conv) return null;

  const submit = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await checkUnlock(password)) {
        keepChatOpen(conversationId);
        enterConversation(conversationId);
        return;
      }
      setError(t("lock.wrongPassword"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat-lock" data-testid="chat-lock">
      <div className="chat-head">
        {mobile && (
          <button type="button" className="icon-btn" data-size="40" onClick={goBack} aria-label={t("common.back")}>
            <Icon name="back" size={21} />
          </button>
        )}
        <UserAvatar name={conv.title} path={conv.avatar_path} seed={conv.id} size={40} group={conv.kind === "group"} bot={!!conv.bot} note={!!conv.note_to_self} />
        <span className="truncate" style={{ fontWeight: 650 }}>
          {conv.title}
        </span>
      </div>
      <form
        className="lock-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="logo-tile">
          <Icon name="lock" size={28} />
        </div>
        <div>
          <h2 className="onb-h2" style={{ textAlign: "center" }}>
            {t("chatLock.locked")}
          </h2>
          <p className="onb-lead" style={{ textAlign: "center" }}>
            {t("chatLock.lead")}
          </p>
        </div>
        <PasswordField label={t("password.label")} value={password} onChange={(e) => setPassword(e.currentTarget.value)} autoComplete="current-password" autoFocus size="lg" error={error} />
        <button type="submit" className="btn btn-primary" disabled={!password || busy}>
          {t("lock.unlock")}
        </button>
      </form>
    </div>
  );
}
