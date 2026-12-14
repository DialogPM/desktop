// What the two ends of a direct file transfer say to each other on the data channel, and the
// numbers both must agree on. The phone speaks the same (mobile/lib/state/transfer_protocol.dart);
// the cases in mobile/test/fixtures/transfer_protocol_cases.json hold both to it.
//
// The channel ("files", ordered, reliable) carries text frames (JSON, below) and binary frames
// (file bytes). The receiver leads:
//
//   receiver                                       sender
//   {"t":"get","i":0,"o":<have>,"h":<fp>}  ->                      file 0 from byte <have> (a resumed .part)
//                                          <-      binary frames   sealed records, at most CHUNK bytes each
//   {"t":"ack","n":<written>}              ->                      now and then: bytes of this file on disk
//                                          <-      {"t":"end","i":0,"h":<fp>}
//   {"t":"get","i":1,"o":0,"h":<fp>}       ->      ...
//   {"t":"done"}                           ->                      every file is whole
//
// Either side may say {"t":"cancel"}. The sender never runs more than WINDOW bytes ahead of the
// last "ack", so a slow disk on the receiving side cannot fill its memory.
//
// Either side may also say {"t":"rate","r":<bytes per second>} at any time: the speed it wants the
// transfer held to on its account (0: no limit). The sender paces itself to the lower of the two.
//
// A binary frame is one sealed record: the file's next bytes under the transfer's key, which the
// two apps hold from the offer and the channel never carries (chat_core::transfer_crypto; the
// native side seals and opens, this code only moves records). Offsets and counts are bytes of
// the file, not of the records. <fp> is a fingerprint (SHA-256, hex): in "get", of the <have>
// bytes the receiver already holds; in "end", of the whole file. A sender whose file does not
// begin with what the receiver holds says {"t":"redo","i":0} and the receiver starts that file
// over; a receiver whose whole file has another fingerprint than the sender's discards it.

/** Largest binary frame: one sealed record. */
export const CHUNK = 64 * 1024;
/** Bytes a record adds to the file bytes it carries (nonce and tag). */
export const RECORD_OVERHEAD = 28;
/** Fingerprint of no bytes at all (a file asked for from its start). */
export const EMPTY_FINGERPRINT = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** The receiver writes to disk once it holds this much. */
export const WRITE_BLOCK = 1024 * 1024;
/** The receiver acknowledges at least this often (bytes written since the last "ack"). */
export const ACK_EVERY = 4 * 1024 * 1024;
/** The sender stops when this far ahead of the last "ack". */
export const WINDOW = 32 * 1024 * 1024;
/** The sender lets the channel's own buffer drain below this before sending more. */
export const BUFFER_HIGH = 8 * 1024 * 1024;
export const BUFFER_LOW = 1024 * 1024;
/** A first connection that is not up after this long is not possible between the two networks. */
export const CONNECT_TIMEOUT_MS = 45_000;
/** After the connection drops the receiver asks again after this long, then at this interval. */
export const RETRY_FIRST_MS = 5_000;
export const RETRY_EVERY_MS = 20_000;
/** A connection that says "disconnected" for this long is treated as gone. */
export const DISCONNECT_GRACE_MS = 15_000;
export const MAX_FILES = 200;
/** The speed limits a person can choose, in bytes per second (0: none). */
export const RATE_CHOICES = [0, 1 * 1024 * 1024, 5 * 1024 * 1024, 10 * 1024 * 1024, 25 * 1024 * 1024];
/** Text frames are short; anything longer is not ours. */
const MAX_TEXT = 256;

export interface TransferFile {
  name: string;
  size: number;
}

export type TransferStatus = "offered" | "active" | "done" | "declined" | "cancelled" | "failed";

/** The transfer's entry in the conversation (the value of its `file_transfer` system message). */
export interface TransferEntry {
  id: string;
  files: TransferFile[];
  status: TransferStatus;
  from_me: boolean;
  device: number | null;
}

export type Frame =
  | { t: "get"; i: number; o: number; h: string }
  | { t: "ack"; n: number }
  | { t: "end"; i: number; h: string }
  | { t: "redo"; i: number }
  | { t: "rate"; r: number }
  | { t: "done" }
  | { t: "cancel" };

const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const fingerprint = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** File bytes carried by `sealed` bytes of whole records (only the last may be short). */
export function plainLength(sealed: number): number {
  return sealed - RECORD_OVERHEAD * Math.ceil(sealed / CHUNK);
}

/** A text frame from the other side, or null if it is not one of ours. */
export function parseFrame(text: string): Frame | null {
  if (text.length > MAX_TEXT) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  switch (o.t) {
    case "get":
      return whole(o.i) && whole(o.o) && fingerprint(o.h) ? { t: "get", i: o.i, o: o.o, h: o.h } : null;
    case "ack":
      return whole(o.n) ? { t: "ack", n: o.n } : null;
    case "end":
      return whole(o.i) && fingerprint(o.h) ? { t: "end", i: o.i, h: o.h } : null;
    case "redo":
      return whole(o.i) ? { t: "redo", i: o.i } : null;
    case "rate":
      return whole(o.r) ? { t: "rate", r: o.r } : null;
    case "done":
      return { t: "done" };
    case "cancel":
      return { t: "cancel" };
    default:
      return null;
  }
}

/** The speed a transfer is held to when the two sides ask for `mine` and `theirs` (0: no limit). */
export function effectiveRate(mine: number, theirs: number): number {
  return mine > 0 && theirs > 0 ? Math.min(mine, theirs) : mine || theirs;
}

/** How long (ms) sending `bytes` takes at `rate` bytes per second: the pause before sending more. */
export function paceDelay(bytes: number, rate: number): number {
  return rate > 0 ? (bytes / rate) * 1000 : 0;
}

/** Whether the sender may serve this "get": a file of the offer, from a byte inside it. */
export function validGet(files: TransferFile[], f: { i: number; o: number }): boolean {
  return f.i < files.length && f.o <= files[f.i].size;
}

/** The entry behind a `file_transfer` system message, or null when its value is not one. */
export function parseEntry(value: string | null | undefined): TransferEntry | null {
  if (!value) return null;
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !Array.isArray(o.files) || typeof o.status !== "string" || o.files.length === 0) return null;
  const files: TransferFile[] = [];
  for (const f of o.files as unknown[]) {
    const r = f as Record<string, unknown> | null;
    if (!r || typeof r.name !== "string" || !whole(r.size)) return null;
    files.push({ name: r.name, size: r.size });
  }
  return {
    id: o.id,
    files,
    status: o.status as TransferStatus,
    from_me: o.from_me === true,
    device: typeof o.device === "number" ? o.device : null,
  };
}

export function totalSize(files: TransferFile[]): number {
  return files.reduce((n, f) => n + f.size, 0);
}

/** Bytes of the whole transfer done when file `index` stands at `position`. */
export function overallDone(files: TransferFile[], index: number, position: number): number {
  let n = 0;
  for (let k = 0; k < index && k < files.length; k++) n += files[k].size;
  return n + position;
}

/** STUN servers only: what our server offers for calls, without the relays, plus the STUN
 * service every relay of ours also answers on. A transfer goes direct or not at all. */
export function directIceServers(servers: { urls: string | string[] }[]): { urls: string[] }[] {
  const out = new Set<string>();
  for (const s of servers) {
    for (const u of Array.isArray(s.urls) ? s.urls : [s.urls]) {
      if (/^stuns?:/.test(u)) out.add(u.split("?")[0]);
      else if (/^turn:/.test(u)) out.add(`stun:${u.slice(5).split("?")[0]}`);
    }
  }
  return out.size ? [{ urls: [...out] }] : [];
}

/** Time left as h:mm:ss (or m:ss), for a rate in bytes per second; "" when unknown. */
export function timeLeft(remaining: number, rate: number): string {
  if (!(rate > 0) || remaining < 0) return "";
  const s = Math.ceil(remaining / rate);
  if (s > 99 * 3600) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
