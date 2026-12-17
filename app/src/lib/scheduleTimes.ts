// Times offered by "Send later" (features/conversation/Scheduled.tsx). The message is kept on
// this device and sent by the core at that time (crates/chat-core/src/engine/scheduled.rs).

export const TONIGHT_HOUR = 20;
export const MORNING_HOUR = 8;
/** "Tonight" is offered until this long before it. */
const TONIGHT_MARGIN_MS = 15 * 60 * 1000;

export interface SendLaterPresets {
  inOneHour: number;
  /** Today at 20:00; null once that is (almost) past. */
  tonight: number | null;
  /** Tomorrow at 08:00. */
  tomorrowMorning: number;
}

function atHour(base: Date, dayOffset: number, hour: number): number {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, 0, 0, 0);
  return d.getTime();
}

export function sendLaterPresets(now: number): SendLaterPresets {
  const base = new Date(now);
  const tonight = atHour(base, 0, TONIGHT_HOUR);
  // A whole minute, so the list shows the same time it will go.
  const inOneHour = Math.ceil((now + 3600_000) / 60_000) * 60_000;
  return {
    inOneHour,
    tonight: tonight - now > TONIGHT_MARGIN_MS ? tonight : null,
    tomorrowMorning: atHour(base, 1, MORNING_HOUR),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The value of an `<input type="datetime-local">` for a time (local time zone). */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The time of a `datetime-local` value; null when it is not one. */
export function fromLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const t = new Date(y, mo - 1, d, h, mi, 0, 0);
  return Number.isNaN(t.getTime()) || t.getMonth() !== mo - 1 ? null : t.getTime();
}

/** A chosen time is accepted when it is at least a minute ahead and within a year. */
export function validSendAt(ms: number | null, now: number): ms is number {
  return ms !== null && ms >= now + 60_000 && ms <= now + 365 * 24 * 3600_000;
}
