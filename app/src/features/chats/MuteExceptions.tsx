// A muted chat's exceptions (crates/chat-core/src/engine/chat_alerts.rs): @mentions of us,
// replies to our messages, mentions of everyone and calls can still notify. Synced to our other devices.

import { modals } from "@mantine/modals";
import { IconAt, IconMessageReply, IconUsers } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { ringsWhileMuted } from "../../lib/notificationProfiles";
import { patchConversation } from "../../store/actions";
import { useApp } from "../../store/app";

export function MuteExceptions({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const conv = useApp((s) => s.conversations[conversationId]);
  if (!conv) return null;
  const mentions = conv.notify_mentions !== false;
  const everyone = conv.notify_everyone !== false;
  const replies = !!conv.notify_replies;
  const calls = ringsWhileMuted(conv);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="hint">{t("chat.exceptions.hint")}</div>
      <div className="list-card">
        <ToggleRow
          icon={<IconAt size={19} />}
          label={t("chat.exceptions.mentions")}
          on={mentions}
          onToggle={() => void patchConversation(conv.id, { notify_mentions: !mentions })}
        />
        {conv.kind === "group" && (
          <ToggleRow
            icon={<IconUsers size={19} />}
            label={t("chat.exceptions.everyone")}
            on={everyone}
            onToggle={() => void patchConversation(conv.id, { notify_everyone: !everyone })}
          />
        )}
        <ToggleRow
          icon={<IconMessageReply size={19} />}
          label={t("chat.exceptions.replies")}
          on={replies}
          onToggle={() => void patchConversation(conv.id, { notify_replies: !replies })}
        />
        <ToggleRow icon={<Icon name="phone" size={19} />} label={t("chat.exceptions.calls")} on={calls} onToggle={() => void patchConversation(conv.id, { ring_calls: !calls })} />
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-primary" onClick={() => modals.closeAll()}>
          {t("common.ok")}
        </button>
      </div>
    </div>
  );
}
