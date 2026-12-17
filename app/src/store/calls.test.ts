// Who may signal on a one-to-one call: only the account the call is with (and our own devices,
// which stop the ringing here). The call id alone proves nothing: the server sees it. WebRTC,
// the core and the sounds are stand-ins; the call is an incoming one that is still ringing, or
// an outgoing one that nobody answered yet.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSignalEvent, CallSignalKind } from "../lib/backend";

const PEER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CALL = "call-1";

const api = vi.hoisted(() => ({
  callSignal: vi.fn(() => Promise.resolve()),
  recordCall: vi.fn((req: { status: string }) => Promise.resolve(req)),
}));

vi.mock("../lib/api", () => ({ api }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("../lib/appearance", () => ({ getAppearance: () => ({ notifPreview: false }) }));
vi.mock("../lib/platform", () => ({ showNotification: vi.fn(() => Promise.resolve()) }));
vi.mock("../lib/sounds", () => ({ startRingtone: () => () => undefined, startRingback: () => () => undefined }));
vi.mock("../lib/callSettings", () => ({ blockedByCallSettings: () => false, lowData: () => "mobile", relayCandidate: () => true, relayOnly: () => false, relayStrangers: () => false }));
vi.mock("../lib/callChecks", () => ({ validSdp: () => true, cleanCandidate: () => null, MAX_REMOTE_ICE: 100 }));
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
    // The conversation an outgoing call is started from.
    conversations: { "conv-out": { id: "conv-out", kind: "direct", peer_account_id: PEER, title: "Peer", avatar_path: null } },
    contacts: {},
    appState: { account: { account_id: "me" } },
  }),
  upsertConversation: vi.fn(),
}));
vi.mock("./callFeedback", () => ({ callFinished: vi.fn() }));
vi.mock("./groupCalls", () => ({
  inGroupCall: () => false,
  joinGroupCall: vi.fn(),
  leaveGroupCall: vi.fn(),
  refreshGroupCall: vi.fn(),
  startGroupCall: vi.fn(),
  useGroupCall: { getState: () => ({ call: null }), subscribe: () => () => undefined },
}));

type Calls = typeof import("./calls");
let calls: Calls;

function ev(kind: CallSignalKind, from: string, extra: Partial<CallSignalEvent> = {}): CallSignalEvent {
  return { account_id: from, device_id: 1, conversation_id: "conv-1", call_id: CALL, kind, data: null, from_me: false, relay: false, ...extra };
}

beforeEach(async () => {
  vi.resetModules();
  api.callSignal.mockClear();
  api.recordCall.mockClear();
  vi.stubGlobal("RTCPeerConnection", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => Promise.reject(new Error("no media")) } });
  vi.stubGlobal("Audio", class {});
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => undefined, clearInterval: () => undefined });
  vi.stubGlobal("document", { hasFocus: () => true });
  calls = await import("./calls");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("signals of a call", () => {
  beforeEach(async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" } }));
    expect(calls.useCall.getState().call?.phase).toBe("incoming");
  });

  it("another account that knows the call id cannot end the call", async () => {
    await calls.handleCallSignal(ev("hangup", OTHER));
    expect(calls.useCall.getState().call?.callId).toBe(CALL);
    expect(api.recordCall).not.toHaveBeenCalled();
  });

  it("another account's answer and media signals are ignored", async () => {
    await calls.handleCallSignal(ev("answer", OTHER, { data: { sdp: "answer" } }));
    await calls.handleCallSignal(ev("media", OTHER, { data: { camera: true } }));
    const call = calls.useCall.getState().call;
    expect(call?.phase).toBe("incoming");
    expect(call?.remoteCameraOn).toBe(false);
  });

  it("the peer's signals are taken", async () => {
    await calls.handleCallSignal(ev("media", PEER, { data: { camera: true } }));
    expect(calls.useCall.getState().call?.remoteCameraOn).toBe(true);
    await calls.handleCallSignal(ev("hangup", PEER));
    expect(calls.useCall.getState().call).toBeNull();
    expect(api.recordCall).toHaveBeenCalledWith(expect.objectContaining({ call_id: CALL, caller_account_id: PEER, status: "missed" }));
  });

  it("answering on another of our devices stops the ringing here", async () => {
    await calls.handleCallSignal(ev("answer", "me", { from_me: true, conversation_id: null, device_id: 2 }));
    expect(calls.useCall.getState().call).toBeNull();
  });
});

// The caller's side: the call rings at the peer and waits for an answer. Whoever answers
// decides which device the caller talks to, and a hangup ends the call: both only from the peer.
describe("signals of an outgoing call", () => {
  const setRemoteDescription = vi.fn(() => Promise.resolve());
  let callId = "";

  function out(kind: CallSignalKind, from: string, extra: Partial<CallSignalEvent> = {}): CallSignalEvent {
    return ev(kind, from, { conversation_id: "conv-out", call_id: callId, ...extra });
  }

  beforeEach(async () => {
    setRemoteDescription.mockClear();
    const track = { kind: "audio", stop: () => undefined };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => Promise.resolve(stream) } });
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        remoteDescription: unknown = null;
        addTrack() {}
        createOffer() {
          return Promise.resolve({ type: "offer", sdp: "" });
        }
        setLocalDescription() {
          return Promise.resolve();
        }
        setRemoteDescription(d: unknown) {
          this.remoteDescription = d;
          return setRemoteDescription(d);
        }
        close() {}
      },
    );
    await calls.startCall("conv-out");
    const call = calls.useCall.getState().call;
    expect(call).toMatchObject({ direction: "out", phase: "outgoing", peerAccountId: PEER });
    callId = call!.callId;
    expect(api.callSignal).toHaveBeenCalledWith(expect.objectContaining({ account_id: PEER, call_id: callId, kind: "offer" }));
  });

  it("another account that knows the call id cannot answer the call", async () => {
    await calls.handleCallSignal(out("answer", OTHER, { device_id: 7, data: { sdp: "answer" } }));
    expect(calls.useCall.getState().call?.phase).toBe("outgoing");
    expect(setRemoteDescription).not.toHaveBeenCalled();
    // The call still waits for the peer, whose answer is the one taken.
    await calls.handleCallSignal(out("answer", PEER, { device_id: 2, data: { sdp: "peer answer" } }));
    expect(calls.useCall.getState().call?.phase).toBe("connecting");
    expect(setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "peer answer" });
  });

  it("another account that knows the call id cannot end the call", async () => {
    await calls.handleCallSignal(out("hangup", OTHER, { data: { reason: "declined" } }));
    expect(calls.useCall.getState().call).toMatchObject({ callId, phase: "outgoing" });
    expect(api.recordCall).not.toHaveBeenCalled();
    // The peer declining does end it.
    await calls.handleCallSignal(out("hangup", PEER, { data: { reason: "declined" } }));
    expect(calls.useCall.getState().call).toBeNull();
    expect(api.recordCall).toHaveBeenCalledWith(expect.objectContaining({ call_id: callId, status: "declined" }));
  });

  it("the peer's answer is accepted", async () => {
    await calls.handleCallSignal(out("answer", PEER, { device_id: 2, data: { sdp: "peer answer" } }));
    expect(calls.useCall.getState().call?.phase).toBe("connecting");
    expect(setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "peer answer" });
    // From here on the call is with that device: another account still cannot end it.
    await calls.handleCallSignal(out("hangup", OTHER, { device_id: 2 }));
    expect(calls.useCall.getState().call?.phase).toBe("connecting");
  });
});
