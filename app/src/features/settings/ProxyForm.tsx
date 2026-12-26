// The user's own SOCKS5 proxy (chat-core proxy.rs): one setting for this computer, in Settings
// and, because it may be needed to log in at all, on the start screen. Not in the web client.

import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PasswordField, TextField, ToggleRow } from "../../components/Field";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { proxyInput, proxyProblems, type ProxyDraft } from "../../lib/proxyRules";
import { allowReports } from "../../lib/sentry";
import type { ProxySettings } from "../../lib/types";
import { errorText, notifyOk } from "../../store/actions";

function draftOf(s: ProxySettings): ProxyDraft {
  return { enabled: s.enabled, host: s.host, port: s.port ? String(s.port) : "", username: s.username, password: "" };
}

/** `serverUrl`: the server the test looks for (default: the one of the open account). */
export function ProxyForm({ serverUrl, onSaved }: { serverUrl?: string; onSaved?: () => void }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<ProxySettings | null>(null);
  const [draft, setDraft] = useState<ProxyDraft | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  /** Problems are shown once the user tried to use what they entered. */
  const [checked, setChecked] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api.proxyGet().then(
      (s) => {
        if (!alive) return;
        setSaved(s);
        setDraft(draftOf(s));
      },
      (e) => alive && setResult({ ok: false, text: errorText(e) }),
    );
    return () => {
      alive = false;
    };
  }, []);

  if (!saved || !draft) return result && <div className="error-text">{result.text}</div>;

  const problems = proxyProblems(draft);
  const valid = Object.keys(problems).length === 0;
  const shown = checked ? problems : {};
  const start = draftOf(saved);
  const dirty = saved.broken || (Object.keys(start) as (keyof ProxyDraft)[]).some((k) => draft[k] !== start[k]);
  const edit = (patch: Partial<ProxyDraft>) => {
    setDraft({ ...draft, ...patch });
    setResult(null);
  };

  const save = async () => {
    setChecked(true);
    // Turned off, what is in the fields does not matter.
    if (busy || (draft.enabled && !valid)) return;
    setBusy("save");
    setResult(null);
    if (draft.enabled) allowReports(false);
    try {
      const s = await api.proxySet(proxyInput(draft, saved.has_password));
      setSaved(s);
      setDraft(draftOf(s));
      setChecked(false);
      allowReports(!s.enabled);
      notifyOk(t("common.saved"));
      onSaved?.();
    } catch (e) {
      allowReports(!saved.enabled);
      setResult({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setChecked(true);
    if (busy || !valid) return;
    setBusy("test");
    setResult(null);
    try {
      await api.proxyTest({ ...proxyInput(draft, saved.has_password), ...(serverUrl && { server_url: serverUrl }) });
      setResult({ ok: true, text: t("proxy.testOk") });
    } catch (e) {
      setResult({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="onb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {saved.broken && (
        <div className="error-text" role="alert">
          {t("proxy.broken")}
        </div>
      )}
      <div className="list-card">
        <ToggleRow label={t("proxy.enable")} sub={t("proxy.lead")} on={draft.enabled} onToggle={() => edit({ enabled: !draft.enabled })} />
      </div>
      {draft.enabled && (
        <>
          <TextField
            label={t("proxy.host")}
            value={draft.host}
            onChange={(e) => edit({ host: e.currentTarget.value })}
            error={shown.host && t(shown.host)}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
          />
          <TextField
            label={t("proxy.port")}
            value={draft.port}
            onChange={(e) => edit({ port: e.currentTarget.value })}
            error={shown.port && t(shown.port)}
            inputMode="numeric"
            autoComplete="off"
            placeholder="1080"
            dir="ltr"
          />
          <TextField
            label={t("proxy.username")}
            value={draft.username}
            onChange={(e) => edit({ username: e.currentTarget.value })}
            error={shown.username && t(shown.username)}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
          />
          <PasswordField
            label={t("proxy.password")}
            value={draft.password}
            onChange={(e) => edit({ password: e.currentTarget.value })}
            placeholder={saved.has_password ? t("proxy.passwordKept") : undefined}
            description={t("proxy.passwordHint")}
            autoComplete="off"
          />
        </>
      )}
      <div className="hint">{t("proxy.notCovered")}</div>
      {result && (
        <div className={result.ok ? "server-ok" : "error-text"} role="status">
          {result.text}
        </div>
      )}
      <div className="onb-buttons">
        <button type="submit" className="btn btn-primary" disabled={!dirty || busy !== null}>
          {t("common.save")}
        </button>
        {draft.enabled && (
          <button type="button" className="btn btn-secondary" onClick={() => void test()} disabled={busy !== null}>
            {busy === "test" ? t("onboarding.server.testing") : t("proxy.test")}
          </button>
        )}
      </div>
    </form>
  );
}

/** The same form over the start screen. */
export function openProxyDialog(serverUrl: string, onSaved: () => void) {
  modals.open({ title: i18n.t("proxy.open"), children: <ProxyForm serverUrl={serverUrl || undefined} onSaved={onSaved} /> });
}
