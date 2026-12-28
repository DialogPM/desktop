// Notification profiles ("Work", "Sleep"): while one is on, only the chats it allows notify
// (and @mentions, if it says so); calls ring only from those chats, or from everyone. The list
// and which profile is on live in the core (crates/chat-core/src/engine/notification_profiles.rs),
// which evaluates the schedules, decides which calls ring and syncs everything to our other
// devices; this store mirrors it. The rules for messages below are also those of a muted chat's
// exceptions (engine/chat_alerts.rs); the phone has the same in
// mobile/lib/state/notification_profiles.dart.

import { create } from "zustand";
import i18n from "../i18n";
import { api } from "./api";
import { chatRef, isMuted } from "./chatFolders";
import type { Conversation, Message, NotificationProfile, NotificationProfiles, ProfileSchedule } from "./types";

/** `until` of "until I turn it off" (as DND_FOREVER). */
export const PROFILE_FOREVER = Number.MAX_SAFE_INTEGER;
/** `until` of "until the end of its schedule". */
export const UNTIL_SCHEDULE_END = -1;
/** Ends at or beyond this (ms) mean "until I turn it off". */
const FOREVER_FROM = 1e15;
const HOUR = 3_600_000;
export const MAX_PROFILE_NAME = 32;

export const EMPTY_PROFILES: NotificationProfiles = { profiles: [], active: null, schedule_ends: {}, max: 10 };

export const useProfiles = create<NotificationProfiles>(() => ({ ...EMPTY_PROFILES }));

let expiryTimer = 0;

export function applyProfiles(p: NotificationProfiles) {
  useProfiles.setState({ ...p });
  // Ask again when the profile on should end (the core also announces it within a few seconds).
  window.clearTimeout(expiryTimer);
  const until = p.active?.until ?? 0;
  if (until && until < FOREVER_FROM) {
    expiryTimer = window.setTimeout(() => void loadProfiles(), Math.min(Math.max(until - Date.now(), 0) + 1000, 2 ** 31 - 1));
  }
}

export async function loadProfiles() {
  try {
    applyProfiles(await api.getNotificationProfiles());
  } catch {
    /* older core: no profiles */
  }
}

export function newProfileId(): string {
  return crypto.randomUUID();
}

export function blankProfile(): NotificationProfile {
  return { id: newProfileId(), name: "", emoji: null, allowed: [], calls_from_everyone: false, mentions: true, schedule: null };
}

/** Saves the whole list (the core refuses a bad one; the caller shows the error). */
export async function saveProfiles(profiles: NotificationProfile[]) {
  applyProfiles(await api.setNotificationProfiles({ profiles }));
}

/** Turns a profile on until `until` (PROFILE_FOREVER, an hour from now, UNTIL_SCHEDULE_END), or all off. */
export async function setProfileActive(profileId: string | null, until: number) {
  applyProfiles(await api.setNotificationProfileActive({ profile_id: profileId, until }));
}

export function hourFromNow(now = Date.now()): number {
  return now + HOUR;
}

/** The profile on right now, if any. */
export function activeProfile(s: NotificationProfiles = useProfiles.getState()): NotificationProfile | null {
  const id = s.active?.id;
  return (id && s.profiles.find((p) => p.id === id)) || null;
}

export function isProfileForever(until: number): boolean {
  return until >= FOREVER_FROM;
}

type ConvLike = Pick<Conversation, "kind" | "peer_account_id" | "group_id" | "muted_until" | "notify_mentions" | "notify_replies" | "notify_everyone" | "ring_calls">;

/** Whether a profile lets a chat through (its messages and calls notify). */
export function profileAllows(p: NotificationProfile, conv: Pick<Conversation, "kind" | "peer_account_id" | "group_id"> | null | undefined): boolean {
  const ref = conv ? chatRef(conv) : null;
  return !!ref && p.allowed.includes(ref);
}

/**
 * Whether a new incoming message notifies (sound and notification): not during do not disturb;
 * in a muted chat only for its exceptions (@mentions, on unless turned off; replies to our
 * messages, off unless turned on; mentions of everyone, on unless turned off); while a profile
 * is on only from the chats it allows, or when it lets @mentions through. A mention of everyone
 * counts as a mention of us, unless this chat turned it off.
 */
export function messageNotifies(
  conv: ConvLike | null | undefined,
  m: Pick<Message, "mentions_me" | "replies_to_me" | "everyone_alert">,
  ctx: { dnd: boolean; profile: NotificationProfile | null },
  now = Date.now(),
): boolean {
  if (ctx.dnd) return false;
  const everyone = !!m.everyone_alert && conv?.notify_everyone !== false;
  if (conv && isMuted(conv, now)) {
    const exception = everyone || (conv.notify_mentions !== false && m.mentions_me) || (!!conv.notify_replies && !!m.replies_to_me);
    if (!exception) return false;
  }
  if (ctx.profile) return profileAllows(ctx.profile, conv) || (ctx.profile.mentions && (m.mentions_me || everyone));
  return true;
}

/** Whether calls in a muted chat ring (unless chosen: direct calls ring, group calls do not). */
export function ringsWhileMuted(conv: Pick<Conversation, "kind" | "ring_calls">): boolean {
  return conv.ring_calls ?? conv.kind !== "group";
}

/** Whether a call in this chat rings (and its missed call notifies), as the core decides. */
export function callNotifies(conv: ConvLike | null | undefined, ctx: { dnd: boolean; profile: NotificationProfile | null }, now = Date.now()): boolean {
  if (ctx.dnd) return false;
  if (conv && isMuted(conv, now) && !ringsWhileMuted(conv)) return false;
  if (ctx.profile) return ctx.profile.calls_from_everyone || profileAllows(ctx.profile, conv);
  return true;
}

function minutesText(m: number): string {
  const d = new Date(2000, 0, 1, Math.floor(m / 60), m % 60);
  return d.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
}

/** "Mon–Fri · 09:00–17:00" style summary of a schedule. */
export function scheduleText(s: ProfileSchedule): string {
  const t = i18n.t.bind(i18n);
  const days = [...s.days].sort((a, b) => a - b);
  // 2024-01-01 is a Monday.
  const dayName = (d: number) => new Date(2024, 0, 1 + d).toLocaleDateString(i18n.language, { weekday: "short" });
  const dayText = days.length === 7 ? t("notifProfiles.everyDay") : days.map(dayName).join(", ");
  const time = s.start === s.end ? t("notifProfiles.allDay") : `${minutesText(s.start)}–${minutesText(s.end)}`;
  return `${dayText} · ${time}`;
}

/** "On until 17:00", "On until Tue 08:00", "On until you turn it off". */
export function profileUntilText(until: number): string {
  const t = i18n.t.bind(i18n);
  if (isProfileForever(until)) return t("notifProfiles.untilOff");
  const d = new Date(until);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
  return t("notifProfiles.untilTime", { time: sameDay ? time : `${d.toLocaleDateString(i18n.language, { weekday: "short" })} ${time}` });
}

export function profileLabel(p: Pick<NotificationProfile, "name" | "emoji">): string {
  return p.emoji ? `${p.emoji} ${p.name}` : p.name;
}
