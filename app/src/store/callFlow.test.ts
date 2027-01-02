// The order of things while a call rings (store/calls.ts, lib/callSetup.ts): what the caller sends
// before the answer, and what the side that is called does and does not do. WebRTC and the core
// are stand-ins that write down what they are asked.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSignalEvent, CallSignalKind } from "../lib/backend";
import type { CallRules } from "../lib/types";
import { holdLocalIce, resendEarlyIce } from "../lib/callSetup";

const PEER = "11111111-1111-4111-8111-111111111111";
const log = vi.hoisted(() => [] as string[]);
type Signal = { kind: string; data: { candidates?: unknown[] } | null; target_device: number | null };
const signals = vi.hoisted(() => [] as unknown[]) as Signal[];
const setup = vi.hoisted(() => ({ accepted: true, offline: false, rules: {} as Partial<CallRules> }));

const api = vi.hoisted(() => {
  const servers = { ice_servers: [{ urls: ["turn:t.example"], username: "u", credential: "c" }], ttl: 3600 };
  return {
    callSignal: vi.fn((s: { kind: string }) => {
      log.push(`signal ${s.kind}`);
      signals.push(structuredClone(s));
      return Promise.resolve();
    }),
    recordCall: vi.fn((r: unknown) => Promise.resolve(r)),
    getIceServers: vi.fn(() => {
      log.push("get servers");
      return Promise.resolve(servers);
    }),
    prepareIceServers: vi.fn(() => {
      log.push("prepare servers");
      return setup.offline ? Promise.reject(new Error("offline")) : Promise.resolve(servers);
    }),
  };
});

vi.mock("../lib/api", () => ({ api, IS_TAURI: false }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("../lib/appearance", () => ({ getAppearance: () => ({}) }));
vi.mock("../lib/platform", () => ({ showNotification: () => Promise.resolve(), autoAnswerWindow: vi.fn(), autoAnswerBringForward: vi.fn(), setWindowContentProtected: () => Promise.resolve(true) }));
vi.mock("../lib/sounds", () => ({ startRingtone: () => () => undefined, startRingback: () => () => undefined, playAutoAnswered: vi.fn() }));
vi.mock("../lib/callSettings", () => ({ callRules: () => ({ prepare_ringing: true, early_candidates: true, no_capture: true, ...setup.rules }), blockedByCallSettings: () => false, lowData: () => "mobile", relayCandidate: () => true, relayOnly: () => false, relayStrangers: () => false }));
vi.mock("../lib/callChecks", () => ({ validSdp: () => true, cleanCandidate: (c: unknown) => c, MAX_REMOTE_ICE: 50 }));
vi.mock("../lib/voiceFx", () => ({
  audioSenders: () => [],
  CallVoiceFx: class {
    stop() {}
    outgoing(track: unknown) {
      return track;
    }
  },
  useCallAudioPrefs: { getState: () => ({}) },
}));
vi.mock("./app", () => ({
  getApp: () => ({
    conversations: { c: { id: "c", kind: "direct", peer_account_id: PEER, title: "Peer", avatar_path: null, accepted: setup.accepted } },
    contacts: {},
    appState: { account: { account_id: "me" } },
  }),
  upsertConversation: vi.fn(),
}));
vi.mock("./callFeedback", () => ({ callFinished: vi.fn() }));
vi.mock("./groupCalls", () => ({ inGroupCall: () => false, useGroupCall: { getState: () => ({ call: null }), subscribe: () => () => undefined } }));

let calls: typeof import("./calls");
let pcs: FakePc[] = [];
let microphone = "granted";

class FakePc {
  remoteDescription: unknown = null;
  onicecandidate: ((e: unknown) => void) | null = null;
  constructor(readonly configuration: RTCConfiguration) {
    log.push("open connection");
    pcs.push(this);
  }
  addTrack() {
    log.push("add track");
  }
  getTransceivers() {
    return [];
  }
  createOffer() {
    return Promise.resolve({ type: "offer", sdp: "o" });
  }
  createAnswer() {
    return Promise.resolve({ type: "answer", sdp: "a" });
  }
  setLocalDescription() {
    log.push("set local");
    return Promise.resolve();
  }
  setRemoteDescription(d: unknown) {
    log.push("set remote");
    this.remoteDescription = d;
    return Promise.resolve();
  }
  addIceCandidate() {
    log.push("add candidate");
    return Promise.resolve();
  }
  close() {
    log.push("close connection");
  }
  found(candidate: string) {
    this.onicecandidate?.({ candidate: { toJSON: () => ({ candidate }) } });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 10));
const sent = (kind: string) => signals.filter((s) => s.kind === kind);

function ev(kind: CallSignalKind, extra: Partial<CallSignalEvent> = {}): CallSignalEvent {
  return { account_id: PEER, device_id: 3, conversation_id: "c", call_id: "call-1", kind, data: null, from_me: false, relay: false, ...extra };
}

beforeEach(async () => {
  vi.resetModules();
  log.length = 0;
  signals.length = 0;
  pcs = [];
  microphone = "granted";
  setup.accepted = true;
  setup.offline = false;
  setup.rules = {};
  const track = { kind: "audio", stop: () => undefined };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  vi.stubGlobal("RTCPeerConnection", FakePc);
  vi.stubGlobal("navigator", {
    permissions: { query: () => Promise.resolve({ state: microphone }) },
    mediaDevices: {
      getUserMedia: () => {
        log.push("microphone");
        return Promise.resolve(stream);
      },
    },
  });
  vi.stubGlobal("Audio", class {});
  // The short wait that batches candidates runs at once; the long timers of a call do not.
  vi.stubGlobal("window", { setTimeout: (f: () => void, ms: number) => (ms < 1000 ? setTimeout(f, 0) : 0), clearTimeout, clearInterval, setInterval: () => 0 });
  vi.stubGlobal("document", { hasFocus: () => true });
  calls = await import("./calls");
});

afterEach(() => vi.unstubAllGlobals());

describe("the side that is called", () => {
  const ring = async () => {
    await calls.handleCallSignal(ev("offer", { data: { sdp: "offer" } }));
    await calls.handleCallSignal(ev("ice", { data: { candidates: [{ candidate: "theirs" }] } }));
    await settle();
  };

  it("opens the connection while it rings, and shows and tells nothing", async () => {
    await ring();
    expect(calls.useCall.getState().call?.phase).toBe("incoming");
    expect(log.filter((l) => l !== "signal ringing")).toEqual(["prepare servers", "open connection"]);
    expect(pcs[0].configuration.iceCandidatePoolSize).toBe(1);
  });

  it("answers with that connection, and only then takes the offer and the candidates", async () => {
    await ring();
    log.length = 0;
    await calls.acceptCall();
    expect(pcs).toHaveLength(1);
    expect(log.filter((l) => !/hangup/.test(l))).toEqual(["microphone", "get servers", "add track", "set remote", "set local", "signal answer", "add candidate"]);
    pcs[0].found("ours");
    await settle();
    expect(sent("ice")).toEqual([expect.objectContaining({ target_device: 3 })]);
  });

  it("closes it when the call is declined, or taken by another of our devices", async () => {
    await ring();
    await calls.declineCall();
    await settle();
    expect(log).toContain("close connection");
    log.length = 0;
    await ring();
    await calls.handleCallSignal(ev("hangup", { account_id: "me", from_me: true }));
    await settle();
    expect(log).toContain("close connection");
  });

  it("closes a connection that was ready only after the call had ended", async () => {
    await calls.handleCallSignal(ev("offer", { data: { sdp: "offer" } }));
    await calls.handleCallSignal(ev("hangup"));
    await settle();
    expect(log.filter((l) => l === "open connection").length).toBe(log.filter((l) => l === "close connection").length);
  });

  it("where the microphone was never allowed, or without the servers, all of it waits for the answer", async () => {
    microphone = "prompt";
    await ring();
    expect(pcs).toHaveLength(0);
    await calls.acceptCall();
    expect(pcs[0].configuration.iceCandidatePoolSize).toBeUndefined();
    expect(sent("answer")).toHaveLength(1);
    await calls.hangUp();
    pcs = [];
    microphone = "granted";
    setup.offline = true;
    await ring();
    expect(pcs).toHaveLength(0);
    await calls.acceptCall();
    expect(sent("answer")).toHaveLength(2);
  });
});

describe("the server's rules", () => {
  it("nothing is prepared while it rings: the answer does all of it", async () => {
    setup.rules = { prepare_ringing: false };
    await calls.handleCallSignal(ev("offer", { data: { sdp: "offer" } }));
    await calls.handleCallSignal(ev("ice", { data: { candidates: [{ candidate: "theirs" }] } }));
    await settle();
    expect(calls.useCall.getState().call?.phase).toBe("incoming");
    expect(log.filter((l) => l !== "signal ringing")).toEqual([]);
    await calls.acceptCall();
    expect(pcs[0].configuration.iceCandidatePoolSize).toBeUndefined();
    expect(log.filter((l) => !/hangup|ringing/.test(l))).toEqual(["microphone", "get servers", "open connection", "add track", "set remote", "set local", "signal answer", "add candidate"]);
  });

  it("the caller's candidates wait for the answer in an accepted chat too", async () => {
    setup.rules = { early_candidates: false };
    await calls.startCall("c");
    pcs[0].found("one");
    await settle();
    expect(sent("offer")).toHaveLength(1);
    expect(sent("ice")).toHaveLength(0);
    await calls.handleCallSignal(ev("answer", { call_id: calls.useCall.getState().call!.callId, data: { sdp: "a" } }));
    expect(sent("ice")).toEqual([expect.objectContaining({ target_device: 3, data: { candidates: [{ candidate: "one" }] } })]);
  });
});

describe("the caller", () => {
  const answer = () => calls.handleCallSignal(ev("answer", { call_id: calls.useCall.getState().call!.callId, data: { sdp: "a" } }));

  it("sends its candidates to every device of an accepted chat while it rings", async () => {
    await calls.startCall("c");
    pcs[0].found("one");
    await settle();
    expect(sent("ice")).toEqual([expect.objectContaining({ target_device: null, data: { candidates: [{ candidate: "one" }] } })]);
    expect(log.indexOf("signal ice")).toBeGreaterThan(log.indexOf("signal offer"));
    await answer();
    pcs[0].found("two");
    await settle();
    expect(sent("ice").map((s) => [s.target_device, s.data?.candidates])).toEqual([
      [null, [{ candidate: "one" }]],
      [3, [{ candidate: "one" }]],
      [3, [{ candidate: "two" }]],
    ]);
  });

  it("to anyone else nothing goes out before the answer", async () => {
    setup.accepted = false;
    await calls.startCall("c");
    pcs[0].found("one");
    await settle();
    expect(sent("offer")).toHaveLength(1);
    expect(sent("ice")).toHaveLength(0);
    await answer();
    expect(sent("ice")).toEqual([expect.objectContaining({ target_device: 3 })]);
  });

  it("candidates wait only before the answer, and never in a restart", () => {
    const base = { outgoing: true, peerKnown: false, accepted: true, offerSent: true };
    expect(holdLocalIce(base)).toBe(false);
    expect(holdLocalIce({ ...base, offerSent: false })).toBe(true);
    expect(holdLocalIce({ ...base, accepted: false })).toBe(true);
    expect(holdLocalIce({ ...base, accepted: false, peerKnown: true })).toBe(false);
    expect(holdLocalIce({ outgoing: false, peerKnown: true, accepted: false, offerSent: false })).toBe(false);
    expect([resendEarlyIce(25), resendEarlyIce(26)]).toEqual([true, false]);
  });
});
