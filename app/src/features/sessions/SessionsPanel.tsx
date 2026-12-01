// The sessions panel beside the chat (design "ChatApp Boti Sesiuni", desktop): count, "New",
// search, sessions grouped by day with title, time, snippet and unread count. On a narrow
// window it lies over the chat and closes once a session is chosen.

import { useDebouncedValue } from "@mantine/hooks";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { ContextMenu, type MenuAction } from "../../components/Menus";
import { api } from "../../lib/api";
import { formatListTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import type { Conversation, Session } from "../../lib/types";
import { Highlighted } from "../chats/Sidebar";
import { GROUP_LABEL, groupSessions, sessionTitle } from "./sessionLogic";
import { newSession, openSession, pinSession, renameSession, usePanel, useSessionsUi } from "./store";
import { confirmDeleteSession } from "./deleteSession";
import "./sessions.css";

export function SessionsPanel({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { overlay, setOpen: setPanel } = usePanel();
  const version = useSessionsUi((s) => s.versions[conv.id] ?? 0);
  const [query, setQuery] = useState("");
  const [debounced] = useDebouncedValue(query.trim(), 200);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  // Sessions with messages, counted without the search.
  const [total, setTotal] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const currentId = conv.session?.id ?? null;
  // Right click on a session: rename (inline, in its row) and pin.
  const [menu, setMenu] = useState<{ x: number; y: number; session: Session } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  // When the rename field first got the focus (event time): a blur right after (the closing
  // menu handing the focus back to where it was) is not the user leaving the field.
  const renameFocusAt = useRef(0);
  const startRename = (s: Session) => {
    renameFocusAt.current = 0;
    setRenaming({ id: s.id, value: s.title || sessionTitle(s, t) });
  };

  useEffect(() => {
    let cancelled = false;
    api
      .sessionsList({ conversation_id: conv.id, ...(debounced ? { query: debounced } : {}) })
      .then((list) => {
        if (cancelled) return;
        setSessions(list);
        if (!debounced) setTotal(list.filter((s) => s.message_count > 0).length);
      })
      .catch(() => !cancelled && setSessions([]));
    return () => {
      cancelled = true;
    };
    // currentId: a session opened here or elsewhere changes the highlight and empty sessions.
  }, [conv.id, debounced, version, currentId]);

  const groups = sessions ? groupSessions(sessions, !!debounced) : [];
  const choose = (s: Session) => {
    void openSession(conv.id, s.id);
    if (overlay) setPanel(false);
  };

  const commitRename = (session: Session) => {
    const v = renaming?.value.trim();
    setRenaming(null);
    if (v && v !== session.title) void renameSession(conv.id, session.id, v.slice(0, 80));
  };
  const menuActions: MenuAction[] = menu
    ? [
        {
          key: "rename",
          label: t("sessions.rename"),
          icon: <Icon name="edit" size={17} />,
          // After the menu has closed: it gives the focus back to where it was, and a field
          // that loses the focus saves and closes.
          onClick: () => {
            const session = menu.session;
            window.setTimeout(() => startRename(session), 80);
          },
        },
        {
          key: "pin",
          label: t(menu.session.pinned ? "sessions.unpin" : "sessions.pin"),
          icon: <Icon name="pin" size={17} />,
          onClick: () => void pinSession(conv.id, menu.session.id, !menu.session.pinned),
        },
        {
          key: "delete",
          label: t("sessions.delete"),
          icon: <Icon name="trash" size={17} />,
          color: "red",
          dividerBefore: true,
          onClick: () => confirmDeleteSession(conv.id, menu.session.id),
        },
      ]
    : [];

  return (
    <>
      <ContextMenu position={menu} onClose={() => setMenu(null)} actions={menuActions} />
      {overlay && <div className="sessions-backdrop" onClick={() => setPanel(false)} aria-hidden />}
      <aside className="sessions-panel" data-overlay={overlay} aria-label={t("sessions.title")}>
        <div className="sessions-panel-head">
          <div className="sessions-panel-title">{total === null ? t("sessions.title") : t("sessions.count", { count: total })}</div>
          <button type="button" className="sessions-new-btn" onClick={() => void newSession(conv.id).then(() => overlay && setPanel(false))}>
            <Icon name="plus" size={15} />
            {t("sessions.newShort")}
          </button>
        </div>
        <div className="sessions-search-wrap">
          <div className="sessions-search">
            <Icon name="search" size={16} />
            <input
              ref={inputRef}
              data-own-escape
              value={query}
              placeholder={t("sessions.search")}
              aria-label={t("sessions.search")}
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="sessions-search-clear"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                aria-label={t("common.clear")}
              >
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        </div>
        <div className="sessions-list">
          {groups.map((g) => (
            <div key={g.key} role="group" aria-label={t(GROUP_LABEL[g.key])}>
              <div className="sessions-group-label">{t(GROUP_LABEL[g.key])}</div>
              {g.items.map((s) => {
                const current = s.id === currentId;
                const unread = !current && s.unread_count > 0;
                if (renaming?.id === s.id) {
                  return (
                    <div key={s.id} className="sessions-item" data-current={current} data-renaming>
                      <input
                        className="sessions-item-rename"
                        data-own-escape
                        autoFocus
                        maxLength={80}
                        value={renaming.value}
                        placeholder={t("sessions.renamePlaceholder")}
                        aria-label={t("sessions.rename")}
                        onFocus={(e) => {
                          if (!renameFocusAt.current) renameFocusAt.current = e.timeStamp;
                          e.currentTarget.select();
                        }}
                        onChange={(e) => setRenaming({ id: s.id, value: e.currentTarget.value })}
                        onBlur={(e) => {
                          if (e.timeStamp - renameFocusAt.current < 400) {
                            const el = e.currentTarget;
                            window.requestAnimationFrame(() => el.isConnected && el.focus());
                            return;
                          }
                          commitRename(s);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename(s);
                          if (e.key === "Escape") {
                            // Only the rename is cancelled, not the conversation.
                            e.stopPropagation();
                            setRenaming(null);
                          }
                        }}
                      />
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    key={s.id}
                    className="sessions-item"
                    data-current={current}
                    aria-current={current ? "true" : undefined}
                    onClick={() => choose(s)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, session: s });
                    }}
                    onDoubleClick={() => startRename(s)}
                  >
                    <span className="sessions-item-top">
                      {s.pinned && (
                        <span className="sessions-item-pin">
                          <Icon name="pin" size={13} />
                        </span>
                      )}
                      <span className="sessions-item-title">{sessionTitle(s, t)}</span>
                      <span className="sessions-item-time" data-unread={unread}>
                        {formatListTime(s.updated_at, locale, t)}
                      </span>
                    </span>
                    {(s.snippet || unread) && (
                      <span className="sessions-item-bottom">
                        <span className="sessions-item-snippet">
                          {s.snippet ? debounced ? <Highlighted text={s.snippet} query={debounced} /> : s.snippet : null}
                        </span>
                        {unread && <span className="unread-badge">{s.unread_count > 99 ? "99+" : s.unread_count}</span>}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {sessions && groups.length === 0 && <div className="sessions-none">{t("sessions.none")}</div>}
        </div>
      </aside>
    </>
  );
}
