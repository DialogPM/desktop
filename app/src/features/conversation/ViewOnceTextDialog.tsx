// Composes a view-once text (crates/chat-core/src/engine/view_once.rs): text alone, opened once
// by the recipient, optionally visible for a few seconds only once opened.

import { Button, Group, Modal, SegmentedControl, Stack, Text, Textarea } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { useIsMobile } from "../../lib/hooks";
import { api } from "../../lib/api";
import { attempt } from "../../store/actions";
import { upsertMessage } from "../../store/app";

/** Seconds a view-once message may stay visible once opened (the core's VISIBLE_FOR_CHOICES); 0: until closed. */
export const VISIBLE_FOR_CHOICES = [0, 5, 10, 30, 60, 300] as const;

/** The longest text of a message (the core's MAX_TEXT, in characters). */
const MAX_TEXT = 65536;

export function visibleForLabel(seconds: number, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (!seconds) return t("viewOnce.untilClosed");
  return seconds < 60 ? t("viewOnce.seconds", { n: seconds }) : t("viewOnce.minutes", { n: seconds / 60 });
}

export function ViewOnceTextDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [text, setText] = useState("");
  const [visibleFor, setVisibleFor] = useState<number>(0);
  const [sending, setSending] = useState(false);
  const ready = !!text.trim() && text.length <= MAX_TEXT;

  const send = async () => {
    if (!ready || sending) return;
    setSending(true);
    // Never a reply: the composer's quote stays for the next message.
    const m = await attempt(() => api.sendMessage({ conversation_id: conversationId, text: text.trim(), view_once: true, ...(visibleFor ? { visible_for: visibleFor } : {}) }));
    setSending(false);
    if (m) {
      upsertMessage(m);
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("viewOnce.composeTitle")} size="md" fullScreen={mobile}>
      <Stack gap="sm">
        <Textarea
          placeholder={t("viewOnce.composePlaceholder")}
          value={text}
          autosize
          minRows={3}
          maxRows={10}
          maxLength={MAX_TEXT}
          data-autofocus
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <Text size="sm" fw={600}>
          {t("viewOnce.visibleLabel")}
        </Text>
        <SegmentedControl
          fullWidth
          size="xs"
          value={String(visibleFor)}
          onChange={(v) => setVisibleFor(Number(v))}
          data={VISIBLE_FOR_CHOICES.map((s) => ({ value: String(s), label: visibleForLabel(s, t) }))}
        />
        <Text size="xs" c="dimmed">
          {t("viewOnce.composeHint")}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button leftSection={<Icon name="send" size={17} />} onClick={() => void send()} disabled={!ready} loading={sending}>
            {t("composer.send")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
