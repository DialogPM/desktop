// Connectors ("Connectors" tab, design screen 4): remote MCP servers the assistants may use.
// A connector's detail (who may use it, a permission per tool) and the "Add a connector" wizard
// (URL → connect, with OAuth in the system browser → tools found → save).

import { Modal, Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../../components/Icon";
import { api, onEvent, parseError, USE_MOCK } from "../../lib/api";
import { hueFor } from "../../lib/appearance";
import { openExternal } from "../../lib/platform";
import type { Assistant, Connector, ConnectorSession, ConnectorTool, ToolPermission } from "../../lib/types";
import { attempt, errorText } from "../../store/actions";
import { monogram, urlHost, validConnectorUrl } from "./logic";
import { FieldMsg, Note, Tile } from "./ui";

const PERMS: { v: ToolPermission; icon: IconName }[] = [
  { v: "allow", icon: "okcircle" },
  { v: "ask", icon: "hand" },
  { v: "block", icon: "x" },
];

export function ConnectorDetail({
  connector: c,
  assistants,
  onChange,
  onAssistant,
  onRemoved,
}: {
  connector: Connector;
  assistants: Assistant[];
  onChange: (c: Connector) => void;
  onAssistant: (a: Assistant) => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();

  const setPerm = async (tool: ConnectorTool, permission: ToolPermission) => {
    onChange({ ...c, tools: c.tools.map((x) => (x.name === tool.name ? { ...x, permission } : x)) });
    const saved = await attempt(() => api.assistantConnectorSetPermission({ id: c.id, tool: tool.name, permission }));
    onChange(saved ?? c);
  };
  const setAccess = async (a: Assistant, on: boolean) => {
    const next = { ...a, connector_ids: on ? [...a.connector_ids, c.id] : a.connector_ids.filter((x) => x !== c.id) };
    onAssistant(next);
    const saved = await attempt(() => api.assistantSave(next));
    onAssistant(saved ?? a);
  };
  const remove = () =>
    modals.openConfirmModal({
      title: t("assistant.conn.removeTitle", { name: c.name }),
      children: (
        <Text size="sm" c="dimmed">
          {t("assistant.conn.removeBody")}
        </Text>
      ),
      labels: { confirm: t("assistant.conn.remove"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () =>
        void (async () => {
          const ok = await attempt(async () => {
            await api.assistantConnectorRemove({ id: c.id });
            return true;
          });
          if (ok) onRemoved();
        })(),
    });

  const groups = [
    { key: "read", title: t("assistant.conn.read"), sub: t("assistant.conn.readSub"), tools: c.tools.filter((x) => x.read_only) },
    { key: "act", title: t("assistant.conn.act"), sub: t("assistant.conn.actSub"), tools: c.tools.filter((x) => !x.read_only) },
  ].filter((g) => g.tools.length);

  return (
    <div className="asst-scroll">
      <div className="asst-page" style={{ maxWidth: 800, gap: 24 }}>
        <div className="asst-head">
          <Tile hue={hueFor(c.host)} size={52} radius={14} font={14}>
            {monogram(c.name)}
          </Tile>
          <div className="flex1" style={{ minWidth: 0 }}>
            <div className="asst-head-title truncate">{c.name}</div>
            <div className="asst-head-sub">{t("assistant.conn.connected", { host: c.host })}</div>
          </div>
          <button type="button" className="asst-btn" data-tone="danger" onClick={remove}>
            {t("assistant.conn.remove")}
          </button>
        </div>

        <div className="asst-field" style={{ gap: 10 }}>
          <div>
            <div className="asst-label" style={{ fontSize: 14 }}>
              {t("assistant.conn.access")}
            </div>
            <div className="asst-row-sub" style={{ marginTop: 2 }}>
              {t("assistant.conn.accessSub")}
            </div>
          </div>
          <div className="asst-chips">
            {assistants.map((a) => {
              const on = a.connector_ids.includes(c.id);
              return (
                <button key={a.id} type="button" className="asst-chip asst-check-chip" data-on={on} role="checkbox" aria-checked={on} onClick={() => void setAccess(a, !on)}>
                  <span className="asst-box" data-on={on} data-small>
                    {on && <Icon name="check" size={12} strokeWidth={2.6} />}
                  </span>
                  {a.name}
                </button>
              );
            })}
            {assistants.length === 0 && <div className="asst-muted">{t("assistant.conn.noAssistants")}</div>}
          </div>
        </div>

        {groups.map((g) => (
          <div key={g.key} className="asst-field" style={{ gap: 10 }}>
            <div>
              <div className="asst-label" style={{ fontSize: 14 }}>
                {g.title}
              </div>
              <div className="asst-row-sub" style={{ marginTop: 2 }}>
                {g.sub}
              </div>
            </div>
            <div className="asst-rows">
              {g.tools.map((tool) => (
                <div key={tool.name} className="asst-perm-row">
                  <div className="flex1" style={{ minWidth: 0 }}>
                    <div className="asst-mono asst-perm-name">{tool.name}</div>
                    {tool.description && <div className="asst-row-sub" style={{ marginTop: 2 }}>{tool.description}</div>}
                  </div>
                  <div className="asst-perm" role="radiogroup" aria-label={tool.name}>
                    {PERMS.map((p) => (
                      <button
                        key={p.v}
                        type="button"
                        role="radio"
                        aria-checked={tool.permission === p.v}
                        data-v={p.v}
                        data-on={tool.permission === p.v}
                        onClick={() => tool.permission !== p.v && void setPerm(tool, p.v)}
                      >
                        <Icon name={p.icon} size={13} />
                        {t(`assistant.conn.perm.${p.v}`)}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
        {c.tools.length === 0 && <div className="asst-muted">{t("assistant.conn.noTools")}</div>}

        <Note>{t("assistant.conn.note")}</Note>
      </div>
    </div>
  );
}

export function ConnectorWizard({ onClose, onSaved }: { onClose: () => void; onSaved: (c: Connector) => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<1 | 2>(1);
  const [url1, setUrl1] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [adv, setAdv] = useState(false);
  const [cid, setCid] = useState("");
  const [csec, setCsec] = useState("");
  const [session, setSession] = useState<ConnectorSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sessionRef = useRef<string | null>(null);
  const savedRef = useRef(false);

  // Session updates: the event, and a slow poll in case an event is missed.
  const sid = session?.session_id ?? null;
  const live = session?.state === "waiting" || session?.state === "connecting";
  useEffect(() => {
    if (!sid) return;
    let unlisten: (() => void) | null = null;
    let alive = true;
    void onEvent("assistant_connector", (s) => {
      if (s.session_id === sid) setSession(s);
    }).then((u) => {
      if (alive) unlisten = u;
      else u();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [sid]);
  useEffect(() => {
    if (!sid || !live) return;
    const timer = window.setInterval(() => {
      api
        .assistantConnectorStatus({ session_id: sid })
        .then((s) => setSession((cur) => (cur?.session_id === s.session_id ? s : cur)))
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [sid, live]);
  // The server's own authorization page opens in the system browser (never inside the app),
  // once per session: the core reports "connecting" first and "waiting" only after discovery.
  const openedRef = useRef<string | null>(null);
  const authorizeUrl = session?.state === "waiting" ? session.authorize_url : null;
  useEffect(() => {
    if (!sid || !authorizeUrl || openedRef.current === sid) return;
    openedRef.current = sid;
    if (!USE_MOCK) void openExternal(authorizeUrl);
  }, [sid, authorizeUrl]);
  // An unsaved session is cancelled when the wizard closes.
  useEffect(() => {
    sessionRef.current = sid;
  }, [sid]);
  useEffect(
    () => () => {
      if (sessionRef.current && !savedRef.current) void api.assistantConnectorCancel({ session_id: sessionRef.current }).catch(() => undefined);
    },
    [],
  );

  const cancelSession = () => {
    if (session) void api.assistantConnectorCancel({ session_id: session.session_id }).catch(() => undefined);
    setSession(null);
  };

  const goStep2 = () => {
    setUrl(url1.trim());
    setName("");
    setError(null);
    setStep(2);
  };
  const host = urlHost(url);

  const connect = async () => {
    if (busy || live || session?.state === "ok") return;
    if (!validConnectorUrl(url)) {
      setError(t("assistant.conn.errUrl"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const s = await api.assistantConnectorBegin({
        url: url.trim(),
        name: name.trim() || undefined,
        client_id: cid.trim() || undefined,
        client_secret: csec.trim() || undefined,
      });
      setSession(s);
    } catch (e) {
      const { code } = parseError(e);
      setError(code === "assistant_bad_url" ? t("assistant.conn.errUrl") : code === "not_supported" ? t("assistant.conn.errNotSupported") : errorText(e));
    }
    setBusy(false);
  };

  const save = async () => {
    if (!session || session.state !== "ok" || saving) return;
    setSaving(true);
    try {
      const c = await api.assistantConnectorSave({ session_id: session.session_id, name: name.trim() || undefined });
      savedRef.current = true;
      onSaved(c);
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  const state = session?.state ?? null;
  const btn =
    busy || state === "connecting"
      ? t("assistant.conn.searching")
      : state === "waiting"
        ? t("assistant.conn.waiting")
        : state === "ok"
          ? t("assistant.conn.done")
          : t("assistant.conn.connect");
  const shownName = name.trim() || host || t("assistant.conn.mcp");

  return (
    <Modal opened onClose={onClose} withCloseButton={false} padding={0} size={640} centered classNames={{ content: "asst-modal" }}>
      <div className="asst-modal-head">
        <div className="asst-modal-title">{step === 1 ? t("assistant.conn.addTitle") : t("assistant.conn.connectTitle")}</div>
        <button type="button" className="asst-x" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={17} />
        </button>
      </div>
      <div className="asst-modal-body">
        {step === 1 ? (
          <div className="asst-field">
            <label className="asst-label" htmlFor="asst-url1">
              {t("assistant.conn.byUrl")}
            </label>
            <div className="asst-keyrow">
              <input
                id="asst-url1"
                className="asst-input asst-mono"
                value={url1}
                placeholder="https://mcp.example.com/mcp"
                onChange={(e) => setUrl1(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && goStep2()}
                autoFocus
              />
              <button type="button" className="asst-btn" data-tone="primary" data-size="lg" onClick={goStep2}>
                {t("common.continue")}
              </button>
            </div>
            <div className="asst-row-sub">{t("assistant.conn.byUrlHint")}</div>
          </div>
        ) : (
          <div className="asst-form">
            <div className="asst-head">
              <Tile hue={hueFor(host)} size={40} font={11.5}>
                {monogram(shownName)}
              </Tile>
              <div className="flex1" style={{ minWidth: 0 }}>
                <div className="asst-card-name truncate" style={{ fontSize: 15 }}>
                  {shownName}
                </div>
                <div className="asst-row-sub">{t("assistant.conn.remote")}</div>
              </div>
            </div>
            <label className="asst-field">
              <span className="asst-label">{t("assistant.conn.name")}</span>
              <input className="asst-input" value={name} maxLength={80} placeholder={host || t("assistant.conn.namePh")} onChange={(e) => setName(e.currentTarget.value)} disabled={!!session} />
            </label>
            <label className="asst-field">
              <span className="asst-label">{t("assistant.conn.url")}</span>
              <input
                className="asst-input asst-mono"
                value={url}
                placeholder="https://mcp.example.com/mcp"
                data-error={!!error && !session}
                onChange={(e) => {
                  setUrl(e.currentTarget.value);
                  setError(null);
                }}
                disabled={!!session}
              />
            </label>
            <button type="button" className="asst-adv" onClick={() => setAdv((a) => !a)} aria-expanded={adv} disabled={!!session}>
              <span className="asst-acc-chev" data-open={adv}>
                <Icon name="chevron" size={15} />
              </span>
              {t("assistant.conn.advanced")}
            </button>
            {adv && (
              <div className="asst-adv-box">
                <div className="asst-row-sub">{t("assistant.conn.advancedHint")}</div>
                <label className="asst-field">
                  <span className="asst-label">Client ID</span>
                  <input className="asst-input asst-mono" value={cid} placeholder={t("assistant.conn.optional")} onChange={(e) => setCid(e.currentTarget.value)} disabled={!!session} />
                </label>
                <label className="asst-field">
                  <span className="asst-label">Client Secret</span>
                  <input
                    type="password"
                    className="asst-input asst-mono"
                    value={csec}
                    placeholder={t("assistant.conn.optional")}
                    autoComplete="off"
                    onChange={(e) => setCsec(e.currentTarget.value)}
                    disabled={!!session}
                  />
                </label>
              </div>
            )}
            {state === "waiting" && (
              <div className="asst-wait">
                <span className="asst-row-sub">{t("assistant.conn.waitingHint", { host: session?.host || host })}</span>
                {session?.authorize_url && (
                  <button type="button" className="asst-link" onClick={() => void openExternal(session.authorize_url!)}>
                    {t("assistant.conn.reopen")}
                  </button>
                )}
              </div>
            )}
            {state === "denied" && <FieldMsg tone="warn">{t("assistant.conn.denied")}</FieldMsg>}
            {state === "error" && <FieldMsg tone="warn">{session?.error || t("assistant.conn.failed")}</FieldMsg>}
            <button
              type="button"
              className="asst-btn asst-connect"
              data-tone="outline"
              data-size="lg"
              onClick={() => {
                if (state === "denied" || state === "error") {
                  cancelSession();
                  return;
                }
                void connect();
              }}
              disabled={busy || live || state === "ok"}
            >
              <Icon name={state === "ok" ? "okcircle" : "plug"} size={16} />
              {state === "denied" || state === "error" ? t("assistant.conn.retry") : btn}
            </button>
            {error && <FieldMsg tone="warn">{error}</FieldMsg>}
            {state === "ok" && session && (
              <div className="asst-field">
                <div className="asst-label">{t("assistant.conn.found", { n: session.tools.length })}</div>
                <div className="asst-row-sub">{t("assistant.conn.foundHint")}</div>
                <div className="asst-rows">
                  {session.tools.map((tool) => (
                    <div key={tool.name} className="asst-found">
                      <span className="flex1 asst-mono">{tool.name}</span>
                      <span className="asst-badge" data-v={tool.permission}>
                        {t(`assistant.conn.perm.${tool.permission}`)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {step === 2 && (
        <div className="asst-modal-foot">
          <button
            type="button"
            className="asst-text-btn"
            data-size="lg"
            onClick={() => {
              cancelSession();
              setError(null);
              setStep(1);
            }}
          >
            <Icon name="back" size={15} />
            {t("assistant.conn.other")}
          </button>
          <div className="flex1" />
          <button type="button" className="asst-btn" data-tone="primary" data-size="lg" disabled={state !== "ok" || saving} onClick={() => void save()}>
            {t("common.save")}
          </button>
        </div>
      )}
    </Modal>
  );
}
