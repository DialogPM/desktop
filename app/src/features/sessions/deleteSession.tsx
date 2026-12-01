// "Delete session" (session row menu, chat header menu): asks first, then deletes the session
// and its messages on our devices; the other side keeps its copy.

import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { attempt } from "../../store/actions";
import { upsertConversation } from "../../store/app";
import { sessionsChanged } from "./store";

export function confirmDeleteSession(conversationId: string, sessionId: string) {
  const t = i18n.t.bind(i18n);
  modals.openConfirmModal({
    title: t("sessions.deleteTitle"),
    children: (
      <Text size="sm" c="dimmed">
        {t("sessions.deleteBody")}
      </Text>
    ),
    // There is no common.delete key: message.delete is the plain "Delete" in every language.
    labels: { confirm: t("message.delete"), cancel: t("common.cancel") },
    confirmProps: { color: "red", "data-session-delete-confirm": true } as Record<string, unknown>,
    onConfirm: () =>
      void (async () => {
        const c = await attempt(() => api.sessionDelete({ session_id: sessionId }));
        if (!c) return;
        // A new current session changes the view: the store reloads the open chat's messages.
        upsertConversation(c);
        sessionsChanged(conversationId);
      })(),
  });
}
