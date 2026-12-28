// The profile behind an @mention, from what this device already knows: the group's member list
// and our contacts. Nothing is asked of the server, so a tap on a mention tells nobody anything.

import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import { OfficialBadge } from "../../components/OfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { formatAccountNumber } from "../../lib/format";
import { knownPerson } from "../../lib/mentions";
import { openConversation, openDirect } from "../../store/actions";
import { getApp, setApp, useApp } from "../../store/app";
import { memberName } from "../info/GroupInfoView";

/** Opens the profile of someone mentioned in a chat, or says that it is not available. */
export function openMentionProfile(conversationId: string, accountId: string) {
  const s = getApp();
  if (!knownPerson(s.groups[conversationId], s.contacts, accountId)) {
    notifications.show({ message: i18n.t("mention.noProfile") });
    return;
  }
  modals.open({ title: i18n.t("contact.info"), children: <MentionProfile conversationId={conversationId} accountId={accountId} /> });
}

function MentionProfile({ conversationId, accountId }: { conversationId: string; accountId: string }) {
  const { t } = useTranslation();
  const group = useApp((s) => s.groups[conversationId]);
  const contacts = useApp((s) => s.contacts);
  const profile = useApp((s) => s.profile);
  const direct = useApp((s) => Object.values(s.conversations).find((c) => c.kind === "direct" && c.peer_account_id === accountId && !c.note_to_self));
  const known = knownPerson(group, contacts, accountId);
  if (!known) return <div className="hint">{t("mention.noProfile")}</div>;
  const { member, contact, firstNames } = known;
  const me = !!member?.is_me;
  // As in the member list: in first-name groups only the name the group shows, never the number
  // or our nickname for them.
  const name = me
    ? (profile?.name ?? member!.display_name)
    : firstNames
      ? memberName(member!.display_name, t)
      : (contact?.display_name ?? member?.display_name ?? "");
  const path = me ? profile?.avatar_path : (contact?.avatar_path ?? member?.avatar_path);
  const about = me ? profile?.about : firstNames ? null : contact?.about;
  const number = firstNames && !me ? "" : (contact?.number ?? member?.number ?? "");
  const official = member?.official !== undefined ? member.official : me ? profile?.official : contact?.official;
  return (
    <div>
      <div className="info-hero">
        <UserAvatar name={name} path={path} seed={me ? "me" : accountId} size={96} />
        <div className="info-name">
          <span className="truncate">{name}</span>
          <OfficialBadge label={official} size={19} />
        </div>
        {number && <div className="info-sub">{formatAccountNumber(number)}</div>}
        {about && <div className="info-sub">{about}</div>}
        {member && (member.label || member.role === "admin") && (
          <div className="mention-profile-badges">
            {member.label && <span className="member-label">{member.label}</span>}
            {member.role === "admin" && <span className="badge-soft">{t("group.admin")}</span>}
          </div>
        )}
      </div>
      {!me && !firstNames && (
        <div className="dialog-actions">
          {direct && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                modals.closeAll();
                openConversation(direct.id);
                setApp({ infoOpen: true });
              }}
            >
              {t("contact.info")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              modals.closeAll();
              void openDirect(accountId);
            }}
          >
            {t("contactCard.message")}
          </button>
        </div>
      )}
    </div>
  );
}
