import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PasswordField } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { unlockApp } from "../../lib/appLock";
import { reloadAfterProfileSwitch } from "../../lib/profiles";
import { errorText } from "../../store/actions";
import { confirmLogout } from "../settings/logoutDialog";

/** Full-screen lock shown when the app lock is enabled (app start, or after a while without activity). */
export function LockScreen() {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      // Also checks the emergency password and counts wrong ones (chat-core guard.rs).
      const r = await api.appLockUnlock({ password });
      if (r.closed) {
        // The open account was deleted: back to the start screen.
        reloadAfterProfileSwitch(false);
        return;
      }
      if (r.unlocked) {
        unlockApp();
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
    <div className="lock-screen" role="dialog" aria-modal="true" aria-label={t("lock.locked")}>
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
            {t("lock.locked")}
          </h2>
          <p className="onb-lead" style={{ textAlign: "center" }}>
            {t("lock.lead")}
          </p>
        </div>
        <PasswordField
          label={t("password.label")}
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          autoComplete="current-password"
          autoFocus
          size="lg"
          error={error}
        />
        <button type="submit" className="btn btn-primary" disabled={!password || busy}>
          {t("lock.unlock")}
        </button>
        <button type="button" className="link-btn" style={{ color: "var(--muted)", fontWeight: 500, fontSize: 13 }} onClick={() => confirmLogout(400)}>
          {t("lock.forgot")}
        </button>
      </form>
    </div>
  );
}
