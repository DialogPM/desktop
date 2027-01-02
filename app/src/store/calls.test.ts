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
  groupForCall: vi.fn(() => Promise.resolve({ id: "conv-g", group_id: "g" })),
  recordCall: vi.fn((req: { status: string }) => Promise.resolve(req)),
}));

vi.mock("../lib/api", () => ({ api, IS_TAURI: true }));
vi.mock("../lib/ipc", () => ({ IS_WEB: false }));
const screen = vi.hoisted(() => ({ holds: 0 }));
vi.mock("../lib/screenProtection", () => ({
  holdScreenProtection: () => {
    screen.holds++;
    return () => void screen.holds--;
  },
}));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
const appearance = vi.hoisted(() => ({ notifPreview: false, autoAnswerFullscreen: false }));
vi.mock("../lib/appearance", () => ({ getAppearance: () => appearance }));
const platform = vi.hoisted(() => ({ showNotification: vi.fn(() => Promise.resolve()), autoAnswerWindow: vi.fn(), autoAnswerBringForward: vi.fn() }));
vi.mock("../lib/platform", () => platform);
const sounds = vi.hoisted(() => ({ startRingtone: vi.fn(() => () => undefined), startRingback: () => () => undefined, playAutoAnswered: vi.fn() }));
vi.mock("../lib/sounds", () => sounds);
const rules = vi.hoisted(() => ({ no_capture: true }));
vi.mock("../lib/callSettings", () => ({ callRules: () => ({ prepare_ringing: true, early_candidates: true, ...rules }), blockedByCallSettings: () => false, lowData: () => "mobile", relayCandidate: () => true, relayOnly: () => false, relayStrangers: () => false }));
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
const group = vi.hoisted(() => ({ call: null as unknown, startGroupCall: vi.fn(), protectGroupCall: vi.fn() }));
vi.mock("./groupCalls", () => ({
  inGroupCall: () => false,
  protectGroupCall: group.protectGroupCall,
  joinGroupCall: vi.fn(),
  leaveGroupCall: vi.fn(),
  refreshGroupCall: vi.fn(),
  startGroupCall: group.startGroupCall,
  useGroupCall: { getState: () => ({ call: group.call }), subscribe: () => () => undefined },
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

// Calls without captures: asked by either side, enforced here until the call ends. `privacy` is
// what the core says with each signal (engine/call_privacy.rs).
describe("calls without captures", () => {
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15";
  let notify: { show: ReturnType<typeof vi.fn> };

  const sent = (kind: string) => (api.callSignal.mock.calls as unknown as [{ kind: string; data: Record<string, unknown> }][]).filter(([r]) => r.kind === kind).map(([r]) => r.data);
  const privacy = (asked_by_me: boolean, asked_by_peer: boolean, peer_can: boolean | null) => ({ asked_by_me, asked_by_peer, peer_can });
  const now = () => calls.useCall.getState().call?.privacy;
  const always = async () => (await import("../lib/callPrivacy")).useCallPrivacyPrefs.setState({ always: true });

  async function start(ua = MAC) {
    const track = { kind: "audio", stop: () => undefined };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    vi.stubGlobal("navigator", { userAgent: ua, mediaDevices: { getUserMedia: () => Promise.resolve(stream) } });
    vi.stubGlobal(
      "RTCPeerConnection",
      class {
        addTrack() {}
        getTransceivers() {
          return [];
        }
        createOffer() {
          return Promise.resolve({ type: "offer", sdp: "" });
        }
        createAnswer() {
          return Promise.resolve({ type: "answer", sdp: "" });
        }
        setLocalDescription() {
          return Promise.resolve();
        }
        setRemoteDescription() {
          return Promise.resolve();
        }
        close() {}
      },
    );
    notify = (await import("@mantine/notifications")).notifications as unknown as typeof notify;
    notify.show.mockClear();
    screen.holds = 0;
    rules.no_capture = true;
  }

  const answered = async (extra: Partial<CallSignalEvent>) => {
    await calls.startCall("conv-out");
    const call_id = calls.useCall.getState().call!.callId;
    await calls.handleCallSignal(ev("answer", PEER, { call_id, device_id: 2, data: { sdp: "answer" }, ...extra }));
    return call_id;
  };

  it("macOS says it can keep the call out of captures, Linux does not", async () => {
    await start(MAC);
    await calls.startCall("conv-out");
    expect(sent("offer")[0].caps).toContain("no_capture");
    expect(sent("offer")[0]).not.toHaveProperty("protect");
    await calls.hangUp();
    api.callSignal.mockClear();
    await start(LINUX);
    await calls.startCall("conv-out");
    expect(sent("offer")[0].caps).not.toContain("no_capture");
  });

  it("asking during the call tells the peer once and protects the window until the end", async () => {
    await start();
    await answered({ privacy: privacy(false, false, true) });
    expect(screen.holds).toBe(0);
    calls.protectCall();
    calls.protectCall();
    expect(sent("protect")).toEqual([{ on: true }]);
    expect(now()).toEqual(privacy(true, false, true));
    expect(screen.holds).toBe(1);
    await calls.hangUp();
    expect(screen.holds).toBe(0);
  });

  it("asked while it rings, the peer is told when it answers", async () => {
    await start();
    await calls.startCall("conv-out");
    calls.protectCall();
    expect(sent("protect")).toEqual([]);
    const call_id = calls.useCall.getState().call!.callId;
    await calls.handleCallSignal(ev("answer", PEER, { call_id, device_id: 2, data: { sdp: "answer" }, privacy: privacy(false, false, false) }));
    expect(sent("protect")).toEqual([{ on: true }]);
    expect(now()).toEqual(privacy(true, false, false));
  });

  it("the peer's request protects this window, and nothing it sends later takes it back", async () => {
    await start();
    const call_id = await answered({ privacy: privacy(false, false, true) });
    const from = (extra: Partial<CallSignalEvent>) => calls.handleCallSignal(ev("protect", PEER, { call_id, device_id: 2, ...extra }));
    await from({ device_id: 9, data: { on: true }, privacy: privacy(false, true, true) });
    expect(screen.holds).toBe(0);
    await from({ data: { on: true }, privacy: privacy(false, true, true) });
    await from({ data: { on: true }, privacy: privacy(false, false, true) });
    expect(now()).toEqual(privacy(false, true, true));
    expect(screen.holds).toBe(1);
    // The indicator says it: no notice.
    expect(notify.show).not.toHaveBeenCalled();
    await from({ data: { captured: "screenshot" }, privacy: privacy(false, true, true) });
    expect(notify.show).toHaveBeenCalledWith({ message: "system.screenshot" });
    await calls.handleCallSignal(ev("hangup", PEER, { call_id, device_id: 2 }));
    expect(screen.holds).toBe(0);
  });

  it("takes another person in: the call moves, and what is asked meanwhile reaches the group call", async () => {
    await start();
    await answered({ data: { sdp: "answer", caps: ["group", "no_capture"] }, privacy: privacy(false, true, true) });
    calls.useCall.setState((s) => ({ call: { ...s.call!, phase: "active" } }));
    group.startGroupCall.mockImplementation(() => {
      group.call = { conversationId: "conv-g", phase: "active", callId: "g-1" };
      return Promise.resolve();
    });
    await calls.addToCall(["bob"]);
    expect(group.startGroupCall).toHaveBeenCalledWith("conv-g", { video: false, moving: true });
    expect(sent("move")).toEqual([{ group_id: "g", call_id: "g-1" }]);
    calls.protectCall();
    expect(group.protectGroupCall).toHaveBeenCalledTimes(1);
    group.call = null;
    await calls.hangUp();
    expect(screen.holds).toBe(0);
  });

  it("turned off by the server: not said, not asked for by the setting, and still kept when the peer asks", async () => {
    await start();
    await always();
    rules.no_capture = false;
    const call_id = await answered({ privacy: privacy(false, false, true) });
    expect(sent("offer")[0].caps).not.toContain("no_capture");
    expect(sent("offer")[0]).not.toHaveProperty("protect");
    expect(screen.holds).toBe(0);
    await calls.handleCallSignal(ev("protect", PEER, { call_id, device_id: 2, data: { on: true }, privacy: privacy(false, true, true) }));
    expect(screen.holds).toBe(1);
    await calls.hangUp();
    // Asked for in the offer: the answer says that we can.
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" }, privacy: privacy(false, true, true) }));
    await calls.acceptCall();
    expect(sent("answer")[0].caps).toContain("no_capture");
    expect(sent("answer")[0]).not.toHaveProperty("protect");
    expect(screen.holds).toBe(1);
  });

  it("turned off during a call that is one: it stays one", async () => {
    await start();
    await answered({ privacy: privacy(false, false, true) });
    calls.protectCall();
    rules.no_capture = false;
    calls.useCall.setState((s) => ({ call: { ...s.call!, muted: true } }));
    expect([now()?.asked_by_me, screen.holds]).toEqual([true, 1]);
  });

  it("the setting asks in the offer and in the answer", async () => {
    await start();
    await always();
    await answered({ privacy: privacy(true, false, true) });
    expect(sent("offer")[0].protect).toBe(true);
    expect(sent("protect")).toEqual([]);
    await calls.hangUp();
    await calls.handleCallSignal(ev("offer", PEER, { data: { sdp: "offer" }, privacy: privacy(false, false, true) }));
    expect(now()).toEqual(privacy(false, false, true));
    await calls.acceptCall();
    expect(sent("answer")[0].protect).toBe(true);
    expect(screen.holds).toBe(1);
  });
});
