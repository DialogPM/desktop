// The chat header's session parts (design "ChatApp Boti Sesiuni", desktop): the button that
// shows / hides the sessions panel, the current session's title (click to rename inline),
// the pin toggle and "New session".

import { Tooltip } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import type { Conversation } from "../../lib/types";
import { sessionTitle, TITLE_MAX } from "./sessionLogic";
import { newSession, pinSession, renameSession, usePanel } from "./store";
import "./sessions.css";

export function SessionsToggle() {
  const { t } = useTranslation();
  const { open, setOpen: setPanel } = usePanel();
  const label = t(open ? "sessions.hidePanel" : "sessions.showPanel");
  return (
    <Tooltip label={label}>
      <button
        type="button"
        className="icon-btn session-toggle"
        data-size="40"
        data-tone="muted"
        data-active={open}
        aria-pressed={open}
        aria-label={label}
        onClick={() => setPanel(!open)}
      >
        <Icon name="panel" size={19} />
      </button>
    </Tooltip>
  );
}

/** The current session's title; a click turns it into a field (Enter or leaving saves, Escape cancels). */
export function SessionTitle({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const session = conv.session!;
  const [draft, setDraft] = useState<string | null>(null);
  const title = sessionTitle(session, t);

  const commit = () => {
    if (draft === null) return;
    const v = draft.replace(/\s+/g, " ").trim();
    setDraft(null);
    if (v && v !== session.title) void renameSession(conv.id, session.id, v);
  };

  if (draft !== null) {
    return (
      <input
        className="session-title-input"
        data-own-escape
        value={draft}
        maxLength={TITLE_MAX}
        placeholder={t("sessions.renamePlaceholder")}
        aria-label={t("sessions.rename")}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            // Only the rename is cancelled, not the conversation (Escape goes back elsewhere).
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
    );
  }
  return (
    <button type="button" className="session-title-btn" title={t("sessions.rename")} onClick={() => setDraft(session.title || title)}>
      <span className="truncate">{title}</span>
      <span className="session-title-edit">
        <Icon name="edit" size={13} />
      </span>
    </button>
  );
}

export function SessionActions({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const session = conv.session!;
  const pinLabel = t(session.pinned ? "sessions.unpin" : "sessions.pin");
  return (
    <>
      <Tooltip label={pinLabel}>
        <button
          type="button"
          className="icon-btn session-pin-btn"
          data-on={session.pinned}
          aria-pressed={session.pinned}
          aria-label={pinLabel}
          onClick={() => void pinSession(conv.id, session.id, !session.pinned)}
        >
          <Icon name="pin" size={18} />
        </button>
      </Tooltip>
      <Tooltip label={t("sessions.new")}>
        <button type="button" className="session-new-btn" aria-label={t("sessions.new")} onClick={() => void newSession(conv.id)}>
          <Icon name="plus" size={16} />
          <span className="session-new-label">{t("sessions.new")}</span>
        </button>
      </Tooltip>
    </>
  );
}
