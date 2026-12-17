// "X wants to join" in a group call's screen, for the group's admins: people who opened its
// link (a call link's, or any group's whose link needs approval) wait until an admin lets them
// in or turns them away. Turned away, they cannot ask again with this link
// (crates/chat-core/src/engine/call_links.rs).

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { UserAvatar } from "../../components/UserAvatar";
import { api } from "../../lib/api";
import type { JoinRequest } from "../../lib/types";
import { attempt } from "../../store/actions";
import { setApp, useApp } from "../../store/app";
import "./call-links.css";

/** Asked again this often while the screen is open (a request also refreshes it at once). */
const POLL_MS = 15_000;

export function LobbyRequests({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const group = useApp((s) => s.groups[conversationId]);
  const convAdmin = useApp((s) => s.conversations[conversationId]?.is_admin ?? false);
  const admin = group ? group.my_role === "admin" : convAdmin;
  const pending = group?.join_requests ?? 0;
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (group) return;
    void api
      .getGroupInfo({ conversation_id: conversationId })
      .then((g) => setApp((s) => ({ groups: { ...s.groups, [conversationId]: g } })))
      .catch(() => undefined);
  }, [conversationId, group]);

  useEffect(() => {
    if (!admin) return;
    let alive = true;
    const load = () =>
      api
        .groupJoinRequests({ conversation_id: conversationId })
        .then((r) => alive && setRequests(r))
        .catch(() => undefined);
    void load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [admin, conversationId, pending]);

  if (!admin || requests.length === 0) return null;

  const answer = async (list: JoinRequest[], approve: boolean) => {
    setBusy(true);
    for (const r of list) {
      const g = await attempt(() =>
        approve
          ? api.approveJoinRequest({ conversation_id: conversationId, account_id: r.account_id })
          : api.rejectJoinRequest({ conversation_id: conversationId, account_id: r.account_id }),
      );
      if (g) setApp((s) => ({ groups: { ...s.groups, [conversationId]: g } }));
      setRequests((rs) => rs.filter((x) => x.account_id !== r.account_id));
    }
    setBusy(false);
  };

  const first = requests[0];
  const many = requests.length > 1;
  return (
    <div className="lobby" role="status" aria-live="polite" data-testid="lobby-requests">
      <div className="lobby-head">
        {!many && <UserAvatar name={first.name} path={first.avatar_path} seed={first.account_id} size={28} />}
        <span className="flex1">{many ? t("lobby.many", { count: requests.length }) : t("lobby.wants", { name: first.name })}</span>
        {many && (
          <button type="button" className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {t(open ? "lobby.hide" : "lobby.show")}
          </button>
        )}
        <button type="button" className="btn btn-secondary" data-size="sm" disabled={busy} onClick={() => void answer(many ? requests : [first], false)} data-testid="lobby-deny">
          {t(many ? "lobby.denyAll" : "lobby.deny")}
        </button>
        <button type="button" className="btn btn-primary" data-size="sm" disabled={busy} onClick={() => void answer(many ? requests : [first], true)} data-testid="lobby-approve">
          {t(many ? "lobby.approveAll" : "lobby.approve")}
        </button>
      </div>
      {many && open && (
        <div className="lobby-list">
          {requests.map((r) => (
            <div key={r.account_id} className="lobby-item">
              <UserAvatar name={r.name} path={r.avatar_path} seed={r.account_id} size={28} />
              <span className="flex1 truncate">{r.name}</span>
              <button type="button" className="link-btn" disabled={busy} onClick={() => void answer([r], false)}>
                {t("lobby.deny")}
              </button>
              <button type="button" className="link-btn" disabled={busy} onClick={() => void answer([r], true)}>
                {t("lobby.approve")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
