// The Calls tab: group calls in progress (to join), then every call newest first, from the
// chats' own call entries (crates/chat-core/src/engine/call_log.rs). A row calls back with the
// same kind of call; its other actions open the chat or delete the row. Opening the tab marks the
// missed calls seen, on our other devices too.

import { Text, Tooltip } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconDialpad, IconPhoneIncoming, IconPhoneOff, IconPhoneOutgoing, IconPhonePlus, IconPhoneX } from "@tabler/icons-react";
import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { AdaptiveMenu, ContextMenu } from "../../components/Menus";
import { PaneHeader } from "../../components/PaneHeader";
import { UserAvatar } from "../../components/UserAvatar";
import { api } from "../../lib/api";
import { callLogSubtitle, callLogTitle, type CallLogFilter } from "../../lib/callLog";
import { formatListTime } from "../../lib/format";
import { useIsMobile, useLocale, useLongPress } from "../../lib/hooks";
import type { CallLogEntry, Contact } from "../../lib/types";
import type { GroupCallInfo } from "../../lib/backend";
import { attempt, openConversation } from "../../store/actions";
import { setApp, upsertConversation, useApp } from "../../store/app";
import { clearCallLog, deleteCallEntry, setCallLogFilter, setCallsViewOpen, useCallLog } from "../../store/callLog";
import { startCall } from "../../store/calls";
import { useGroupCall } from "../../store/groupCalls";
import { useSortedContacts } from "../../store/selectors";
import { ContactRow } from "../chats/NewChatPane";
import { useCallLinks } from "../../store/callLinks";
import { CallLinksSection, NewCallLinkButton } from "./CallLinks";
import { DialPad } from "./DialPad";
import { openPreJoin } from "./PreJoin";
import "./call-log.css";

/** Calls back: the same kind of call, with the person or in the group. */
function callBack(e: CallLogEntry) {
  if (e.group) openPreJoin(e.conversation_id, { video: e.video });
  else void startCall(e.conversation_id, { video: e.video });
}

/** Opens the chat of a call (on a phone-sized window the chat takes the screen). */
function openChat(conversationId: string, mobile: boolean) {
  if (mobile) setApp({ sidebar: "chats" });
  openConversation(conversationId);
}

export function CallsPane() {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const entries = useCallLog((s) => s.entries);
  const filter = useCallLog((s) => s.filter);
  const loading = useCallLog((s) => s.loading);
  const ongoing = useGroupCall((s) => s.ongoing);
  const conversations = useApp((s) => s.conversations);
  const hasLinks = useCallLinks((s) => s.links.length > 0);

  useEffect(() => {
    setCallsViewOpen(true);
    // Group calls in progress that started before this window heard of them.
    api
      .groupCallsActive()
      .then((calls) =>
        useGroupCall.setState((st) => {
          const next = { ...st.ongoing };
          for (const c of calls) if (!c.ended) next[c.conversation_id] = c;
          return { ongoing: next };
        }),
      )
      .catch(() => undefined);
    return () => setCallsViewOpen(false);
  }, []);

  const active = Object.values(ongoing).filter((c) => !c.ended && conversations[c.conversation_id]);
  const clear = () =>
    modals.openConfirmModal({
      title: t("calls.clear"),
      children: (
        <Text size="sm" c="dimmed">
          {t("calls.clearBody")}
        </Text>
      ),
      labels: { confirm: t("calls.clear"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => void attempt(clearCallLog),
    });

  return (
    <>
      <PaneHeader
        title={t("calls.title")}
        onBack={mobile ? undefined : () => setApp({ sidebar: "chats" })}
        right={
          <div className="list-head-actions">
            <NewCallLinkButton />
            <Tooltip label={t("calls.start")}>
              <button type="button" className="icon-btn" onClick={() => setApp({ sidebar: "new_call" })} aria-label={t("calls.start")}>
                <IconPhonePlus size={19} stroke={1.8} />
              </button>
            </Tooltip>
            <AdaptiveMenu
              target={
                <button type="button" className="icon-btn" aria-label={t("common.more")}>
                  <Icon name="more" size={19} />
                </button>
              }
              actions={[{ key: "clear", label: t("calls.clear"), icon: <Icon name="trash" size={18} />, color: "red", onClick: clear }]}
            />
          </div>
        }
      />
      <div className="filters" role="tablist">
        {(["all", "missed"] as CallLogFilter[]).map((key) => (
          <button type="button" key={key} role="tab" aria-selected={filter === key} className="chip" data-active={filter === key} onClick={() => setCallLogFilter(key)}>
            {t(key === "all" ? "calls.all" : "calls.missed")}
          </button>
        ))}
      </div>
      <div className="pane-scroll" style={{ paddingBottom: 12 }}>
        <CallLinksSection />
        {active.length > 0 && (
          <>
            <div className="section-label">{t("calls.inProgress")}</div>
            {active.map((c) => (
              <ActiveCallRow key={c.conversation_id} info={c} />
            ))}
          </>
        )}
        {(active.length > 0 || hasLinks) && <div className="section-label">{t("calls.title")}</div>}
        {entries.length === 0 && !loading && (
          <div className="list-empty">
            <IconPhoneOutgoing size={26} stroke={1.6} />
            <div>{t(filter === "missed" ? "calls.emptyMissed" : "calls.empty")}</div>
            <button type="button" className="btn btn-primary" data-size="sm" onClick={() => setApp({ sidebar: "new_call" })}>
              {t("calls.start")}
            </button>
          </div>
        )}
        <ul className="call-log" aria-label={t("calls.title")}>
          {entries.map((e) => (
            <CallLogRow key={e.id} e={e} mobile={mobile} />
          ))}
        </ul>
      </div>
    </>
  );
}

function ActiveCallRow({ info }: { info: GroupCallInfo }) {
  const { t } = useTranslation();
  const conv = useApp((s) => s.conversations[info.conversation_id]);
  const inThisCall = useGroupCall((s) => s.call?.conversationId === info.conversation_id && s.call.phase !== "incoming");
  if (!conv) return null;
  const people = new Set(info.participants.map((p) => p.account_id)).size;
  return (
    <div className="call-log-item">
      <span className="row-static">
        <UserAvatar name={conv.title} path={conv.avatar_path} seed={conv.id} size={44} group />
        <span className="flex1 call-log-text">
          <span className="row-title truncate">{conv.title}</span>
          <span className="row-sub call-log-sub">
            <Icon name={info.video ? "video" : "phone"} size={14} />
            <Icon name="users" size={14} />
            {people}
          </span>
        </span>
      </span>
      {!inThisCall && (
        <button type="button" className="btn btn-primary" data-size="sm" onClick={() => openPreJoin(info.conversation_id, { video: info.video })}>
          {t("groupCall.join")}
        </button>
      )}
    </div>
  );
}

const DirectionIcon = ({ e }: { e: CallLogEntry }) => {
  const props = { size: 15, stroke: 2 };
  if (e.direction === "missed") return <IconPhoneX {...props} />;
  if (e.direction === "declined") return <IconPhoneOff {...props} />;
  if (e.direction === "outgoing") return <IconPhoneOutgoing {...props} />;
  return <IconPhoneIncoming {...props} />;
};

const CallLogRow = memo(function CallLogRow({ e, mobile }: { e: CallLogEntry; mobile: boolean }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const conv = useApp((s) => s.conversations[e.conversation_id]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const long = useLongPress((x, y) => setMenu({ x, y }));
  const name = conv?.title ?? "?";
  const kind = t(e.video ? "call.startVideo" : "call.start");
  // A call link's group has no chat to open (it is listed above, with the links).
  const hasChat = !!conv && !conv.call_link;
  const actions = [
    { key: "voice", label: t("call.start"), icon: <Icon name="phone" size={18} />, onClick: () => callBack({ ...e, video: false }) },
    { key: "video", label: t("call.startVideo"), icon: <Icon name="video" size={18} />, onClick: () => callBack({ ...e, video: true }) },
    ...(hasChat ? [{ key: "chat", label: t("calls.openChat"), icon: <Icon name="chat" size={18} />, onClick: () => openChat(e.conversation_id, mobile) }] : []),
    { key: "delete", label: t("calls.delete"), icon: <Icon name="trash" size={18} />, color: "red", onClick: () => void attempt(() => deleteCallEntry(e)) },
  ];
  return (
    <li className="call-log-item" data-missed={e.direction === "missed"} data-unseen={e.unseen}>
      <button
        type="button"
        className="row"
        title={`${t("calls.callBack")} · ${kind}`}
        onClick={() => {
          if (long.consumeClick()) return;
          callBack(e);
        }}
        onContextMenu={(ev) => {
          ev.preventDefault();
          setMenu({ x: ev.clientX, y: ev.clientY });
        }}
        {...long.handlers}
      >
        <UserAvatar name={name} path={conv?.avatar_path ?? null} seed={e.conversation_id} size={44} group={e.group} />
        <span className="flex1 call-log-text">
          <span className="row-title truncate">{callLogTitle(name, e)}</span>
          <span className="row-sub call-log-sub">
            <span className="call-log-dir" aria-hidden>
              <DirectionIcon e={e} />
            </span>
            <span className="truncate">{callLogSubtitle(e, t)}</span>
          </span>
        </span>
        <span className="call-log-time">{formatListTime(e.at, locale, t)}</span>
      </button>
      <Tooltip label={`${t("calls.callBack")} · ${kind}`}>
        <button type="button" className="icon-btn" onClick={() => callBack(e)} aria-label={`${t("calls.callBack")} · ${kind}`}>
          <Icon name={e.video ? "video" : "phone"} size={18} />
        </button>
      </Tooltip>
      <ContextMenu position={menu} onClose={() => setMenu(null)} actions={actions} title={name} />
    </li>
  );
});

/** "Start a call": a contact, then a voice or a video call; or a number dialed on the keypad. */
export function NewCallPane() {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [pad, setPad] = useState(false);
  const contacts = useSortedContacts(query, true);
  // The same path for a contact and for a number dialed: the direct chat is opened (made, for
  // someone new), then the call starts in it.
  const callAccount = useCallback(async (accountId: string, video: boolean) => {
    const conv = await attempt(() => api.openDirectConversation({ account_id: accountId }));
    if (!conv) return;
    upsertConversation(conv);
    setApp({ sidebar: "calls" });
    void startCall(conv.id, { video });
  }, []);
  const call = (c: Contact, video: boolean) => callAccount(c.account_id, video);
  const closePad = useCallback(() => setPad(false), []);
  const buttons = (c: Contact) => (
    <span className="call-log-actions">
      <Tooltip label={t("call.start")}>
        <span role="button" tabIndex={0} className="icon-btn" aria-label={t("call.start")} onClick={(ev) => (ev.stopPropagation(), void call(c, false))}>
          <Icon name="phone" size={18} />
        </span>
      </Tooltip>
      <Tooltip label={t("call.startVideo")}>
        <span role="button" tabIndex={0} className="icon-btn" aria-label={t("call.startVideo")} onClick={(ev) => (ev.stopPropagation(), void call(c, true))}>
          <Icon name="video" size={18} />
        </span>
      </Tooltip>
    </span>
  );
  const padLabel = t(pad ? "dialPad.close" : "dialPad.open");
  return (
    <>
      <PaneHeader
        title={t("calls.start")}
        onBack={() => setApp({ sidebar: "calls" })}
        right={
          <Tooltip label={padLabel}>
            <button type="button" className="icon-btn" data-active={pad} aria-pressed={pad} aria-label={padLabel} onClick={() => setPad((p) => !p)}>
              <IconDialpad size={20} stroke={1.8} />
            </button>
          </Tooltip>
        }
      />
      {pad ? (
        <div className="pane-scroll">
          <DialPad onCall={callAccount} onClose={closePad} />
        </div>
      ) : (
        <>
          <div style={{ padding: "12px 16px 8px" }}>
            <div className="search-box">
              <Icon name="search" size={17} />
              <input placeholder={t("calls.search")} value={query} onChange={(e) => setQuery(e.currentTarget.value)} aria-label={t("calls.search")} autoFocus />
            </div>
          </div>
          <div className="pane-scroll" style={{ paddingBottom: 12 }}>
            {contacts.length === 0 && <div className="list-empty">{query ? t("chats.noResults") : t("newChat.noContacts")}</div>}
            {contacts
              .filter((c) => !c.blocked)
              .map((c) => (
                <ContactRow key={c.account_id} c={c} onClick={() => void call(c, false)} right={buttons(c)} />
              ))}
          </div>
        </>
      )}
    </>
  );
}
