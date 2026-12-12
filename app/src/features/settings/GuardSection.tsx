// "Protection under pressure" (chat-core guard.rs): the emergency password, the wipe after
// wrong passwords and, for a hidden account, when it closes by itself. The settings never show
// whether an emergency password is set: whoever holds the open app must not learn it here.

import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PasswordField, RadioDot } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { OptionsDialog } from "../../components/OptionsDialog";
import { api } from "../../lib/api";
import { parseError } from "../../lib/backend";
import { setHiddenClosePolicy, useHiddenClose } from "../../lib/hiddenClose";
import type { GuardSettings, HiddenClosePolicy, WipeScope } from "../../lib/types";
import { attempt, errorText, notifyOk } from "../../store/actions";

function passwordError(e: unknown, t: (k: string) => string): string {
  const code = parseError(e).code;
  if (code === "invalid_password") return t("lock.wrongPassword");
  return errorText(e);
}

function EmergencyForm() {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [duress, setDuress] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duressError, setDuressError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    setDuressError(null);
    if (duress.length < 4) return setDuressError(t("guard.duressShort"));
    if (duress !== repeat) return setDuressError(t("guard.duressMismatch"));
    if (duress === password) return setDuressError(t("guard.duressSame"));
    setBusy(true);
    try {
      await api.guardSetDuress({ password, duress });
      modals.closeAll();
      notifyOk(t("guard.duressSaved"));
    } catch (e) {
      if (parseError(e).code === "invalid_input") setDuressError(t("guard.duressSame"));
      else setError(passwordError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.guardClearDuress({ password });
      modals.closeAll();
      notifyOk(t("guard.duressRemoved"));
    } catch (e) {
      setError(passwordError(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (password && duress) void save();
      }}
    >
      <div className="hint" style={{ fontSize: 13.5 }}>
        {t("guard.duressLead")}
      </div>
      <PasswordField label={t("guard.accountPassword")} value={password} onChange={(e) => setPassword(e.currentTarget.value)} autoComplete="current-password" data-autofocus error={error} />
      <PasswordField label={t("guard.duressNew")} value={duress} onChange={(e) => setDuress(e.currentTarget.value)} autoComplete="off" />
      <PasswordField label={t("guard.duressRepeat")} value={repeat} onChange={(e) => setRepeat(e.currentTarget.value)} autoComplete="off" error={duressError} />
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" disabled={!password || busy} onClick={() => void remove()}>
          {t("guard.duressRemove")}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!password || !duress || busy}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

function DuressScopeForm({ current, onSaved }: { current: GuardSettings; onSaved: (g: GuardSettings) => void }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(current.duress_all);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.guardSetDuressAll({ password, all }));
      modals.closeAll();
      notifyOk(t("common.saved"));
    } catch (e) {
      setError(passwordError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const choices: { value: boolean; label: string; hint?: string }[] = [
    { value: false, label: t("guard.duressSome") },
    { value: true, label: t("guard.duressEverything"), hint: t("guard.duressEverythingHint") },
  ];
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (password) void submit();
      }}
    >
      <div className="hint" style={{ fontSize: 13.5 }}>
        {t("guard.duressWhatLead")}
      </div>
      <div role="radiogroup">
        {choices.map((o) => (
          <button type="button" key={String(o.value)} className="option-row" role="radio" aria-checked={all === o.value} onClick={() => setAll(o.value)}>
            <RadioDot on={all === o.value} />
            <span style={{ display: "flex", flexDirection: "column", gap: 2, textAlign: "left" }}>
              <span>{o.label}</span>
              {o.hint && (
                <span className="hint" style={{ fontSize: 12.5 }}>
                  {o.hint}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
      <PasswordField label={t("guard.accountPassword")} value={password} onChange={(e) => setPassword(e.currentTarget.value)} autoComplete="current-password" error={error} />
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className={all ? "btn btn-danger" : "btn btn-primary"} disabled={!password || busy}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

function AttemptsForm({ current, onSaved }: { current: GuardSettings; onSaved: (g: GuardSettings) => void }) {
  const { t } = useTranslation();
  const [max, setMax] = useState(current.max_attempts);
  const [wipe, setWipe] = useState<WipeScope>(current.wipe);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.guardSetAttempts({ password, max_attempts: max, wipe }));
      modals.closeAll();
      notifyOk(t("common.saved"));
    } catch (e) {
      setError(passwordError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const scopes: { value: WipeScope; label: string; hint: string }[] = [
    { value: "hidden", label: t("guard.scopeHidden"), hint: t("guard.scopeHiddenHint") },
    { value: "all", label: t("guard.scopeAll"), hint: t("guard.scopeAllHint") },
  ];
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (password) void submit();
      }}
    >
      <div className="hint" style={{ fontSize: 13.5 }}>
        {t("guard.attemptsLead")}
      </div>
      <div role="radiogroup">
        {current.options.map((n) => (
          <button type="button" key={n} className="option-row" role="radio" aria-checked={max === n} onClick={() => setMax(n)}>
            <RadioDot on={max === n} />
            <span>{n === 0 ? t("guard.attemptsOff") : t("guard.attemptsN", { count: n })}</span>
          </button>
        ))}
      </div>
      {max > 0 && (
        <>
          <div className="sub-label">{t("guard.attemptsWhat")}</div>
          <div role="radiogroup">
            {scopes.map((o) => (
              <button type="button" key={o.value} className="option-row" role="radio" aria-checked={wipe === o.value} onClick={() => setWipe(o.value)}>
                <RadioDot on={wipe === o.value} />
                <span style={{ display: "flex", flexDirection: "column", gap: 2, textAlign: "left" }}>
                  <span>{o.label}</span>
                  <span className="hint" style={{ fontSize: 12.5 }}>
                    {o.hint}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      <PasswordField label={t("guard.accountPassword")} value={password} onChange={(e) => setPassword(e.currentTarget.value)} autoComplete="current-password" error={error} />
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className={max > 0 && wipe === "all" ? "btn btn-danger" : "btn btn-primary"} disabled={!password || busy}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

function Row({ title, sub, onClick }: { title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" className="list-card-row" onClick={onClick}>
      <div className="flex1">
        <div className="list-card-title">{title}</div>
        <div className="list-card-sub" style={{ marginTop: 0 }}>
          {sub}
        </div>
      </div>
      <span className="list-card-chev">
        <Icon name="chevron" size={17} />
      </span>
    </button>
  );
}

/** The "Protection under pressure" card of the privacy settings. */
export function GuardPrivacy() {
  const { t } = useTranslation();
  const [guard, setGuard] = useState<GuardSettings | null>(null);
  const hidden = useHiddenClose((s) => s.hidden);
  const policy = useHiddenClose((s) => s.policy);
  const options = useHiddenClose((s) => s.options);
  useEffect(() => {
    let alive = true;
    api
      .guardGet()
      .then((g) => alive && setGuard(g))
      .catch((e) => console.error("guard", e));
    return () => {
      alive = false;
    };
  }, []);
  if (!guard) return null;
  const attemptsSub =
    guard.max_attempts === 0
      ? t("guard.attemptsOff")
      : `${t("guard.attemptsN", { count: guard.max_attempts })} · ${guard.wipe === "all" ? t("guard.scopeAll") : t("guard.scopeHidden")}`;
  const openEmergency = () => modals.open({ title: t("guard.duress"), size: 460, children: <EmergencyForm /> });
  const openDuressScope = () => modals.open({ title: t("guard.duressWhat"), size: 460, children: <DuressScopeForm current={guard} onSaved={setGuard} /> });
  const openAttempts = () => modals.open({ title: t("guard.attempts"), size: 460, children: <AttemptsForm current={guard} onSaved={setGuard} /> });
  const openHiddenClose = () =>
    modals.open({
      title: t("guard.hiddenClose"),
      size: 420,
      children: (
        <OptionsDialog
          options={options.map((p) => ({ value: p, label: t(`guard.hc.${p}`), hint: p === "lock" ? t("guard.hc.lockHint") : undefined }))}
          initial={policy}
          description={t("guard.hiddenCloseHint")}
          onConfirm={(v) => void attempt(() => setHiddenClosePolicy(v as HiddenClosePolicy))}
        />
      ),
    });
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("guard.title")}
      </div>
      <div className="list-card">
        <Row title={t("guard.duress")} sub={t("guard.duressHint")} onClick={openEmergency} />
        <Row title={t("guard.duressWhat")} sub={guard.duress_all ? t("guard.duressEverything") : t("guard.duressSome")} onClick={openDuressScope} />
        <Row title={t("guard.attempts")} sub={attemptsSub} onClick={openAttempts} />
        {hidden && <Row title={t("guard.hiddenClose")} sub={t(`guard.hc.${policy}`)} onClick={openHiddenClose} />}
      </div>
    </>
  );
}
