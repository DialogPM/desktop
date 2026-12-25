// Call links in the Calls tab: making one, the list (each with Join), and a call link's
// settings (its link: copy, share, reset, turn off; name, approval, expiry; the people in it,
// whom an admin can make admins; deleting it). A call link is a group made for its call
// (crates/chat-core/src/engine/call_links.rs); its call is the group call (store/groupCalls.ts),
// entered through the pre-join screen (PreJoin.tsx).

import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconLink } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot, TextField, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { openLinkQr, ShowQrButton } from "../../components/LinkQr";
import { AdaptiveMenu, type MenuAction } from "../../components/Menus";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { EXPIRY_CHOICES, expiresAtOf, type ExpiryChoice } from "../../lib/callLinks";
import { formatConferenceTime } from "../../lib/conference";
import { useLocale } from "../../lib/hooks";
import { copyText } from "../../lib/platform";
import type { CallLink, GroupInfo } from "../../lib/types";
import { attempt, errorText, notifyOk, reloadConversations } from "../../store/actions";
import { setApp } from "../../store/app";
import { dropCallLink, putCallLink, useCallLinks, watchCallLinks } from "../../store/callLinks";
import { useGroupCall } from "../../store/groupCalls";
import { openPreJoin } from "./PreJoin";
import "./call-links.css";

const copyLink = (link: string) => void copyText(link).then((ok) => ok && notifyOk(i18n.t("common.copied")));

/** The share sheet where there is one, else the link is copied. */
async function shareLink(c: CallLink) {
  if (!c.link) return;
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: c.name, text: `${c.name}\n${c.link}` });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  copyLink(c.link);
}

function expiryLine(c: Pick<CallLink, "expires_at" | "expired">, locale: string): string | null {
  if (c.expired) return i18n.t("callLink.expired");
  return c.expires_at ? i18n.t("callLink.expiresAt", { time: formatConferenceTime(c.expires_at, locale) }) : null;
}

// ---------------------------------------------------------------------------
// the section in the Calls tab
// ---------------------------------------------------------------------------

/** "Call links" in the Calls tab, newest first, each with Join. */
export function CallLinksSection() {
  const { t } = useTranslation();
  const links = useCallLinks((s) => s.links);
  useEffect(() => watchCallLinks(), []);
  if (links.length === 0) return null;
  return (
    <>
      <div className="section-label">{t("callLink.section")}</div>
      {links.map((c) => (
        <CallLinkRow key={c.conversation_id} c={c} />
      ))}
    </>
  );
}

function CallLinkRow({ c }: { c: CallLink }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const live = useGroupCall((s) => {
    const info = s.ongoing[c.conversation_id];
    return info && !info.ended ? new Set(info.participants.map((p) => p.account_id)).size : 0;
  });
  const here = useGroupCall((s) => s.call?.conversationId === c.conversation_id && s.call.phase !== "incoming");
  const sub = [
    live > 0 ? t("callLink.inCall", { count: live }) : null,
    c.join_requests > 0 ? t("callLink.waitingCount", { count: c.join_requests }) : null,
    expiryLine(c, locale),
    c.admin && !c.link_on ? t("callLink.linkOff") : null,
  ].filter(Boolean);
  const actions: MenuAction[] = [
    ...(c.link ? [{ key: "copy", label: t("common.copy"), icon: <Icon name="copy" size={18} />, onClick: () => copyLink(c.link!) }] : []),
    ...(c.link ? [{ key: "share", label: t("callLink.share"), icon: <Icon name="share" size={18} />, onClick: () => void shareLink(c) }] : []),
    ...(c.link ? [{ key: "qr", label: t("qr.showCode"), icon: <Icon name="qr" size={18} />, onClick: () => openLinkQr(c.link!, c.name) }] : []),
    { key: "settings", label: t("callLink.settings"), icon: <Icon name="gear" size={18} />, onClick: () => openCallLinkSettings(c) },
    { key: "delete", label: t("callLink.delete"), icon: <Icon name="trash" size={18} />, color: "red", onClick: () => confirmDelete(c) },
  ];
  return (
    <div className="call-log-item" data-testid="call-link-row">
      <button type="button" className="row" onClick={() => openCallLinkSettings(c)}>
        <span className="call-link-icon" aria-hidden>
          <IconLink size={20} stroke={1.8} />
        </span>
        <span className="flex1 call-log-text">
          <span className="row-title truncate">{c.name}</span>
          <span className="row-sub call-log-sub truncate">{sub.length ? sub.join(" · ") : t("group.members", { count: c.member_count })}</span>
        </span>
      </button>
      {!here && (
        <button
          type="button"
          className="btn btn-primary"
          data-size="sm"
          disabled={c.expired}
          onClick={() => openPreJoin(c.conversation_id, { video: true })}
          data-testid="call-link-join"
        >
          {t("groupCall.join")}
        </button>
      )}
      <AdaptiveMenu
        target={
          <button type="button" className="icon-btn" aria-label={t("common.more")}>
            <Icon name="more" size={18} />
          </button>
        }
        actions={actions}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// making one
// ---------------------------------------------------------------------------

/** `value` null: none of the choices (an expiry set before, shown above). */
function ExpiryPicker({ value, onChange }: { value: ExpiryChoice | null; onChange: (v: ExpiryChoice) => void }) {
  const { t } = useTranslation();
  return (
    <div className="call-link-expiry" role="radiogroup" aria-label={t("callLink.expiry")}>
      <div className="field-label">{t("callLink.expiry")}</div>
      {EXPIRY_CHOICES.map((choice) => (
        <button type="button" key={choice} className="option-row" role="radio" aria-checked={value === choice} onClick={() => onChange(choice)}>
          <RadioDot on={value === choice} />
          <span>{t(`callLink.expiryChoice.${choice}`)}</span>
        </button>
      ))}
    </div>
  );
}

function NewCallLinkForm() {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [approval, setApproval] = useState(true);
  const [expiry, setExpiry] = useState<ExpiryChoice>("never");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.createCallLink({ name: name.trim(), approval, expires_at: expiresAtOf(expiry, Date.now()) });
      putCallLink(c);
      await reloadConversations();
      modals.closeAll();
      openCallLinkSettings(c);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <div className="call-link-form">
      <TextField
        label={t("callLink.name")}
        placeholder={t("callLink.namePlaceholder")}
        value={name}
        maxLength={100}
        autoFocus
        onChange={(e) => setName(e.currentTarget.value)}
        data-testid="call-link-name"
      />
      <ToggleRow label={t("callLink.approval")} sub={t("callLink.approvalHint")} on={approval} onToggle={() => setApproval((a) => !a)} />
      <ExpiryPicker value={expiry} onChange={setExpiry} />
      <div className="hint" style={{ fontSize: 13 }}>
        {t("callLink.hint", { max: 8 })}
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || !name.trim()} onClick={() => void create()} data-testid="call-link-create">
          {busy ? <Loader size={16} color="currentColor" /> : t("callLink.create")}
        </button>
      </div>
    </div>
  );
}

export function openNewCallLink() {
  modals.open({ title: i18n.t("callLink.newTitle"), children: <NewCallLinkForm /> });
}

// ---------------------------------------------------------------------------
// a call link's settings
// ---------------------------------------------------------------------------

function confirmDelete(c: CallLink) {
  modals.openConfirmModal({
    title: i18n.t("callLink.delete"),
    children: <div className="hint">{i18n.t(c.admin ? "callLink.deleteBody" : "callLink.leaveBody")}</div>,
    labels: { confirm: i18n.t("callLink.delete"), cancel: i18n.t("common.cancel") },
    confirmProps: { color: "red" },
    onConfirm: () =>
      void attempt(async () => {
        await api.deleteCallLink({ conversation_id: c.conversation_id });
        dropCallLink(c.conversation_id);
        modals.closeAll();
        await reloadConversations();
      }),
  });
}

function CallLinkSettings({ initial }: { initial: CallLink }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [c, setC] = useState(initial);
  const [name, setName] = useState(initial.name);
  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.getGroupInfo({ conversation_id: initial.conversation_id }).then(setGroup).catch(() => undefined);
  }, [initial.conversation_id]);

  const run = async (fn: () => Promise<CallLink>) => {
    setBusy(true);
    const next = await attempt(fn);
    if (next) {
      setC(next);
      putCallLink(next);
    }
    setBusy(false);
  };
  const promote = async (accountId: string, admin: boolean) => {
    const g = await attempt(() => api.setGroupAdmin({ conversation_id: c.conversation_id, account_id: accountId, admin }));
    if (g) setGroup(g);
  };
  const confirmReset = () =>
    modals.openConfirmModal({
      title: t("invite.reset"),
      children: <div className="hint">{t("callLink.resetBody")}</div>,
      labels: { confirm: t("invite.reset"), cancel: t("common.cancel") },
      onConfirm: () => void run(() => api.resetCallLink({ conversation_id: c.conversation_id })),
    });
  const expiry = expiryLine(c, locale);

  return (
    <div className="call-link-form">
      {c.link ? (
        <div className="invite-link-box">
          <span className="invite-link-text" data-testid="call-link-link">
            {c.link}
          </span>
          <button type="button" className="btn btn-secondary" onClick={() => copyLink(c.link!)}>
            <Icon name="copy" size={16} />
            {t("common.copy")}
          </button>
        </div>
      ) : (
        <div className="hint">{c.admin ? t("callLink.linkOff") : t("callLink.notAdmin")}</div>
      )}
      {c.link && <ShowQrButton link={c.link} name={c.name} />}
      {expiry && <div className="hint">{expiry}</div>}
      {c.admin && (
        <>
          <div className="call-link-buttons">
            {c.link && (
              <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => void shareLink(c)}>
                {t("callLink.share")}
              </button>
            )}
            {c.link_on ? (
              <>
                <button type="button" className="btn btn-secondary" data-size="sm" disabled={busy} onClick={confirmReset}>
                  {t("invite.reset")}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  data-size="sm"
                  disabled={busy}
                  onClick={() => void run(() => api.setCallLinkOn({ conversation_id: c.conversation_id, on: false }))}
                >
                  {t("invite.turnOff")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-secondary"
                data-size="sm"
                disabled={busy}
                onClick={() => void run(() => api.setCallLinkOn({ conversation_id: c.conversation_id, on: true }))}
              >
                {t("callLink.turnOn")}
              </button>
            )}
          </div>
          <div className="call-link-rename">
            <TextField label={t("callLink.name")} value={name} maxLength={100} onChange={(e) => setName(e.currentTarget.value)} />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || !name.trim() || name.trim() === c.name}
              onClick={() => void run(() => api.updateCallLink({ conversation_id: c.conversation_id, name: name.trim() }))}
            >
              {t("common.save")}
            </button>
          </div>
          <ToggleRow
            label={t("callLink.approval")}
            sub={t("callLink.approvalHint")}
            on={c.approval}
            disabled={busy || !c.link_on}
            onToggle={() => void run(() => api.updateCallLink({ conversation_id: c.conversation_id, approval: !c.approval }))}
          />
          <ExpiryPicker
            value={c.expires_at ? null : "never"}
            onChange={(choice) =>
              void run(() =>
                api.updateCallLink(
                  choice === "never"
                    ? { conversation_id: c.conversation_id, clear_expiry: true }
                    : { conversation_id: c.conversation_id, expires_at: expiresAtOf(choice, Date.now()) ?? undefined },
                ),
              )
            }
          />
        </>
      )}
      {group && group.members.length > 0 && (
        <div className="call-link-people">
          <div className="field-label">{t("group.members", { count: group.member_count })}</div>
          {group.members.map((m) => (
            <div key={m.account_id} className="call-link-person">
              <UserAvatar name={m.display_name} path={m.avatar_path} seed={m.account_id} size={32} />
              <span className="flex1 truncate">{m.display_name}</span>
              {m.role === "admin" ? (
                <span className="hint">{t("group.admin")}</span>
              ) : (
                c.admin && (
                  <button type="button" className="link-btn" onClick={() => void promote(m.account_id, true)}>
                    {t("group.makeAdmin")}
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" style={{ color: "var(--danger)" }} onClick={() => confirmDelete(c)}>
          {t("callLink.delete")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={c.expired}
          onClick={() => {
            modals.closeAll();
            openPreJoin(c.conversation_id, { video: true });
          }}
        >
          {t("groupCall.join")}
        </button>
      </div>
    </div>
  );
}

export function openCallLinkSettings(c: CallLink) {
  setApp({ sidebar: "calls" });
  modals.open({ title: c.name, children: <CallLinkSettings initial={c} /> });
}

/** "Create call link" button for the Calls tab's header (hidden with an older core). */
export function NewCallLinkButton() {
  const { t } = useTranslation();
  const supported = useCallLinks((s) => s.supported);
  if (!supported) return null;
  return (
    <button type="button" className="icon-btn" onClick={openNewCallLink} aria-label={t("callLink.create")} title={t("callLink.create")} data-testid="call-link-new">
      <IconLink size={19} stroke={1.8} />
    </button>
  );
}
