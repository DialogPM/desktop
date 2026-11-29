// Scheduled conferences: times. A conference's start is stored as UTC milliseconds; every
// device shows it in its own time zone, and the form takes the creator's local date and time.

import type { Conference } from "./types";

export const DURATIONS_MIN = [30, 45, 60, 90, 120, 180];

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-30" and "15:00" in local time, for the date and time inputs. */
export function localInputs(ms: number): { date: string; time: string } {
  const d = new Date(ms);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** The UTC milliseconds of a local date and time as typed, or null when they are not valid. */
export function localToMs(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [y, mo, day, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
  // Local time: the Date constructor resolves daylight saving for that very day.
  const out = new Date(y, mo - 1, day, h, mi, 0, 0);
  if (out.getFullYear() !== y || out.getMonth() !== mo - 1 || out.getDate() !== day || out.getHours() !== h || out.getMinutes() !== mi) return null;
  return out.getTime();
}

/** The next quarter of an hour at least `aheadMin` minutes from `now`. */
export function suggestedStart(now: number, aheadMin = 30): number {
  const q = 15 * 60_000;
  return Math.ceil((now + aheadMin * 60_000) / q) * q;
}

/** "UTC+2", "UTC−3:30", "UTC" for the device's zone at that moment. */
export function utcOffsetLabel(ms: number): string {
  const min = -new Date(ms).getTimezoneOffset();
  if (min === 0) return "UTC";
  const abs = Math.abs(min);
  const m = abs % 60;
  return `UTC${min > 0 ? "+" : "−"}${Math.floor(abs / 60)}${m ? `:${pad(m)}` : ""}`;
}

/** "Europe/Bucharest (UTC+2)". */
export function timeZoneLabel(ms: number): string {
  let zone = "";
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    // No zone name: the offset alone.
  }
  const offset = utcOffsetLabel(ms);
  return zone && zone !== "UTC" ? `${zone} (${offset})` : offset;
}

/** "Mon, 30 Nov 2026, 15:00" in the device's zone. */
export function formatConferenceTime(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(ms);
}

/** The state now (the core's `state` is from when it answered). */
export function conferenceState(c: Pick<Conference, "cancelled" | "ends_at" | "opens_at">, now: number): Conference["state"] {
  if (c.cancelled) return "cancelled";
  if (now > c.ends_at) return "ended";
  return now >= c.opens_at ? "open" : "upcoming";
}

/** Whether we can start the conference's call now (the creator: also before it opens). */
export function canStartCall(c: Pick<Conference, "cancelled" | "ends_at" | "opens_at" | "mine">, now: number): boolean {
  const state = conferenceState(c, now);
  return state === "open" || state === "ended" || (state === "upcoming" && c.mine);
}
