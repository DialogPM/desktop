// Scheduled conferences: creating one, its link, the list, and the banner at the top of a
// conference's conversation (time, join, and for its creator: the link, cancelling).
//
// A conference is a group joined with its link; the call is the group call (store/groupCalls.ts).

import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot, TextField } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { ShowQrButton } from "../../components/LinkQr";
import { AdaptiveMenu, type MenuAction } from "../../components/Menus";
import i18n from "../../i18n";
import { api, parseError } from "../../lib/api";
import {
  canStartCall,
  conferenceState,
  DURATIONS_MIN,
  formatConferenceTime,
  localInputs,
  localToMs,
  suggestedStart,
  timeZoneLabel,
} from "../../lib/conference";
import { formatTime } from "../../lib/format";
import { useLocale, useNow } from "../../lib/hooks";
import { copyText } from "../../lib/platform";
import type { Conference, RecordingRule } from "../../lib/types";
import { attempt, errorText, notifyOk, openConversation, reloadConversations } from "../../store/actions";
import { setApp, useApp } from "../../store/app";
import { useCall } from "../../store/calls";
import { useGroupCall } from "../../store/groupCalls";
import { openPreJoin } from "../calls/PreJoin";
import { openRecordings } from "./Recordings";
import "./conferences.css";

const RULES: RecordingRule[] = ["none", "creator", "all"];

function durationLabel(min: number): string {
  const t = i18n.t.bind(i18n);
  if (min < 60) return t("conference.minutes", { count: min });
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${t("conference.hours", { count: h })} ${t("conference.minutes", { count: m })}` : t("conference.hours", { count: h });
}

function storeConference(c: Conference) {
  // The group's entry carries the conference (the banner reads it); loaded fully when opened.
  setApp((s) => {
    const g = s.groups[c.conversation_id];
    return g ? { groups: { ...s.groups, [c.conversation_id]: { ...g, conference: c } } } : s;
  });
}

// ---------------------------------------------------------------------------
// the link
// ---------------------------------------------------------------------------

function LinkBox({ link }: { link: string }) {
  const { t } = useTranslation();
  return (
    <div className="invite-link-box">
      <span className="invite-link-text" data-testid="conference-link">
        {link}
      </span>
      <button type="button" className="btn btn-secondary" onClick={() => void copyText(link).then((ok) => ok && notifyOk(t("common.copied")))}>
        <Icon name="copy" size={16} />
        {t("common.copy")}
      </button>
    </div>
  );
}

/** What to send people: the title, when (in the creator's zone, named), the link. */
export function invitationText(c: Pick<Conference, "title" | "starts_at" | "link">, locale: string): string {
  return `${c.title}\n${formatConferenceTime(c.starts_at, locale)} (${timeZoneLabel(c.starts_at)})\n${c.link ?? ""}`.trim();
}

function ConferenceLinkDialog({ conference }: { conference: Conference }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const c = conference;
  if (!c.link) return <div className="hint">{t("conference.noLink")}</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="conf-when">
        <Icon name="clock" size={16} />
        <span>
          {formatConferenceTime(c.starts_at, locale)} · {durationLabel(c.duration_min)}
        </span>
      </div>
      <LinkBox link={c.link} />
      <ShowQrButton link={c.link} name={c.title} />
      <div className="hint" style={{ fontSize: 13 }}>
        {t("conference.linkHint", { max: c.max_people })}
      </div>
      <div className="hint" style={{ fontSize: 13 }}>
        {t(`conference.recordingRule.${c.recording}`)}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void copyText(invitationText(c, locale)).then((ok) => ok && notifyOk(t("common.copied")))}
        >
          {t("conference.copyInvitation")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            modals.closeAll();
            setApp({ sidebar: "chats" });
            openConversation(c.conversation_id);
          }}
        >
          {t("conference.open")}
        </button>
      </div>
    </div>
  );
}

export function openConferenceLink(conference: Conference) {
  modals.open({ title: conference.title, children: <ConferenceLinkDialog conference={conference} /> });
}

// ---------------------------------------------------------------------------
// creating one
// ---------------------------------------------------------------------------

function NewConferenceForm() {
  const { t } = useTranslation();
  const [initial] = useState(() => localInputs(suggestedStart(Date.now())));
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [duration, setDuration] = useState(60);
  const [recording, setRecording] = useState<RecordingRule>("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(20_000);
  const startsAt = localToMs(date, time);
  const past = startsAt !== null && startsAt < now - 60_000;
  const valid = title.trim().length > 0 && startsAt !== null && !past;

  const create = async () => {
    if (!valid || startsAt === null) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api.createConference({ title: title.trim(), starts_at: startsAt, duration_min: duration, recording });
      await reloadConversations();
      modals.closeAll();
      openConferenceLink(c);
    } catch (e) {
      setError(errorText(parseError(e)));
    }
    setBusy(false);
  };

  return (
    <form
      className="conf-form"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <TextField
        label={t("conference.titleLabel")}
        placeholder={t("conference.titlePlaceholder")}
        value={title}
        maxLength={100}
        autoFocus
        data-testid="conference-title"
        onChange={(e) => setTitle(e.currentTarget.value)}
      />
      <div className="conf-row">
        <TextField label={t("conference.date")} type="date" value={date} data-testid="conference-date" onChange={(e) => setDate(e.currentTarget.value)} />
        <TextField label={t("conference.time")} type="time" value={time} data-testid="conference-time" onChange={(e) => setTime(e.currentTarget.value)} />
        <label className="conf-select">
          <span className="field-label">{t("conference.duration")}</span>
          <select className="field-input" value={duration} onChange={(e) => setDuration(Number(e.currentTarget.value))}>
            {DURATIONS_MIN.map((m) => (
              <option key={m} value={m}>
                {durationLabel(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className={past ? "error-text" : "hint"}>
        {past ? t("conference.inPast") : t("conference.timeZone", { zone: timeZoneLabel(startsAt ?? now) })}
      </div>
      <div>
        <div className="field-label">{t("conference.recordingLabel")}</div>
        <div role="radiogroup" aria-label={t("conference.recordingLabel")}>
          {RULES.map((r) => (
            <button
              type="button"
              key={r}
              className="option-row"
              role="radio"
              aria-checked={recording === r}
              data-testid={`conference-rec-${r}`}
              onClick={() => setRecording(r)}
            >
              <RadioDot on={recording === r} />
              <span>{t(`conference.recordingOption.${r}`)}</span>
            </button>
          ))}
        </div>
        <div className="hint">{t("conference.recordingHint")}</div>
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!valid || busy} data-testid="conference-create">
          {t("conference.create")}
        </button>
      </div>
    </form>
  );
}

export function openNewConference() {
  modals.open({ title: i18n.t("conference.newTitle"), children: <NewConferenceForm /> });
}

// ---------------------------------------------------------------------------
// the list
// ---------------------------------------------------------------------------

function StateBadge({ state }: { state: Conference["state"] }) {
  const { t } = useTranslation();
  return (
    <span className="conf-state" data-state={state}>
      {t(`conference.state.${state}`)}
    </span>
  );
}

function ConferencesList() {
  const { t } = useTranslation();
  const locale = useLocale();
  const now = useNow(30_000);
  const [list, setList] = useState<Conference[] | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .listConferences()
      .then((l) => alive && setList(l))
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, []);
  if (!list) return <Loader m="lg" />;
  // What is still to come first; over and cancelled ones after, newest first.
  const live = list.filter((c) => ["upcoming", "open"].includes(conferenceState(c, now)));
  const done = list.filter((c) => !live.includes(c)).reverse();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {list.length === 0 && <div className="hint" style={{ padding: "12px 0" }}>{t("conference.none")}</div>}
      <div className="conf-list" data-testid="conference-list">
        {[...live, ...done].map((c) => {
          const state = conferenceState(c, now);
          return (
            <button
              type="button"
              key={c.conversation_id}
              className="conf-item"
              data-dim={state === "ended" || state === "cancelled"}
              onClick={() => {
                modals.closeAll();
                setApp({ sidebar: "chats" });
                openConversation(c.conversation_id);
              }}
            >
              <span className="flex1" style={{ minWidth: 0 }}>
                <span className="row-title truncate">{c.title}</span>
                <span className="row-sub">
                  {formatConferenceTime(c.starts_at, locale)} · {durationLabel(c.duration_min)} · {t("conference.people", { count: c.member_count, max: c.max_people })}
                </span>
              </span>
              <StateBadge state={state} />
            </button>
          );
        })}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            modals.closeAll();
            openNewConference();
          }}
        >
          <Icon name="plus" size={16} />
          {t("conference.newTitle")}
        </button>
      </div>
    </div>
  );
}

export function openConferences() {
  modals.open({ title: i18n.t("conference.listTitle"), children: <ConferencesList /> });
}

// ---------------------------------------------------------------------------
// in the conversation
// ---------------------------------------------------------------------------

function confirmCancel(c: Conference) {
  const t = i18n.t.bind(i18n);
  modals.openConfirmModal({
    title: t("conference.cancelTitle"),
    children: <div className="hint">{t("conference.cancelBody")}</div>,
    labels: { confirm: t("conference.cancel"), cancel: t("common.back") },
    confirmProps: { color: "red" },
    onConfirm: () =>
      void attempt(() => api.cancelConference({ conversation_id: c.conversation_id })).then((r) => {
        if (r) storeConference(r);
      }),
  });
}

function confirmNewLink(c: Conference) {
  const t = i18n.t.bind(i18n);
  modals.openConfirmModal({
    title: t("invite.resetTitle"),
    children: <div className="hint">{t("conference.newLinkBody")}</div>,
    labels: { confirm: t("invite.reset"), cancel: t("common.cancel") },
    onConfirm: () =>
      void attempt(() => api.setGroupInvite({ conversation_id: c.conversation_id, enabled: true, reset: true })).then((g) => {
        if (!g) return;
        setApp((s) => ({ groups: { ...s.groups, [g.conversation_id]: g } }));
        if (g.conference) openConferenceLink(g.conference);
      }),
  });
}

/** Time, state and "Join" above the messages of a conference's conversation. */
export function ConferenceBanner({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const now = useNow(20_000);
  const fromGroup = useApp((s) => s.groups[conversationId]?.conference);
  const [loaded, setLoaded] = useState<{ id: string; conference: Conference | null } | null>(null);
  const ongoing = useGroupCall((s) => s.ongoing[conversationId]);
  const inCall = useGroupCall((s) => s.call !== null);
  const busy = useCall((s) => s.call !== null);
  useEffect(() => {
    let alive = true;
    api
      .getConference({ conversation_id: conversationId })
      .then((c) => alive && setLoaded({ id: conversationId, conference: c }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId]);
  const c = fromGroup ?? (loaded?.id === conversationId ? loaded.conference : null);
  if (!c) return null;
  const state = conferenceState(c, now);
  const live = !!ongoing && !ongoing.ended;
  const startable = canStartCall(c, now);
  let status: string;
  if (state === "cancelled") status = t("conference.state.cancelled");
  else if (state === "ended") status = t("conference.state.ended");
  else if (state === "open") status = now >= c.starts_at ? t("conference.inProgress") : t("conference.opensNow");
  else status = t("conference.opensAt", { time: formatTime(c.opens_at, locale) });
  const actions: MenuAction[] = [];
  if (c.link) {
    actions.push({ key: "link", label: t("conference.showLink"), icon: <Icon name="copy" size={18} />, onClick: () => openConferenceLink(c) });
  }
  if (c.mine && state !== "cancelled") {
    actions.push({ key: "newlink", label: t("invite.reset"), icon: <Icon name="edit" size={18} />, onClick: () => confirmNewLink(c) });
  }
  actions.push({ key: "rec", label: t("recording.listTitle"), icon: <Icon name="download" size={18} />, onClick: () => openRecordings(conversationId) });
  if (c.mine && (state === "upcoming" || state === "open")) {
    actions.push({ key: "cancel", label: t("conference.cancel"), icon: <Icon name="x" size={18} />, color: "red", onClick: () => confirmCancel(c) });
  }
  return (
    <div className="conf-banner" data-state={state} data-testid="conference-banner">
      <Icon name="clock" size={17} />
      <div className="flex1" style={{ minWidth: 0 }}>
        <div className="truncate conf-banner-when">
          {formatConferenceTime(c.starts_at, locale)} · {durationLabel(c.duration_min)}
        </div>
        <div className="conf-banner-sub truncate">
          {status} · {t("conference.people", { count: c.member_count, max: c.max_people })} · {t(`conference.recordingShort.${c.recording}`)}
        </div>
      </div>
      {/* While a call is on, the "call in progress" banner below has the Join button. */}
      {!live && !inCall && state !== "cancelled" && (
        <>
          <button
            type="button"
            className="btn btn-secondary conf-banner-btn"
            disabled={!startable || busy}
            title={startable ? undefined : status}
            data-testid="conference-start-audio"
            onClick={() => openPreJoin(conversationId, { video: false })}
          >
            <Icon name="phone" size={16} />
            {t("conference.start")}
          </button>
          <button
            type="button"
            className="btn btn-secondary conf-banner-btn"
            disabled={!startable || busy}
            aria-label={t("groupCall.startVideo")}
            title={t("groupCall.startVideo")}
            onClick={() => openPreJoin(conversationId, { video: true })}
          >
            <Icon name="video" size={16} />
          </button>
        </>
      )}
      <AdaptiveMenu
        target={
          <button type="button" className="icon-btn" aria-label={t("common.more")} data-testid="conference-menu">
            <Icon name="more" size={19} />
          </button>
        }
        actions={actions}
      />
    </div>
  );
}
