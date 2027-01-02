// Group calls without captures: who asks, who can, what comes along from a one-to-one call. The
// core, WebRTC and the one-to-one call are stand-ins.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallPrivacy, GroupCallInfo, GroupCallParticipant, GroupCallSignalEvent } from "../lib/backend";

const api = vi.hoisted(() => ({
  groupCallStart: vi.fn(),
  groupCallJoin: vi.fn(),
  groupCallSignal: vi.fn(() => Promise.resolve()),
  groupCallLeave: vi.fn(() => Promise.resolve()),
}));
const mic = vi.hoisted(() => ({ enabled: true, stop: () => undefined }));
const screen = vi.hoisted(() => ({ holds: 0 }));
const show = vi.hoisted(() => vi.fn());
const oneToOne = vi.hoisted(() => ({ call: null as { privacy: CallPrivacy } | null }));

vi.mock("../lib/api", () => ({ api, IS_TAURI: true, parseError: (e: { code?: string }) => ({ code: e?.code ?? "" }) }));
vi.mock("../lib/ipc", () => ({ IS_WEB: false }));
vi.mock("../lib/screenProtection", () => ({
  holdScreenProtection: () => {
    screen.holds++;
    return () => void screen.holds--;
  },
}));
vi.mock("../i18n", () => ({ default: { t: (k: string, o?: { actor?: string; name?: string }) => (o?.actor || o?.name ? `${k} ${o.actor ?? o.name}` : k) } }));
vi.mock("@mantine/notifications", () => ({ notifications: { show } }));
vi.mock("../lib/appearance", () => ({ getAppearance: () => ({ notifPreview: false }) }));
vi.mock("../lib/platform", () => ({ showNotification: vi.fn(() => Promise.resolve()), blobToBase64: vi.fn() }));
vi.mock("../lib/sounds", () => ({ startRingtone: () => () => undefined }));
const rules = vi.hoisted(() => ({ no_capture: true }));
vi.mock("../lib/callSettings", () => ({ callRules: () => rules, blockedByCallSettings: () => false, callsAllowed: () => true, lowData: () => "mobile", relayCandidate: () => true, relayOnly: () => false }));
vi.mock("../lib/voiceFx", () => ({
  audioSenders: () => [],
  CallVoiceFx: class {
    stop() {}
  },
  useCallAudioPrefs: { getState: () => ({ denoise: false }) },
}));
vi.mock("../lib/mediaDevices", () => ({ onDeviceChange: () => undefined, watchDevices: () => undefined, useDevicePrefs: { getState: () => ({ speaker: null }) } }));
vi.mock("./app", () => ({
  getApp: () => ({
    conversations: { conv: { id: "conv", kind: "group", group_id: "g", title: "Team", avatar_path: null } },
    contacts: { ana: { display_name: "Ana" }, bob: { display_name: "Bob" } },
    groups: {},
    appState: { account: { account_id: "zoe" } },
  }),
}));
vi.mock("./calls", () => ({
  AUDIO: {},
  callMovedTo: vi.fn(),
  callMoveLeft: vi.fn(),
  callsSupported: () => true,
  deviceFallbackNotice: vi.fn(),
  hasTurn: () => true,
  iceServers: () => Promise.resolve([]),
  localMedia: () => Promise.resolve({ getTracks: () => [mic], getAudioTracks: () => [mic], getVideoTracks: () => [] }),
  screenShareSupported: () => false,
  useCall: { getState: () => oneToOne },
}));

type Group = typeof import("./groupCalls");
let group: Group;
let prefs: (typeof import("../lib/callPrivacy"))["useCallPrivacyPrefs"];

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const person = (account_id: string, no_capture: boolean | null, extra: Partial<GroupCallParticipant> = {}): GroupCallParticipant => ({ account_id, device_id: 1, me: account_id === "zoe", relay: false, no_capture, ...extra });
const ZOE = person("zoe", true);
const ANA = person("ana", true);

function info(participants: GroupCallParticipant[], extra: Partial<GroupCallInfo> = {}): GroupCallInfo {
  return {
    group_id: "g", conversation_id: "conv", call_id: "call", started_by: "ana", started_at: 0, video: false,
    participants, joined: true, ringing: false, ended: false, max_participants: 8, privacy: { protected: false, asked_by_me: false }, ...extra,
  };
}
const KEPT = { privacy: { protected: true, asked_by_me: false } };
const MINE = { privacy: { protected: true, asked_by_me: true } };

const privacy = () => group.useGroupCall.getState().call!.privacy;
const protects = () => (api.groupCallSignal.mock.calls as unknown as [{ kind: string; data: unknown }][]).filter(([r]) => r.kind === "protect").map(([r]) => r.data);
const signal = (from: string, data: Record<string, unknown>): GroupCallSignalEvent => ({ group_id: "g", conversation_id: "conv", call_id: "call", account_id: from, device_id: 1, kind: "protect", data, relay: false });

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  screen.holds = 0;
  rules.no_capture = true;
  mic.enabled = true;
  oneToOne.call = null;
  vi.stubGlobal("navigator", { userAgent: MAC, mediaDevices: {} });
  vi.stubGlobal("RTCPeerConnection", class {
    addTransceiver() {}
    getTransceivers() {
      return [];
    }
    createOffer() {
      return new Promise(() => undefined);
    }
    close() {}
  });
  vi.stubGlobal("Audio", class {});
  vi.stubGlobal("window", { setTimeout: () => 0, setInterval: () => 0, clearTimeout: () => undefined, clearInterval: () => undefined });
  vi.stubGlobal("document", { hasFocus: () => true });
  group = await import("./groupCalls");
  prefs = (await import("../lib/callPrivacy")).useCallPrivacyPrefs;
  // Someone else's device waits for our offer or makes it; no pair matters here.
  api.groupCallStart.mockResolvedValue(info([ZOE]));
  api.groupCallJoin.mockResolvedValue(info([ZOE, ANA]));
});
afterEach(() => vi.unstubAllGlobals());

describe("a group call without captures", () => {
  it("is asked for once and lasts until we leave", async () => {
    await group.startGroupCall("conv");
    expect(api.groupCallStart).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: false, carry: false, consent: true } }));
    expect(screen.holds).toBe(0);
    group.protectGroupCall();
    group.protectGroupCall();
    expect(protects()).toEqual([{ on: true }]);
    expect(screen.holds).toBe(1);
    // A participant list from before the core heard of it takes nothing back.
    group.handleGroupCall(info([ZOE, ANA]));
    expect(privacy()).toEqual({ protected: true, askedByMe: true, asking: false, decides: true, cannot: [], allCan: true });
    await group.leaveGroupCall();
    expect(screen.holds).toBe(0);
  });

  it("counts for who joins later, from the first moment", async () => {
    group.handleGroupCall(info([ANA], { joined: false, ringing: true, ...KEPT }));
    expect(group.useGroupCall.getState().call?.phase).toBe("incoming");
    expect(screen.holds).toBe(1);
    api.groupCallJoin.mockResolvedValue(info([ZOE, ANA], KEPT));
    await group.joinGroupCall("conv");
    expect(api.groupCallJoin).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: false, carry: true, consent: true } }));
    expect(privacy()).toMatchObject({ protected: true, askedByMe: false });
    expect(screen.holds).toBe(1);
    expect(protects()).toEqual([]);
  });

  it("follows who cannot as people come and go", async () => {
    await group.startGroupCall("conv");
    group.protectGroupCall();
    group.handleGroupCall(info([ZOE, ANA, person("bob", false)], MINE));
    expect(privacy()).toMatchObject({ cannot: ["Bob"], allCan: false });
    group.handleGroupCall(info([ZOE, person("ana", null)], MINE));
    expect(privacy()).toMatchObject({ cannot: [], allCan: false });
    group.handleGroupCall(info([ZOE, ANA, person("bob", false, { outdated: true })], MINE));
    expect(privacy()).toMatchObject({ cannot: [], allCan: true });
  });

  it("is what 'always ask' starts with", async () => {
    prefs.setState({ always: true });
    await group.startGroupCall("conv");
    expect(api.groupCallStart).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: true, carry: true, consent: true } }));
    expect(screen.holds).toBe(1);
  });

  it("turned off by the server: only what someone else asked for counts", async () => {
    rules.no_capture = false;
    prefs.setState({ always: true });
    await group.startGroupCall("conv");
    expect(api.groupCallStart).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: false, ask: false, carry: false, consent: true } }));
    group.handleGroupCall(info([ZOE, ANA], KEPT));
    expect(screen.holds).toBe(1);
    await group.leaveGroupCall();
    api.groupCallJoin.mockResolvedValue(info([ZOE, ANA], KEPT));
    group.handleGroupCall(info([ANA], { joined: false, ringing: true, ...KEPT }));
    await group.joinGroupCall("conv");
    expect(api.groupCallJoin).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: false, carry: true, consent: true } }));
    expect(screen.holds).toBe(1);
  });

  it("continues a one-to-one call that was one", async () => {
    oneToOne.call = { privacy: { asked_by_me: false, asked_by_peer: true, peer_can: true } };
    await group.startGroupCall("conv", { moving: true });
    expect(api.groupCallStart).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: false, carry: true, consent: true } }));
    expect(screen.holds).toBe(1);
    await group.leaveGroupCall();
    // The one who asked there is the one who asked here.
    oneToOne.call = { privacy: { asked_by_me: true, asked_by_peer: false, peer_can: true } };
    await group.joinGroupCall("conv", { moving: true });
    expect(api.groupCallJoin).toHaveBeenCalledWith(expect.objectContaining({ privacy: { can: true, ask: true, carry: true, consent: true } }));
  });

  it("asked while we are still entering reaches the core", async () => {
    let enter: (i: GroupCallInfo) => void = () => undefined;
    api.groupCallStart.mockReturnValue(new Promise((r) => (enter = r)));
    const started = group.startGroupCall("conv");
    await vi.waitFor(() => expect(api.groupCallStart).toHaveBeenCalled());
    group.protectGroupCall();
    expect(protects()).toEqual([]);
    enter(info([ZOE]));
    await started;
    expect(protects()).toEqual([{ on: true }]);
  });

  it("says in one line who took a screenshot", async () => {
    await group.startGroupCall("conv");
    group.handleGroupCall(info([ZOE, ANA], MINE));
    show.mockClear();
    await group.handleGroupCallSignal(signal("ana", { captured: "screenshot" }));
    await group.handleGroupCallSignal(signal("zoe", { captured: "screenshot" }));
    await group.handleGroupCallSignal(signal("ana", { captured: "nonsense" }));
    expect(show.mock.calls).toEqual([[{ message: "system.screenshot Ana" }]]);
  });
});

describe("a conference", () => {
  const conf = (participants: GroupCallParticipant[], extra: Partial<GroupCallInfo> = {}, mine = false) =>
    info(participants, { recording_rule: "creator", privacy: { protected: false, asked_by_me: false, asking: false, decides: mine }, ...extra });
  const asking = { privacy: { protected: false, asked_by_me: false, asking: true, decides: false } };
  const sent = () => (api.groupCallSignal.mock.calls as unknown as [{ kind: string; data: unknown; account_id: string }][]).map(([r]) => r).filter((r) => r.kind === "protect" || r.kind === "consent");
  const call = () => group.useGroupCall.getState().call!;
  const enter = async (i: GroupCallInfo) => {
    api.groupCallStart.mockResolvedValue(i);
    await group.startGroupCall("conv");
  };
  const RECORDS = { ...ANA, recording: true };

  it("asks its organiser for no captures: nothing changes until they allow it", async () => {
    await enter(conf([ZOE, ANA]));
    group.protectGroupCall();
    group.protectGroupCall();
    expect(protects()).toEqual([{ on: true }]);
    expect(privacy()).toMatchObject({ protected: false, asking: true });
    expect(screen.holds).toBe(0);
    group.handleGroupCall(conf([ZOE, ANA], asking));
    // Declined.
    show.mockClear();
    group.handleGroupCall(conf([ZOE, ANA]));
    await group.handleGroupCallSignal(signal("ana", { declined: true }));
    expect(show.mock.calls).toEqual([[{ message: "call.noCapture.declined" }]]);
    expect(privacy()).toMatchObject({ protected: false, asking: false });
    // Again at once: the core refuses, and the same line says why.
    api.groupCallSignal.mockRejectedValueOnce({ code: "rate_limited" });
    group.protectGroupCall();
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(privacy().asking).toBe(false);
    // Allowed.
    group.handleGroupCall(conf([ZOE, ANA], { privacy: { protected: true, asked_by_me: true, asking: false, decides: false } }));
    expect(privacy()).toMatchObject({ protected: true, askedByMe: true });
    expect(screen.holds).toBe(1);
  });

  it("'always ask' is a request for a participant and the switch for the organiser", async () => {
    prefs.setState({ always: true });
    await enter(conf([ZOE, ANA], asking));
    expect(api.groupCallStart).toHaveBeenCalledWith(expect.objectContaining({ privacy: expect.objectContaining({ ask: true }) }));
    expect(privacy()).toMatchObject({ protected: false, askedByMe: false, asking: true });
    expect(screen.holds).toBe(0);
    expect(protects()).toEqual([]);
    await group.leaveGroupCall();
    await enter(conf([ZOE, ANA], { privacy: { protected: true, asked_by_me: true, asking: false, decides: true } }));
    expect(screen.holds).toBe(1);
    await group.leaveGroupCall();
    expect(screen.holds).toBe(0);
  });

  it("the organiser allows, declines, or switches it on alone", async () => {
    await enter(conf([ZOE, ANA], { capture_requests: ["ana", "bob"] }, true));
    expect(call().captureRequests).toEqual([{ accountId: "ana", name: "Ana" }, { accountId: "bob", name: "Bob" }]);
    group.answerCaptureRequest("ana", false);
    expect(sent()).toMatchObject([{ kind: "protect", account_id: "ana", data: { decline: true } }]);
    expect(screen.holds).toBe(0);
    group.answerCaptureRequest("bob", true);
    expect(sent()[1]).toMatchObject({ kind: "protect", data: { on: true } });
    expect(screen.holds).toBe(1);
  });

  it("holds our microphone until we agree to a recording", async () => {
    await enter(conf([ZOE, ANA]));
    expect(mic.enabled).toBe(true);
    show.mockClear();
    group.handleGroupCall(conf([ZOE, RECORDS], { consent_to: ["ana"] }));
    expect(call().consentTo).toEqual(["Ana"]);
    expect(show).not.toHaveBeenCalled();
    expect(mic.enabled).toBe(false);
    // The buttons do not open it.
    group.toggleGroupMute();
    group.toggleGroupMute();
    expect([call().muted, mic.enabled]).toEqual([false, false]);
    group.agreeToRecording();
    expect(sent()).toMatchObject([{ kind: "consent", data: { agree: true } }]);
    group.handleGroupCall(conf([ZOE, RECORDS]));
    expect(mic.enabled).toBe(true);
  });

  it("asks who comes in during a recording before they are heard, and lets them go without an answer", async () => {
    await enter(conf([ZOE, RECORDS], { consent_to: ["ana"] }));
    expect(mic.enabled).toBe(false);
    show.mockClear();
    const left = { ...signal("zoe", { left: true }), kind: "consent" as const };
    await group.handleGroupCallSignal({ ...left, account_id: "ana" });
    expect(call().phase).toBe("active");
    await group.handleGroupCallSignal(left);
    expect(group.useGroupCall.getState().call).toBeNull();
    expect(show.mock.calls).toEqual([[expect.objectContaining({ message: "recording.left" })]]);
  });

  it("our recording has who agreed", async () => {
    await enter(conf([ZOE, { ...ANA, recorded: true }, person("bob", true)], {}, true));
    expect(call().recorded).toEqual(["ana:1"]);
  });
});
