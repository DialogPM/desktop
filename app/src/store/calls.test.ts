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
const appearance = vi.hoisted(() => ({ notifPreview: false, autoAnswerFullscreen: false }));
vi.mock("../lib/appearance", () => ({ getAppearance: () => appearance }));
const platform = vi.hoisted(() => ({ showNotification: vi.fn(() => Promise.resolve()), autoAnswerWindow: vi.fn(), autoAnswerBringForward: vi.fn() }));
vi.mock("../lib/platform", () => platform);
const sounds = vi.hoisted(() => ({ startRingtone: vi.fn(() => () => undefined), startRingback: () => () => undefined, playAutoAnswered: vi.fn() }));
vi.mock("../lib/sounds", () => sounds);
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
  sounds.startRingtone.mockClear();
  sounds.playAutoAnswered.mockClear();
  platform.autoAnswerWindow.mockClear();
  platform.autoAnswerBringForward.mockClear();
  appearance.autoAnswerFullscreen = false;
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

// Auto-answer: the core marks an offer this device takes by itself (`auto_answer`); the call is
// accepted at once through the same path as a click on Answer, without ringing.
describe("auto-answer", () => {
  const getUserMedia = vi.fn((_c: MediaStreamConstraints) => Promise.resolve(stream(false)));

  function stream(camera: boolean) {
    const audio = { kind: "audio", stop: () => undefined, enabled: true };
    const video = { kind: "video", stop: () => undefined, enabled: true };
    const tracks = camera ? [audio, video] : [audio];
    return { getTracks: () => tracks, getAudioTracks: () => [audio], getVideoTracks: () => (camera ? [video] : []) };
  }

  const signalsOf = (kind: string) => (api.callSignal.mock.calls as unknown as [{ kind: string; data: unknown; account_id: string }][]).filter(([r]) => r.kind === kind).map(([r]) => r);

  beforeEach(() => {
    getUserMedia.mockClear();
    getUserMedia.mockImplementation((c: MediaStreamConstraints) => Promise.resolve(stream(!!c.video)));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        remoteDescription: unknown = null;
        addTrack() {}
        addTransceiver() {}
        getTransceivers() {
          return [];
        }
        createAnswer() {
          return Promise.resolve({ type: "answer", sdp: "" });
        }
        setLocalDescription() {
          return Promise.resolve();
        }
        setRemoteDescription(d: unknown) {
          this.remoteDescription = d;
          return Promise.resolve();
        }
        close() {}
      },
    );
  });

  it("an offer marked auto_answer is accepted without ringing", async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer", video: true }, auto_answer: true, auto_answer_video: true }));
    const call = calls.useCall.getState().call;
    expect(call).toMatchObject({ callId: CALL, phase: "connecting", autoAnswered: true, cameraOn: true });
    expect(sounds.startRingtone).not.toHaveBeenCalled();
    expect(sounds.playAutoAnswered).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ video: expect.anything() }));
    expect(signalsOf("answer")).toHaveLength(1);
    expect(signalsOf("media")).toHaveLength(0);
  });

  it("auto_answer_video false answers a video call with the camera off", async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer", video: true }, auto_answer: true, auto_answer_video: false }));
    const call = calls.useCall.getState().call;
    expect(call).toMatchObject({ phase: "connecting", video: true, cameraOn: false });
    for (const [c] of getUserMedia.mock.calls) expect(c.video).toBeFalsy();
    expect(signalsOf("answer")).toHaveLength(1);
    // The peer shows our avatar instead of waiting for a picture.
    expect(signalsOf("media")).toEqual([expect.objectContaining({ data: { camera: false } })]);
  });

  it("an offer without the flag still rings", async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" }, auto_answer: false }));
    expect(calls.useCall.getState().call).toMatchObject({ phase: "incoming", autoAnswered: false });
    expect(sounds.startRingtone).toHaveBeenCalledTimes(1);
    expect(sounds.playAutoAnswered).not.toHaveBeenCalled();
    expect(signalsOf("answer")).toHaveLength(0);
  });

  it("a second auto-answer offer during a call gets busy", async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" }, auto_answer: true, auto_answer_video: true }));
    expect(calls.useCall.getState().call?.phase).toBe("connecting");
    await calls.handleCallSignal(ev("offer", OTHER, { call_id: "call-2", data: { sdp: "offer" }, auto_answer: true, auto_answer_video: true }));
    expect(calls.useCall.getState().call?.callId).toBe(CALL);
    expect(signalsOf("busy")).toEqual([expect.objectContaining({ account_id: OTHER, call_id: "call-2" })]);
    expect(signalsOf("answer")).toHaveLength(1);
    expect(sounds.playAutoAnswered).toHaveBeenCalledTimes(1);
    expect(api.recordCall).toHaveBeenCalledWith(expect.objectContaining({ call_id: "call-2", status: "missed" }));
  });

  it("with full screen on, the window goes full screen and is put back when the call ends", async () => {
    appearance.autoAnswerFullscreen = true;
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer", video: true }, auto_answer: true, auto_answer_video: true }));
    expect(platform.autoAnswerWindow.mock.calls).toEqual([[true]]);
    expect(platform.autoAnswerBringForward).not.toHaveBeenCalled();
    await calls.handleCallSignal(ev("hangup", PEER));
    expect(calls.useCall.getState().call).toBeNull();
    expect(platform.autoAnswerWindow.mock.calls).toEqual([[true], [false]]);
  });

  it("with full screen off, the window is only brought forward (never answered unseen)", async () => {
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer", video: true }, auto_answer: true, auto_answer_video: true }));
    expect(platform.autoAnswerBringForward).toHaveBeenCalledTimes(1);
    await calls.handleCallSignal(ev("hangup", PEER));
    expect(calls.useCall.getState().call).toBeNull();
    expect(platform.autoAnswerWindow).not.toHaveBeenCalled();
  });

  it("a call that was not auto-answered never touches the window", async () => {
    appearance.autoAnswerFullscreen = true;
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" } }));
    await calls.acceptCall();
    await calls.handleCallSignal(ev("hangup", PEER));
    expect(calls.useCall.getState().call).toBeNull();
    expect(platform.autoAnswerWindow).not.toHaveBeenCalled();
    expect(platform.autoAnswerBringForward).not.toHaveBeenCalled();
  });
});
