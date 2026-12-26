// Direct file transfers: files of any size from this computer straight to the peer's device.
//
// The bytes go over a WebRTC data channel between the two apps and never through the server
// (not even through its relay: only STUN is used, and relay candidates are dropped). The core
// carries the signaling end-to-end encrypted and keeps the transfer's entry in the conversation
// (crates/chat-core/src/engine/file_transfers.rs); the disk is reached only through the shell
// (app/src-tauri/src/transfers.rs), which reads the files the user picked and writes into the
// folder the user chose. What travels on the channel is described in lib/transferProtocol.ts.
//
// Sender: offer -> the peer's device accepts -> we open the connection and the channel and
// serve the files the receiver asks for. Receiver: accept (choosing a folder) -> answer the
// connection -> ask for each file, from where its `.part` stands.
//
// A dropped connection is rebuilt for as long as both apps stay open: the receiver asks again
// (another "file_accept") and the transfer goes on from the bytes already on disk. Closing the
// app stops a transfer, which is why the shell asks first (`transfer_close_blocked`).

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { create } from "zustand";
import i18n from "../i18n";
import { api, IS_TAURI, parseError } from "../lib/api";
import type { FileTransferSignalEvent, FileTransferSignalKind } from "../lib/backend";
import { cleanCandidate, isRelayCandidate, MAX_REMOTE_ICE, validDataSdp } from "../lib/callChecks";
import { ownRelayOnly } from "../lib/callSettings";
import { confirmDangerous } from "../lib/confirmDangerous";
import { IS_WEB } from "../lib/ipc";
import { pickFiles } from "../lib/platform";
import {
  ACK_EVERY,
  BUFFER_HIGH,
  BUFFER_LOW,
  CHUNK,
  CONNECT_TIMEOUT_MS,
  DISCONNECT_GRACE_MS,
  directIceServers,
  effectiveRate,
  MAX_FILES,
  paceDelay,
  RATE_CHOICES,
  parseEntry,
  overallDone,
  parseFrame,
  EMPTY_FINGERPRINT,
  plainLength,
  RECORD_OVERHEAD,
  RETRY_EVERY_MS,
  RETRY_FIRST_MS,
  totalSize,
  validGet,
  WINDOW,
  WRITE_BLOCK,
  type Frame,
  type TransferEntry,
  type TransferFile,
} from "../lib/transferProtocol";
import { getApp } from "./app";

/** Direct transfers need the disk: the desktop app only (not the web client, not the demo). */
export const TRANSFERS_AVAILABLE = IS_TAURI && !IS_WEB;

export type TransferPhase = "waiting" | "connecting" | "transferring" | "reconnecting";

/** What the UI shows of a transfer that is running on this device. */
export interface TransferView {
  id: string;
  conversationId: string;
  direction: "out" | "in";
  phase: TransferPhase;
  total: number;
  /** Bytes of the whole transfer that reached the other side's disk (in) or left ours (out). */
  done: number;
  /** Bytes per second, smoothed. */
  rate: number;
}

interface Store {
  runs: Record<string, TransferView>;
  /** Folders of transfers received in this session, by transfer id (to show them). */
  folders: Record<string, string>;
  /** The speed this device wants its transfers held to, in bytes per second (0: no limit). */
  limit: number;
}

const LIMIT_KEY = "dialog.transferLimit";

function savedLimit(): number {
  const n = Number(typeof localStorage === "undefined" ? 0 : localStorage.getItem(LIMIT_KEY));
  return RATE_CHOICES.includes(n) ? n : 0;
}

export const useTransfers = create<Store>()(() => ({ runs: {}, folders: {}, limit: savedLimit() }));

/** Sets the speed limit of this device's transfers, running ones included. */
export function setTransferLimit(limit: number) {
  if (!RATE_CHOICES.includes(limit)) return;
  localStorage.setItem(LIMIT_KEY, String(limit));
  useTransfers.setState({ limit });
  for (const r of runs.values()) send(r, { t: "rate", r: limit });
}

interface Source {
  id: string;
  name: string;
  size: number;
}

/** Everything about a running transfer that the UI does not draw. */
interface Run {
  id: string;
  conversationId: string;
  peer: string;
  device: number | null;
  direction: "out" | "in";
  files: TransferFile[];
  sources: Source[];
  folder: string;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  /** Counts connections: work started for an older one stops when it sees a newer number. */
  epoch: number;
  everConnected: boolean;
  remoteSet: boolean;
  remoteIce: RTCIceCandidateInit[];
  remoteIceCount: number;
  localIce: RTCIceCandidateInit[];
  iceTimer: number;
  connectTimer: number;
  retryTimer: number;
  graceTimer: number;
  // Sender.
  acked: number;
  wake: (() => void) | null;
  /** When more may be sent, under a speed limit (ms, Date.now); 0: at once. */
  nextAt: number;
  /** The speed the other side asked for (0: none). */
  peerLimit: number;
  // Receiver.
  index: number;
  fileId: string | null;
  received: number;
  written: number;
  lastAck: number;
  pending: Uint8Array[];
  pendingBytes: number;
  writes: Promise<void>;
  // Progress.
  done: number;
  rateAt: number;
  rateDone: number;
  rate: number;
}

const runs = new Map<string, Run>();

function publish(r: Run, phase?: TransferPhase) {
  useTransfers.setState((s) => {
    const cur = s.runs[r.id];
    const view: TransferView = {
      id: r.id,
      conversationId: r.conversationId,
      direction: r.direction,
      phase: phase ?? cur?.phase ?? "waiting",
      total: totalSize(r.files),
      done: r.done,
      rate: r.rate,
    };
    return { runs: { ...s.runs, [r.id]: view } };
  });
}

function setBusy() {
  void tauriInvoke("transfer_busy", { busy: runs.size > 0 }).catch(() => undefined);
}

let lastPublish = 0;
/** Progress of a run, drawn a few times a second at most. */
function progress(r: Run, done: number) {
  r.done = done;
  const now = performance.now();
  if (r.rateAt === 0) {
    r.rateAt = now;
    r.rateDone = done;
  } else if (now - r.rateAt >= 1000) {
    const inst = ((done - r.rateDone) * 1000) / (now - r.rateAt);
    r.rate = r.rate === 0 ? inst : r.rate * 0.7 + inst * 0.3;
    r.rateAt = now;
    r.rateDone = done;
  }
  if (now - lastPublish >= 300) {
    lastPublish = now;
    publish(r);
  }
}

/** A line in the app's own log about how a transfer goes: steps and kinds only, never an address. */
function trace(r: { id: string } | string, what: string) {
  console.info(`transfer ${(typeof r === "string" ? r : r.id).slice(0, 8)}: ${what}`);
}

/** What kind of address a candidate is (host / srflx / prflx, ".local" when its name is hidden). */
function candidateKind(line: string): string {
  const typ = / typ (\w+)/.exec(line)?.[1] ?? "?";
  const proto = line.split(" ")[2]?.toLowerCase() ?? "?";
  return `${typ}/${proto}${/\.local /.test(line) ? "/.local" : ""}`;
}

function signal(r: Run, kind: FileTransferSignalKind, data?: unknown): Promise<void> {
  if (kind !== "file_ice") trace(r, `send ${kind}${r.device === null ? " (no device yet)" : ""}`);
  // Before anyone accepted, only taking back our own offer has someone to tell: every device of the peer.
  if (r.device === null && !(kind === "file_cancel" && r.direction === "out")) return Promise.resolve();
  return api
    .fileTransferSignal({ account_id: r.peer, transfer_id: r.id, kind, data: data ?? null, target_device: r.device })
    .catch((e: unknown) => console.warn(`transfer signal ${kind} failed`, e));
}

function send(r: Run, frame: Frame) {
  if (r.dc?.readyState === "open") r.dc.send(JSON.stringify(frame));
}

function clearTimers(r: Run) {
  for (const t of [r.iceTimer, r.connectTimer, r.retryTimer, r.graceTimer]) window.clearTimeout(t);
  r.iceTimer = r.connectTimer = r.retryTimer = r.graceTimer = 0;
}

/** Closes the connection of a run (not the run). */
function disconnect(r: Run) {
  r.epoch++;
  const { pc, dc } = r;
  r.pc = null;
  r.dc = null;
  r.remoteSet = false;
  r.remoteIce = [];
  r.remoteIceCount = 0;
  r.localIce = [];
  window.clearTimeout(r.iceTimer);
  window.clearTimeout(r.graceTimer);
  r.iceTimer = r.graceTimer = 0;
  r.wake?.();
  if (dc) {
    dc.onopen = dc.onclose = dc.onmessage = dc.onbufferedamountlow = null;
    try {
      dc.close();
    } catch {
      // Already closed.
    }
  }
  if (pc) {
    pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = null;
    pc.close();
  }
}

/** Stops writing the file in progress; its `.part` stays (to continue) unless `discard`. */
async function closeIncoming(r: Run, discard: boolean) {
  const file = r.fileId;
  r.fileId = null;
  r.pending = [];
  r.pendingBytes = 0;
  await r.writes.catch(() => undefined);
  r.writes = Promise.resolve();
  if (file) return void (await tauriInvoke("transfer_close", { file, discard }).catch(() => undefined));
  // Nothing open (the connection was down when the user cancelled): what the file in turn left
  // on disk is removed all the same.
  const next = r.files[r.index];
  if (!discard || !next || !r.folder) return;
  try {
    const begun = await tauriInvoke<{ file: string }>("transfer_begin", { folder: r.folder, name: next.name, size: next.size, transfer: r.id, index: r.index });
    await tauriInvoke("transfer_close", { file: begun.file, discard: true });
  } catch {
    // The folder is gone; there is nothing to remove.
  }
}

/** Ends a run for good and forgets it. */
async function finish(r: Run, opts: { discard?: boolean } = {}) {
  if (!runs.delete(r.id)) return;
  clearTimers(r);
  disconnect(r);
  if (r.direction === "in") await closeIncoming(r, opts.discard ?? false);
  else if (r.sources.length) void tauriInvoke("transfer_forget", { ids: r.sources.map((s) => s.id) }).catch(() => undefined);
  useTransfers.setState((s) => {
    const rest = { ...s.runs };
    delete rest[r.id];
    return { runs: rest };
  });
  setBusy();
}

async function setStatus(id: string, status: "offered" | "active" | "done" | "declined" | "cancelled" | "failed", device?: number | null) {
  await api.fileTransferStatus({ transfer_id: id, status, device: device ?? null }).catch((e: unknown) => console.warn("transfer status failed", e));
}

/** Gives up on a run: tells the peer, marks the entry, says why. */
async function fail(r: Run, message: string | null, status: "failed" | "cancelled" = "failed") {
  send(r, { t: "cancel" });
  void signal(r, "file_cancel");
  await setStatus(r.id, status);
  await finish(r);
  if (message) notifications.show({ color: "red", message });
}

async function newPeerConnection(r: Run): Promise<RTCPeerConnection> {
  let servers: { urls: string[] }[] = [];
  try {
    servers = directIceServers((await api.getIceServers()).ice_servers);
  } catch (e) {
    console.warn("ICE servers unavailable", e);
  }
  const pc = new RTCPeerConnection({ iceServers: servers });
  r.pc = pc;
  pc.onicecandidate = (e) => {
    if (!e.candidate || r.pc !== pc) return;
    const c = e.candidate.toJSON();
    // Never through a relay: a transfer is direct or it is not.
    if (!c.candidate || isRelayCandidate(c.candidate)) return;
    trace(r, `local candidate ${candidateKind(c.candidate)}`);
    r.localIce.push(c);
    if (!r.iceTimer) {
      r.iceTimer = window.setTimeout(() => {
        r.iceTimer = 0;
        if (r.pc !== pc || r.localIce.length === 0) return;
        void signal(r, "file_ice", { candidates: r.localIce.splice(0) });
      }, 150);
    }
  };
  pc.oniceconnectionstatechange = () => r.pc === pc && trace(r, `ice ${pc.iceConnectionState}`);
  pc.onicegatheringstatechange = () => r.pc === pc && trace(r, `gathering ${pc.iceGatheringState}`);
  trace(r, `new connection, ${servers.reduce((n, s) => n + s.urls.length, 0)} stun server(s)`);
  pc.onconnectionstatechange = () => {
    if (r.pc !== pc) return;
    trace(r, `connection ${pc.connectionState}`);
    window.clearTimeout(r.graceTimer);
    r.graceTimer = 0;
    if (pc.connectionState === "failed" || pc.connectionState === "closed") dropped(r);
    else if (pc.connectionState === "disconnected") r.graceTimer = window.setTimeout(() => r.pc === pc && dropped(r), DISCONNECT_GRACE_MS);
  };
  return pc;
}

function wireChannel(r: Run, dc: RTCDataChannel) {
  r.dc = dc;
  dc.binaryType = "arraybuffer";
  dc.bufferedAmountLowThreshold = BUFFER_LOW;
  dc.onbufferedamountlow = () => r.wake?.();
  dc.onopen = () => {
    if (r.dc !== dc) return;
    trace(r, "channel open");
    r.everConnected = true;
    window.clearTimeout(r.connectTimer);
    window.clearTimeout(r.retryTimer);
    r.connectTimer = r.retryTimer = 0;
    r.rateAt = 0;
    r.rate = 0;
    r.nextAt = 0;
    r.peerLimit = 0;
    publish(r, "transferring");
    // Each side says what speed it wants; the sender keeps to the lower.
    send(r, { t: "rate", r: useTransfers.getState().limit });
    if (r.direction === "in") void requestFile(r);
  };
  dc.onclose = () => r.dc === dc && dropped(r);
  dc.onmessage = (e: MessageEvent) => {
    if (r.dc !== dc) return;
    if (typeof e.data === "string") {
      const frame = parseFrame(e.data);
      if (frame?.t === "rate") return void (r.peerLimit = frame.r);
      if (frame) void (r.direction === "out" ? senderFrame(r, frame) : receiverFrame(r, frame));
    } else if (r.direction === "in" && e.data instanceof ArrayBuffer) {
      receiveBytes(r, new Uint8Array(e.data));
    }
  };
}

/** The connection is gone while the transfer is not over: wait for it to be rebuilt. */
function dropped(r: Run) {
  if (!runs.has(r.id) || (!r.pc && !r.dc)) return;
  disconnect(r);
  r.rate = 0;
  publish(r, r.everConnected ? "reconnecting" : "connecting");
  if (r.direction !== "in") return;
  void closeIncoming(r, false).then(() => scheduleRetry(r, RETRY_FIRST_MS));
}

/** The receiver asks the sender for a new connection, again and again while the app is open. */
function scheduleRetry(r: Run, delay: number) {
  if (!runs.has(r.id) || r.retryTimer) return;
  r.retryTimer = window.setTimeout(() => {
    r.retryTimer = 0;
    if (!runs.has(r.id) || r.dc?.readyState === "open") return;
    void signal(r, "file_resume");
    scheduleRetry(r, RETRY_EVERY_MS);
  }, delay);
}

/** No first connection in time: the two networks do not let the devices reach each other. */
function armConnectTimeout(r: Run) {
  window.clearTimeout(r.connectTimer);
  r.connectTimer = window.setTimeout(() => {
    r.connectTimer = 0;
    if (!runs.has(r.id) || r.everConnected) return;
    trace(r, r.pc ? "no connection in time" : "the other side never answered");
    // The sender never answered: its app is not open. The transfer stays accepted and starts
    // by itself when the sender is there (we go on asking).
    if (r.direction === "in" && !r.pc) {
      notifications.show({ color: "orange", message: i18n.t("transfer.peerOffline") });
      r.everConnected = true;
      publish(r, "reconnecting");
      return scheduleRetry(r, RETRY_FIRST_MS);
    }
    void fail(r, i18n.t("transfer.noRoute"));
  }, CONNECT_TIMEOUT_MS);
}

// --- sender ---------------------------------------------------------------------------------

async function connectOut(r: Run) {
  disconnect(r);
  const epoch = r.epoch;
  publish(r, r.everConnected ? "reconnecting" : "connecting");
  if (!r.everConnected) armConnectTimeout(r);
  const pc = await newPeerConnection(r);
  if (r.epoch !== epoch) return void pc.close();
  wireChannel(r, pc.createDataChannel("files", { ordered: true }));
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (r.epoch !== epoch) return;
    await signal(r, "file_sdp", { type: "offer", sdp: offer.sdp });
  } catch (e) {
    console.warn("transfer: offer failed", e);
    dropped(r);
  }
}

/** Waits until the sender may put more on the channel (the window and the buffer allow it). */
function waitRoom(r: Run, epoch: number, position: number): Promise<boolean> {
  return new Promise((resolve) => {
    const check = () => {
      if (r.epoch !== epoch || r.dc?.readyState !== "open") return done(false);
      if (position - r.acked <= WINDOW && r.dc.bufferedAmount <= BUFFER_HIGH) return done(true);
    };
    const timer = window.setInterval(check, 250);
    const done = (ok: boolean) => {
      window.clearInterval(timer);
      if (r.wake === check) r.wake = null;
      resolve(ok);
    };
    r.wake = check;
    check();
  });
}

/** Serves one file from `offset` to its end, if the receiver's `have` bytes are its beginning. */
async function pump(r: Run, index: number, offset: number, have: string) {
  const epoch = r.epoch;
  const file = r.files[index];
  const source = r.sources[index];
  const unreadable = () => void fail(r, i18n.t("transfer.readError", { name: file.name }));
  let begun: { hash: string };
  try {
    // Reads the file up to `offset` for its fingerprint: long for a large part already sent.
    begun = await tauriInvoke<{ hash: string }>("transfer_seal_begin", { id: source.id, transfer: r.id, index, offset });
  } catch (e) {
    console.warn("transfer: read failed", e);
    if (r.epoch === epoch) unreadable();
    return;
  }
  if (r.epoch !== epoch) return;
  // What the receiver holds is not the beginning of this file: it starts the file over.
  if (begun.hash !== have) return offset === 0 ? void fail(r, null) : send(r, { t: "redo", i: index });
  let pos = offset;
  r.acked = offset;
  for (;;) {
    // Under a speed limit: not before the last block's share of time has passed.
    const pause = r.nextAt - Date.now();
    if (pause > 0) await new Promise((resolve) => window.setTimeout(resolve, pause));
    if (!(await waitRoom(r, epoch, pos))) return;
    let block: Uint8Array;
    try {
      block = new Uint8Array(await tauriInvoke<ArrayBuffer>("transfer_seal_next", { id: source.id }));
    } catch (e) {
      console.warn("transfer: read failed", e);
      if (r.epoch === epoch) unreadable();
      return;
    }
    if (r.epoch !== epoch) return;
    if (block.length === 0) break;
    for (let at = 0; at < block.length; at += CHUNK) {
      if (r.dc?.readyState !== "open") return;
      r.dc.send(block.slice(at, Math.min(at + CHUNK, block.length)));
    }
    pos += plainLength(block.length);
    progress(r, overallDone(r.files, index, pos));
    const rate = effectiveRate(useTransfers.getState().limit, r.peerLimit);
    r.nextAt = rate > 0 ? Math.max(Date.now(), r.nextAt) + paceDelay(block.length, rate) : 0;
  }
  let end: { hash: string; size: number };
  try {
    end = await tauriInvoke<{ hash: string; size: number }>("transfer_seal_end", { id: source.id });
  } catch (e) {
    console.warn("transfer: read failed", e);
    if (r.epoch === epoch) unreadable();
    return;
  }
  if (r.epoch !== epoch) return;
  // Not the size that was offered: the file changed or went away since.
  if (end.size !== file.size) return unreadable();
  send(r, { t: "end", i: index, h: end.hash });
}

async function senderFrame(r: Run, f: Frame) {
  switch (f.t) {
    case "get":
      if (!validGet(r.files, f)) return void fail(r, null);
      return pump(r, f.i, f.o, f.h);
    case "ack":
      r.acked = Math.max(r.acked, f.n);
      return r.wake?.();
    case "done":
      await setStatus(r.id, "done", r.device);
      return finish(r);
    case "cancel":
      await setStatus(r.id, "cancelled");
      return finish(r);
  }
}

// --- receiver -------------------------------------------------------------------------------

async function connectIn(r: Run, sdp: string) {
  disconnect(r);
  const epoch = r.epoch;
  await closeIncoming(r, false);
  const pc = await newPeerConnection(r);
  if (r.epoch !== epoch) return void pc.close();
  pc.ondatachannel = (e) => {
    if (r.pc === pc && e.channel.label === "files" && !r.dc) wireChannel(r, e.channel);
  };
  try {
    await pc.setRemoteDescription({ type: "offer", sdp });
    r.remoteSet = true;
    await flushRemoteIce(r);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (r.epoch !== epoch) return;
    await signal(r, "file_sdp", { type: "answer", sdp: answer.sdp });
  } catch (e) {
    console.warn("transfer: answer failed", e);
    dropped(r);
  }
}

/** Opens the next file (continuing its `.part`) and asks the sender for the rest of it. */
async function requestFile(r: Run) {
  const epoch = r.epoch;
  const file = r.files[r.index];
  try {
    // Reads what is already there for its fingerprint: long for a large part already received.
    const begun = await tauriInvoke<{ file: string; offset: number; hash: string }>("transfer_begin", {
      folder: r.folder,
      name: file.name,
      size: file.size,
      transfer: r.id,
      index: r.index,
    });
    if (r.epoch !== epoch) return void tauriInvoke("transfer_close", { file: begun.file, discard: false }).catch(() => undefined);
    r.fileId = begun.file;
    r.received = r.written = r.lastAck = begun.offset;
    progress(r, overallDone(r.files, r.index, begun.offset));
    send(r, { t: "get", i: r.index, o: begun.offset, h: begun.hash });
  } catch (e) {
    console.warn("transfer: cannot open the file", e);
    void fail(r, i18n.t("transfer.diskError"));
  }
}

/** Writes what has gathered to disk, in order, and acknowledges it now and then. */
function flush(r: Run) {
  if (!r.fileId || r.pendingBytes === 0) return;
  const file = r.fileId;
  const epoch = r.epoch;
  const block = new Uint8Array(r.pendingBytes);
  let at = 0;
  for (const p of r.pending) {
    block.set(p, at);
    at += p.length;
  }
  r.pending = [];
  r.pendingBytes = 0;
  r.writes = r.writes.then(async () => {
    if (r.epoch !== epoch || r.fileId !== file) return;
    try {
      r.written = await tauriInvoke<number>("transfer_write", block, { headers: { "x-transfer-file": file } });
    } catch (e) {
      console.warn("transfer: write failed", e);
      // A record that is not the next one of this file under our key: not what was sent.
      const tampered = String((e as { message?: string })?.message ?? e).includes("record");
      if (runs.has(r.id)) void fail(r, i18n.t(tampered ? "transfer.corrupt" : "transfer.diskError"));
      return;
    }
    progress(r, overallDone(r.files, r.index, r.written));
    if (r.written - r.lastAck >= ACK_EVERY) {
      r.lastAck = r.written;
      send(r, { t: "ack", n: r.written });
    }
  });
}

function receiveBytes(r: Run, bytes: Uint8Array) {
  const file = r.files[r.index];
  if (!r.fileId || !file) return;
  // One sealed record per frame.
  if (bytes.length <= RECORD_OVERHEAD || bytes.length > CHUNK) return void fail(r, null);
  r.received += bytes.length - RECORD_OVERHEAD;
  // More than the offer announced is not this file.
  if (r.received > file.size) return void fail(r, null);
  r.pending.push(bytes);
  r.pendingBytes += bytes.length;
  if (r.pendingBytes >= WRITE_BLOCK) flush(r);
}

async function receiverFrame(r: Run, f: Frame) {
  switch (f.t) {
    case "end": {
      if (f.i !== r.index || !r.fileId) return;
      const epoch = r.epoch;
      const file = r.files[r.index];
      flush(r);
      await r.writes;
      if (r.epoch !== epoch || !runs.has(r.id)) return;
      if (r.written !== file.size) return void fail(r, null);
      try {
        await tauriInvoke<string>("transfer_finish", { file: r.fileId, hash: f.h });
      } catch (e) {
        console.warn("transfer: cannot finish the file", e);
        // Another fingerprint than the sender's: the file was removed.
        const changed = String((e as { message?: string })?.message ?? e).includes("fingerprint");
        if (changed) r.fileId = null;
        return void fail(r, i18n.t(changed ? "transfer.corrupt" : "transfer.diskError"));
      }
      r.fileId = null;
      r.index++;
      if (r.index < r.files.length) return requestFile(r);
      send(r, { t: "done" });
      void signal(r, "file_done");
      await setStatus(r.id, "done", r.device);
      useTransfers.setState((s) => ({ folders: { ...s.folders, [r.id]: r.folder } }));
      return finish(r);
    }
    case "redo": {
      // What we hold is not the beginning of the sender's file: this file starts over.
      if (f.i !== r.index || !r.fileId) return;
      const epoch = r.epoch;
      const fileId = r.fileId;
      r.pending = [];
      r.pendingBytes = 0;
      await r.writes;
      if (r.epoch !== epoch || r.fileId !== fileId) return;
      try {
        await tauriInvoke("transfer_restart", { file: fileId });
      } catch (e) {
        console.warn("transfer: cannot start the file over", e);
        return void fail(r, i18n.t("transfer.diskError"));
      }
      r.received = r.written = r.lastAck = 0;
      progress(r, overallDone(r.files, r.index, 0));
      return send(r, { t: "get", i: r.index, o: 0, h: EMPTY_FINGERPRINT });
    }
    case "cancel":
      // The sender stopped: what is on disk stays, to be continued if it is offered again.
      await setStatus(r.id, "cancelled");
      return finish(r);
  }
}

// --- signals --------------------------------------------------------------------------------

async function flushRemoteIce(r: Run) {
  const pc = r.pc;
  if (!pc || !r.remoteSet) return;
  for (const c of r.remoteIce.splice(0)) {
    await pc.addIceCandidate(c).catch((e: unknown) => console.warn("transfer: bad ICE candidate", e));
  }
}

function conversationPeer(conversationId: string): string | null {
  return getApp().conversations[conversationId]?.peer_account_id ?? null;
}

export async function handleTransferSignal(ev: FileTransferSignalEvent) {
  if (ev.kind === "file_offer") {
    if (getApp().activeId !== ev.conversation_id) {
      const name = getApp().conversations[ev.conversation_id]?.title ?? "";
      notifications.show({ message: i18n.t("transfer.offerToast", { name }) });
    }
    return;
  }
  // A signal that comes while the transfers of before a restart are being picked up waits.
  await restoring;
  const r = runs.get(ev.transfer_id);
  if (ev.kind !== "file_ice") trace(ev.transfer_id, `got ${ev.kind}${ev.kind === "file_sdp" ? ` ${String(ev.data?.type)}` : ""}${r ? "" : " (no run here)"}`);
  if (!r) {
    // Accepted, but the files are no longer at hand (they changed or went away since).
    if ((ev.kind === "file_accept" || ev.kind === "file_resume") && TRANSFERS_AVAILABLE) {
      await api
        .fileTransferSignal({ account_id: ev.account_id, transfer_id: ev.transfer_id, kind: "file_cancel", target_device: ev.device_id })
        .catch(() => undefined);
      await setStatus(ev.transfer_id, "cancelled");
    }
    return;
  }
  if (ev.account_id !== r.peer || (r.device !== null && ev.device_id !== r.device)) return;
  switch (ev.kind) {
    case "file_accept":
    case "file_resume":
      if (r.direction !== "out") return;
      r.device = ev.device_id;
      await setStatus(r.id, "active", r.device);
      return connectOut(r);
    case "file_decline":
    case "file_done":
      // The core already moved the entry.
      return finish(r);
    case "file_cancel":
      return finish(r);
    case "file_sdp": {
      const type = ev.data?.type;
      const sdp = ev.data?.sdp;
      if (typeof sdp !== "string" || !validDataSdp(sdp)) return trace(r, "description refused by the check");
      if (type === "offer" && r.direction === "in") return connectIn(r, sdp);
      if (type === "answer" && r.direction === "out" && r.pc && !r.remoteSet) {
        try {
          await r.pc.setRemoteDescription({ type: "answer", sdp });
          r.remoteSet = true;
          await flushRemoteIce(r);
        } catch (e) {
          console.warn("transfer: bad answer", e);
          dropped(r);
        }
      }
      return;
    }
    case "file_ice": {
      const list = Array.isArray(ev.data?.candidates) ? (ev.data.candidates as unknown[]) : [];
      for (const raw of list) {
        const c = cleanCandidate(raw);
        if (!c?.candidate || isRelayCandidate(c.candidate) || r.remoteIceCount >= MAX_REMOTE_ICE) continue;
        trace(r, `remote candidate ${candidateKind(c.candidate)}`);
        r.remoteIceCount++;
        r.remoteIce.push(c);
      }
      return flushRemoteIce(r);
    }
  }
}

// --- what the user does ---------------------------------------------------------------------

function newRun(base: Pick<Run, "id" | "conversationId" | "peer" | "device" | "direction" | "files">): Run {
  return {
    ...base,
    sources: [],
    folder: "",
    pc: null,
    dc: null,
    epoch: 0,
    everConnected: false,
    remoteSet: false,
    remoteIce: [],
    remoteIceCount: 0,
    localIce: [],
    iceTimer: 0,
    connectTimer: 0,
    retryTimer: 0,
    graceTimer: 0,
    acked: 0,
    wake: null,
    nextAt: 0,
    peerLimit: 0,
    index: 0,
    fileId: null,
    received: 0,
    written: 0,
    lastAck: 0,
    pending: [],
    pendingBytes: 0,
    writes: Promise.resolve(),
    done: 0,
    rateAt: 0,
    rateDone: 0,
    rate: 0,
  };
}

const NOTICE_KEY = "dialog.transferNoticeSeen";

/** Says once what a direct transfer means (the peer sees our IP address; keep the app open). */
function notice(): Promise<boolean> {
  if (localStorage.getItem(NOTICE_KEY) === "1") return Promise.resolve(true);
  return new Promise((resolve) => {
    modals.openConfirmModal({
      title: i18n.t("transfer.noticeTitle"),
      children: i18n.t("transfer.noticeBody"),
      labels: { confirm: i18n.t("transfer.noticeOk"), cancel: i18n.t("transfer.cancel") },
      onConfirm: () => {
        localStorage.setItem(NOTICE_KEY, "1");
        resolve(true);
      },
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    });
  });
}

/**
 * Before a transfer opens a direct connection. Usually the one-time notice; with relay-only
 * calls on, the user hides their IP address, so every transfer asks for their yes right here
 * (the core wants it as `direct_ok`) and the setting stays as it is. `null`: the user said no.
 */
async function agreed(): Promise<{ direct_ok: boolean } | null> {
  if (!ownRelayOnly()) return (await notice()) ? { direct_ok: false } : null;
  const yes = await new Promise<boolean>((resolve) => {
    modals.openConfirmModal({
      title: i18n.t("transfer.noticeTitle"),
      children: i18n.t("transfer.relayAsk"),
      labels: { confirm: i18n.t("transfer.noticeOk"), cancel: i18n.t("transfer.cancel") },
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    });
  });
  return yes ? { direct_ok: true } : null;
}

function refused(e: unknown) {
  console.warn("transfer: refused", parseError(e).message);
  notifications.show({ color: "red", message: i18n.t("transfer.failed") });
}

/** Picks files and offers them to the peer of a direct conversation. */
export async function offerFiles(conversationId: string) {
  const peer = conversationPeer(conversationId);
  if (!TRANSFERS_AVAILABLE || !peer) return;
  const picked = await pickFiles({ kind: "any", multiple: true });
  const tokens = picked.map((f) => f.path).filter((p): p is string => !!p);
  if (tokens.length === 0) return;
  if (tokens.length > MAX_FILES) return void notifications.show({ color: "red", message: i18n.t("transfer.tooMany", { max: MAX_FILES }) });
  const yes = await agreed();
  if (!yes) return;
  let sources: Source[] = [];
  try {
    sources = await tauriInvoke<Source[]>("transfer_sources", { tokens });
    const files = sources.map((s) => ({ name: s.name, size: s.size }));
    const { transfer_id } = await api.fileTransferOffer({ conversation_id: conversationId, files, direct_ok: yes.direct_ok });
    const r = newRun({ id: transfer_id, conversationId, peer, device: null, direction: "out", files });
    r.sources = sources;
    runs.set(r.id, r);
    publish(r, "waiting");
    setBusy();
    remember(r);
  } catch (e) {
    if (sources.length) void tauriInvoke("transfer_forget", { ids: sources.map((s) => s.id) }).catch(() => undefined);
    refused(e);
  }
}

/** Accepts an offer (or continues an interrupted transfer): asks for a folder, then for the files. */
export async function acceptTransfer(conversationId: string, entry: TransferEntry) {
  const peer = conversationPeer(conversationId);
  if (!TRANSFERS_AVAILABLE || !peer || entry.device === null || runs.has(entry.id)) return;
  // Programs and the like are asked about here, before any byte is written, as for attachments.
  if (!(await confirmDangerous(entry.files.map((f) => f.name)))) return;
  const yes = await agreed();
  if (!yes) return;
  const folder = await tauriInvoke<{ token: string; name: string } | null>("transfer_pick_folder");
  if (!folder || runs.has(entry.id)) return;
  const r = newRun({ id: entry.id, conversationId, peer, device: entry.device, direction: "in", files: entry.files });
  r.folder = folder.token;
  try {
    await api.fileTransferSignal({ account_id: peer, transfer_id: entry.id, kind: "file_accept", target_device: entry.device, direct_ok: yes.direct_ok });
  } catch (e) {
    return refused(e);
  }
  runs.set(r.id, r);
  publish(r, "connecting");
  setBusy();
  remember(r);
  await setStatus(r.id, "active", entry.device);
  armConnectTimeout(r);
}

export async function declineTransfer(conversationId: string, entry: TransferEntry) {
  const peer = conversationPeer(conversationId);
  if (!peer || entry.device === null) return;
  await api.fileTransferSignal({ account_id: peer, transfer_id: entry.id, kind: "file_decline", target_device: entry.device }).catch(() => undefined);
  await setStatus(entry.id, "declined");
}

/** Stops a transfer from this side, running or not. What was received so far is removed. */
export async function cancelTransfer(conversationId: string, entry: TransferEntry) {
  const r = runs.get(entry.id);
  if (r) {
    send(r, { t: "cancel" });
    // The run ends here and now: a connection that drops while the peer is told must not be
    // taken for an interruption (which keeps the partial file).
    const ended = finish(r, { discard: true });
    await signal(r, "file_cancel");
    await setStatus(r.id, "cancelled");
    return ended;
  }
  const peer = conversationPeer(conversationId);
  if (peer && (entry.device !== null || entry.from_me)) {
    await api.fileTransferSignal({ account_id: peer, transfer_id: entry.id, kind: "file_cancel", target_device: entry.device }).catch(() => undefined);
  }
  await setStatus(entry.id, "cancelled");
}

export function revealTransferFolder(transferId: string) {
  const folder = useTransfers.getState().folders[transferId];
  if (folder) void tauriInvoke("transfer_reveal", { folder }).catch(() => undefined);
}

/** Has the shell keep what this side needs to go on with the transfer after a restart. */
function remember(r: Run) {
  const what = r.direction === "out" ? { sources: r.sources.map((s) => s.id) } : { folder: r.folder };
  void tauriInvoke("transfer_remember", { transfer: r.id, ...what }).catch((e: unknown) => console.warn("transfer: cannot be kept for a restart", e));
}

interface Restored {
  conversation_id: string;
  account_id: string;
  entry: unknown;
  sources: Source[] | null;
  folder: string | null;
}

let restoring: Promise<void> = Promise.resolve();

/**
 * Picks up the transfers that were open when the app was last closed (or the computer was
 * restarted): a sender is ready again for its receiver, a receiver asks for the rest. Called
 * whenever the account connects; transfers already running are left alone.
 */
export function restoreTransfers(): Promise<void> {
  if (!TRANSFERS_AVAILABLE) return Promise.resolve();
  restoring = restoring.then(async () => {
    let list: Restored[];
    try {
      list = await tauriInvoke<Restored[]>("transfer_restore");
    } catch (e) {
      // No account is open yet.
      return void console.debug("transfer: nothing to pick up", e);
    }
    for (const item of list) {
      const entry = parseEntry(JSON.stringify(item.entry));
      if (!entry || runs.has(entry.id)) {
        const spare = item.sources?.map((s) => s.id) ?? [];
        if (spare.length) void tauriInvoke("transfer_forget", { ids: spare }).catch(() => undefined);
        continue;
      }
      const base = { id: entry.id, conversationId: item.conversation_id, peer: item.account_id, device: entry.device, files: entry.files };
      if (entry.from_me) {
        if (!item.sources) {
          // A file changed or is gone: the transfer cannot go on.
          if (entry.device !== null) {
            await api.fileTransferSignal({ account_id: item.account_id, transfer_id: entry.id, kind: "file_cancel", target_device: entry.device }).catch(() => undefined);
          }
          await setStatus(entry.id, "failed");
          notifications.show({ color: "red", message: i18n.t("transfer.readError", { name: entry.files[0]?.name ?? "" }) });
          continue;
        }
        const r = newRun({ ...base, direction: "out" });
        r.sources = item.sources;
        // Started before: from here on a connection is waited for without a limit.
        r.everConnected = entry.status === "active";
        runs.set(r.id, r);
        publish(r, entry.status === "active" ? "reconnecting" : "waiting");
      } else if (entry.status === "active" && item.folder && entry.device !== null) {
        const r = newRun({ ...base, direction: "in" });
        r.folder = item.folder;
        r.everConnected = true;
        runs.set(r.id, r);
        publish(r, "reconnecting");
        void signal(r, "file_resume");
        scheduleRetry(r, RETRY_EVERY_MS);
      }
    }
    setBusy();
  });
  return restoring;
}

/**
 * The user chose to close the app with transfers running: they stop where they are, with what
 * arrived safely on disk, and go on when the app is opened again (`restoreTransfers`).
 */
async function pauseAll() {
  await Promise.all(
    [...runs.values()].map(async (r) => {
      disconnect(r);
      if (r.direction === "in") await closeIncoming(r, false);
    }),
  );
}

let closeAsking = false;

/** The shell held the app open because a transfer is running: ask, then close for good. */
export function initTransfers(): Promise<() => void> {
  if (!TRANSFERS_AVAILABLE) return Promise.resolve(() => undefined);
  return tauriListen("transfer_close_blocked", () => {
    if (closeAsking) return;
    if (runs.size === 0) return void tauriInvoke("transfer_quit");
    closeAsking = true;
    modals.openConfirmModal({
      title: i18n.t("transfer.closeTitle"),
      children: i18n.t("transfer.closeBody"),
      labels: { confirm: i18n.t("transfer.closeConfirm"), cancel: i18n.t("transfer.closeStay") },
      onConfirm: () => void pauseAll().finally(() => tauriInvoke("transfer_quit")),
      onClose: () => {
        closeAsking = false;
      },
    });
  });
}
