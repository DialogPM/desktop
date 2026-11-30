// Settings → AI assistants (design "ChatApp Asistent AI", screens 3 and 4).
//
// Two columns like the design's screen 4: on the left the state card that leads to the general
// rules (screen 3), the Assistants / Models / Connectors tabs and their list; on the right the
// selected item. Everything here lives only on this computer (chat-core, local database).

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { PaneHeader } from "../../components/PaneHeader";
import { api } from "../../lib/api";
import { hueFor } from "../../lib/appearance";
import { useIsMobile } from "../../lib/hooks";
import type { Assistant, AssistantSettings, AssistantSource, Connector, ProviderConnection, ProviderKind } from "../../lib/types";
import { attempt, errorText, goBack } from "../../store/actions";
import { useApp } from "../../store/app";
import { AssistantEditor } from "./AssistantEditor";
import { ConnectorDetail, ConnectorWizard } from "./ConnectorViews";
import { DEFAULT_SETTINGS, newAssistant, permissionSummary, PROVIDERS, monogram, setupGap } from "./logic";
import { ProviderDetail, ProviderWizard } from "./ProviderViews";
import { RulesPanel } from "./RulesPanel";
import { applyAssistantSettings, useAssistant } from "./store";
import { Empty, NewRow, Seg, Tile } from "./ui";
import "./assistant.css";

type Tab = "assistants" | "providers" | "connectors";
const NEW = "__new";

export function AssistantSection() {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const profileName = useApp((s) => s.profile?.name ?? "");
  const settings = useAssistant((s) => s.settings);
  const [sources, setSources] = useState<AssistantSource[]>([]);
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [providers, setProviders] = useState<ProviderConnection[]>([]);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [tab, setTab] = useState<Tab>("assistants");
  // What the right column shows: the general rules or the selected item of the tab.
  const [detail, setDetail] = useState<"rules" | "item">("rules");
  // Phones show one column: the list, or the detail once something was opened.
  const [mobileDetail, setMobileDetail] = useState(false);
  const [selA, setSelA] = useState<string | null>(null);
  const [selP, setSelP] = useState<string | null>(null);
  const [selC, setSelC] = useState<string | null>(null);
  // Unsaved edits of assistants (NEW: one being created), kept across tab switches.
  const [drafts, setDrafts] = useState<Record<string, Assistant>>({});
  const [provWizard, setProvWizard] = useState<{ kind?: ProviderKind } | null>(null);
  const [connWizard, setConnWizard] = useState(false);

  const load = useCallback(async () => {
    try {
      const [st, src, as, ps, cs] = await Promise.all([
        api.assistantGetSettings(),
        api.assistantSourcesList(),
        api.assistantList(),
        api.assistantProvidersList(),
        api.assistantConnectorsList(),
      ]);
      applyAssistantSettings(st);
      setSources(src);
      setAssistants(as);
      setProviders(ps);
      setConnectors(cs);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const current = settings ?? DEFAULT_SETTINGS;
  const saveSettings = async (next: AssistantSettings) => {
    // Turning it on: the notice the other person gets first, in our language and with our name.
    if (next.enabled && !current.enabled) next = { ...next, notice_text: profileName ? t("assistant.noticeFallback", { name: profileName }) : t("assistant.noticeFallbackNoName") };
    // The line the other person gets when they ask for a human: set with the notice, and filled
    // on the next save when missing (settings from before the field existed).
    if (next.enabled && (!current.enabled || !next.handoff_text)) next = { ...next, handoff_text: t("assistant.handoffFallback") };
    applyAssistantSettings(next);
    const saved = await attempt(() => api.assistantSetSettings(next));
    applyAssistantSettings(saved ?? current);
  };

  const gap = loaded ? setupGap(assistants, providers) : null;
  const open = (nextTab: Tab, select?: () => void) => {
    setTab(nextTab);
    setDetail("item");
    select?.();
    if (mobile) setMobileDetail(true);
  };
  const openRules = () => {
    setDetail("rules");
    if (mobile) setMobileDetail(true);
  };

  // --- assistants ------------------------------------------------------------
  const listed = useMemo(() => (drafts[NEW] ? [...assistants, drafts[NEW]] : assistants), [assistants, drafts]);
  const curA = selA === NEW ? (drafts[NEW] ? NEW : null) : (assistants.find((a) => a.id === selA)?.id ?? assistants[0]?.id ?? (drafts[NEW] ? NEW : null));
  const createAssistant = () => {
    const a = newAssistant(t("assistant.ed.newName"), profileName ? t("assistant.ed.defaultPrompt", { name: profileName }) : t("assistant.ed.defaultPromptNoName"), providers);
    setDrafts((d) => ({ ...d, [NEW]: a }));
    open("assistants", () => setSelA(NEW));
  };
  const onSaved = (key: string, a: Assistant) => {
    setAssistants((list) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]));
    setDrafts((d) => {
      const rest = { ...d };
      delete rest[key];
      return rest;
    });
    setSelA(a.id);
  };
  const onDeleted = (key: string) => {
    setAssistants((list) => list.filter((x) => x.id !== key));
    setDrafts((d) => {
      const rest = { ...d };
      delete rest[key];
      return rest;
    });
    setSelA(null);
    if (mobile) setMobileDetail(false);
  };

  // --- providers / connectors ------------------------------------------------
  const curP = providers.find((p) => p.id === selP) ?? providers[0] ?? null;
  const curC = connectors.find((c) => c.id === selC) ?? connectors[0] ?? null;
  // A connector's "assistants with access" changes saved assistants right away.
  const patchAssistant = (a: Assistant) => {
    setAssistants((list) => list.map((x) => (x.id === a.id ? a : x)));
    setDrafts((d) => (d[a.id] ? { ...d, [a.id]: { ...d[a.id], connector_ids: a.connector_ids } } : d));
  };

  // --- left column -----------------------------------------------------------
  const whenLabel = t(`assistant.rules.when.${current.when}`);
  const statusCard = (
    <button type="button" className="asst-status" data-on={current.enabled} data-active={!mobile && detail === "rules"} onClick={openRules}>
      <Icon name="spark" size={17} />
      <div className="flex1">
        <div className="asst-status-title">{current.enabled ? t("assistant.status.on") : t("assistant.status.off")}</div>
        <div className="asst-status-sub">
          {t("assistant.rules.title")} · {current.enabled ? (gap ? t("assistant.status.incomplete") : whenLabel) : t("assistant.status.offSub")}
        </div>
      </div>
      <Icon name="chevron" size={16} />
    </button>
  );

  let items: React.ReactNode;
  if (tab === "assistants") {
    items = (
      <>
        {listed.map((a) => {
          const key = a.id || NEW;
          const shown = drafts[key] ?? a;
          return (
            <button
              key={key}
              type="button"
              className="asst-item"
              data-active={!mobile && detail === "item" && key === curA}
              onClick={() => open("assistants", () => setSelA(key))}
            >
              <Tile hue={hueFor(key)} size={40}>
                <Icon name="spark" size={19} />
              </Tile>
              <div className="flex1" style={{ minWidth: 0 }}>
                <div className="asst-item-name truncate">{shown.name || t("assistant.ed.unnamed")}</div>
                <div className="asst-item-sub asst-mono truncate">{shown.model_id ?? t("assistant.ed.noModel")}</div>
              </div>
              <span className="asst-dot" data-on={shown.active && !!a.id} />
            </button>
          );
        })}
        <NewRow label={t("assistant.ed.new")} onClick={createAssistant} />
      </>
    );
  } else if (tab === "providers") {
    items = (
      <>
        {providers.map((p) => (
          <button key={p.id} type="button" className="asst-item" data-active={!mobile && detail === "item" && p.id === curP?.id} onClick={() => open("providers", () => setSelP(p.id))}>
            <Tile hue={PROVIDERS[p.kind].hue}>{PROVIDERS[p.kind].mono}</Tile>
            <div className="flex1" style={{ minWidth: 0 }}>
              <div className="asst-item-name truncate">{p.label}</div>
              <div className="asst-item-sub">{t("assistant.prov.modelsCount", { count: p.enabled_models.length })}</div>
            </div>
            <span className="asst-dot" data-on />
          </button>
        ))}
        <NewRow label={t("assistant.prov.add")} onClick={() => setProvWizard({})} />
      </>
    );
  } else {
    items = (
      <>
        {connectors.map((c) => (
          <button key={c.id} type="button" className="asst-item" data-active={!mobile && detail === "item" && c.id === curC?.id} onClick={() => open("connectors", () => setSelC(c.id))}>
            <Tile hue={hueFor(c.host)} font={11.5}>
              {monogram(c.name)}
            </Tile>
            <div className="flex1" style={{ minWidth: 0 }}>
              <div className="asst-item-name truncate">{c.name}</div>
              <div className="asst-item-sub truncate">{permissionSummary(c.tools, t)}</div>
            </div>
          </button>
        ))}
        <NewRow label={t("assistant.conn.add")} onClick={() => setConnWizard(true)} />
      </>
    );
  }

  const list = (
    <div className="asst-list">
      {statusCard}
      <div style={{ margin: "0 14px 12px" }}>
        <Seg
          value={tab}
          label={t("settings.assistant.title")}
          onChange={(v) => {
            setTab(v);
            if (!mobile) setDetail("item");
          }}
          options={[
            { value: "assistants", label: t("assistant.tabs.assistants") },
            { value: "providers", label: t("assistant.tabs.providers") },
            { value: "connectors", label: t("assistant.tabs.connectors") },
          ]}
        />
      </div>
      <div className="asst-items">{items}</div>
    </div>
  );

  // --- right column ----------------------------------------------------------
  let detailView: React.ReactNode;
  if (detail === "rules") {
    detailView = (
      <RulesPanel
        settings={current}
        onChange={(s) => void saveSettings(s)}
        sources={sources}
        onSources={setSources}
        gap={gap}
        onGo={(where) => {
          if (where === "provider") {
            open("providers");
            if (providers.length === 0) setProvWizard({});
          } else if (assistants.length === 0 && !drafts[NEW]) createAssistant();
          else open("assistants");
        }}
      />
    );
  } else if (tab === "assistants") {
    const key = curA;
    const base = key === NEW ? drafts[NEW] : assistants.find((a) => a.id === key);
    if (key && base) {
      detailView = (
        <AssistantEditor
          key={key}
          draft={drafts[key] ?? base}
          saved={key === NEW ? null : base}
          onChange={(a) => setDrafts((d) => ({ ...d, [key]: a }))}
          onSaved={(a) => onSaved(key, a)}
          onDeleted={() => onDeleted(key)}
          providers={providers}
          sources={sources}
          onSources={setSources}
          connectors={connectors}
          onAddKey={() => {
            open("providers");
            setProvWizard({});
          }}
          onOpenConnector={(id) => open("connectors", () => setSelC(id))}
          onNewConnector={() => {
            open("connectors");
            setConnWizard(true);
          }}
        />
      );
    } else {
      detailView = (
        <Empty icon="spark" title={t("assistant.ed.emptyTitle")} body={t("assistant.ed.emptyBody")} action={t("assistant.ed.new")} onAction={createAssistant} />
      );
    }
  } else if (tab === "providers") {
    detailView = curP ? (
      <ProviderDetail
        key={curP.id}
        provider={curP}
        onChange={(p) => setProviders((list) => list.map((x) => (x.id === p.id ? p : x)))}
        onRemoved={() => {
          setProviders((list) => list.filter((x) => x.id !== curP.id));
          setSelP(null);
          if (mobile) setMobileDetail(false);
        }}
      />
    ) : (
      <Empty icon="plug" title={t("assistant.prov.emptyTitle")} body={t("assistant.prov.emptyBody")} action={t("assistant.prov.add")} onAction={() => setProvWizard({})} />
    );
  } else {
    detailView = curC ? (
      <ConnectorDetail
        key={curC.id}
        connector={curC}
        assistants={assistants}
        onChange={(c) => setConnectors((list) => list.map((x) => (x.id === c.id ? c : x)))}
        onAssistant={patchAssistant}
        onRemoved={() => {
          setConnectors((list) => list.filter((x) => x.id !== curC.id));
          setAssistants((list) => list.map((a) => ({ ...a, connector_ids: a.connector_ids.filter((id) => id !== curC.id) })));
          setSelC(null);
          if (mobile) setMobileDetail(false);
        }}
      />
    ) : (
      <Empty icon="plug" title={t("assistant.conn.emptyTitle")} body={t("assistant.conn.emptyBody")} action={t("assistant.conn.add")} onAction={() => setConnWizard(true)} />
    );
  }

  let body: React.ReactNode;
  if (error) {
    body = (
      <div className="asst-empty">
        <div className="hint">{error}</div>
      </div>
    );
  } else if (mobile) {
    body = mobileDetail ? <div className="asst-detail">{detailView}</div> : list;
  } else {
    body = (
      <>
        {list}
        <div className="asst-detail">{loaded && detailView}</div>
      </>
    );
  }

  const mobileTitle = detail === "rules" ? t("assistant.rules.title") : t(`assistant.tabs.${tab}`);
  return (
    <>
      <PaneHeader title={mobile && mobileDetail ? mobileTitle : t("settings.assistant.title")} onBack={mobile ? (mobileDetail ? () => setMobileDetail(false) : goBack) : undefined} />
      <div className="asst">{body}</div>
      {provWizard && (
        <ProviderWizard
          providers={providers}
          initialKind={provWizard.kind}
          onClose={() => setProvWizard(null)}
          onSaved={(p) => {
            setProviders((list) => [...list, p]);
            setProvWizard(null);
            open("providers", () => setSelP(p.id));
          }}
        />
      )}
      {connWizard && (
        <ConnectorWizard
          onClose={() => setConnWizard(false)}
          onSaved={(c) => {
            setConnectors((list) => [...list, c]);
            setConnWizard(false);
            open("connectors", () => setSelC(c.id));
          }}
        />
      )}
    </>
  );
}
