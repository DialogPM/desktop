// Group invite links: the admin's link dialog, the join requests list, and joining with a link.

import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { api, parseError } from "../../lib/api";
import { formatConferenceTime, timeZoneLabel } from "../../lib/conference";
import { formatListTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { ShowQrButton } from "../../components/LinkQr";
import { INVITE_LINK_RE, publicGroupName } from "../../lib/inviteLinks";
import { openCallLinkPreJoin } from "../calls/PreJoin";
import { copyText } from "../../lib/platform";
import type { GroupBan, GroupInfo, InvitePreview, JoinRequest } from "../../lib/types";
import { attempt, errorText, notifyError, notifyOk, openConversation, reloadConversations } from "../../store/actions";
import { setApp, useApp } from "../../store/app";


function storeGroup(g: GroupInfo | undefined) {
  if (g) setApp((s) => ({ groups: { ...s.groups, [g.conversation_id]: g } }));
}

// ---------------------------------------------------------------------------
// admins: the link
// ---------------------------------------------------------------------------

/** Public group: the link under a name anyone can look up (chat-core engine/invites.rs). */
function PublicGroupSection({ group }: { group: GroupInfo }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = async (value: string | null) => {
    setBusy(true);
    setError(null);
    try {
      storeGroup(await api.setGroupPublic({ conversation_id: group.conversation_id, name: value }));
      setName("");
    } catch (e) {
      const err = parseError(e);
      setError(err.code === "conflict" ? t("invite.publicTaken") : err.code === "invalid_input" ? t("invite.publicInvalid") : errorText(err));
    }
    setBusy(false);
  };
  const clean = name.trim().replace(/^@/, "").toLowerCase();
  const valid = publicGroupName(`@${clean}`) !== null;
  if (group.public_name) {
    const shown = group.public_link ?? `@${group.public_name}`;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="sub-label">{t("invite.publicTitle")}</div>
        <div className="invite-link-box">
          <span className="invite-link-text" data-testid="public-link">
            {shown}
          </span>
          <button type="button" className="btn btn-secondary" onClick={() => void copyText(shown).then((ok) => ok && notifyOk(t("common.copied")))}>
            <Icon name="copy" size={16} />
            {t("common.copy")}
          </button>
        </div>
        <div className="hint" style={{ fontSize: 13 }}>{t("invite.publicOnHint", { name: `@${group.public_name}` })}</div>
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void set(null)}>
            {t("invite.publicOff")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) void set(clean);
      }}
    >
      <div className="sub-label">{t("invite.publicTitle")}</div>
      <div className="hint" style={{ fontSize: 13 }}>{t("invite.publicHint")}</div>
      <TextField
        label={t("invite.publicName")}
        placeholder="@"
        value={name}
        mono
        onChange={(e) => {
          setName(e.currentTarget.value);
          setError(null);
        }}
        error={error ?? (clean && !valid ? t("invite.publicInvalid") : undefined)}
      />
      <div>
        <button type="submit" className="btn btn-secondary" disabled={!valid || busy}>
          {t("invite.publicMake")}
        </button>
      </div>
    </form>
  );
}

function InviteLinkForm({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const group = useApp((s) => s.groups[conversationId]);
  const [approval, setApproval] = useState(group?.invite_approval ?? false);
  const [busy, setBusy] = useState(false);
  if (!group) return null;
  const link = group.invite_link;

  const set = async (req: { enabled: boolean; approval?: boolean; reset?: boolean }) => {
    setBusy(true);
    storeGroup(await attempt(() => api.setGroupInvite({ conversation_id: conversationId, ...req })));
    setBusy(false);
  };

  if (!link) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="hint" style={{ fontSize: 13.5 }}>{t("invite.hint")}</div>
        <ToggleRow label={t("invite.approval")} sub={t("invite.approvalHint")} on={approval} onToggle={() => setApproval((a) => !a)} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void set({ enabled: true, approval })}>
            <Icon name="plus" size={16} />
            {t("invite.create")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="invite-link-box">
        <span className="invite-link-text" data-testid="invite-link">
          {link}
        </span>
        <button type="button" className="btn btn-secondary" onClick={() => void copyText(link).then((ok) => ok && notifyOk(t("common.copied")))}>
          <Icon name="copy" size={16} />
          {t("common.copy")}
        </button>
      </div>
      <ShowQrButton link={link} name={group.name} />
      <div className="hint" style={{ fontSize: 13 }}>{t("invite.shareHint")}</div>
      <ToggleRow
        label={t("invite.approval")}
        sub={t("invite.approvalHint")}
        on={group.invite_approval}
        disabled={busy}
        onToggle={() => void set({ enabled: true, approval: !group.invite_approval })}
      />
      <PublicGroupSection group={group} />
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() =>
            modals.openConfirmModal({
              title: t("invite.resetTitle"),
              children: <div className="hint">{t("invite.resetBody")}</div>,
              labels: { confirm: t("invite.reset"), cancel: t("common.cancel") },
              onConfirm: () => void set({ enabled: true, reset: true }),
            })
          }
        >
          {t("invite.reset")}
        </button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void set({ enabled: false })}>
          {t("invite.turnOff")}
        </button>
      </div>
    </div>
  );
}

export function openInviteLink(conversationId: string) {
  modals.open({ title: i18n.t("invite.title"), children: <InviteLinkForm conversationId={conversationId} /> });
}

// ---------------------------------------------------------------------------
// admins: requests
// ---------------------------------------------------------------------------

function JoinRequestsList({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const count = useApp((s) => s.groups[conversationId]?.join_requests ?? 0);
  const [list, setList] = useState<JoinRequest[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .groupJoinRequests({ conversation_id: conversationId })
      .then((l) => alive && setList(l))
      .catch((e) => {
        if (!alive) return;
        setList([]);
        notifyError(e);
      });
    return () => {
      alive = false;
    };
  }, [conversationId, count]);

  const decide = async (r: JoinRequest, approve: boolean) => {
    setBusy(r.account_id);
    const req = { conversation_id: conversationId, account_id: r.account_id };
    const g = await attempt(() => (approve ? api.approveJoinRequest(req) : api.rejectJoinRequest(req)));
    storeGroup(g);
    if (g) setList((l) => l?.filter((x) => x.account_id !== r.account_id) ?? null);
    setBusy(null);
  };

  if (!list) return <Loader m="lg" />;
  if (!list.length) return <div className="hint" style={{ padding: "12px 0" }}>{t("invite.noRequests")}</div>;
  return (
    <div className="join-requests">
      {list.map((r) => (
        <div key={r.account_id} className="join-request-row">
          <UserAvatar name={r.name} path={r.avatar_path} seed={r.account_id} size={40} />
          <div className="flex1" style={{ minWidth: 0 }}>
            <div className="row-title truncate">{r.name}</div>
            <div className="row-sub">{t("invite.requestedAt", { when: formatListTime(r.requested_at, locale, t) })}</div>
          </div>
          <button
            type="button"
            className="icon-btn"
            data-tone="muted"
            disabled={busy === r.account_id}
            aria-label={t("invite.reject")}
            title={t("invite.reject")}
            onClick={() => void decide(r, false)}
          >
            <Icon name="x" size={19} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 34, padding: "0 12px" }}
            disabled={busy === r.account_id}
            aria-label={t("invite.approve")}
            onClick={() => void decide(r, true)}
          >
            <Icon name="check" size={16} />
            {t("invite.approve")}
          </button>
        </div>
      ))}
    </div>
  );
}

export function openJoinRequests(conversationId: string) {
  modals.open({ title: i18n.t("invite.requests"), children: <JoinRequestsList conversationId={conversationId} /> });
}

// ---------------------------------------------------------------------------
// admins: removed (banned) members
// ---------------------------------------------------------------------------

function GroupBansList({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [list, setList] = useState<GroupBan[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .groupBans({ conversation_id: conversationId })
      .then((l) => alive && setList(l))
      .catch((e) => {
        if (!alive) return;
        setList([]);
        notifyError(e);
      });
    return () => {
      alive = false;
    };
  }, [conversationId]);

  const unban = async (b: GroupBan) => {
    setBusy(b.account_id);
    const g = await attempt(() => api.unbanGroupMember({ conversation_id: conversationId, account_id: b.account_id }));
    storeGroup(g);
    if (g) {
      setList((l) => l?.filter((x) => x.account_id !== b.account_id) ?? null);
      notifyOk(t("invite.unbanned", { name: b.display_name }));
    }
    setBusy(null);
  };

  if (!list) return <Loader m="lg" />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="hint" style={{ fontSize: 13 }}>{t("invite.bannedHint")}</div>
      {!list.length ? (
        <div className="hint" style={{ padding: "12px 0" }}>{t("invite.noBanned")}</div>
      ) : (
        <div className="join-requests" data-testid="group-bans">
          {list.map((b) => (
            <div key={b.account_id} className="join-request-row">
              <UserAvatar name={b.display_name} path={b.avatar_path} seed={b.account_id} size={40} />
              <div className="flex1" style={{ minWidth: 0 }}>
                <div className="row-title truncate">{b.display_name}</div>
                <div className="row-sub">{t("invite.bannedAt", { when: formatListTime(b.banned_at, locale, t) })}</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ height: 34, padding: "0 12px" }}
                disabled={busy === b.account_id}
                onClick={() => void unban(b)}
              >
                {t("invite.unban")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function openGroupBans(conversationId: string) {
  modals.open({ title: i18n.t("invite.bannedTitle"), children: <GroupBansList conversationId={conversationId} /> });
}

/** Admins: "N people asked to join" above the messages. */
export function JoinRequestsBanner({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const count = useApp((s) => (s.groups[conversationId]?.my_role === "admin" ? s.groups[conversationId]?.join_requests : 0) ?? 0);
  if (!count) return null;
  return (
    <button type="button" className="join-banner" onClick={() => openJoinRequests(conversationId)}>
      <Icon name="users" size={17} />
      <span className="flex1">{t("invite.banner", { count })}</span>
      <span className="link-btn">{t("invite.review")}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// joining with a link
// ---------------------------------------------------------------------------

function JoinLinkForm({ initial }: { initial: string }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  // A link, or the name of a public group ("@name"), which leads to its link.
  const typedLink = text.match(INVITE_LINK_RE)?.[0] ?? null;
  const typedName = typedLink ? null : publicGroupName(text);
  const [named, setNamed] = useState<{ name: string; link: string | null } | null>(null);
  const link = typedLink ?? (named && named.name === typedName ? named.link : null);

  useEffect(() => {
    if (!typedName) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      api
        .findPublicGroup({ name: typedName })
        .then((g) => {
          if (!alive) return;
          setNamed({ name: typedName, link: g?.link ?? null });
          if (!g) {
            setPreview(null);
            setError(t("invite.publicNotFound", { name: `@${typedName}` }));
          }
        })
        .catch((e) => alive && setError(errorText(parseError(e))));
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [typedName, t]);

  useEffect(() => {
    if (!link) return;
    let alive = true;
    api
      .previewGroupInvite({ link })
      .then((p) => {
        if (!alive) return;
        // A call link's link leads to its call: the pre-join screen (and lobby) instead.
        if (p.call_link) {
          openCallLinkPreJoin(link, p);
          return;
        }
        setPreview(p);
        setRequested(p.requested);
        setError(null);
      })
      .catch((e) => {
        if (!alive) return;
        setPreview(null);
        setError(errorText(parseError(e)));
      });
    return () => {
      alive = false;
    };
  }, [link]);

  const open = (conversationId: string | null) => {
    modals.closeAll();
    if (conversationId) {
      setApp({ sidebar: "chats" });
      openConversation(conversationId);
    }
  };

  const join = async () => {
    if (!link) return;
    setBusy(true);
    try {
      const r = await api.joinGroupByLink({ link });
      if (r.status === "requested") setRequested(true);
      else {
        await reloadConversations();
        open(r.conversation_id);
      }
    } catch (e) {
      setError(errorText(parseError(e)));
    }
    setBusy(false);
  };

  const cancel = async () => {
    if (!preview) return;
    setBusy(true);
    await attempt(() => api.cancelJoinRequest({ group_id: preview.group_id }));
    setRequested(false);
    setBusy(false);
  };

  const shown = link ? preview : null;
  const pc = shown?.conference;
  // Why the link does not let us in now, if so (the core refuses the same way).
  const conferenceBlock = !pc ? null : pc.cancelled ? "conference_cancelled" : pc.ended ? "conference_ended" : pc.full ? "conference_full" : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <TextField
        label={t("invite.linkLabel")}
        placeholder="https://dialog.pm/join/#…  ·  @group"
        value={text}
        autoFocus={!initial}
        mono
        onChange={(e) => {
          setText(e.currentTarget.value);
          setError(null);
        }}
        error={text && !link && !typedName ? t("invite.notALink") : (error ?? undefined)}
      />
      {shown && (
        <div className="invite-preview">
          <UserAvatar name={shown.name} path={null} seed={shown.group_id} size={64} group />
          <div className="invite-preview-name">{shown.name}</div>
          <div className="hint">{t("group.subtitle", { count: shown.member_count })}</div>
          {shown.description && <div className="invite-preview-desc">{shown.description}</div>}
          {shown.conference && (
            <div className="invite-preview-conf" data-testid="invite-conference">
              <div style={{ fontWeight: 600 }}>
                {formatConferenceTime(shown.conference.starts_at, locale)} · {t("conference.minutes", { count: shown.conference.duration_min })}
              </div>
              <div className="hint">{t("conference.timeZone", { zone: timeZoneLabel(shown.conference.starts_at) })}</div>
              <div className="hint">{t(`conference.recordingRule.${shown.conference.recording}`)}</div>
              {!shown.is_member && conferenceBlock && (
                <div className="hint" style={{ color: "var(--danger)" }} data-testid="invite-conference-blocked">
                  {t(`errors.${conferenceBlock}`)}
                </div>
              )}
            </div>
          )}
          {shown.approval && !shown.is_member && <div className="hint">{t("invite.needsApproval")}</div>}
          {shown.banned && !shown.is_member && (
            <div className="hint" style={{ color: "var(--danger)" }} data-testid="invite-banned">
              {t("errors.banned")}
            </div>
          )}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        {shown?.is_member ? (
          <button type="button" className="btn btn-primary" onClick={() => open(shown.conversation_id)}>
            {t("invite.open")}
          </button>
        ) : requested ? (
          <>
            <span className="hint" style={{ alignSelf: "center" }}>
              {t("invite.requestSent")}
            </span>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void cancel()}>
              {t("invite.cancelRequest")}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={!shown || busy || !!shown.banned || !!conferenceBlock} onClick={() => void join()}>
            {shown?.approval ? t("invite.askToJoin") : shown?.conference ? t("conference.start") : t("invite.join")}
          </button>
        )}
      </div>
    </div>
  );
}

export function openJoinLink(initial = "") {
  modals.open({ title: i18n.t("invite.joinTitle"), children: <JoinLinkForm initial={initial} /> });
}
