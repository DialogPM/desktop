// Notification profiles (lib/notificationProfiles.ts): the list in Settings → Notifications, the
// editor (name, emoji, allowed chats, calls, @mentions, schedule) and "Turn on" with how long.

import { Popover, TextInput } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconAt, IconBellCog } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmojiPicker } from "../../components/EmojiPicker";
import { Switch, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { OptionsDialog } from "../../components/OptionsDialog";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { chatRef } from "../../lib/chatFolders";
import {
  blankProfile,
  hourFromNow,
  MAX_PROFILE_NAME,
  PROFILE_FOREVER,
  profileLabel,
  profileUntilText,
  saveProfiles,
  scheduleText,
  setProfileActive,
  UNTIL_SCHEDULE_END,
  useProfiles,
} from "../../lib/notificationProfiles";
import type { Conversation, NotificationProfile, ProfileSchedule } from "../../lib/types";
import { attempt } from "../../store/actions";
import { useApp } from "../../store/app";
import { ChatPicker } from "../chats/folders";

async function save(profiles: NotificationProfile[]): Promise<boolean> {
  return !!(await attempt(async () => {
    await saveProfiles(profiles);
    return true;
  }));
}

/** Asks how long a profile stays on, then turns it on. */
export function openProfileOnDialog(p: NotificationProfile) {
  const t = i18n.t.bind(i18n);
  const end = useProfiles.getState().schedule_ends[p.id];
  const options = [
    { value: "forever", label: t("notifProfiles.choice.forever") },
    { value: "1h", label: t("notifProfiles.choice.hour") },
    ...(end ? [{ value: "schedule", label: t("notifProfiles.choice.schedule"), hint: profileUntilText(end) }] : []),
  ];
  modals.open({
    title: t("notifProfiles.turnOnTitle", { name: profileLabel(p) }),
    children: (
      <OptionsDialog
        options={options}
        initial="forever"
        confirmLabel={t("notifProfiles.turnOn")}
        onConfirm={(v) =>
          void attempt(() => setProfileActive(p.id, v === "1h" ? hourFromNow() : v === "schedule" ? UNTIL_SCHEDULE_END : PROFILE_FOREVER))
        }
      />
    ),
  });
}

/** On: off; off: asks how long. */
export function toggleProfile(p: NotificationProfile) {
  if (useProfiles.getState().active?.id === p.id) void attempt(() => setProfileActive(null, 0));
  else openProfileOnDialog(p);
}

export function openProfileEditor(profile?: NotificationProfile) {
  const t = i18n.t.bind(i18n);
  const { profiles, max } = useProfiles.getState();
  if (!profile && profiles.length >= max) {
    modals.openConfirmModal({
      title: t("notifProfiles.title"),
      children: <div className="hint">{t("notifProfiles.limit", { count: max })}</div>,
      labels: { confirm: t("common.ok"), cancel: t("common.cancel") },
    });
    return;
  }
  modals.open({
    title: profile ? t("notifProfiles.edit") : t("notifProfiles.new"),
    size: "md",
    children: <ProfileEditor initial={profile ?? blankProfile()} isNew={!profile} />,
  });
}

function timeValue(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function parseTime(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

const WORK_SCHEDULE: ProfileSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: 9 * 60, end: 17 * 60 };

function ProfileEditor({ initial, isNew }: { initial: NotificationProfile; isNew: boolean }) {
  const { t } = useTranslation();
  const [p, setP] = useState<NotificationProfile>(initial);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const conversations = useApp((s) => s.conversations);
  const byRef = useMemo(() => {
    const m = new Map<string, Conversation>();
    for (const c of Object.values(conversations)) {
      const r = chatRef(c);
      if (r) m.set(r, c);
    }
    return m;
  }, [conversations]);
  const valid = !!p.name.trim();
  const sched = p.schedule ?? null;
  const setSched = (patch: Partial<ProfileSchedule>) => setP((cur) => ({ ...cur, schedule: { ...(cur.schedule ?? WORK_SCHEDULE), ...patch } }));

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const cur = useProfiles.getState().profiles;
    const ok = await save(isNew ? [...cur, p] : cur.map((x) => (x.id === p.id ? p : x)));
    setBusy(false);
    if (ok) modals.closeAll();
  };

  const remove = async () => {
    if (await save(useProfiles.getState().profiles.filter((x) => x.id !== p.id))) modals.closeAll();
  };

  if (picking) {
    return (
      <ChatPicker
        title={t("notifProfiles.allowed")}
        selected={p.allowed}
        onDone={(refs) => {
          setP((cur) => ({ ...cur, allowed: refs }));
          setPicking(false);
        }}
        onCancel={() => setPicking(false)}
      />
    );
  }

  // 2024-01-01 is a Monday.
  const dayName = (d: number) => new Date(2024, 0, 1 + d).toLocaleDateString(i18n.language, { weekday: "short" });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
        <Popover opened={emojiOpen} onChange={setEmojiOpen} position="bottom-start" withinPortal shadow="lg">
          <Popover.Target>
            <button type="button" className="btn btn-secondary folder-emoji-btn" aria-label={t("notifProfiles.emoji")} onClick={() => setEmojiOpen((o) => !o)}>
              {p.emoji || <IconBellCog size={20} />}
            </button>
          </Popover.Target>
          <Popover.Dropdown p={0}>
            <EmojiPicker
              onPick={(e) => {
                setP((cur) => ({ ...cur, emoji: e }));
                setEmojiOpen(false);
              }}
            />
          </Popover.Dropdown>
        </Popover>
        <TextInput
          style={{ flex: 1 }}
          label={t("notifProfiles.name")}
          placeholder={t("notifProfiles.namePlaceholder")}
          value={p.name}
          maxLength={MAX_PROFILE_NAME}
          data-autofocus
          onChange={(e) => {
            const v = e.currentTarget.value;
            setP((cur) => ({ ...cur, name: v }));
          }}
        />
      </div>
      <div className="sub-label">{t("notifProfiles.allowed")}</div>
      <div className="hint">{t("notifProfiles.allowedHint")}</div>
      <div className="list-card">
        {p.allowed.map((r) => {
          const c = byRef.get(r);
          return (
            <div key={r} className="folder-chat-row">
              <UserAvatar name={c?.title ?? "?"} path={c?.avatar_path ?? null} seed={c?.id ?? r} size={30} group={r.startsWith("group:")} />
              <span className="flex1 folder-chat-name">{c?.title ?? t("folders.unknownChat")}</span>
              <button type="button" className="icon-btn" aria-label={t("folders.removeChat")} onClick={() => setP((cur) => ({ ...cur, allowed: cur.allowed.filter((x) => x !== r) }))}>
                <Icon name="x" size={15} />
              </button>
            </div>
          );
        })}
        <button type="button" className="toggle-row" onClick={() => setPicking(true)}>
          <span className="ic">
            <Icon name="plus" size={19} />
          </span>
          <div className="flex1 toggle-label">{t("notifProfiles.addAllowed")}</div>
        </button>
      </div>
      <div className="list-card">
        <ToggleRow
          icon={<Icon name="phone" size={19} />}
          label={t("notifProfiles.callsEveryone")}
          sub={t("notifProfiles.callsEveryoneHint")}
          on={p.calls_from_everyone}
          onToggle={() => setP((c) => ({ ...c, calls_from_everyone: !c.calls_from_everyone }))}
        />
        <ToggleRow icon={<IconAt size={19} />} label={t("notifProfiles.mentions")} on={p.mentions} onToggle={() => setP((c) => ({ ...c, mentions: !c.mentions }))} />
        <ToggleRow
          icon={<Icon name="clock" size={19} />}
          label={t("notifProfiles.schedule")}
          sub={sched?.enabled ? scheduleText(sched) : t("notifProfiles.scheduleHint")}
          on={!!sched?.enabled}
          onToggle={() => setSched({ enabled: !sched?.enabled })}
        />
      </div>
      {sched?.enabled && (
        <div className="list-card">
          <div className="list-card-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label={t("notifProfiles.schedule")}>
              {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                const on = sched.days.includes(d);
                return (
                  <button
                    type="button"
                    key={d}
                    className={on ? "btn btn-primary" : "btn btn-secondary"}
                    data-size="sm"
                    aria-pressed={on}
                    onClick={() => setSched({ days: on ? sched.days.filter((x) => x !== d) : [...sched.days, d].sort((a, b) => a - b) })}
                  >
                    {dayName(d)}
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <TextInput
                type="time"
                label={t("notifProfiles.start")}
                value={timeValue(sched.start)}
                onChange={(e) => {
                  const v = parseTime(e.currentTarget.value);
                  if (v !== null) setSched({ start: v });
                }}
              />
              <TextInput
                type="time"
                label={t("notifProfiles.end")}
                value={timeValue(sched.end)}
                onChange={(e) => {
                  const v = parseTime(e.currentTarget.value);
                  if (v !== null) setSched({ end: v });
                }}
              />
            </div>
            {sched.end < sched.start && <div className="hint">{t("notifProfiles.overnight")}</div>}
            {sched.days.length === 0 && <div className="hint">{t("notifProfiles.noDays")}</div>}
          </div>
        </div>
      )}
      {!valid && <div className="hint">{t("notifProfiles.needName")}</div>}
      <div className="dialog-actions">
        {!isNew && (
          <button type="button" className="btn btn-danger" style={{ marginRight: "auto" }} onClick={() => void remove()} disabled={busy}>
            {t("notifProfiles.delete")}
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={!valid || busy}>
          {t("common.save")}
        </button>
      </div>
    </div>
  );
}

/** Settings → Notifications → Notification profiles. */
export function ProfilesSettings() {
  const { t } = useTranslation();
  const { profiles, active, max } = useProfiles();
  const full = profiles.length >= max;
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("notifProfiles.title")}
      </div>
      <div className="list-card">
        <div className="list-card-body" style={{ paddingBottom: 0 }}>
          <div className="hint">{t("notifProfiles.hint")}</div>
        </div>
        {profiles.map((p) => {
          const on = active?.id === p.id;
          const sub = on ? `${t("notifProfiles.on")} · ${profileUntilText(active.until)}` : p.schedule?.enabled ? scheduleText(p.schedule) : t("notifProfiles.off");
          return (
            <div key={p.id} className="folder-row">
              <span className="ic">{p.emoji || <IconBellCog size={19} />}</span>
              <button type="button" className="flex1 folder-row-name" onClick={() => openProfileEditor(p)} style={{ textAlign: "left" }}>
                <div className="toggle-label">{p.name}</div>
                <div className="toggle-sub">{sub}</div>
              </button>
              <button type="button" className="icon-btn" aria-label={t("notifProfiles.edit")} onClick={() => openProfileEditor(p)}>
                <Icon name="edit" size={16} />
              </button>
              <button type="button" className="icon-btn" role="switch" aria-checked={on} aria-label={on ? t("notifProfiles.turnOff") : t("notifProfiles.turnOn")} onClick={() => toggleProfile(p)}>
                <Switch on={on} />
              </button>
            </div>
          );
        })}
        <button type="button" className="toggle-row" onClick={() => openProfileEditor()} disabled={full}>
          <span className="ic">
            <Icon name="plus" size={19} />
          </span>
          <div className="flex1">
            <div className="toggle-label">{t("notifProfiles.new")}</div>
            {full && <div className="toggle-sub">{t("notifProfiles.limit", { count: max })}</div>}
          </div>
        </button>
      </div>
    </>
  );
}
