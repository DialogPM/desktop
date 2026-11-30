// The virtual assistant inside a conversation (design "ChatApp Asistent AI", screens 1 and 2):
// our side (who answers, the bottom zone by mode, labels and the tools/sources under its
// replies) and the other side (the peer's assistant answers us: notice, "I want a human").

import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../../components/Icon";
import { formatTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { isolate } from "../../lib/messageText";
import type { AssistantMeta, AssistantMode, Conversation, Message } from "../../lib/types";
import { sendMessage } from "../../store/actions";
import { useApp } from "../../store/app";
import { prettyArgs, reasonText } from "./logic";
import { approve, handBack, sendSuggestion, takeOver, useConvAssistantState } from "./store";
import "./assistant.css";

const PILL: Record<AssistantMode, { icon: IconName; key: string }> = {
  ai: { icon: "spark", key: "assistant.conv.pillAi" },
  escalated: { icon: "hand", key: "assistant.conv.pillEscalated" },
  human: { icon: "user", key: "assistant.conv.pillHuman" },
};

/** Who answers this conversation, on the right of the chat header. */
export function AssistantHeaderPill({ mode }: { mode: AssistantMode }) {
  const { t } = useTranslation();
  const p = PILL[mode];
  return (
    <div className="ai-head-pill" data-mode={mode} title={t(p.key)}>
      <Icon name={p.icon} size={15} />
      <span>{t(p.key)}</span>
    </div>
  );
}

const LIST_PILL: Record<AssistantMode, { icon: IconName; key: string }> = {
  ai: { icon: "spark", key: "assistant.list.ai" },
  escalated: { icon: "hand", key: "assistant.list.escalated" },
  human: { icon: "user", key: "assistant.list.human" },
};

/** Under the preview in the chat list. */
export function AssistantListPill({ mode }: { mode: AssistantMode }) {
  const { t } = useTranslation();
  const p = LIST_PILL[mode];
  return (
    <span className="ai-list-pill" data-mode={mode}>
      <Icon name={p.icon} size={12} />
      {t(p.key)}
    </span>
  );
}

/**
 * Bottom of a conversation our assistant handles, instead of the composer: an info bar while
 * it answers ("ai"), the request for help with the suggested reply or the action waiting for
 * approval ("escalated").
 */
export function AssistantZone({ conv, mode }: { conv: Conversation; mode: "ai" | "escalated" }) {
  const { t } = useTranslation();
  const state = useConvAssistantState(conv.id, mode);
  if (mode === "ai") {
    return (
      <div className="ai-bar">
        <span className="ai-bar-icon">
          <Icon name="spark" size={18} />
        </span>
        <div className="ai-bar-text">{t("assistant.conv.aiBar")}</div>
        <button type="button" className="ai-btn" onClick={() => void takeOver(conv.id)}>
          <Icon name="hand" size={16} />
          {t("assistant.conv.takeOver")}
        </button>
      </div>
    );
  }
  const approval = state?.mode === "escalated" ? state.approval : null;
  const suggestion = state?.mode === "escalated" ? state.suggestion?.trim() : null;
  return (
    <div className="ai-esc">
      <div className="ai-esc-inner">
        <div className="ai-esc-head">
          <span className="ai-esc-icon">
            <Icon name="hand" size={17} />
          </span>
          <div className="flex1" style={{ minWidth: 0 }}>
            <div className="ai-esc-title">{approval ? t("assistant.conv.approvalTitle") : t("assistant.conv.escTitle")}</div>
            <div className="ai-esc-reason">{state ? reasonText(state, t) : "…"}</div>
          </div>
        </div>
        {approval ? (
          <div className="ai-approval">
            <div className="ai-approval-tool">
              <span className="ai-mono">{approval.tool}</span>
              <span className="ai-approval-conn">{approval.connector_name}</span>
            </div>
            <pre className="ai-approval-args">{prettyArgs(approval.arguments)}</pre>
          </div>
        ) : (
          suggestion && (
            <div className="ai-suggest">
              <div className="ai-suggest-label">
                <Icon name="spark" size={13} />
                {t("assistant.conv.suggested")}
              </div>
              <div className="ai-suggest-text">{suggestion}</div>
            </div>
          )
        )}
        <div className="ai-esc-actions">
          {approval ? (
            <>
              <button type="button" className="ai-btn" data-tone="primary" onClick={() => void approve(conv.id, approval.id, true)}>
                <Icon name="check" size={15} />
                {t("assistant.conv.approve")}
              </button>
              <button type="button" className="ai-btn" onClick={() => void approve(conv.id, approval.id, false)}>
                {t("assistant.conv.reject")}
              </button>
              <div className="flex1" />
              <button type="button" className="ai-btn" data-tone="quiet" onClick={() => void takeOver(conv.id)}>
                {t("assistant.conv.writeMyself")}
              </button>
            </>
          ) : (
            <>
              {suggestion && (
                <button type="button" className="ai-btn" data-tone="primary" onClick={() => void sendSuggestion(conv.id)}>
                  <Icon name="send" size={15} />
                  {t("assistant.conv.sendSuggestion")}
                </button>
              )}
              <button type="button" className="ai-btn" onClick={() => void takeOver(conv.id)}>
                {t("assistant.conv.writeMyself")}
              </button>
              <div className="flex1" />
              <button type="button" className="ai-btn" data-tone="quiet" onClick={() => void handBack(conv.id)}>
                {t("assistant.conv.letContinue")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** "Hand back to the assistant", next to the send button while we answer ("human"). */
export function HandBackButton({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="ai-handback" onClick={() => void handBack(conversationId)} title={t("assistant.conv.handBack")}>
      <Icon name="spark" size={16} />
      <span className="ai-handback-label">{t("assistant.conv.handBack")}</span>
    </button>
  );
}

/** The other person's assistant answers us: one tap asks for the person (design, screen 2). */
export function HumanChip({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  return (
    <div className="ai-human-row">
      <button
        type="button"
        className="ai-human-chip"
        onClick={() => void sendMessage({ conversation_id: conversationId, text: t("assistant.peer.wantHumanText"), wants_human: true })}
      >
        <Icon name="user" size={14} />
        {t("assistant.peer.wantHuman")}
      </button>
    </div>
  );
}

/** "✦ Virtual assistant" above the first message of a run of assistant replies. */
export function AssistantLabel() {
  const { t } = useTranslation();
  return (
    <div className="ai-label">
      <Icon name="spark" size={13} />
      {t("assistant.label")}
    </div>
  );
}

/** Tools used and sources given, under our assistant's reply (only we see them). */
export function AssistantChips({ meta }: { meta: AssistantMeta }) {
  if (!meta.tools.length && !meta.sources.length) return null;
  return (
    <div className="ai-chips">
      {meta.tools.map((x) => (
        <span key={`t-${x}`} className="ai-chip">
          <Icon name="plug" size={11} />
          <span className="ai-mono">{x}</span>
        </span>
      ))}
      {meta.sources.map((x) => (
        <span key={`s-${x}`} className="ai-chip">
          <Icon name="book" size={11} />
          {x}
        </span>
      ))}
    </div>
  );
}

/**
 * The mandatory "you are talking to a virtual assistant" message, as a centered note. Its body
 * is ignored: each side says it in its own language (ours: what the other person was told).
 */
export function AssistantNotice({ m }: { m: Message }) {
  const { t } = useTranslation();
  const title = useApp((s) => s.conversations[m.conversation_id]?.title ?? "");
  if (m.outgoing) {
    return (
      <div className="sys-row" style={{ paddingBottom: 6 }}>
        <div className="ai-sys" data-tone="ai">
          <Icon name="spark" size={14} />
          <span>{t("assistant.notice.owner", { name: isolate(title) })}</span>
        </div>
      </div>
    );
  }
  const name = isolate(m.sender_name || title);
  return (
    <div className="sys-row" style={{ paddingBottom: 6 }}>
      <div className="sys-note ai-notice">
        <span>{t("assistant.notice.peer", { name })}</span>
      </div>
    </div>
  );
}

/** Our assistant's history entries: took over, asked for help, you took over, handed back. */
export function AssistantSystemRow({ m }: { m: Message }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const s = m.system!;
  const time = formatTime(m.sent_at, locale);
  let icon: IconName = "spark";
  let tone = "ai";
  let text: string;
  switch (s.type) {
    case "assistant_escalated":
      icon = "hand";
      tone = "warn";
      text = s.value ? t("system.assistantEscalated", { reason: s.value }) : t("system.assistantEscalatedNoReason");
      break;
    case "assistant_taken_over":
      icon = "user";
      tone = "neutral";
      text = `${t("system.assistantTakenOver")} · ${time}`;
      break;
    case "assistant_handed_back":
      text = `${t("system.assistantHandedBack")} · ${time}`;
      break;
    default:
      text = `${t(s.value === "always" ? "system.assistantStartedAlways" : s.value === "late" ? "system.assistantStartedLate" : "system.assistantStartedOffHours")} · ${time}`;
  }
  return (
    <div className="sys-row" style={{ paddingBottom: 6 }}>
      <div className="ai-sys" data-tone={tone}>
        <Icon name={icon} size={14} />
        <span>{text}</span>
      </div>
    </div>
  );
}
