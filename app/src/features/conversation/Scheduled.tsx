// Scheduled messages ("send later", crates/chat-core/src/engine/scheduled.rs): kept encrypted on
// this device and sent by the core at their time while the app runs (at the next start when it
// was closed then). The list is not synced to the other devices: the UI says so.

import { Button, Checkbox, Group, Modal, Stack, Text, Textarea } from "@mantine/core";
import { IconBellOff } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api, onEvent } from "../../lib/api";
import { formatDateTime, formatTime } from "../../lib/format";
import { useIsMobile, useLocale } from "../../lib/hooks";
import { previewText } from "../../lib/messageText";
import { fromLocalInput, sendLaterPresets, toLocalInput, validSendAt } from "../../lib/scheduleTimes";
import type { Conversation, ScheduledMessage } from "../../lib/types";
import { attempt } from "../../store/actions";
import { upsertMessage } from "../../store/app";

/** Picks when a message goes: presets, or a date and time. */
export function SendLaterDialog({ onPick, onClose, initial }: { onPick: (sendAt: number, silent: boolean) => void; onClose: () => void; initial?: number }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const mobile = useIsMobile();
  const [silent, setSilent] = useState(false);
  const [now] = useState(() => Date.now());
  const presets = sendLaterPresets(now);
  const [custom, setCustom] = useState(() => toLocalInput(initial ?? presets.inOneHour));
  const customAt = fromLocalInput(custom);
  const customOk = validSendAt(customAt, Date.now());

  const preset = (label: string, at: number) => (
    <button type="button" className="row" onClick={() => onPick(at, silent)}>
      <span className="row-icon" data-tone="soft">
        <Icon name="clock" size={20} />
      </span>
      <div className="flex1">
        <div className="row-title">{label}</div>
        <div className="row-sub">{formatDateTime(at, locale)}</div>
      </div>
    </button>
  );

  return (
    <Modal opened onClose={onClose} title={t("scheduled.sendLater")} size="sm" fullScreen={mobile}>
      <Stack gap="xs">
        {/* Only for a new one: a scheduled message keeps what it was given. */}
        {initial === undefined && <Checkbox label={t("composer.sendSilent")} checked={silent} onChange={(e) => setSilent(e.currentTarget.checked)} />}
        {initial === undefined && (
          <div>
            {preset(t("scheduled.inOneHour"), presets.inOneHour)}
            {presets.tonight !== null && preset(t("scheduled.tonight", { time: formatTime(presets.tonight, locale) }), presets.tonight)}
            {preset(t("scheduled.tomorrow", { time: formatTime(presets.tomorrowMorning, locale) }), presets.tomorrowMorning)}
          </div>
        )}
        <Text size="sm" fw={600}>
          {t("scheduled.custom")}
        </Text>
        <input
          type="datetime-local"
          className="send-later-input"
          value={custom}
          min={toLocalInput(now + 60_000)}
          onChange={(e) => setCustom(e.currentTarget.value)}
          aria-label={t("scheduled.custom")}
        />
        {!customOk && custom && <div className="error-text">{t("scheduled.pastTime")}</div>}
        <Text size="xs" c="dimmed">
          {t("scheduled.deviceOnly")}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!customOk} onClick={() => customOk && onPick(customAt, silent)}>
            {t("scheduled.schedule")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** "Scheduled messages (N)" above the composer; opens the list. */
export function ScheduledBar({ conv }: { conv: Conversation }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const count = conv.scheduled_count ?? 0;
  if (!count && !open) return null;
  return (
    <>
      {count > 0 && (
        <div className="pinned-bar">
          <button type="button" className="pinned-main" onClick={() => setOpen(true)}>
            <Icon name="clock" size={17} />
            <span className="pinned-text">
              <span className="pinned-label">{t("scheduled.bar", { count })}</span>
            </span>
          </button>
        </div>
      )}
      {open && <ScheduledList conv={conv} onClose={() => setOpen(false)} />}
    </>
  );
}

function ScheduledList({ conv, onClose }: { conv: Conversation; onClose: () => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const mobile = useIsMobile();
  const [list, setList] = useState<ScheduledMessage[] | null>(null);
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [retiming, setRetiming] = useState<ScheduledMessage | null>(null);
  const [text, setText] = useState("");
  const count = conv.scheduled_count ?? 0;

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .listScheduledMessages({ conversation_id: conv.id })
        .then((l) => alive && setList(l))
        .catch(() => alive && setList([]));
    void load();
    // A message the core could not send at its time stays in the list, with its error: the
    // count does not move, only this event says so.
    const un = onEvent("scheduled_changed", (p) => {
      if (p.conversation_id === conv.id) void load();
    });
    return () => {
      alive = false;
      void un.then((f) => f());
    };
    // The count changes with every change of the list (sent, edited elsewhere in the app).
  }, [conv.id, count]);

  const replace = (s: ScheduledMessage) => setList((l) => (l ?? []).map((x) => (x.id === s.id ? s : x)).sort((a, b) => a.send_at - b.send_at));
  const drop = (id: string) => setList((l) => (l ?? []).filter((x) => x.id !== id));

  const sendNow = async (s: ScheduledMessage) => {
    const m = await attempt(() => api.sendScheduledNow({ id: s.id }));
    if (m) {
      upsertMessage(m);
      drop(s.id);
    }
  };
  const remove = async (s: ScheduledMessage) => {
    if ((await attempt(() => api.deleteScheduledMessage({ id: s.id }))) !== undefined) drop(s.id);
  };
  const saveText = async () => {
    if (!editing) return;
    const s = await attempt(() => api.updateScheduledMessage({ id: editing.id, text }));
    if (s) replace(s);
    setEditing(null);
  };
  const retime = async (at: number) => {
    if (!retiming) return;
    const s = await attempt(() => api.updateScheduledMessage({ id: retiming.id, send_at: at }));
    if (s) replace(s);
    setRetiming(null);
  };

  const summary = (s: ScheduledMessage) => {
    const parts: string[] = [];
    if (s.text) parts.push(s.text);
    if (s.attachments.length) parts.push(t("scheduled.attachments", { count: s.attachments.length }));
    if (!parts.length) parts.push(previewText(s.has_location ? "location" : s.contacts ? "contact" : "text", null, t));
    return parts.join(" · ");
  };

  return (
    <>
      <Modal opened={!editing && !retiming} onClose={onClose} title={t("scheduled.title")} size="md" fullScreen={mobile}>
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            {t("scheduled.deviceOnly")}
          </Text>
          {list?.length === 0 && <div className="list-empty">{t("chats.noResults")}</div>}
          {list?.map((s) => (
            <div key={s.id} className="scheduled-item">
              <div className="scheduled-when">
                <Icon name="clock" size={15} />
                {t("scheduled.sendsAt", { when: formatDateTime(s.send_at, locale) })}
                {s.silent && <IconBellOff size={14} role="img" aria-label={t("composer.sendSilent")} />}
              </div>
              <div className="scheduled-text">{summary(s)}</div>
              {s.error && <div className="error-text">{t("scheduled.failed", { error: s.error })}</div>}
              <Group gap="xs" mt={4}>
                <Button size="compact-sm" variant="light" onClick={() => void sendNow(s)}>
                  {t("scheduled.sendNow")}
                </Button>
                <Button size="compact-sm" variant="default" onClick={() => setRetiming(s)}>
                  {t("scheduled.custom")}
                </Button>
                {s.text !== null && (
                  <Button
                    size="compact-sm"
                    variant="default"
                    onClick={() => {
                      setText(s.text ?? "");
                      setEditing(s);
                    }}
                  >
                    {t("message.edit")}
                  </Button>
                )}
                <Button size="compact-sm" variant="subtle" color="red" onClick={() => void remove(s)}>
                  {t("message.delete")}
                </Button>
              </Group>
            </div>
          ))}
        </Stack>
      </Modal>
      {editing && (
        <Modal opened onClose={() => setEditing(null)} title={t("scheduled.editTitle")} size="md" fullScreen={mobile}>
          <Stack gap="sm">
            <Textarea value={text} autosize minRows={3} maxRows={10} data-autofocus onChange={(e) => setText(e.currentTarget.value)} />
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setEditing(null)}>
                {t("common.cancel")}
              </Button>
              <Button disabled={!text.trim() && !editing.attachments.length} onClick={() => void saveText()}>
                {t("common.save")}
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {retiming && <SendLaterDialog initial={retiming.send_at} onPick={(at) => void retime(at)} onClose={() => setRetiming(null)} />}
    </>
  );
}
