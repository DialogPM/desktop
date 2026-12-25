// Composes a poll: a question, 2-12 options, one or several answers.

import { Button, Checkbox, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { useIsMobile } from "../../lib/hooks";
import { attempt } from "../../store/actions";
import { getApp, setComposing, upsertMessage } from "../../store/app";
import { MAX_POLL_OPTION, MAX_POLL_OPTIONS, MAX_POLL_QUESTION, MIN_POLL_OPTIONS, pollDraft } from "./pollText";

export function CreatePollDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [multi, setMulti] = useState(false);
  const [silent, setSilent] = useState(false);
  const [sending, setSending] = useState(false);
  const draft = pollDraft(question, options);

  const setOption = (i: number, v: string) =>
    setOptions((cur) => {
      const next = cur.map((o, j) => (j === i ? v : o));
      // A new empty field appears once the last one is filled, up to the limit.
      if (i === next.length - 1 && v.trim() && next.length < MAX_POLL_OPTIONS) next.push("");
      return next;
    });

  const send = async () => {
    if (!draft || sending) return;
    setSending(true);
    const replyTo = getApp().composing[conversationId]?.replyTo?.id ?? null;
    const m = await attempt(() => api.pollSend({ conversation_id: conversationId, question: draft.question, options: draft.options, multi, reply_to: replyTo, ...(silent ? { silent } : {}) }));
    setSending(false);
    if (m) {
      setComposing(conversationId, { replyTo: null });
      upsertMessage(m);
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("poll.createTitle")} size="md" fullScreen={mobile}>
      <Stack gap="sm">
        <TextInput
          label={t("poll.question")}
          placeholder={t("poll.questionPlaceholder")}
          value={question}
          maxLength={MAX_POLL_QUESTION}
          data-autofocus
          onChange={(e) => setQuestion(e.currentTarget.value)}
        />
        <Text size="sm" fw={600}>
          {t("poll.options")}
        </Text>
        {options.map((o, i) => (
          <Group key={i} gap={6} wrap="nowrap">
            <TextInput
              style={{ flex: 1 }}
              placeholder={t("poll.option", { n: i + 1 })}
              value={o}
              maxLength={MAX_POLL_OPTION}
              data-poll-input={i}
              onChange={(e) => setOption(i, e.currentTarget.value)}
            />
            {options.length > MIN_POLL_OPTIONS && (
              <button type="button" className="icon-btn" aria-label={t("poll.removeOption")} onClick={() => setOptions((cur) => cur.filter((_, j) => j !== i))}>
                <Icon name="x" size={16} />
              </button>
            )}
          </Group>
        ))}
        <Checkbox label={t("poll.multi")} checked={multi} onChange={(e) => setMulti(e.currentTarget.checked)} />
        <Checkbox label={t("composer.sendSilent")} checked={silent} onChange={(e) => setSilent(e.currentTarget.checked)} />
        <Text size="xs" c="dimmed">
          {t("poll.visibleHint")}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button leftSection={<Icon name="send" size={17} />} onClick={() => void send()} disabled={!draft} loading={sending}>
            {t("poll.send")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
