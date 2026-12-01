// A structured request inside a message: a question with options that the recipient answers
// with buttons (an AI agent asking for a permission or a choice). Requests are sent by
// programs with the agent SDK; the app shows them and answers them. An answer is final.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { formatDateTime, formatTime, startOfDay } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import type { Message, PromptOption } from "../../lib/types";
import { notifyError } from "../../store/actions";
import { confirmOptions, confirmTone, promptOptionLabel, promptState } from "./promptText";
import "./prompts.css";

/** Re-renders when the request's deadline passes, so an open card closes by itself. */
function useDeadline(expiresAt: number | null | undefined, open: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open || !expiresAt || expiresAt <= now) return;
    // setTimeout takes at most 2^31-1 ms: a far deadline is looked at again when it fires.
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expiresAt - now + 50, 2_000_000_000));
    return () => window.clearTimeout(timer);
  }, [expiresAt, open, now]);
  return now;
}

export function PromptCard({ message, disabled }: { message: Message; disabled?: boolean }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const p = message.prompt!;
  const now = useDeadline(p.expires_at, p.state === "open");
  const state = promptState(p, now);
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  // Only the recipient answers, and only while the request is open.
  const canAnswer = state === "open" && !message.outgoing && !disabled;
  const chosen = state === "answered" ? (p.answer?.options ?? []) : picked;
  const label = (o: PromptOption) => promptOptionLabel(o, t);

  const send = async (options: string[]) => {
    if (busy || !canAnswer) return;
    const note = p.allow_text ? text.trim() : "";
    if (options.length === 0 && !note) return;
    setBusy(true);
    try {
      await api.promptAnswer({ message_id: message.id, options, text: note || null });
    } catch (e) {
      notifyError(e);
    }
    setBusy(false);
  };

  const toggle = (id: string) => {
    if (!canAnswer || busy) return;
    if (p.kind === "multi") setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
    else setPicked((cur) => (cur[0] === id ? [] : [id]));
  };

  const expiry =
    state === "open" && p.expires_at
      ? t("prompt.expires", { when: startOfDay(p.expires_at) === startOfDay(now) ? formatTime(p.expires_at, locale) : formatDateTime(p.expires_at, locale) })
      : null;
  const status =
    state === "answered"
      ? t(message.outgoing ? "prompt.state.answered" : "prompt.state.youAnswered")
      : state === "cancelled"
        ? t("prompt.state.cancelled")
        : state === "expired"
          ? t("prompt.state.expired")
          : message.outgoing
            ? t("prompt.state.waiting")
            : null;
  const sendable = picked.length > 0 || (p.allow_text && text.trim().length > 0);

  return (
    <div className="prompt-card" data-state={state} data-prompt={p.kind} onClick={(e) => e.stopPropagation()}>
      <div className="prompt-head">
        <Icon name="info" size={14} />
        <span>{t("prompt.label")}</span>
        {status && (
          <span className="prompt-status" data-state={state}>
            {status}
          </span>
        )}
      </div>
      <div className="prompt-question">{p.text}</div>

      {p.kind === "confirm" ? (
        state === "open" && canAnswer ? (
          <>
            {p.allow_text && <NoteField value={text} onChange={setText} placeholder={t("prompt.notePlaceholder")} disabled={busy} />}
            <div className="prompt-confirm" data-count={p.options.length}>
              {confirmOptions(p.options).map((o) => (
                <button key={o.id} type="button" className="prompt-btn" data-tone={confirmTone(o.id)} data-prompt-option={o.id} disabled={busy} onClick={() => void send([o.id])}>
                  <Icon name={confirmTone(o.id) === "approve" ? "check" : confirmTone(o.id) === "always" ? "checks" : "x"} size={15} />
                  <span className="truncate">{label(o)}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="prompt-confirm" data-count={p.options.length}>
            {confirmOptions(p.options).map((o) => (
              <div key={o.id} className="prompt-btn" data-tone={confirmTone(o.id)} data-static data-chosen={chosen.includes(o.id)} data-dim={state !== "open" && !chosen.includes(o.id)}>
                {chosen.includes(o.id) && <Icon name="check" size={15} />}
                <span className="truncate">{label(o)}</span>
              </div>
            ))}
          </div>
        )
      ) : (
        p.options.length > 0 && (
          <div className="prompt-options" role={p.kind === "multi" ? "group" : "radiogroup"}>
            {p.options.map((o) => {
              const on = chosen.includes(o.id);
              return (
                <button
                  key={o.id}
                  type="button"
                  className="prompt-option"
                  role={p.kind === "multi" ? "checkbox" : "radio"}
                  aria-checked={on}
                  data-on={on}
                  data-dim={state !== "open" && !on}
                  data-prompt-option={o.id}
                  disabled={!canAnswer || busy}
                  onClick={() => toggle(o.id)}
                >
                  <span className="prompt-mark" data-shape={p.kind === "multi" ? "box" : "dot"}>
                    {on && <Icon name="check" size={12} strokeWidth={2.6} />}
                  </span>
                  <span className="prompt-option-label">{label(o)}</span>
                </button>
              );
            })}
          </div>
        )
      )}

      {p.kind !== "confirm" && canAnswer && (
        <>
          {p.allow_text && <NoteField value={text} onChange={setText} placeholder={t(p.kind === "text" ? "prompt.textPlaceholder" : "prompt.notePlaceholder")} disabled={busy} />}
          <button type="button" className="prompt-send" data-prompt-send disabled={busy || !sendable} onClick={() => void send(picked)}>
            {t("prompt.send")}
          </button>
        </>
      )}

      {state === "answered" && p.answer?.text && <div className="prompt-answer-text">{p.answer.text}</div>}
      {canAnswer && <div className="prompt-hint">{expiry ? `${t("prompt.final")} · ${expiry}` : t("prompt.final")}</div>}
      {!canAnswer && expiry && <div className="prompt-hint">{expiry}</div>}
    </div>
  );
}

function NoteField({ value, onChange, placeholder, disabled }: { value: string; onChange: (v: string) => void; placeholder: string; disabled: boolean }) {
  return (
    <textarea
      className="prompt-note"
      data-prompt-text
      rows={2}
      maxLength={1000}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => onChange(e.currentTarget.value)}
      // The message list has its own keys (selection, shortcuts): typing here is only typing.
      onKeyDown={(e) => e.stopPropagation()}
    />
  );
}
