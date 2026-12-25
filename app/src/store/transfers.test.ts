// A whole direct file transfer between two copies of the transfer engine, each with its own
// (in-memory) disk and account, joined by a stand-in for the core's signaling and for WebRTC:
// what is sent is what arrives, a dropped connection is picked up from the bytes already on
// disk, and stopping does what the card promises. Real WebRTC and the real disk are not here.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileTransferSignalEvent } from "../lib/backend";
import { CHUNK, CONNECT_TIMEOUT_MS, RECORD_OVERHEAD, RETRY_EVERY_MS, RETRY_FIRST_MS, type TransferEntry } from "../lib/transferProtocol";

type Engine = typeof import("./transfers");

const SDP = (JSON.parse(readFileSync(resolve(__dirname, "../../../mobile/test/fixtures/transfer_protocol_cases.json"), "utf8")) as { sdp: { sdp: string }[] }).sdp[0].sdp;
const CONV = "conv-1";
const MB = 1024 * 1024;
const PLAIN = CHUNK - RECORD_OVERHEAD;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// The disk stand-in keeps the shape of the real one (records of the same sizes, the fingerprints,
// what is kept for a restart) without its cipher: a record here is the file's bytes between 12
// and 16 filler bytes whose first says which file it belongs to. The real thing is
// crates/chat-core/src/transfer_crypto.rs, tested there.
function seal(plain: Uint8Array, index: number): Uint8Array {
  const out = new Uint8Array(plain.length + RECORD_OVERHEAD * Math.ceil(plain.length / PLAIN));
  let at = 0;
  for (let p = 0; p < plain.length; p += PLAIN) {
    const piece = plain.subarray(p, p + PLAIN);
    out[at] = index + 1;
    out.set(piece, at + 12);
    at += piece.length + RECORD_OVERHEAD;
  }
  return out;
}

function open(sealed: Uint8Array, index: number): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < sealed.length; at += CHUNK) {
    const record = sealed.subarray(at, at + CHUNK);
    if (record.length <= RECORD_OVERHEAD || record[0] !== index + 1) throw new Error("invalid_input: not the next record of this file");
    parts.push(record.subarray(12, record.length - 16));
  }
  return parts.reduce(concat, new Uint8Array(0));
}

// --- a stand-in for WebRTC: two connections become a pair when one takes the other's offer ---

class FakeChannel {
  readyState = "connecting";
  binaryType = "";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  peer: FakeChannel | null = null;
  /** Text frames this side sent, in order. */
  sent: string[] = [];
  constructor(readonly label: string) {}
  /** Frames on their way: one is delivered every millisecond, like a line with a speed. */
  private queue: (string | ArrayBuffer)[] = [];
  private draining = false;
  send(data: string | Uint8Array) {
    if (this.readyState !== "open") throw new Error("channel is not open");
    if (typeof data === "string") this.sent.push(data);
    else this.bufferedAmount += data.length;
    this.queue.push(typeof data === "string" ? data : (data.slice().buffer as ArrayBuffer));
    if (!this.draining) {
      this.draining = true;
      setTimeout(() => this.deliver(), 1);
    }
  }
  private deliver() {
    const data = this.queue.shift();
    const to = this.peer;
    if (data === undefined || this.readyState !== "open" || to?.readyState !== "open") {
      this.draining = false;
      this.queue = [];
      return;
    }
    if (typeof data !== "string") {
      const before = this.bufferedAmount;
      this.bufferedAmount -= data.byteLength;
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.();
    }
    to.onmessage?.({ data });
    if (this.queue.length) setTimeout(() => this.deliver(), 1);
    else this.draining = false;
  }
  open() {
    this.readyState = "open";
    void Promise.resolve().then(() => this.onopen?.());
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    const { peer } = this;
    void Promise.resolve().then(() => {
      this.onclose?.();
      peer?.close();
    });
  }
}

/** Connections that made an offer and wait for whoever takes it. */
let offering: FakePeer[] = [];
/** Every channel opened, oldest first (to read what was said). */
let channels: FakeChannel[] = [];
/** When false, offers go nowhere: the two networks cannot reach each other. */
let reachable = true;

class FakePeer {
  connectionState = "new";
  onicecandidate: unknown = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null;
  channel: FakeChannel | null = null;
  other: FakePeer | null = null;
  constructor(readonly config: { iceServers: { urls: string[] }[] }) {}
  createDataChannel(label: string) {
    this.channel = new FakeChannel(label);
    channels.push(this.channel);
    return this.channel;
  }
  async createOffer() {
    offering.push(this);
    return { type: "offer", sdp: SDP };
  }
  async createAnswer() {
    return { type: "answer", sdp: SDP.replace("actpass", "active") };
  }
  async setLocalDescription() {}
  async setRemoteDescription(d: { type: string }) {
    if (d.type === "offer") {
      this.other = offering.shift() ?? null;
      if (this.other) this.other.other = this;
      return;
    }
    // The offerer got its answer: the pair is connected, if the networks allow.
    const answerer = this.other;
    if (!answerer || !this.channel || !reachable) return;
    const theirs = new FakeChannel(this.channel.label);
    channels.push(theirs);
    theirs.peer = this.channel;
    this.channel.peer = theirs;
    answerer.channel = theirs;
    answerer.ondatachannel?.({ channel: theirs });
    for (const p of [this, answerer]) p.connectionState = "connected";
    this.channel.open();
    theirs.open();
  }
  async addIceCandidate() {}
  close() {
    this.connectionState = "closed";
    this.channel?.close();
  }
  /** The network under the pair goes away. */
  fail() {
    for (const p of [this, this.other]) {
      if (!p || p.connectionState === "closed") continue;
      p.connectionState = "failed";
      p.onconnectionstatechange?.();
    }
  }
}

// --- one side: its engine, its disk, its view of the conversation ----------------------------

interface Side {
  engine: Engine;
  account: string;
  device: number;
  /** Files it can send (picked), by name. */
  outbox: Map<string, Uint8Array>;
  /** The chosen folder: whole files and `.part` files, by name. */
  folder: Map<string, Uint8Array>;
  /** Entry status by transfer id, as its core would keep it. */
  status: Map<string, string>;
  toasts: string[];
  /** Titles of the questions its user was asked, and of those they say no to. */
  asked: string[];
  refuses: Set<string>;
  /** Whether its window refuses to close (a transfer is running). */
  busy: boolean;
  online: boolean;
  /** What the core keeps for a restart, by transfer id. */
  kept: Map<string, { sources?: string[]; folder?: boolean }>;
  /** The other side's device, by transfer id, as the entry keeps it. */
  peerDevice: Map<string, number>;
  /** Bytes the sender's disk handed out, per file name (to see what was sent again). */
  read: Map<string, number>;
  /** The sender's fingerprint of a file is reported wrong (a file that changed under way). */
  lie: boolean;
}

const sides: Side[] = [];
let lastOffer: { id: string; files: { name: string; size: number }[] } | null = null;

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

async function makeSide(account: string, device: number): Promise<Side> {
  const side: Side = { engine: null as unknown as Engine, account, device, outbox: new Map(), folder: new Map(), status: new Map(), toasts: [], asked: [], refuses: new Set(), busy: false, online: true, kept: new Map(), peerDevice: new Map(), read: new Map(), lie: false };
  const sources = new Map<string, string>();
  const reading = new Map<string, { name: string; index: number; at: number }>();
  const writing = new Map<string, { name: string; size: number; index: number }>();
  const source = (name: string) => {
    const id = `src-${ids++}`;
    sources.set(id, name);
    return { id, name, size: side.outbox.get(name)!.length };
  };
  let ids = 0;
  const invoke = async (cmd: string, args?: unknown, opts?: { headers: Record<string, string> }): Promise<unknown> => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "transfer_sources":
        return (a.tokens as string[]).map(source);
      case "transfer_seal_begin": {
        const name = sources.get(a.id as string)!;
        reading.set(a.id as string, { name, index: a.index as number, at: a.offset as number });
        return { hash: sha(side.outbox.get(name)!.subarray(0, a.offset as number)) };
      }
      case "transfer_seal_next": {
        const r = reading.get(a.id as string)!;
        const plain = side.outbox.get(r.name)!.subarray(r.at, r.at + 16 * PLAIN);
        r.at += plain.length;
        side.read.set(r.name, (side.read.get(r.name) ?? 0) + plain.length);
        return seal(plain, r.index).buffer;
      }
      case "transfer_seal_end": {
        const r = reading.get(a.id as string)!;
        reading.delete(a.id as string);
        const bytes = side.outbox.get(r.name)!;
        return { hash: side.lie ? sha(new Uint8Array([1])) : sha(bytes), size: r.at };
      }
      case "transfer_remember":
        side.kept.set(a.transfer as string, a.sources ? { sources: (a.sources as string[]).map((id) => sources.get(id)!) } : { folder: true });
        return null;
      case "transfer_restore":
        return [...side.kept]
          .filter(([id]) => ["offered", "active"].includes(side.status.get(id) ?? ""))
          .map(([id, k]) => ({
            conversation_id: CONV,
            account_id: other().account,
            entry: { id, files: lastOffer!.files, status: side.status.get(id), from_me: !!k.sources, device: side.peerDevice.get(id) ?? null },
            sources: k.sources ? (k.sources.every((n) => side.outbox.has(n)) ? k.sources.map(source) : null) : null,
            folder: k.folder ? "folder" : null,
          }));
      case "transfer_pick_folder":
        return { token: "folder", name: "Downloads" };
      case "transfer_begin": {
        // As the shell: every argument is required, and the core has a key only for an open transfer.
        if (typeof a.transfer !== "string" || typeof a.index !== "number") throw new Error("invalid args for command transfer_begin");
        if (!["offered", "active"].includes(side.status.get(a.transfer) ?? "")) throw new Error("not_found: no such transfer");
        const part = `${a.name as string}.part`;
        if (!side.folder.has(part) || side.folder.get(part)!.length > (a.size as number)) side.folder.set(part, new Uint8Array(0));
        const file = `file-${ids++}`;
        writing.set(file, { name: a.name as string, size: a.size as number, index: a.index as number });
        return { file, offset: side.folder.get(part)!.length, hash: sha(side.folder.get(part)!) };
      }
      case "transfer_restart":
        side.folder.set(`${writing.get(a.file as string)!.name}.part`, new Uint8Array(0));
        return null;
      case "transfer_write": {
        const f = writing.get(opts!.headers["x-transfer-file"])!;
        const now = concat(side.folder.get(`${f.name}.part`)!, open(args as Uint8Array, f.index));
        if (now.length > f.size) throw new Error("invalid_input: more bytes than announced");
        side.folder.set(`${f.name}.part`, now);
        return now.length;
      }
      case "transfer_finish": {
        const f = writing.get(a.file as string)!;
        writing.delete(a.file as string);
        const bytes = side.folder.get(`${f.name}.part`)!;
        if (bytes.length !== f.size) throw new Error("invalid_input: the file is not whole");
        if (sha(bytes) !== a.hash) {
          side.folder.delete(`${f.name}.part`);
          throw new Error("invalid_input: fingerprint: the file is not the one that was sent");
        }
        side.folder.delete(`${f.name}.part`);
        side.folder.set(f.name, bytes);
        return f.name;
      }
      case "transfer_close": {
        const f = writing.get(a.file as string);
        writing.delete(a.file as string);
        if (f && a.discard) side.folder.delete(`${f.name}.part`);
        return null;
      }
      case "transfer_busy":
        side.busy = a.busy as boolean;
        return null;
      default:
        return null;
    }
  };
  const other = () => sides.find((s) => s !== side)!;
  const api = {
    getIceServers: async () => ({ ice_servers: [{ urls: ["stun:chat.example:3478", "turn:chat.example:3478?transport=udp"], username: "u", credential: "c" }], ttl: 60 }),
    fileTransferOffer: async (req: { files: { name: string; size: number }[] }) => {
      const id = crypto.randomUUID();
      lastOffer = { id, files: req.files };
      side.status.set(id, "offered");
      other().status.set(id, "offered");
      other().peerDevice.set(id, side.device);
      return { transfer_id: id, message_id: `sys-ft-${id}` };
    },
    fileTransferSignal: async (req: { transfer_id: string; kind: string; data?: unknown; target_device: number }) => {
      const to = other();
      if (req.target_device !== to.device) throw new Error("signal for a device that is not there");
      // What the receiving core does with an answer before its UI hears of it.
      const moved = { file_decline: "declined", file_cancel: "cancelled", file_done: "done" }[req.kind];
      if (moved && ["offered", "active"].includes(to.status.get(req.transfer_id) ?? "")) to.status.set(req.transfer_id, moved);
      if (!to.online) return;
      const ev = { account_id: side.account, device_id: side.device, conversation_id: CONV, transfer_id: req.transfer_id, kind: req.kind, data: req.data ?? null };
      void Promise.resolve().then(() => to.engine.handleTransferSignal(ev as FileTransferSignalEvent));
    },
    fileTransferStatus: async (req: { transfer_id: string; status: string; device?: number | null }) => {
      if (["offered", "active"].includes(side.status.get(req.transfer_id) ?? "")) side.status.set(req.transfer_id, req.status);
      if (req.device != null) side.peerDevice.set(req.transfer_id, req.device);
    },
  };
  vi.resetModules();
  vi.doMock("@tauri-apps/api/core", () => ({ invoke }));
  vi.doMock("@tauri-apps/api/event", () => ({ listen: async () => () => undefined }));
  vi.doMock("@mantine/modals", () => ({ modals: { openConfirmModal: (o: { title: string; onConfirm?: () => void; onClose?: () => void }) => {
      side.asked.push(o.title);
      if (!side.refuses.has(o.title)) o.onConfirm?.();
      o.onClose?.();
    } } }));
  vi.doMock("@mantine/notifications", () => ({ notifications: { show: (n: { message: string }) => side.toasts.push(n.message) } }));
  vi.doMock("../i18n", () => ({ default: { t: (k: string) => k } }));
  vi.doMock("../lib/api", () => ({ api, IS_TAURI: true, parseError: (e: unknown) => ({ code: "internal", message: String(e) }) }));
  vi.doMock("../lib/ipc", () => ({ IS_WEB: false }));
  vi.doMock("../lib/platform", () => ({ pickFiles: async () => [...side.outbox.keys()].map((name) => ({ name, path: name })) }));
  vi.doMock("./app", () => ({ getApp: () => ({ activeId: CONV, conversations: { [CONV]: { title: "Peer", peer_account_id: other().account } } }) }));
  side.engine = await import("./transfers");
  return side;
}

/** Lets timers and the work they start run until `done()` holds. */
async function until(done: () => boolean, what: string, limitMs = 20_000) {
  for (let t = 0; t < limitMs; t += 50) {
    if (done()) return;
    await vi.advanceTimersByTimeAsync(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function pattern(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let k = 0; k < size; k++) out[k] = (k * 31 + seed + (k >> 13)) & 0xff;
  return out;
}

const same = (a: Uint8Array | undefined, b: Uint8Array) => !!a && a.length === b.length && Buffer.compare(a, b) === 0;

/** The offer as the receiver's conversation shows it. */
function entry(sender: Side, status = "offered"): TransferEntry {
  return { id: lastOffer!.id, files: lastOffer!.files, status: status as TransferEntry["status"], from_me: false, device: sender.device };
}

const gets = () => channels.flatMap((c) => c.sent).filter((s) => s.includes('"get"')).map((s) => JSON.parse(s) as { t: string; i: number; o: number; h: string })
    .map(({ t, i, o }) => ({ t, i, o }));

describe("direct file transfer between two apps", () => {
  let alice: Side;
  let bob: Side;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal("window", {
      setTimeout: (f: () => void, ms?: number) => setTimeout(f, ms),
      clearTimeout: (t?: number) => clearTimeout(t),
      setInterval: (f: () => void, ms?: number) => setInterval(f, ms),
      clearInterval: (t?: number) => clearInterval(t),
    });
    vi.stubGlobal("RTCPeerConnection", FakePeer);
    offering = [];
    channels = [];
    reachable = true;
    lastOffer = null;
    sides.length = 0;
    alice = await makeSide("alice", 1);
    sides.push(alice);
    bob = await makeSide("bob", 2);
    sides.push(bob);
    alice.outbox.set("film.mkv", pattern(40 * MB + 12345, 7));
    alice.outbox.set("note.txt", pattern(100, 3));
    alice.outbox.set("empty", new Uint8Array(0));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const runsOf = (s: Side) => Object.values(s.engine.useTransfers.getState().runs);
  const offer = async () => {
    await alice.engine.offerFiles(CONV);
    expect(lastOffer?.files.map((f) => f.name)).toEqual(["film.mkv", "note.txt", "empty"]);
    return lastOffer!.id;
  };
  const arrived = () => {
    for (const [name, bytes] of alice.outbox) expect(same(bob.folder.get(name), bytes), name).toBe(true);
    expect([...bob.folder.keys()].filter((n) => n.endsWith(".part"))).toEqual([]);
  };

  it("sends every file whole, without a relay, and both sides end as done", async () => {
    const id = await offer();
    expect(runsOf(alice)[0]).toMatchObject({ phase: "waiting", direction: "out" });
    expect(alice.busy).toBe(true);
    await bob.engine.acceptTransfer(CONV, entry(alice));
    expect(bob.busy).toBe(true);
    await until(() => alice.status.get(id) === "done" && bob.status.get(id) === "done", "the transfer to finish");
    arrived();
    expect(gets()).toEqual([
      { t: "get", i: 0, o: 0 },
      { t: "get", i: 1, o: 0 },
      { t: "get", i: 2, o: 0 },
    ]);
    // The receiver acknowledged along the way (the 40 MB file is past the sender's window).
    expect(channels.flatMap((c) => c.sent).filter((s) => s.includes('"ack"')).length).toBeGreaterThanOrEqual(8);
    await until(() => runsOf(alice).length === 0 && runsOf(bob).length === 0, "both runs to end");
    expect(alice.busy || bob.busy).toBe(false);
    expect(bob.engine.useTransfers.getState().folders[id]).toBe("folder");
    expect([...alice.toasts, ...bob.toasts]).toEqual([]);
  });

  it("asks only for address finders, never for the relay", async () => {
    const made: FakePeer[] = [];
    vi.stubGlobal("RTCPeerConnection", class extends FakePeer {
      constructor(config: { iceServers: { urls: string[] }[] }) {
        super(config);
        made.push(this);
      }
    });
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    expect(made.length).toBe(2);
    for (const pc of made) expect(pc.config.iceServers).toEqual([{ urls: ["stun:chat.example:3478"] }]);
  });

  it("goes on from the bytes on disk after the connection drops", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 8 * MB, "some of the file to arrive");
    expect(channels.length).toBe(2);
    // The network goes away under both.
    channels[0].close();
    await until(() => runsOf(bob)[0]?.phase === "reconnecting" && runsOf(alice)[0]?.phase === "reconnecting", "both sides to notice");
    const kept = bob.folder.get("film.mkv.part")!.length;
    expect(kept).toBeGreaterThanOrEqual(8 * MB);
    expect(bob.status.get(id)).toBe("active");
    // The receiver asks again by itself; the sender answers with a new connection.
    await until(() => channels.length === 4, "a new connection", RETRY_FIRST_MS + 2000);
    await until(() => bob.status.get(id) === "done" && alice.status.get(id) === "done", "the transfer to finish");
    arrived();
    const asked = gets();
    expect(asked[0]).toEqual({ t: "get", i: 0, o: 0 });
    expect(asked[1].i).toBe(0);
    expect(asked[1].o).toBeGreaterThanOrEqual(kept);
    expect(asked[1].o).toBeLessThan(alice.outbox.get("film.mkv")!.length);
  });

  it("continues a file left unfinished by an earlier transfer into the same folder", async () => {
    const film = alice.outbox.get("film.mkv")!;
    bob.folder.set("film.mkv.part", film.slice(0, 5 * MB));
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    expect(gets()[0]).toEqual({ t: "get", i: 0, o: 5 * MB });
    arrived();
  });

  it("a partial file that is not the beginning of the sender's is started over, not continued", async () => {
    const film = alice.outbox.get("film.mkv")!;
    const wrong = film.slice(0, 5 * MB);
    wrong[1000] ^= 1;
    bob.folder.set("film.mkv.part", wrong);
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    expect(gets().slice(0, 2)).toEqual([
      { t: "get", i: 0, o: 5 * MB },
      { t: "get", i: 0, o: 0 },
    ]);
    expect(channels.flatMap((c) => c.sent)).toContain('{"t":"redo","i":0}');
    arrived();
  });

  it("a file whose fingerprint is not the sender's is removed and the transfer fails", async () => {
    alice.lie = true;
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => runsOf(alice).length === 0 && runsOf(bob).length === 0, "both runs to end");
    expect(bob.status.get(id)).toBe("failed");
    expect(alice.status.get(id)).toBe("cancelled");
    expect(bob.toasts).toEqual(["transfer.corrupt"]);
    expect(bob.folder.size).toBe(0);
  });

  it("records of another file are refused", async () => {
    // On the way, every record is marked as belonging to another file.
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => channels.length === 2, "the connection");
    const send = channels[0].send.bind(channels[0]);
    channels[0].send = (data: string | Uint8Array) => {
      if (typeof data !== "string") data[0] = 9;
      send(data);
    };
    await until(() => runsOf(bob).length === 0, "the receiver to give up");
    expect(bob.status.get(id)).toBe("failed");
    expect(bob.toasts).toEqual(["transfer.corrupt"]);
  });

  it("goes on by itself after the receiver's app was restarted", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    expect(bob.kept.get(id)).toEqual({ folder: true });
    expect(alice.kept.get(id)).toEqual({ sources: ["film.mkv", "note.txt", "empty"] });
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 8 * MB, "some of the file to arrive");
    // The receiver's app is gone, with its connection; its disk and its core's records stay.
    const old = bob;
    channels[1].close();
    const again = await makeSide("bob", 2);
    for (const k of ["folder", "status", "kept", "peerDevice"] as const) (again[k] as unknown) = old[k];
    sides[1] = again;
    bob = again;
    await until(() => runsOf(alice)[0]?.phase === "reconnecting", "the sender to notice");
    const kept = bob.folder.get("film.mkv.part")!.length;
    await bob.engine.restoreTransfers();
    expect(runsOf(bob)[0]).toMatchObject({ id, phase: "reconnecting", direction: "in" });
    expect(bob.busy).toBe(true);
    await until(() => bob.status.get(id) === "done" && alice.status.get(id) === "done", "the transfer to finish");
    arrived();
    const second = gets().filter((g) => g.i === 0)[1];
    expect(second.o).toBeGreaterThanOrEqual(kept);
    // The sender read the film once and a bit, not twice.
    expect(alice.read.get("film.mkv")!).toBeLessThan(alice.outbox.get("film.mkv")!.length + 34 * MB);
  });

  it("goes on by itself after the sender's app was restarted", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 8 * MB, "some of the file to arrive");
    const old = alice;
    channels[0].close();
    const again = await makeSide("alice", 1);
    for (const k of ["outbox", "status", "kept", "peerDevice"] as const) (again[k] as unknown) = old[k];
    sides[0] = again;
    alice = again;
    again.online = false;
    // The receiver waits and asks; nobody is there yet.
    await until(() => runsOf(bob)[0]?.phase === "reconnecting", "the receiver to notice");
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS + RETRY_EVERY_MS);
    expect(bob.status.get(id)).toBe("active");
    // The sender's app is opened again.
    again.online = true;
    await alice.engine.restoreTransfers();
    expect(runsOf(alice)[0]).toMatchObject({ id, phase: "reconnecting", direction: "out" });
    await until(() => bob.status.get(id) === "done" && alice.status.get(id) === "done", "the transfer to finish", RETRY_EVERY_MS + 20_000);
    arrived();
  });

  it("an offer nobody answered yet is still good after the sender's app was restarted", async () => {
    const id = await offer();
    const again = await makeSide("alice", 1);
    for (const k of ["outbox", "status", "kept", "peerDevice"] as const) (again[k] as unknown) = alice[k];
    sides[0] = again;
    alice = again;
    await alice.engine.restoreTransfers();
    expect(runsOf(alice)[0]).toMatchObject({ id, phase: "waiting" });
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(id) === "done" && alice.status.get(id) === "done", "the transfer to finish");
    arrived();
  });

  it("a restarted sender whose file is gone ends the transfer on both sides", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 4 * MB, "some of the file to arrive");
    const old = alice;
    channels[0].close();
    const again = await makeSide("alice", 1);
    for (const k of ["status", "kept", "peerDevice"] as const) (again[k] as unknown) = old[k];
    again.outbox.set("note.txt", old.outbox.get("note.txt")!);
    sides[0] = again;
    alice = again;
    await alice.engine.restoreTransfers();
    await until(() => runsOf(bob).length === 0, "the receiver's run to end");
    expect([alice.status.get(id), bob.status.get(id)]).toEqual(["failed", "cancelled"]);
    expect(runsOf(alice)).toEqual([]);
  });

  it("the sender's speed limit holds the transfer to that speed", async () => {
    alice.engine.setTransferLimit(5 * MB);
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => channels.length === 2 && (bob.folder.get("film.mkv.part")?.length ?? 0) > 0, "the first bytes");
    await vi.advanceTimersByTimeAsync(3000);
    const got = bob.folder.get("film.mkv.part")!.length;
    // About 15 MB in three seconds (and what was under way), not the whole 40 MB.
    expect(got).toBeGreaterThan(10 * MB);
    expect(got).toBeLessThan(22 * MB);
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    arrived();
  });

  it("the receiver's speed limit is kept by the sender, and lifting it lets the transfer run", async () => {
    bob.engine.setTransferLimit(1 * MB);
    alice.engine.setTransferLimit(25 * MB);
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => channels.length === 2 && (bob.folder.get("film.mkv.part")?.length ?? 0) > 0, "the first bytes");
    await vi.advanceTimersByTimeAsync(4000);
    const slow = bob.folder.get("film.mkv.part")!.length;
    expect(slow).toBeGreaterThan(2 * MB);
    expect(slow).toBeLessThan(8 * MB);
    expect(channels.flatMap((c) => c.sent)).toContain(`{"t":"rate","r":${MB}}`);
    // Changed while it runs: the sender hears of it at once.
    bob.engine.setTransferLimit(0);
    alice.engine.setTransferLimit(0);
    await vi.advanceTimersByTimeAsync(2500);
    expect(bob.folder.get("film.mkv.part")?.length ?? 40 * MB).toBeGreaterThan(slow + 10 * MB);
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    arrived();
    expect(bob.engine.useTransfers.getState().limit).toBe(0);
  });

  it("declining tells the sender and nothing is transferred", async () => {
    const id = await offer();
    await bob.engine.declineTransfer(CONV, entry(alice));
    await until(() => runsOf(alice).length === 0, "the sender's run to end");
    expect([alice.status.get(id), bob.status.get(id)]).toEqual(["declined", "declined"]);
    expect(bob.folder.size).toBe(0);
    expect(alice.busy).toBe(false);
  });

  it("the receiver's cancel removes what it had received; the sender is told", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 4 * MB, "some of the file to arrive");
    await bob.engine.cancelTransfer(CONV, entry(alice, "active"));
    await until(() => runsOf(alice).length === 0 && runsOf(bob).length === 0, "both runs to end");
    expect([alice.status.get(id), bob.status.get(id)]).toEqual(["cancelled", "cancelled"]);
    expect(bob.folder.size).toBe(0);
  });

  it("a cancel while the connection is down removes the partial file too", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 4 * MB, "some of the file to arrive");
    channels[0].close();
    await until(() => runsOf(bob)[0]?.phase === "reconnecting", "the receiver to notice");
    expect(bob.folder.has("film.mkv.part")).toBe(true);
    await bob.engine.cancelTransfer(CONV, entry(alice, "active"));
    await until(() => runsOf(alice).length === 0 && runsOf(bob).length === 0, "both runs to end");
    expect([alice.status.get(id), bob.status.get(id)]).toEqual(["cancelled", "cancelled"]);
    expect(bob.folder.size).toBe(0);
  });

  it("the sender's cancel leaves what arrived, to be continued", async () => {
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => (bob.folder.get("film.mkv.part")?.length ?? 0) >= 4 * MB, "some of the file to arrive");
    await alice.engine.cancelTransfer(CONV, { ...entry(alice, "active"), from_me: true, device: bob.device });
    await until(() => runsOf(alice).length === 0 && runsOf(bob).length === 0, "both runs to end");
    expect([alice.status.get(id), bob.status.get(id)]).toEqual(["cancelled", "cancelled"]);
    expect(bob.folder.get("film.mkv.part")!.length).toBeGreaterThanOrEqual(4 * MB);
    // Offered again and saved in the same folder, it goes on from there.
    const again = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(again) === "done", "the second transfer to finish");
    arrived();
    expect(gets().at(-3)!.o).toBeGreaterThanOrEqual(4 * MB);
  });

  it("asks before receiving a program, and takes nothing when the user says no", async () => {
    alice.outbox.set("setup.exe", pattern(100, 5));
    await alice.engine.offerFiles(CONV);
    const id = lastOffer!.id;
    bob.refuses.add("message.dangerousTitle");
    await bob.engine.acceptTransfer(CONV, entry(alice));
    expect(bob.asked).toEqual(["message.dangerousTitle"]);
    expect(runsOf(bob)).toEqual([]);
    expect(bob.status.get(id)).not.toBe("active");
    bob.refuses.clear();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => bob.status.get(id) === "done", "the transfer to finish");
    arrived();
  });

  it("an accepted offer that the sender's app can no longer serve is cancelled on both sides", async () => {
    const id = await offer();
    // The sender's app restarts and nothing was kept of the offer.
    const fresh = await makeSide("alice", 1);
    sides[0] = fresh;
    fresh.status.set(id, "offered");
    await bob.engine.acceptTransfer(CONV, entry(fresh));
    await until(() => bob.status.get(id) === "cancelled" && fresh.status.get(id) === "cancelled", "the cancel to come back");
    await until(() => runsOf(bob).length === 0, "the receiver's run to end");
    expect(bob.busy).toBe(false);
  });

  it("when the sender is not online the transfer waits and starts by itself once it is", async () => {
    const id = await offer();
    alice.online = false;
    await bob.engine.acceptTransfer(CONV, entry(alice));
    expect(bob.status.get(id)).toBe("active");
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 1000);
    expect(bob.toasts).toEqual(["transfer.peerOffline"]);
    expect(runsOf(bob)[0]).toMatchObject({ phase: "reconnecting" });
    expect(bob.status.get(id)).toBe("active");
    alice.online = true;
    await until(() => bob.status.get(id) === "done" && alice.status.get(id) === "done", "the transfer to finish", RETRY_EVERY_MS + 20_000);
    arrived();
  });

  it("when the two networks cannot reach each other the transfer fails and says so", async () => {
    reachable = false;
    const id = await offer();
    await bob.engine.acceptTransfer(CONV, entry(alice));
    await until(() => runsOf(bob).length === 0 && runsOf(alice).length === 0, "both sides to give up", CONNECT_TIMEOUT_MS + 2000);
    // Whichever side gives up first fails; the other is told.
    const ends = [alice.status.get(id), bob.status.get(id)];
    expect(ends).toContain("failed");
    expect(ends.every((e) => e === "failed" || e === "cancelled")).toBe(true);
    expect([...alice.toasts, ...bob.toasts]).toContain("transfer.noRoute");
  });
});
