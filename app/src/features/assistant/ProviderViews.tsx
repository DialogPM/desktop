// AI providers ("Models" tab, design screen 4): a connection's detail and the 3-step wizard
// (Provider → Connect → Models). The key is kept only in this computer's encrypted database
// and never comes back to the UI; the models come from the provider's own listing.

import { Modal, Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { api, parseError } from "../../lib/api";
import { useLocale } from "../../lib/hooks";
import type { ProviderConnection, ProviderKind, ProviderModel } from "../../lib/types";
import { attempt, errorText } from "../../store/actions";
import { canSaveProvider, formatContext, PROVIDER_KINDS, PROVIDERS, providerName, shortDate } from "./logic";
import { FieldMsg, Note, Tile } from "./ui";

export function ProviderDetail({ provider: p, onChange, onRemoved }: { provider: ProviderConnection; onChange: (p: ProviderConnection) => void; onRemoved: () => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const meta = PROVIDERS[p.kind];
  // Models the provider listed, plus any enabled one it no longer lists.
  const models: ProviderModel[] = [...p.models, ...p.enabled_models.filter((id) => !p.models.some((m) => m.id === id)).map((id) => ({ id, context: null }))];

  const toggle = async (id: string) => {
    const on = p.enabled_models.includes(id);
    const enabled_models = on ? p.enabled_models.filter((x) => x !== id) : [...p.enabled_models, id];
    onChange({ ...p, enabled_models });
    const saved = await attempt(() => api.assistantProviderSetModels({ id: p.id, enabled_models }));
    onChange(saved ?? p);
  };
  const remove = () =>
    modals.openConfirmModal({
      title: t("assistant.prov.removeTitle", { name: p.label }),
      children: (
        <Text size="sm" c="dimmed">
          {t("assistant.prov.removeBody")}
        </Text>
      ),
      labels: { confirm: t("assistant.prov.remove"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () =>
        void (async () => {
          const ok = await attempt(async () => {
            await api.assistantProviderRemove({ id: p.id });
            return true;
          });
          if (ok) onRemoved();
        })(),
    });

  return (
    <div className="asst-scroll">
      <div className="asst-page" style={{ maxWidth: 700 }}>
        <div className="asst-head">
          <Tile hue={meta.hue} size={52} radius={14} font={16}>
            {meta.mono}
          </Tile>
          <div className="flex1" style={{ minWidth: 0 }}>
            <div className="asst-head-title truncate">{p.label}</div>
            <div className="asst-head-sub">{t("assistant.prov.connected", { name: providerName(p.kind, t) })}</div>
          </div>
        </div>
        <div className="asst-field">
          <div className="asst-label">{t("assistant.prov.key")}</div>
          <div className="asst-keybox">
            <Icon name="key" size={16} />
            <span className="flex1 asst-mono truncate">{p.key_masked}</span>
            <span className="asst-row-sub">{t("assistant.prov.added", { date: shortDate(p.created_at, locale) })}</span>
          </div>
          {p.base_url && <div className="asst-row-sub asst-mono">{p.base_url}</div>}
        </div>
        <div className="asst-field">
          <div className="asst-label">{t("assistant.prov.modelsTitle")}</div>
          <div className="asst-rows">
            {models.map((m) => {
              const on = p.enabled_models.includes(m.id);
              return (
                <button key={m.id} type="button" className="asst-switch-row" role="switch" aria-checked={on} onClick={() => void toggle(m.id)}>
                  <span className="flex1 asst-mono">{m.id}</span>
                  <span className="asst-row-sub">{formatContext(m.context, t)}</span>
                  <Switch on={on} />
                </button>
              );
            })}
            {models.length === 0 && <div className="asst-muted" style={{ padding: "12px 14px" }}>{t("assistant.prov.noModels")}</div>}
          </div>
        </div>
        <button type="button" className="asst-danger-link" onClick={remove}>
          <Icon name="trash" size={15} />
          {t("assistant.prov.remove")}
        </button>
        <Note icon="lock">{t("assistant.prov.note")}</Note>
      </div>
    </div>
  );
}

type TestState = "idle" | "testing" | "ok" | "err";

export function ProviderWizard({
  providers,
  initialKind,
  onClose,
  onSaved,
}: {
  providers: ProviderConnection[];
  initialKind?: ProviderKind;
  onClose: () => void;
  onSaved: (p: ProviderConnection) => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<ProviderKind | null>(initialKind ?? null);
  const [label, setLabel] = useState(initialKind ? providerName(initialKind, t) : "");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [test, setTest] = useState<TestState>("idle");
  const [error, setError] = useState<{ field: "key" | "url"; text: string } | null>(null);
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const custom = kind === "openai_compatible";
  const step = !kind ? 1 : test === "ok" ? 3 : 2;
  const meta = kind ? PROVIDERS[kind] : null;
  const canSave = canSaveProvider(test, chosen) && !saving;

  const pick = (k: ProviderKind) => {
    setKind(k);
    setLabel(providerName(k, t));
    setUrl("");
    setKey("");
    setShow(false);
    reset();
  };
  const reset = () => {
    setTest("idle");
    setError(null);
    setModels([]);
    setChosen([]);
    setSaveError(null);
  };

  const runTest = async () => {
    if (!kind || test === "testing") return;
    if (custom && !url.trim()) {
      setError({ field: "url", text: t("assistant.prov.errUrl") });
      setTest("err");
      return;
    }
    if (!custom && !key.trim()) {
      setError({ field: "key", text: t("assistant.prov.errKey") });
      setTest("err");
      return;
    }
    setTest("testing");
    setError(null);
    try {
      const r = await api.assistantProviderTest({ kind, base_url: custom ? url.trim() : null, api_key: key.trim() });
      setModels(r.models);
      setChosen([]);
      setTest("ok");
    } catch (e) {
      const { code } = parseError(e);
      setTest("err");
      if (code === "assistant_key_rejected") setError({ field: "key", text: t("assistant.prov.errKey") });
      else if (code === "assistant_bad_url") setError({ field: "url", text: t("assistant.prov.errUrl") });
      else if (code === "assistant_unreachable") setError({ field: custom ? "url" : "key", text: t("assistant.prov.errUnreachable") });
      else setError({ field: "key", text: errorText(e) });
    }
  };

  const save = async () => {
    if (!kind || !canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const p = await api.assistantProviderAdd({
        kind,
        label: label.trim() || providerName(kind, t),
        base_url: custom ? url.trim() : null,
        api_key: key.trim(),
        enabled_models: chosen,
      });
      onSaved(p);
    } catch (e) {
      setSaveError(errorText(e));
      setSaving(false);
    }
  };

  const steps = [t("assistant.prov.step1"), t("assistant.prov.step2"), t("assistant.prov.step3")];
  const hint = test !== "ok" ? t("assistant.prov.hintTest") : chosen.length ? t("assistant.prov.hintChosen", { count: chosen.length }) : t("assistant.prov.hintChoose");

  return (
    <Modal opened onClose={onClose} withCloseButton={false} padding={0} size={640} centered classNames={{ content: "asst-modal" }}>
      <div className="asst-modal-head">
        <div className="asst-modal-title">{kind ? t("assistant.prov.connectTitle", { name: providerName(kind, t) }) : t("assistant.prov.chooseTitle")}</div>
        <div className="asst-steps" aria-hidden>
          {steps.map((s, i) => (
            <div key={s} className="asst-step" data-on={i + 1 <= step} data-current={i + 1 === step}>
              <span className="asst-step-n">{i + 1 < step ? "✓" : i + 1}</span>
              <span className="asst-step-label">{s}</span>
              {i < 2 && <span className="asst-step-line" />}
            </div>
          ))}
        </div>
        <button type="button" className="asst-x" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={17} />
        </button>
      </div>
      <div className="asst-modal-body">
        {!kind || !meta ? (
          <div className="asst-grid3">
            {PROVIDER_KINDS.map((k) => {
              const m = PROVIDERS[k];
              const again = providers.some((p) => p.kind === k);
              return (
                <button key={k} type="button" className="asst-card" onClick={() => pick(k)}>
                  <Tile hue={m.hue} size={42} font={13}>
                    {m.mono}
                  </Tile>
                  <div>
                    <div className="asst-card-name">{providerName(k, t)}</div>
                    <div className="asst-card-sub">{again ? t("assistant.prov.again") : k === "openai_compatible" ? t("assistant.prov.customSub") : m.host}</div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="asst-form">
            <div className="asst-head">
              <Tile hue={meta.hue} size={40} font={12.5}>
                {meta.mono}
              </Tile>
              <div className="flex1">
                <div className="asst-card-name" style={{ fontSize: 15 }}>
                  {providerName(kind, t)}
                </div>
                <div className="asst-row-sub">{custom ? t("assistant.prov.customHint") : t("assistant.prov.keyHint", { name: providerName(kind, t) })}</div>
              </div>
            </div>
            <label className="asst-field">
              <span className="asst-label">{t("assistant.prov.label")}</span>
              <input className="asst-input" value={label} maxLength={60} onChange={(e) => setLabel(e.currentTarget.value)} />
            </label>
            {custom && (
              <label className="asst-field">
                <span className="asst-label">{t("assistant.prov.url")}</span>
                <input
                  className="asst-input asst-mono"
                  value={url}
                  placeholder="https://api.example.com/v1"
                  data-error={error?.field === "url"}
                  onChange={(e) => {
                    setUrl(e.currentTarget.value);
                    reset();
                  }}
                />
                {error?.field === "url" && <FieldMsg tone="warn">{error.text}</FieldMsg>}
              </label>
            )}
            <div className="asst-field">
              <label className="asst-label" htmlFor="asst-key">
                {t("assistant.prov.key")}
              </label>
              <div className="asst-keyrow">
                <div className="asst-input asst-affix" data-error={error?.field === "key"} data-ok={test === "ok"}>
                  <input
                    id="asst-key"
                    type={show ? "text" : "password"}
                    className="asst-mono"
                    value={key}
                    placeholder={custom ? t("assistant.prov.keyOptional") : meta.ph}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => {
                      setKey(e.currentTarget.value);
                      reset();
                    }}
                    onKeyDown={(e) => e.key === "Enter" && void runTest()}
                  />
                  <button type="button" className="asst-icon-btn" onClick={() => setShow((s) => !s)} aria-label={t("password.toggle")}>
                    <Icon name={show ? "eyeoff" : "eye"} size={16} />
                  </button>
                </div>
                <button type="button" className="asst-btn" data-tone="outline" data-size="lg" onClick={() => void runTest()} disabled={test === "testing"}>
                  <Icon name="plug" size={15} />
                  {test === "testing" ? t("assistant.prov.testing") : t("assistant.prov.test")}
                </button>
              </div>
              {error?.field === "key" && <FieldMsg tone="warn">{error.text}</FieldMsg>}
              {test === "ok" && <FieldMsg tone="ok">{t("assistant.prov.testOk", { count: models.length })}</FieldMsg>}
            </div>
            {test === "ok" && (
              <div className="asst-field">
                <div className="asst-label">{t("assistant.prov.chooseModels")}</div>
                <div className="asst-rows">
                  {models.map((m) => {
                    const on = chosen.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className="asst-check-row"
                        data-on={on}
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => setChosen((c) => (on ? c.filter((x) => x !== m.id) : [...c, m.id]))}
                      >
                        <span className="asst-box" data-on={on}>
                          {on && <Icon name="check" size={13} strokeWidth={2.6} />}
                        </span>
                        <span className="flex1 asst-mono">{m.id}</span>
                        <span className="asst-row-sub">{formatContext(m.context, t)}</span>
                      </button>
                    );
                  })}
                  {models.length === 0 && <div className="asst-muted" style={{ padding: "12px 14px" }}>{t("assistant.prov.noModels")}</div>}
                </div>
              </div>
            )}
            {saveError && <FieldMsg tone="warn">{saveError}</FieldMsg>}
          </div>
        )}
      </div>
      {kind && (
        <div className="asst-modal-foot">
          <button
            type="button"
            className="asst-text-btn"
            data-size="lg"
            onClick={() => {
              setKind(null);
              reset();
            }}
          >
            <Icon name="back" size={15} />
            {t("assistant.prov.other")}
          </button>
          <div className="asst-modal-hint">{hint}</div>
          <button type="button" className="asst-btn" data-tone="primary" data-size="lg" disabled={!canSave} onClick={() => void save()}>
            {t("common.save")}
          </button>
        </div>
      )}
    </Modal>
  );
}
