// General rules of the assistant (design "ChatApp Asistent AI", screen 3), adapted to a
// personal assistant: when it answers, tone, what it knows, when it asks for you, plus the
// working hours, strangers and limits. Every change is saved at once (no save button).

import { modals } from "@mantine/modals";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { useLocale } from "../../lib/hooks";
import type { AssistantSettings, AssistantSource } from "../../lib/types";
import { attempt } from "../../store/actions";
import { DocResults, UploadButton } from "./DocUpload";
import { docError, readDocument, useDocUpload } from "./useDocUpload";
import { clampInt, DOC_ACCEPT, looksMarkdown, scheduleSummary, shortDate, SOURCE_MAX, updatedWhen, validTime, weekdayNames } from "./logic";
import { Note, Seg } from "./ui";

export function RulesPanel({
  settings: s,
  onChange,
  sources,
  onSources,
  gap,
  onGo,
}: {
  settings: AssistantSettings;
  onChange: (s: AssistantSettings) => void;
  sources: AssistantSource[];
  onSources: (list: AssistantSource[]) => void;
  gap: "provider" | "assistant" | null;
  onGo: (where: "provider" | "assistant") => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const set = (patch: Partial<AssistantSettings>) => onChange({ ...s, ...patch });
  const summary = scheduleSummary(s.schedule, locale);

  const whenOpts: { k: AssistantSettings["when"]; label: string; sub: string }[] = [
    { k: "always", label: t("assistant.rules.when.always"), sub: t("assistant.rules.whenSub.always") },
    { k: "off_hours", label: t("assistant.rules.when.off_hours"), sub: summary ? t("assistant.rules.whenSub.off_hours", { schedule: summary }) : t("assistant.rules.noSchedule") },
    { k: "late", label: t("assistant.rules.lateLabel", { count: s.late_minutes }), sub: t("assistant.rules.whenSub.late") },
  ];
  const rules: { k: keyof AssistantSettings["escalate"]; label: string }[] = [
    { k: "ask", label: t("assistant.rules.escalate.ask") },
    { k: "pay", label: t("assistant.rules.escalate.pay") },
    { k: "complaint", label: t("assistant.rules.escalate.complaint") },
    { k: "unsure", label: t("assistant.rules.escalate.unsure") },
  ];

  const upload = useDocUpload(sources, (list) => onSources(list));
  const sourceMeta = (src: AssistantSource) => {
    const when = updatedWhen(src.updated_at);
    const updated =
      when === "today" ? t("assistant.src.updatedToday") : when === "yesterday" ? t("assistant.src.updatedYesterday") : t("assistant.src.updatedOn", { date: shortDate(src.updated_at, locale) });
    return t("assistant.src.meta", { n: src.text.length.toLocaleString(locale), updated });
  };

  const editSource = (src: AssistantSource | null) => {
    const id = modals.open({
      title: src ? t("assistant.src.editTitle") : t("assistant.src.addTitle"),
      size: 620,
      children: (
        <SourceForm
          source={src}
          onDone={(list) => {
            onSources(list);
            modals.close(id);
          }}
          sources={sources}
        />
      ),
    });
  };

  return (
    <div className="asst-scroll">
      <div className="asst-rules">
        <div className="asst-rules-head">
          <span className="asst-rules-icon">
            <Icon name="spark" size={24} />
          </span>
          <div className="flex1">
            <div className="asst-rules-title">{t("assistant.rules.heading")}</div>
            <div className="asst-rules-sub">{t("assistant.rules.sub")}</div>
          </div>
          <button type="button" className="asst-switch-btn" role="switch" aria-checked={s.enabled} aria-label={t("assistant.rules.heading")} onClick={() => set({ enabled: !s.enabled })}>
            <Switch on={s.enabled} />
          </button>
        </div>
        <Note>{t("assistant.rules.localOnly")}</Note>
        {s.enabled && gap && (
          <div className="asst-gap" role="status">
            <Icon name="alert" size={15} />
            <span className="flex1">{t(gap === "provider" ? "assistant.rules.gapProvider" : "assistant.rules.gapAssistant")}</span>
            <button type="button" className="asst-link" onClick={() => onGo(gap)}>
              {t(gap === "provider" ? "assistant.rules.gapProviderGo" : "assistant.rules.gapAssistantGo")}
            </button>
          </div>
        )}

        <section className="asst-block">
          <div className="asst-label">{t("assistant.rules.whenTitle")}</div>
          <div className="asst-rows">
            {whenOpts.map((o) => (
              <button key={o.k} type="button" className="asst-radio" role="radio" aria-checked={s.when === o.k} data-on={s.when === o.k} onClick={() => set({ when: o.k })}>
                <span className="asst-radio-dot">
                  <span />
                </span>
                <div className="flex1">
                  <div className="asst-row-title">{o.label}</div>
                  <div className="asst-row-sub">{o.sub}</div>
                </div>
              </button>
            ))}
          </div>
          {s.when === "off_hours" && <ScheduleEditor settings={s} onChange={set} />}
          {s.when === "late" && (
            <label className="asst-inline">
              {t("assistant.rules.lateMinutes")}
              <NumberInput value={s.late_minutes} min={1} max={240} onCommit={(v) => set({ late_minutes: v })} />
            </label>
          )}
        </section>

        <section className="asst-block">
          <div className="asst-label">{t("assistant.rules.tone")}</div>
          <Seg
            value={s.tone}
            label={t("assistant.rules.tone")}
            onChange={(tone) => set({ tone })}
            options={[
              { value: "friendly", label: t("assistant.rules.tones.friendly") },
              { value: "formal", label: t("assistant.rules.tones.formal") },
              { value: "short", label: t("assistant.rules.tones.short") },
            ]}
          />
        </section>

        <section className="asst-block asst-docs" data-drag={upload.dragging} {...upload.dropProps}>
          <div className="asst-label-row">
            <div className="asst-label">{t("assistant.rules.knows")}</div>
            {sources.length > 0 && (
              <div className="asst-label-actions">
                <UploadButton onClick={upload.pick} busy={upload.busy} />
                <button type="button" className="asst-link-add" onClick={() => editSource(null)}>
                  <Icon name="plus" size={14} />
                  {t("assistant.src.add")}
                </button>
              </div>
            )}
          </div>
          {upload.picker}
          {sources.map((src) => (
            <button key={src.id} type="button" className="asst-source" onClick={() => editSource(src)}>
              <span className="asst-source-icon">
                <Icon name="file" size={17} />
              </span>
              <div className="flex1" style={{ minWidth: 0 }}>
                <div className="asst-source-name truncate">{src.name}</div>
                <div className="asst-row-sub">{sourceMeta(src)}</div>
              </div>
              <Icon name="edit" size={15} />
            </button>
          ))}
          {sources.length === 0 && (
            <div className="asst-docs-empty">
              <div className="asst-muted">{t("assistant.src.emptyHint")}</div>
              <div className="asst-docs-empty-actions">
                <UploadButton onClick={upload.pick} busy={upload.busy} dashed />
                <button type="button" className="asst-dashed" onClick={() => editSource(null)}>
                  <Icon name="edit" size={14} />
                  {t("assistant.src.add")}
                </button>
              </div>
            </div>
          )}
          <DocResults results={upload.results} />
          <div className="asst-row-sub">{t("assistant.src.privacy")}</div>
        </section>

        <section className="asst-block">
          <div className="asst-label">{t("assistant.rules.escalateTitle")}</div>
          <div className="asst-rows">
            {rules.map((r) => (
              <button
                key={r.k}
                type="button"
                className="asst-switch-row"
                role="switch"
                aria-checked={s.escalate[r.k]}
                onClick={() => set({ escalate: { ...s.escalate, [r.k]: !s.escalate[r.k] } })}
              >
                <span className="flex1">{r.label}</span>
                <Switch on={s.escalate[r.k]} />
              </button>
            ))}
          </div>
        </section>

        <section className="asst-block">
          <div className="asst-label">{t("assistant.rules.strangersTitle")}</div>
          <div className="asst-rows asst-rows-toggle">
            <ToggleRow label={t("assistant.rules.strangers")} sub={t("assistant.rules.strangersSub")} on={s.answer_unknown} onToggle={() => set({ answer_unknown: !s.answer_unknown })} />
          </div>
        </section>

        <section className="asst-block">
          <div className="asst-label">{t("assistant.rules.limitsTitle")}</div>
          <div className="asst-rows">
            <label className="asst-limit">
              <span className="flex1">{t("assistant.rules.limitHour")}</span>
              <NumberInput value={s.limit_per_hour} min={1} max={1000} onCommit={(v) => set({ limit_per_hour: v })} />
            </label>
            <label className="asst-limit">
              <span className="flex1">{t("assistant.rules.limitConv")}</span>
              <NumberInput value={s.limit_per_conversation_hour} min={1} max={1000} onCommit={(v) => set({ limit_per_conversation_hour: v })} />
            </label>
            <label className="asst-limit">
              <span className="flex1">
                {t("assistant.rules.handback")}
                <span className="asst-row-sub" style={{ display: "block" }}>
                  {t("assistant.rules.handbackSub")}
                </span>
              </span>
              <NumberInput value={s.handback_minutes} min={0} max={10_080} onCommit={(v) => set({ handback_minutes: v })} />
              <span className="asst-unit">{t("assistant.rules.minutes")}</span>
            </label>
          </div>
        </section>

        <Note tone="ai">{t("assistant.rules.fixedNote")}</Note>
      </div>
    </div>
  );
}

/** Working days (chips, Monday first) and hours, under "Outside working hours". */
function ScheduleEditor({ settings: s, onChange }: { settings: AssistantSettings; onChange: (p: Partial<AssistantSettings>) => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const names = weekdayNames(locale, "narrow");
  const long = weekdayNames(locale, "short");
  const setTime = (k: "start" | "end", v: string) => {
    if (validTime(v)) onChange({ schedule: { ...s.schedule, [k]: v } });
  };
  return (
    <div className="asst-schedule">
      <div className="asst-row-sub">{t("assistant.rules.scheduleHint")}</div>
      <div className="asst-days" role="group" aria-label={t("assistant.rules.scheduleDays")}>
        {names.map((n, i) => (
          <button
            key={i}
            type="button"
            className="asst-day"
            data-on={s.schedule.days[i]}
            aria-pressed={s.schedule.days[i]}
            aria-label={long[i]}
            title={long[i]}
            onClick={() => onChange({ schedule: { ...s.schedule, days: s.schedule.days.map((d, j) => (j === i ? !d : d)) } })}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="asst-times">
        <label>
          {t("assistant.rules.from")}
          <input type="time" className="asst-input asst-time" value={s.schedule.start} onChange={(e) => setTime("start", e.currentTarget.value)} />
        </label>
        <label>
          {t("assistant.rules.to")}
          <input type="time" className="asst-input asst-time" value={s.schedule.end} onChange={(e) => setTime("end", e.currentTarget.value)} />
        </label>
      </div>
    </div>
  );
}

/** A number saved when it loses focus or on Enter (not on every key). */
function NumberInput({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(String(value));
  }
  const commit = () => {
    const v = clampInt(text, min, max, value);
    setText(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <input
      className="asst-input asst-num"
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={text}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

/** Add / edit / delete a knowledge source (plain text or Markdown, typed or read from a file). */
function SourceForm({ source, sources, onDone }: { source: AssistantSource | null; sources: AssistantSource[]; onDone: (list: AssistantSource[]) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(source?.name ?? "");
  const [text, setText] = useState(source?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [fileMsg, setFileMsg] = useState("");
  const [fromMd, setFromMd] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const mono = fromMd || looksMarkdown(text);
  const loadFile = async (f: File | undefined) => {
    if (!f) return;
    const c = await readDocument(f, []);
    if (!c.ok) {
      setFileMsg(docError(c.reason, f.name, (k, o) => t(k, o)));
      return;
    }
    setFileMsg("");
    setText(c.text);
    setFromMd(/\.(md|markdown|mdx)$/i.test(f.name));
    if (!name.trim()) setName(c.name);
  };
  const can = name.trim().length > 0 && text.trim().length > 0 && text.length <= SOURCE_MAX && !busy;
  const save = async () => {
    if (!can) return;
    setBusy(true);
    const saved = await attempt(() => api.assistantSourceSave({ id: source?.id, name: name.trim(), text }));
    setBusy(false);
    if (saved) onDone(source ? sources.map((x) => (x.id === saved.id ? saved : x)) : [...sources, saved]);
  };
  const remove = async () => {
    if (!source) return;
    setBusy(true);
    const ok = await attempt(async () => {
      await api.assistantSourceDelete({ id: source.id });
      return true;
    });
    setBusy(false);
    if (ok) onDone(sources.filter((x) => x.id !== source.id));
  };
  return (
    <div className="asst-form">
      <label className="asst-field">
        <span className="asst-label">{t("assistant.src.name")}</span>
        <input className="asst-input" value={name} maxLength={120} placeholder={t("assistant.src.namePh")} onChange={(e) => setName(e.currentTarget.value)} autoFocus />
      </label>
      <label className="asst-field">
        <span className="asst-label">{t("assistant.src.text")}</span>
        <textarea
          className="asst-input asst-textarea"
          data-mono={mono}
          value={text}
          placeholder={t("assistant.src.textPh")}
          onChange={(e) => setText(e.currentTarget.value)}
          style={{ minHeight: 280 }}
        />
      </label>
      <div className="asst-label-row">
        <span className="asst-row-sub" data-over={text.length > SOURCE_MAX}>
          {t("assistant.src.chars", { n: text.length.toLocaleString(), max: SOURCE_MAX.toLocaleString() })}
        </span>
        <button type="button" className="asst-link-add" onClick={() => file.current?.click()} disabled={busy}>
          <Icon name="share" size={14} />
          {t("assistant.src.replaceFromFile")}
        </button>
        <input
          ref={file}
          type="file"
          accept={DOC_ACCEPT}
          hidden
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            void loadFile(f);
          }}
        />
      </div>
      {fileMsg && (
        <div className="asst-msg" data-tone="warn" role="status">
          <Icon name="alert" size={14} />
          <span className="flex1">{fileMsg}</span>
        </div>
      )}
      <div className="asst-form-foot">
        {source && (
          <button type="button" className="asst-danger-link" onClick={() => void remove()} disabled={busy}>
            <Icon name="trash" size={15} />
            {t("assistant.src.delete")}
          </button>
        )}
        <div className="flex1" />
        <button type="button" className="asst-btn" data-tone="primary" disabled={!can} onClick={() => void save()}>
          {t("common.save")}
        </button>
      </div>
    </div>
  );
}
