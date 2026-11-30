// One assistant (design screen 4, tab "Assistants"): name, active, model, and an accordion with
// one row open at a time (instructions, sources, tools, behaviour), plus the test panel.

import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "../../components/Field";
import { Icon, type IconName } from "../../components/Icon";
import { api } from "../../lib/api";
import { hueFor } from "../../lib/appearance";
import type { Assistant, AssistantTestMessage, Connector, ProviderConnection, AssistantSource } from "../../lib/types";
import { attempt, errorText } from "../../store/actions";
import { ContactPicker } from "../chats/ContactPicker";
import { DocResults, UploadButton } from "./DocUpload";
import { useDocUpload } from "./useDocUpload";
import { behaviourSummary, hasUsableModel, modelOptions, monogram, permissionSummary, sameAssistant } from "./logic";
import { Seg, Tile } from "./ui";

type Row = "prompt" | "src" | "tools" | "beh";

export function AssistantEditor({
  draft: ed,
  saved,
  onChange,
  onSaved,
  onDeleted,
  providers,
  sources,
  onSources,
  connectors,
  onAddKey,
  onOpenConnector,
  onNewConnector,
}: {
  draft: Assistant;
  /** null while it was never saved. */
  saved: Assistant | null;
  onChange: (a: Assistant) => void;
  onSaved: (a: Assistant) => void;
  onDeleted: () => void;
  providers: ProviderConnection[];
  sources: AssistantSource[];
  /** The sources list changed here (documents uploaded from the editor). */
  onSources: (list: AssistantSource[]) => void;
  connectors: Connector[];
  onAddKey: () => void;
  onOpenConnector: (id: string) => void;
  onNewConnector: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Row | null>("prompt");
  const [testOpen, setTestOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const dirty = !saved || !sameAssistant(ed, saved);
  const patch = (p: Partial<Assistant>) => onChange({ ...ed, ...p });
  // The draft as it is when an upload ends (the user may keep editing meanwhile).
  const latest = useRef(ed);
  useEffect(() => {
    latest.current = ed;
  }, [ed]);
  const upload = useDocUpload(sources, (list, uploaded) => {
    onSources(list);
    const cur = latest.current;
    const ids = [...cur.source_ids, ...uploaded.map((s) => s.id).filter((id) => !cur.source_ids.includes(id))];
    if (ids.length !== cur.source_ids.length) onChange({ ...cur, source_ids: ids });
  });

  const opts = modelOptions(providers);
  const value = ed.connection_id && ed.model_id ? `${ed.connection_id}/${ed.model_id}` : "";
  const usable = hasUsableModel(ed, providers);

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    const a = await attempt(() => api.assistantSave(ed));
    setSaving(false);
    if (a) onSaved(a);
  };
  const remove = () => {
    if (!saved) {
      onDeleted();
      return;
    }
    modals.openConfirmModal({
      title: t("assistant.ed.deleteTitle", { name: ed.name }),
      children: (
        <Text size="sm" c="dimmed">
          {t("assistant.ed.deleteBody")}
        </Text>
      ),
      labels: { confirm: t("assistant.ed.delete"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () =>
        void (async () => {
          const ok = await attempt(async () => {
            await api.assistantDelete({ id: saved.id });
            return true;
          });
          if (ok) onDeleted();
        })(),
    });
  };

  const toggle = (r: Row) => setOpen((o) => (o === r ? null : r));
  const firstLine = ed.prompt.split("\n").find((l) => l.trim()) ?? "";
  const attached = connectors.filter((c) => ed.connector_ids.includes(c.id));
  const free = connectors.filter((c) => !ed.connector_ids.includes(c.id));
  const chosenSources = sources.filter((s) => ed.source_ids.includes(s.id)).length;

  return (
    <div className="asst-ed">
      <div className="asst-ed-head">
        <input
          className="asst-name-input"
          value={ed.name}
          onChange={(e) => patch({ name: e.currentTarget.value })}
          aria-label={t("assistant.ed.name")}
          placeholder={t("assistant.ed.unnamed")}
          maxLength={80}
        />
        <button type="button" className="asst-active" role="switch" aria-checked={ed.active} onClick={() => patch({ active: !ed.active })}>
          <span className="asst-active-label">{ed.active ? t("assistant.ed.active") : t("assistant.ed.inactive")}</span>
          <Switch on={ed.active} />
        </button>
        <button type="button" className="asst-btn" data-tone={testOpen ? "ai" : undefined} onClick={() => setTestOpen((o) => !o)} aria-pressed={testOpen}>
          <Icon name="spark" size={15} />
          <span className="asst-hide-narrow">{t("assistant.ed.test")}</span>
        </button>
        <button type="button" className="asst-btn" data-tone="primary" onClick={() => void save()} disabled={saving || !ed.name.trim()}>
          {dirty ? t("common.save") : t("assistant.ed.saved")}
        </button>
      </div>
      <div className="asst-ed-body">
        <div className="asst-scroll">
          <div className="asst-ed-inner">
            <div className="asst-field">
              <label className="asst-label" htmlFor="asst-model">
                {t("assistant.ed.model")}
              </label>
              <select
                id="asst-model"
                className="asst-input asst-select"
                value={value}
                onChange={(e) => {
                  const o = opts.find((x) => x.value === e.currentTarget.value);
                  patch({ connection_id: o?.connection_id ?? null, model_id: o?.model_id ?? null });
                }}
              >
                {!usable && <option value={value}>{ed.model_id ? t("assistant.ed.modelMissing", { model: ed.model_id }) : t("assistant.ed.chooseModel")}</option>}
                {opts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {!usable && (
                <div className="asst-msg" data-tone="warn">
                  <Icon name="alert" size={15} />
                  <span>{opts.length ? (ed.model_id ? t("assistant.ed.providerMissing") : t("assistant.ed.pickModel")) : t("assistant.ed.noProviders")}</span>
                  {!(opts.length && !ed.model_id) && (
                    <button type="button" className="asst-link" onClick={onAddKey}>
                      {t("assistant.ed.addKey")}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="asst-acc">
              <AccRow icon="edit" title={t("assistant.ed.prompt")} summary={open === "prompt" ? "" : firstLine} wide open={open === "prompt"} onToggle={() => toggle("prompt")}>
                <div className="asst-row-sub">{t("assistant.ed.promptHint")}</div>
                <textarea className="asst-input asst-textarea" value={ed.prompt} onChange={(e) => patch({ prompt: e.currentTarget.value })} aria-label={t("assistant.ed.prompt")} />
              </AccRow>

              <AccRow icon="book" title={t("assistant.ed.sources")} summary={t("assistant.ed.sourcesSum", { n: chosenSources, total: sources.length })} open={open === "src"} onToggle={() => toggle("src")}>
                <div className="asst-docs" data-drag={upload.dragging} {...upload.dropProps}>
                  {sources.length ? (
                    <div className="asst-chips">
                      {sources.map((s) => {
                        const on = ed.source_ids.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            className="asst-chip"
                            data-on={on}
                            aria-pressed={on}
                            onClick={() => patch({ source_ids: on ? ed.source_ids.filter((x) => x !== s.id) : [...ed.source_ids, s.id] })}
                          >
                            <Icon name={on ? "check" : "plus"} size={14} />
                            {s.name}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="asst-muted">{t("assistant.src.emptyHint")}</div>
                  )}
                  {upload.picker}
                  <div className="asst-pick">
                    <UploadButton onClick={upload.pick} busy={upload.busy} dashed />
                  </div>
                  <DocResults results={upload.results} />
                </div>
              </AccRow>

              <AccRow
                icon="plug"
                title={t("assistant.ed.tools")}
                summary={attached.length ? t("assistant.ed.toolsSum", { count: attached.length }) : t("assistant.ed.toolsNone")}
                open={open === "tools"}
                onToggle={() => toggle("tools")}
              >
                {attached.map((c) => (
                  <div key={c.id} className="asst-tool">
                    <Tile hue={hueFor(c.host)} size={32} radius={9} font={10.5}>
                      {monogram(c.name)}
                    </Tile>
                    <div className="flex1" style={{ minWidth: 0 }}>
                      <div className="asst-tool-name truncate">{c.name}</div>
                      <div className="asst-row-sub truncate">{permissionSummary(c.tools, t)}</div>
                    </div>
                    <button type="button" className="asst-icon-btn" title={t("assistant.ed.permissions")} aria-label={t("assistant.ed.permissions")} onClick={() => onOpenConnector(c.id)}>
                      <Icon name="gear" size={16} />
                    </button>
                    <button
                      type="button"
                      className="asst-icon-btn"
                      title={t("common.remove")}
                      aria-label={t("common.remove")}
                      onClick={() => patch({ connector_ids: ed.connector_ids.filter((x) => x !== c.id) })}
                    >
                      <Icon name="x" size={16} />
                    </button>
                  </div>
                ))}
                {attached.length === 0 && <div className="asst-muted">{t("assistant.ed.noTools")}</div>}
                <ConnectorPick
                  open={pickOpen}
                  onOpen={setPickOpen}
                  free={free}
                  onPick={(id) => {
                    patch({ connector_ids: [...ed.connector_ids, id] });
                    setPickOpen(false);
                  }}
                  onNew={() => {
                    setPickOpen(false);
                    onNewConnector();
                  }}
                />
              </AccRow>

              <AccRow
                icon="gear"
                title={t("assistant.ed.behaviour")}
                summary={behaviourSummary(ed.style, ed.scope, ed.scope_account_ids.length, t)}
                open={open === "beh"}
                onToggle={() => toggle("beh")}
              >
                <div className="asst-sublabel">{t("assistant.ed.styleTitle")}</div>
                <Seg
                  value={ed.style}
                  small
                  label={t("assistant.ed.styleTitle")}
                  onChange={(style) => patch({ style })}
                  options={[
                    { value: "precise", label: t("assistant.ed.style.precise") },
                    { value: "balanced", label: t("assistant.ed.style.balanced") },
                    { value: "creative", label: t("assistant.ed.style.creative") },
                  ]}
                />
                <div className="asst-sublabel" style={{ marginTop: 4 }}>
                  {t("assistant.ed.scopeTitle")}
                </div>
                <Seg
                  value={ed.scope}
                  small
                  label={t("assistant.ed.scopeTitle")}
                  onChange={(scope) => patch({ scope })}
                  options={[
                    { value: "all", label: t("assistant.ed.scope.all") },
                    { value: "only", label: t("assistant.ed.scope.only") },
                    { value: "except", label: t("assistant.ed.scope.except") },
                  ]}
                />
                {ed.scope !== "all" && (
                  <div className="asst-people">
                    <div className="asst-row-sub">{t(ed.scope === "only" ? "assistant.ed.peopleOnly" : "assistant.ed.peopleExcept")}</div>
                    <ContactPicker selected={ed.scope_account_ids} onChange={(ids) => patch({ scope_account_ids: ids })} height={240} includeChats />
                  </div>
                )}
              </AccRow>
            </div>

            <button type="button" className="asst-danger-link" onClick={remove}>
              <Icon name="trash" size={15} />
              {saved ? t("assistant.ed.delete") : t("assistant.ed.discard")}
            </button>
          </div>
        </div>
        {testOpen && <TestPanel assistant={ed} label={opts.find((o) => o.value === value)?.model_id ?? ed.model_id ?? ""} onClose={() => setTestOpen(false)} />}
      </div>
    </div>
  );
}

function AccRow({
  icon,
  title,
  summary,
  wide,
  open,
  onToggle,
  children,
}: {
  icon: IconName;
  title: string;
  summary: string;
  /** The summary takes the free width (the prompt's first line). */
  wide?: boolean;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="asst-acc-row">
      <button type="button" className="asst-acc-head" aria-expanded={open} onClick={onToggle}>
        <span className="asst-acc-icon">
          <Icon name={icon} size={19} />
        </span>
        <span className="asst-acc-title" data-wide={!!wide}>
          {title}
        </span>
        <span className="asst-acc-sum" data-wide={!!wide}>
          {summary}
        </span>
        <span className="asst-acc-chev" data-open={open}>
          <Icon name="chevron" size={17} />
        </span>
      </button>
      {open && <div className="asst-acc-body">{children}</div>}
    </div>
  );
}

/** "+ Add connector": the connectors not attached yet, then "New connector…". */
function ConnectorPick({ open, onOpen, free, onPick, onNew }: { open: boolean; onOpen: (o: boolean) => void; free: Connector[]; onPick: (id: string) => void; onNew: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, onOpen]);
  return (
    <div className="asst-pick" ref={ref}>
      <button type="button" className="asst-dashed" onClick={() => onOpen(!open)} aria-expanded={open}>
        <Icon name="plus" size={15} />
        {t("assistant.conn.add")}
      </button>
      {open && (
        <div className="asst-pop" role="menu">
          {free.map((c) => (
            <button key={c.id} type="button" className="asst-pop-item" role="menuitem" onClick={() => onPick(c.id)}>
              <Tile hue={hueFor(c.host)} size={30} radius={8} font={10}>
                {monogram(c.name)}
              </Tile>
              <span className="flex1 truncate">{c.name}</span>
            </button>
          ))}
          {free.length === 0 && <div className="asst-pop-empty">{t("assistant.ed.allAttached")}</div>}
          <div className="asst-pop-sep" />
          <button type="button" className="asst-pop-item" data-accent role="menuitem" onClick={onNew}>
            <span style={{ width: 30, display: "flex", justifyContent: "center" }}>
              <Icon name="plug" size={16} />
            </span>
            {t("assistant.ed.newConnector")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Chat with the current (unsaved) prompt and model; nothing is sent to anyone. */
function TestPanel({ assistant, label, onClose }: { assistant: Assistant; label: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [msgs, setMsgs] = useState<(AssistantTestMessage & { error?: boolean })[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [msgs, busy]);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    const history = [...msgs.filter((m) => !m.error), { role: "user" as const, text }];
    setMsgs((m) => [...m, { role: "user", text }]);
    setDraft("");
    setBusy(true);
    try {
      const r = await api.assistantTest({ assistant, messages: history.map(({ role, text: x }) => ({ role, text: x })) });
      setMsgs((m) => [...m, { role: "assistant", text: r.text }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", text: errorText(e), error: true }]);
    }
    setBusy(false);
  };

  return (
    <div className="asst-test">
      <div className="asst-test-head">
        <span style={{ color: "var(--ai-ink)", display: "flex" }}>
          <Icon name="spark" size={16} />
        </span>
        <span className="flex1">{t("assistant.ed.test")}</span>
        <button type="button" className="asst-text-btn" onClick={() => setMsgs([])}>
          {t("assistant.ed.testClear")}
        </button>
        <button type="button" className="asst-icon-btn asst-test-close" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="asst-test-msgs">
        {msgs.length === 0 && <div className="asst-muted" style={{ textAlign: "center", padding: "12px 4px" }}>{t("assistant.ed.testHint")}</div>}
        {msgs.map((m, i) => (
          <div key={i} className="asst-test-msg" data-me={m.role === "user"} data-error={!!m.error}>
            {m.text}
          </div>
        ))}
        {busy && <div className="asst-test-typing">{t("assistant.ed.testTyping")}</div>}
        <div ref={end} />
      </div>
      <div className="asst-test-input">
        <input
          className="asst-input"
          value={draft}
          placeholder={t("assistant.ed.testPh")}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && void send()}
          aria-label={t("assistant.ed.testPh")}
        />
        <button type="button" className="asst-send" onClick={() => void send()} disabled={!draft.trim() || busy} aria-label={t("composer.send")}>
          <Icon name="send" size={15} />
        </button>
      </div>
      <div className="asst-test-model">{label}</div>
    </div>
  );
}

