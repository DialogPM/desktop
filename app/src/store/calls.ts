// One-to-one voice and video calls: WebRTC media in the webview, signaling through the core (end-to-end
// encrypted over the Signal sessions, see crates/chat-core/src/engine/calls.rs).
//
// Caller: offer to every device of the peer -> devices ring and reply "ringing" -> the first
// device that answers gets the call (its device id becomes the target of every later signal)
// and tells its sibling devices to stop ringing. ICE candidates are trickled in batches.
//
// Video: the offer carries `video: true`; both sides send a camera track on the same peer
// connection. Turning the camera off only disables the track (no renegotiation) and tells the
// peer with a "media" signal, so it shows the avatar instead of black frames.
//
// Screen sharing (desktop only; phones can watch and ask): the screen travels on the call's
// single video section. In a video call it takes the camera's place on the wire (the camera
// resumes when sharing stops); in a voice call the section is added once with a "renegotiate"
// offer and kept for later shares. "media" `{screen: bool}` tells the peer what the video is;
// "screen" `{request: true}` asks the peer to share, `{declined: true}` says no.
//
// Camera in a voice call (lib/callCamera.ts): either side can turn its camera on later. Its video
// section is added with the same "renegotiate" offer, on the same peer connection, so the call's
// encryption does not change. Each side turns on only its own camera; the peer learns it from
// "media" `{camera: true}` and can then turn on its own. Both sides announce the ability in the
// call's offer / answer (`caps: ["camera"]`): with a peer on an older version, which would never
// show the video, the camera is not started and the user is told why.
//
// Adding a person (`addToCall`): the call continues as a group call on the existing full mesh
// (store/groupCalls.ts), in a group with exactly these people (one that exists, or a new one).
// We start the group call, tell the peer with "move" `{group_id, call_id}`, and the peer joins it
// by itself; the added person gets an ordinary group call it can decline. Each side ends the
// one-to-one call only once its pair with the other is connected in the group call, so the
// voice does not drop; if that does not happen in time the group call is left and this call goes
// on. Only with a peer that announced "group" in `caps`: an older version would drop the "move".
//
// Calls without captures (lib/callPrivacy.ts, `protectCall`): either side asks, in its offer /
// answer (`protect: true`, the setting) or with "protect" `{on: true}`, and both keep the call out
// of screenshots and recordings until it ends. `caps` says "no_capture" where the device can.
// When a person is added, the group call it continues as is kept out of them too.

import { BRAND_NAME } from "../brand";
import { notifications } from "@mantine/notifications";
import { create } from "zustand";
import i18n from "../i18n";
import { api } from "../lib/api";
import { getAppearance } from "../lib/appearance";
import type { CallPrivacy, CallRecordStatus, CallSignalEvent, CallSignalKind } from "../lib/backend";
import { CALL_CAPS, callGroupName, cameraPlan, moveTarget, peerSupportsCamera, peerSupportsGroup } from "../lib/callCamera";
import { alwaysAsk, CAPTURE_CAP, isProtected, mergePrivacy, NO_PRIVACY, saysNoCapture } from "../lib/callPrivacy";
import { cleanCandidate, cleanReaction, isSingleEmoji, MAX_REMOTE_ICE, validSdp } from "../lib/callChecks";
import { burstOk, clearReactions, showReaction } from "../lib/callReactions";
import { blockedByCallSettings, callRules, lowData, relayCandidate, relayOnly, relayStrangers } from "../lib/callSettings";
import { autoAnswerBringForward, autoAnswerWindow, showNotification } from "../lib/platform";
import { playAutoAnswered, startRingback, startRingtone } from "../lib/sounds";
import { holdScreenProtection } from "../lib/screenProtection";
import { displayOptions, usableSound } from "../lib/screenSound";
import { audioSenders, CallVoiceFx, useCallAudioPrefs, type VoiceEffect } from "../lib/voiceFx";
import { CallDiagnostics, networkKind, thisComputer, type CallDevice, type CallEnd, type CallRole } from "../lib/callStats";
import { AudioBitrate, onCellular, peerBitrateCap, prioritizeAudio, QualityMeter, tuned, VIDEO_MIN_BITRATE, videoBudget, type Quality, type SenderCaps } from "../lib/callAudio";
import { canOpenAhead, holdLocalIce, resendEarlyIce } from "../lib/callSetup";
import { cameraConstraints, preferVideoCodecs, VideoAdapter } from "../lib/callVideo";
import { applySpeaker, onDeviceChange, openDevice, refreshDevices, replaceDeviceTrack, speakerAfterChange, trackDeviceGone, useDevicePrefs, watchDevices, withDevice, type MediaDeviceEntry } from "../lib/mediaDevices";
import { getApp, upsertConversation } from "./app";
import { callFinished } from "./callFeedback";
import { inGroupCall, joinGroupCall, leaveGroupCall, protectGroupCall, refreshGroupCall, startGroupCall, useGroupCall } from "./groupCalls";

/** Unanswered calls stop ringing after this long. */
const RING_TIMEOUT_MS = 45_000;
/** A connection that stays down ("disconnected" / "failed") this long is given up ("Call
 *  dropped"). In between, the screen says "Reconnecting…" and the caller restarts ICE (a
 *  "reoffer"): a network change or a peer whose phone was locked for a moment should not end
 *  the call. */
const DISCONNECT_GRACE_MS = 20_000;
/** "disconnected" often recovers by itself: the restart waits this long first. */
const RESTART_DELAY_MS = 2_000;
/** At most one ICE restart this often while the connection is down. */
const RESTART_EVERY_MS = 8_000;
const ICE_BATCH_MS = 120;
/** A request to see the peer's screen is given up (button enabled again) after this long. */
const ASK_TIMEOUT_MS = 30_000;
/** A call being moved into a group call goes on as it was if the two of us are not connected
 *  there after this long. */
const MOVE_TIMEOUT_MS = 25_000;
/** How long the peer's group and its call may take to reach us after its "move". */
const MOVE_WAIT_MS = 15_000;
/** People added in one go (a group call holds 8 devices). */
export const ADD_MAX = 6;

export type CallPhase = "outgoing" | "incoming" | "connecting" | "active";

export interface CallState {
  callId: string;
  conversationId: string;
  peerAccountId: string;
  peerName: string;
  peerAvatar: string | null;
  direction: "out" | "in";
  phase: CallPhase;
  /** Outgoing: the other side's device rings. */
  ringing: boolean;
  muted: boolean;
  /** Our voice effect (lib/voiceFx.ts), "none" at the start of every call. */
  voiceEffect: VoiceEffect;
  /** AI noise reduction of our microphone (starts from the setting, lib/voiceFx.ts). */
  denoise: boolean;
  /** Connection quality while active (lib/callAudio.ts). */
  quality: Quality["level"];
  /** The connection of the call in progress went down and is being restored (ICE restart). */
  reconnecting: boolean;
  qualityWho: Quality["who"];
  /** Our camera was stopped because the connection could not carry video. */
  autoCameraOff: boolean;
  /** The video we send is at a lower resolution / frame rate because of the connection. */
  videoReduced: boolean;
  /** The call was answered by itself (auto-answer, lib/autoAnswer.ts): nobody clicked Answer. */
  autoAnswered: boolean;
  /** Video call (the caller asked for video). */
  video: boolean;
  /** Our camera is sending. */
  cameraOn: boolean;
  /** The peer's camera is sending. */
  remoteCameraOn: boolean;
  /** The peer's version shows a camera turned on during a voice call (lib/callCamera.ts); known
   *  once the call is answered. */
  peerCanCamera: boolean;
  /** Our camera is being turned on (the system may be asking for permission). */
  cameraStarting: boolean;
  /** The peer's version follows the call into a group call when a person is added. */
  peerCanGroup: boolean;
  /** The call is being moved into a group call (a person was added). */
  moving: boolean;
  /** Whether the call is kept out of captures (lib/callPrivacy.ts). */
  privacy: CallPrivacy;
  /** We are sharing our screen (its video replaces the camera's on the wire). */
  screenOn: boolean;
  /** The peer's video is its screen, not its camera. */
  remoteScreenOn: boolean;
  /** The peer asked to see our screen (answered with answerScreenRequest). */
  screenRequest: boolean;
  /** We asked to see the peer's screen and wait for it. */
  screenAsked: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  /** Bumped when a remote track arrives: the stream object stays the same, the <video> rebinds. */
  remoteVersion: number;
  startedAt: number;
  connectedAt: number | null;
}

interface CallStore {
  call: CallState | null;
}

export const useCall = create<CallStore>(() => ({ call: null }));

const set = (patch: Partial<CallState>) =>
  useCall.setState((s) => (s.call ? { call: { ...s.call, ...patch } } : s));

/** WebRTC and microphone are available in this webview. */
export function callsSupported(): boolean {
  return typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** This webview can capture the screen (desktop webviews; a phone cannot share its screen). */
export function screenShareSupported(): boolean {
  return typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

// --- non-reactive session state ---------------------------------------------------------

interface Session {
  callId: string;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  audio: HTMLAudioElement;
  /** Device of the peer we talk to (known after the offer / answer). */
  peerDevice: number | null;
  /** Remote offer of an incoming call, kept until accepted. */
  offerSdp: string | null;
  /** Accepting a video call turns our camera on (off: auto-answer set to the microphone only;
   *  the call stays a video call, we receive the peer's picture and can turn ours on later). */
  answerCamera: boolean;
  /** Auto-answer put the window in full screen for this call: it is put back when it ends. */
  fullscreen: boolean;
  /** Remote candidates received before the remote description was set. */
  remoteIce: RTCIceCandidateInit[];
  /** Remote candidates accepted so far (capped at MAX_REMOTE_ICE per call). */
  remoteIceCount: number;
  /** Media only through our TURN relay: the peer must not learn our IP address. */
  relay: boolean;
  /** Our relay-only setting: never fall back to a direct connection. */
  relayStrict: boolean;
  /** Local candidates waiting to be sent (lib/callSetup.ts holdLocalIce). */
  localIce: RTCIceCandidateInit[];
  /** Caller: our candidates may go out while it rings (the peer's chat was accepted before this
   *  call), and our first offer is out. */
  accepted: boolean;
  offerSent: boolean;
  /** Caller: the candidates sent to every device while it rang (lib/callSetup.ts resendEarlyIce). */
  earlyIce: RTCIceCandidateInit[];
  /** Ringing: the peer connection opened ahead of the answer (prepareAnswer). */
  prepared: Promise<Prepared | null> | null;
  iceTimer: number;
  ringTimer: number;
  disconnectTimer: number;
  restartTimer: number;
  /** Caller: an ICE restart offer is waiting for its answer. */
  restartPending: boolean;
  /** Remote candidates wait (a restart's new description is not set yet). */
  holdIce: boolean;
  lastRestart: number;
  stopSound: (() => void) | null;
  ended: boolean;
  fx: CallVoiceFx;
  qualityTimer: number;
  meter: QualityMeter;
  /** The call's statistics (lib/callStats.ts), in memory only. */
  diag: CallDiagnostics;
  /** The kind of computer and its system for the statistics (asked when the call starts). */
  device: CallDevice | null;
  /** The voice's bitrate, lowered while the connection is weak. */
  audioRate: AudioBitrate;
  /** The connection in use goes through the TURN relay (from the stats). */
  relayed: boolean;
  /** Consecutive samples with too little bandwidth for video. */
  lowBitrate: number;
  /** The step of the video we send (lib/callVideo.ts). */
  video: VideoAdapter;
  /** The screen capture while we share it. */
  screen: MediaStream | null;
  /** Our renegotiation offer waits for its answer. */
  renegotiatePending: boolean;
  renegotiateTimer: number;
  askTimer: number;
  /** The group call this call is being moved into, until we are connected to the peer there. */
  move: { conversationId: string; timer: number } | null;
  /** The output the peer's voice plays on (null: the system's default). */
  speaker: string | null;
  /** Our offer asked for a call without captures (otherwise the peer is told when it answers). */
  askedInOffer: boolean;
  /** Ends the window's protection of a call without captures. */
  unprotect: (() => void) | null;
}

let session: Session | null = null;

function newSession(callId: string): Session {
  const audio = new Audio();
  audio.autoplay = true;
  // The speaker chosen in the settings (lib/mediaDevices.ts; the default where it is gone).
  const speaker = useDevicePrefs.getState().speaker;
  void applySpeaker(audio, speaker);
  watchDevices();
  const s: Session = {
    callId,
    pc: null,
    stream: null,
    audio,
    peerDevice: null,
    offerSdp: null,
    answerCamera: true,
    fullscreen: false,
    remoteIce: [],
    remoteIceCount: 0,
    relay: false,
    relayStrict: false,
    localIce: [],
    accepted: false,
    offerSent: false,
    earlyIce: [],
    prepared: null,
    iceTimer: 0,
    ringTimer: 0,
    disconnectTimer: 0,
    restartTimer: 0,
    restartPending: false,
    holdIce: false,
    lastRestart: 0,
    stopSound: null,
    ended: false,
    fx: new CallVoiceFx(
      () => s.stream?.getAudioTracks()[0],
      () => audioSenders(s.pc),
    ),
    qualityTimer: 0,
    meter: new QualityMeter(),
    diag: new CallDiagnostics(),
    device: null,
    audioRate: new AudioBitrate(),
    relayed: false,
    lowBitrate: 0,
    video: new VideoAdapter(),
    screen: null,
    renegotiatePending: false,
    renegotiateTimer: 0,
    askTimer: 0,
    move: null,
    speaker,
    askedInOffer: false,
    unprotect: null,
  };
  return s;
}

function myAccountId(): string {
  return getApp().appState?.account?.account_id ?? "";
}

function signal(kind: CallSignalKind, data?: unknown, opts: { toOwnDevices?: boolean } = {}) {
  const call = useCall.getState().call;
  if (!call || !session) return Promise.resolve();
  return api
    .callSignal({
      account_id: call.peerAccountId,
      call_id: call.callId,
      kind,
      data: data ?? null,
      target_device: opts.toOwnDevices ? null : session.peerDevice,
      to_own_devices: opts.toOwnDevices ?? false,
    })
    .catch((e: unknown) => console.warn(`call signal ${kind} failed`, e));
}

function stopSound() {
  session?.stopSound?.();
  if (session) session.stopSound = null;
}

export async function iceServers(): Promise<RTCIceServer[]> {
  try {
    return (await api.getIceServers()).ice_servers;
  } catch (e) {
    console.warn("ICE servers unavailable", e);
    return [];
  }
}

export const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
export const VIDEO: MediaTrackConstraints = cameraConstraints();

/** The chosen microphone / camera (lib/mediaDevices.ts) was not there: the default is used. */
export function deviceFallbackNotice() {
  notifications.show({ color: "orange", message: i18n.t("call.devices.fallback") });
}

/** Microphone, plus the camera for a video call, on the devices chosen in the settings (the
 *  default ones when those are not plugged in). Without a camera the call goes on audio-only. */
export async function localMedia(video: boolean): Promise<MediaStream | null> {
  const prefs = useDevicePrefs.getState();
  if (video) {
    try {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: withDevice(AUDIO, prefs.mic), video: withDevice(VIDEO, prefs.camera) });
      } catch (e) {
        // A chosen device that is gone or busy: the default ones (a refused permission stays refused).
        if (!prefs.mic && !prefs.camera) throw e;
        if (e instanceof DOMException && e.name === "NotAllowedError") throw e;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: VIDEO });
        deviceFallbackNotice();
        return stream;
      }
    } catch (e) {
      console.warn("camera unavailable for call", e);
      notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    }
  }
  try {
    const opened = await openDevice("audio", AUDIO, prefs.mic);
    if (opened.fellBack) deviceFallbackNotice();
    return opened.stream;
  } catch (e) {
    console.warn("microphone unavailable for call", e);
    notifications.show({ color: "red", message: i18n.t("voice.micError") });
    return null;
  } finally {
    // Names of the devices are known now that a microphone is open (the call screen's menu).
    void refreshDevices();
  }
}

function flushLocalIce() {
  const s = session;
  if (!s || s.localIce.length === 0) return;
  // Until the answer the caller does not know which device to talk to: all of them, or none.
  const outgoing = useCall.getState().call?.direction === "out";
  const peerKnown = s.peerDevice !== null;
  if (holdLocalIce({ outgoing, peerKnown, accepted: s.accepted, offerSent: s.offerSent })) return;
  const candidates = s.localIce.splice(0);
  if (outgoing && !peerKnown) s.earlyIce.push(...candidates);
  void signal("ice", { candidates });
}

export function hasTurn(servers: RTCIceServer[]): boolean {
  return servers.some((srv) => (Array.isArray(srv.urls) ? srv.urls : [srv.urls]).some((u) => /^turns?:/.test(u)));
}

/** Relay-only calls (our setting, or a peer who is not our contact) need a TURN server:
 *  without one the call is refused rather than revealing our IP address. */
function relayUnavailable(s: Session, servers: RTCIceServer[]): boolean {
  if (!(s.relayStrict || s.relay) || hasTurn(servers)) return false;
  notifications.show({ color: "red", message: i18n.t("call.relayUnavailable") });
  return true;
}

/** A peer connection opened while the call rings, and the policy it was opened with. */
interface Prepared {
  pc: RTCPeerConnection;
  policy: RTCIceTransportPolicy;
}

/** While an incoming call rings: the servers, and the peer connection with our own candidates
 *  gathering (lib/callSetup.ts says what waits for the answer). No microphone, no camera, and the
 *  offer is not set yet. Null when it cannot be done: the answer then does all of it. */
async function prepareAnswer(s: Session): Promise<Prepared | null> {
  try {
    const servers = (await api.prepareIceServers()).ice_servers;
    if (!(await canOpenAhead()) || session !== s || s.ended) return null;
    // Refused when answered (relayUnavailable), with its message.
    if ((s.relay || s.relayStrict) && !hasTurn(servers)) return null;
    const policy = icePolicy(s, servers);
    return { pc: openPeerConnection(s, servers, policy, true), policy };
  } catch (e) {
    console.warn("call: preparing the answer", e);
    return null;
  }
}

function icePolicy(s: Session, servers: RTCIceServer[]): RTCIceTransportPolicy {
  // Every call with our relay-only setting on, and, while the server relays the calls with
  // strangers (its setting, off by default), calls with someone who is not our contact (a
  // message request, someone we have not added), go through the relay only, so the peer
  // cannot learn our IP address. Without a TURN server such calls
  // are refused before getting here (relayUnavailable); the core also drops any non-relay
  // candidate we would send (crates/chat-core/src/engine/calls.rs).
  if (s.relay || s.relayStrict) {
    if (hasTurn(servers)) return "relay";
    console.warn("call: relay-only requested but no TURN server is configured; connecting directly");
  }
  return "all";
}

async function createPeerConnection(servers: RTCIceServer[], stream: MediaStream): Promise<RTCPeerConnection> {
  const s = session!;
  const policy = icePolicy(s, servers);
  const ready = await s.prepared;
  s.prepared = null;
  if (ready && ready.policy !== policy) ready.pc.close();
  const pc = ready?.policy === policy ? ready.pc : openPeerConnection(s, servers, policy);
  for (const track of stream.getTracks()) pc.addTrack(track.kind === "audio" ? s.fx.outgoing(track) : track, stream);
  // A video call without our own camera still receives the peer's video.
  if (useCall.getState().call?.video && stream.getVideoTracks().length === 0) {
    pc.addTransceiver("video", { direction: "recvonly" });
  }
  return pc;
}

/** `ahead`: candidates are gathered before there is a description (they come out with it). */
function openPeerConnection(s: Session, servers: RTCIceServer[], iceTransportPolicy: RTCIceTransportPolicy, ahead = false): RTCPeerConnection {
  const pc = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy, ...(ahead ? { iceCandidatePoolSize: 1 } : {}) });
  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") s.diag.iceUp(Date.now());
  };
  pc.onicecandidate = (e) => {
    if (!e.candidate || session !== s) return;
    const c = e.candidate.toJSON();
    // Defense in depth: with the relay policy WebRTC gathers nothing else.
    if (iceTransportPolicy === "relay" && !relayCandidate(c)) return;
    s.diag.candidate(Date.now());
    s.localIce.push(c);
    window.clearTimeout(s.iceTimer);
    s.iceTimer = window.setTimeout(flushLocalIce, ICE_BATCH_MS);
  };
  pc.ontrack = (e) => {
    if (session !== s) return;
    const remote = e.streams[0] ?? new MediaStream([e.track]);
    // Audio plays through the hidden element; the (muted) video element only draws frames.
    // A video track added later (the peer's screen) comes in the same stream: the element
    // keeps playing, the state only tells the UI that the stream changed.
    if (s.audio.srcObject !== remote && remote.getAudioTracks().length > 0) {
      s.audio.srcObject = remote;
      void s.audio.play().catch((err: unknown) => console.warn("remote audio playback", err));
    }
    set({ remoteStream: remote, remoteVersion: (useCall.getState().call?.remoteVersion ?? 0) + 1 });
  };
  pc.onconnectionstatechange = () => {
    if (session !== s) return;
    const state = pc.connectionState;
    if (state === "connected") {
      window.clearTimeout(s.disconnectTimer);
      s.disconnectTimer = 0;
      window.clearTimeout(s.restartTimer);
      s.restartTimer = 0;
      const call = useCall.getState().call;
      if (call && call.phase !== "active") set({ phase: "active", connectedAt: call.connectedAt ?? Date.now() });
      if (call?.reconnecting) set({ reconnecting: false });
      s.diag.connected(Date.now());
      void prioritizeAudio(pc, capsOf(s), { step: s.video.step });
      if (!s.qualityTimer) s.qualityTimer = window.setInterval(() => void checkQuality(s), QUALITY_EVERY_MS);
    } else if (state === "disconnected") {
      s.diag.disconnected();
      connectionLost(s);
      if (useCall.getState().call?.phase === "active") set({ reconnecting: true });
      window.clearTimeout(s.restartTimer);
      s.restartTimer = window.setTimeout(() => void restartIce(s), RESTART_DELAY_MS);
    } else if (state === "failed") {
      // One more chance (ICE restart) before the call is given up.
      s.diag.disconnected();
      connectionLost(s);
      if (useCall.getState().call?.phase === "active") set({ reconnecting: true });
      window.clearTimeout(s.restartTimer);
      s.restartTimer = 0;
      void restartIce(s);
    }
  };
  return pc;
}

const QUALITY_EVERY_MS = 2_000;

/** The bitrate limits of this call now: the voice under congestion, "use less data for calls"
 *  and the relay. Applied when connected and again at every quality check (so a changed
 *  setting or network counts within seconds). */
function capsOf(s: Session): SenderCaps {
  return { audio: s.audioRate.bitrate, total: peerBitrateCap(lowData(), onCellular(), s.relay || s.relayed) };
}

/** Updates the "weak connection" notice; steps the video we send down / up with the connection;
 *  while our camera is on and already at the lowest step, stops it when the connection cannot
 *  carry it any more (6 s below VIDEO_MIN_BITRATE), so the voice stays clear. */
async function checkQuality(s: Session) {
  const pc = s.pc;
  if (session !== s || s.ended || !pc || pc.connectionState !== "connected") return;
  let q: Quality;
  try {
    q = await s.meter.sample(pc, s.diag);
    s.diag.network(networkKind());
  } catch {
    return;
  }
  const call = useCall.getState().call;
  if (session !== s || !call) return;
  if (call.quality !== q.level || call.qualityWho !== q.who) set({ quality: q.level, qualityWho: q.who });
  s.relayed = q.relayed;
  s.audioRate.update(q.level);
  const caps = capsOf(s);
  // The video we send steps down (resolution, frame rate) before the camera is stopped, and
  // back up once the connection has room again (lib/callVideo.ts).
  const sending = call.cameraOn || call.screenOn;
  if (sending) s.video.update(q, videoBudget(caps));
  else s.video.idle();
  const reduced = sending && s.video.reduced;
  if (call.videoReduced !== reduced) set({ videoReduced: reduced });
  void prioritizeAudio(pc, caps, { step: s.video.step });
  s.lowBitrate = s.video.atBottom && q.outBitrate !== null && q.outBitrate < VIDEO_MIN_BITRATE && q.level !== "good" ? s.lowBitrate + 1 : 0;
  // While the screen is shared the camera is not on the wire: nothing to stop.
  if (call.cameraOn && !call.screenOn && s.lowBitrate >= 3) {
    s.lowBitrate = 0;
    toggleCamera();
    set({ autoCameraOff: true });
  }
}

/** The connection went down: the call ends unless it is back within DISCONNECT_GRACE_MS. */
function connectionLost(s: Session) {
  if (s.disconnectTimer) return;
  s.disconnectTimer = window.setTimeout(() => {
    if (session === s) void endCall("failed", true, undefined, true);
  }, DISCONNECT_GRACE_MS);
}

/** ICE restart by the side that made the original offer (the caller), on the same peer
 *  connection and call id: a "reoffer" to the device we talk to, answered with an "answer".
 *  The callee waits for it. Retried while the connection stays down. */
async function restartIce(s: Session) {
  s.restartTimer = 0;
  const call = useCall.getState().call;
  const pc = s.pc;
  if (session !== s || s.ended || !call || call.direction !== "out" || !pc || s.peerDevice === null) return;
  if (call.phase !== "connecting" && call.phase !== "active") return;
  if (!pc.remoteDescription && !s.restartPending) return;
  if (pc.connectionState === "connected") return;
  const wait = s.lastRestart + RESTART_EVERY_MS - Date.now();
  if (wait > 0) {
    s.restartTimer = window.setTimeout(() => void restartIce(s), wait);
    return;
  }
  s.lastRestart = Date.now();
  try {
    preferVideoCodecs(pc);
    const offer = tuned(await pc.createOffer({ iceRestart: true }));
    if (session !== s || s.ended) return;
    await pc.setLocalDescription(offer);
    if (session !== s || s.ended) return;
    // Candidates of the old generation are of no use any more; new ones wait for the answer.
    s.restartPending = true;
    s.holdIce = true;
    s.remoteIce = [];
    s.remoteIceCount = 0;
    await signal("reoffer", { sdp: offer.sdp });
  } catch (e) {
    console.warn("call: ICE restart failed", e);
  }
  // Still down at the next slot: another attempt (the grace timer ends the call eventually).
  if (session === s && !s.ended && s.disconnectTimer) {
    window.clearTimeout(s.restartTimer);
    s.restartTimer = window.setTimeout(() => void restartIce(s), RESTART_EVERY_MS);
  }
}

/** A new offer for the media of the call in progress (the screen's video section), on the same
 *  peer connection, from either side; answered with a plain "answer". Waits for a stable
 *  signaling state (an ICE restart in flight) and gives up after a few tries. */
async function renegotiate(s: Session, attempt = 0) {
  s.renegotiateTimer = 0;
  const pc = s.pc;
  if (session !== s || s.ended || !pc || s.peerDevice === null) return;
  if (pc.signalingState !== "stable" || s.restartPending) {
    if (attempt < 5) s.renegotiateTimer = window.setTimeout(() => void renegotiate(s, attempt + 1), 1_000);
    return;
  }
  try {
    preferVideoCodecs(pc);
    const offer = tuned(await pc.createOffer());
    if (session !== s || s.ended) return;
    await pc.setLocalDescription(offer);
    if (session !== s || s.ended) return;
    s.renegotiatePending = true;
    await signal("renegotiate", { sdp: offer.sdp });
  } catch (e) {
    console.warn("call: renegotiation failed", e);
  }
}

/** The peer's offer arrived while ours waits for its answer (both sides changed the call at
 *  once). The callee gives way: it withdraws its offer, answers, and offers again afterwards.
 *  The caller keeps its offer and ignores the peer's (false), which the callee then answers. */
async function yieldToOffer(s: Session, pc: RTCPeerConnection): Promise<boolean> {
  if (pc.signalingState !== "have-local-offer") return true;
  if (useCall.getState().call?.direction === "out") return false;
  await pc.setLocalDescription({ type: "rollback" });
  if (s.renegotiatePending) {
    s.renegotiatePending = false;
    window.clearTimeout(s.renegotiateTimer);
    s.renegotiateTimer = window.setTimeout(() => void renegotiate(s), 500);
  }
  return true;
}

async function applyRemoteIce() {
  const s = session;
  if (!s?.pc?.remoteDescription || s.holdIce) return;
  for (const c of s.remoteIce.splice(0)) {
    await s.pc.addIceCandidate(c).catch((e: unknown) => console.warn("bad ICE candidate", e));
  }
}

function cleanup() {
  const s = session;
  if (!s) return;
  s.ended = true;
  stopSound();
  window.clearTimeout(s.iceTimer);
  window.clearTimeout(s.ringTimer);
  window.clearTimeout(s.disconnectTimer);
  window.clearTimeout(s.restartTimer);
  window.clearTimeout(s.renegotiateTimer);
  window.clearTimeout(s.askTimer);
  window.clearTimeout(s.move?.timer);
  window.clearInterval(s.qualityTimer);
  s.fx.stop();
  s.stream?.getTracks().forEach((t) => t.stop());
  s.screen?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
  s.pc?.close();
  // Never answered here: declined, not taken in time, or taken by another of our devices.
  void s.prepared?.then((ready) => ready?.pc.close());
  s.audio.srcObject = null;
  // The window goes back to how it was before the call put it in full screen.
  if (s.fullscreen) autoAnswerWindow(false);
  session = null;
  reactionTimes.length = 0;
  // A call moving into a group call keeps what floats there.
  if (!inGroupCall()) clearReactions();
  useCall.setState({ call: null });
  s.unprotect?.();
  s.unprotect = null;
}

// --- calls without captures ---------------------------------------------------------------

const callCaps = () => {
  const privacy = useCall.getState().call?.privacy;
  return saysNoCapture(!!privacy && isProtected(privacy)) ? [...CALL_CAPS, CAPTURE_CAP] : CALL_CAPS;
};
/** For our offer / answer: "always ask" is on, or it was asked while the call was set up. */
const askNow = () => (useCall.getState().call?.privacy.asked_by_me ? { protect: true } : {});

/** Where the call stands now; from the first request on the window stays protected until the
 *  call ends, whatever "Block screenshots" says. */
function setPrivacy(next: CallPrivacy | null | undefined) {
  const call = useCall.getState().call;
  if (!call || !session) return;
  const privacy = mergePrivacy(call.privacy, next);
  set({ privacy });
  if (isProtected(privacy)) session.unprotect ??= holdScreenProtection();
}

/** Asks that the call is kept out of captures on both sides. Before the answer the peer's device
 *  is unknown: it is told once it answers. */
export function protectCall() {
  const call = useCall.getState().call;
  if (!call || !session || call.phase === "incoming" || call.privacy.asked_by_me) return;
  setPrivacy({ ...call.privacy, asked_by_me: true });
  if (session.peerDevice !== null && inProgress(call)) void signal("protect", { on: true });
  // Asked while the call is moving into a group call: there too.
  if (call.moving) protectGroupCall();
}

/** Our recent reactions, for the same limit the core applies (lib/callReactions.ts). */
const reactionTimes: number[] = [];

/** Sends an emoji reaction to the peer; it floats over our side of the screen too. Beyond the
 *  limit nothing is sent. */
export function sendCallReaction(emoji: string) {
  const call = useCall.getState().call;
  if (!call || !session || session.peerDevice === null || !inProgress(call) || !isSingleEmoji(emoji)) return;
  if (!burstOk(reactionTimes, Date.now())) return;
  showReaction("me", emoji);
  void signal("react", { emoji });
}

/** For the call's statistics: this side's role and start, the network and the kind of computer
 *  as the call starts (a call that never connects has them too). */
function noteSetup(s: Session, role: CallRole) {
  s.diag.started(role, Date.now());
  s.diag.network(networkKind());
  void thisComputer().then((d) => {
    s.device = d;
  });
}

async function timed<T>(what: Promise<T>, note: (ms: number) => void): Promise<T> {
  const from = Date.now();
  try {
    return await what;
  } finally {
    note(Date.now() - from);
  }
}

/** Ends the current call, records it in the conversation and optionally tells the peer.
 *  `lost`: the connection went down and did not come back (ours or the peer's grace ran out):
 *  "Call dropped" once it was connected, "could not connect" before. */
async function endCall(status: CallRecordStatus, notifyPeer: boolean, reason?: string, lost = false) {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || s.ended) return;
  if (notifyPeer) await signal("hangup", { reason: reason ?? status });
  const duration = call.connectedAt ? Date.now() - call.connectedAt : 0;
  const finalStatus: CallRecordStatus = call.connectedAt ? "answered" : status;
  const dropped = lost && call.connectedAt !== null;
  const end: CallEnd = lost ? (dropped ? "dropped" : "failed") : status === "failed" ? "failed" : notifyPeer ? "local" : "remote";
  // Statistics only of a call that got as far as connecting (the others have no readings).
  const stats = call.connectedAt !== null || lost ? s.diag.summary(duration, end, s.video, s.device ?? undefined) : null;
  cleanup();
  // Every connected call ends here, whoever hung up: the one place that may ask how it was.
  // A call that goes on as a group call (a person was added) is not over for the user.
  callFinished({
    video: call.video || call.cameraOn || call.remoteCameraOn,
    connectedMs: duration,
    busy: call.moving || reason === "moved" || inGroupCall(),
    trouble: lost,
    stats,
  });
  await api
    .recordCall({
      conversation_id: call.conversationId,
      call_id: call.callId,
      caller_account_id: call.direction === "out" ? myAccountId() : call.peerAccountId,
      status: finalStatus,
      duration_ms: duration,
      started_at: call.startedAt,
      dropped,
      video: call.video,
    })
    .catch((e: unknown) => console.warn("record call failed", e));
}

// --- public actions ---------------------------------------------------------------------

function hasCamera(stream: MediaStream): boolean {
  return stream.getVideoTracks().length > 0;
}

export async function startCall(conversationId: string, opts: { video?: boolean } = {}) {
  const video = opts.video === true;
  if (useCall.getState().call || inGroupCall()) return;
  const conv = getApp().conversations[conversationId];
  if (!conv || conv.kind !== "direct" || !conv.peer_account_id) return;
  if (!callsSupported()) {
    notifications.show({ color: "red", message: i18n.t("call.unsupported") });
    return;
  }
  if (blockedByCallSettings()) return;
  const callId = crypto.randomUUID();
  session = newSession(callId);
  const s = session;
  s.relay = strangerPeer(conv);
  s.relayStrict = relayOnly();
  // As it was before this call: the offer itself accepts the chat (lib/callSetup.ts).
  // The server's operator can have the candidates wait for the answer in every call.
  s.accepted = conv.accepted === true && callRules().early_candidates;
  useCall.setState({
    call: {
      callId,
      conversationId,
      peerAccountId: conv.peer_account_id,
      peerName: conv.title,
      peerAvatar: conv.avatar_path,
      direction: "out",
      phase: "outgoing",
      ringing: false,
      muted: false,
      voiceEffect: "none",
      denoise: false,
      quality: "good",
      reconnecting: false,
      qualityWho: null,
      autoCameraOff: false,
      videoReduced: false,
      autoAnswered: false,
      video,
      cameraOn: video,
      remoteCameraOn: video,
      peerCanCamera: false,
      cameraStarting: false,
      peerCanGroup: false,
      moving: false,
      privacy: { ...NO_PRIVACY, asked_by_me: alwaysAsk() },
      screenOn: false,
      remoteScreenOn: false,
      screenRequest: false,
      screenAsked: false,
      localStream: null,
      remoteStream: null,
      remoteVersion: 0,
      startedAt: Date.now(),
      connectedAt: null,
    },
  });
  setPrivacy(null);
  noteSetup(s, "caller");
  const stream = await timed(localMedia(video), (ms) => s.diag.waitedForMedia(ms));
  if (session !== s) {
    stream?.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!stream) {
    cleanup();
    return;
  }
  s.stream = stream;
  // The noise reduction setting applies from the start (before the peer connection exists).
  if (useCallAudioPrefs.getState().denoise) await setVoiceEffect({ denoise: true });
  set({ localStream: stream, cameraOn: hasCamera(stream) });
  const servers = await timed(iceServers(), (ms) => s.diag.waitedForServers(ms));
  if (session !== s) return;
  if (relayUnavailable(s, servers)) {
    cleanup();
    return;
  }
  const pc = await createPeerConnection(servers, stream);
  if (session !== s) {
    pc.close();
    return;
  }
  s.pc = pc;
  preferVideoCodecs(pc);
  const offer = tuned(await pc.createOffer());
  await pc.setLocalDescription(offer);
  if (session !== s) return;
  const asked = askNow();
  s.askedInOffer = "protect" in asked;
  await signal("offer", { sdp: offer.sdp, video, caps: callCaps(), ...asked });
  s.offerSent = true;
  if (session === s) flushLocalIce();
  s.stopSound = startRingback();
  s.ringTimer = window.setTimeout(() => void endCall("missed", true, "timeout"), RING_TIMEOUT_MS);
}

export async function acceptCall() {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || call.phase !== "incoming" || !s.offerSdp) return;
  noteSetup(s, "callee");
  stopSound();
  window.clearTimeout(s.ringTimer);
  set({ phase: "connecting" });
  if (alwaysAsk()) setPrivacy({ ...call.privacy, asked_by_me: true });
  const stream = await timed(localMedia(call.video && s.answerCamera), (ms) => s.diag.waitedForMedia(ms));
  if (session !== s) {
    stream?.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!stream) {
    await endCall("failed", true, "no_microphone");
    return;
  }
  s.stream = stream;
  // The noise reduction setting applies from the start (before the peer connection exists).
  if (useCallAudioPrefs.getState().denoise) await setVoiceEffect({ denoise: true });
  set({ localStream: stream, cameraOn: hasCamera(stream) });
  const servers = await timed(iceServers(), (ms) => s.diag.waitedForServers(ms));
  if (session !== s) return;
  if (relayUnavailable(s, servers)) {
    await endCall("failed", true, "relay_unavailable");
    return;
  }
  const pc = await createPeerConnection(servers, stream);
  if (session !== s) {
    pc.close();
    return;
  }
  s.pc = pc;
  await pc.setRemoteDescription({ type: "offer", sdp: s.offerSdp });
  preferVideoCodecs(pc);
  const answer = tuned(await pc.createAnswer());
  await pc.setLocalDescription(answer);
  if (session !== s) return;
  await signal("answer", { sdp: answer.sdp, caps: callCaps(), ...askNow() });
  s.diag.answered(Date.now());
  if (call.video && !hasCamera(stream)) void signal("media", { camera: false });
  // Our other devices stop ringing.
  void signal("hangup", { reason: "answered_elsewhere" }, { toOwnDevices: true });
  await applyRemoteIce();
  flushLocalIce();
}

export async function declineCall() {
  const call = useCall.getState().call;
  if (!call || call.phase !== "incoming") return;
  void signal("hangup", { reason: "declined_elsewhere" }, { toOwnDevices: true });
  await endCall("declined", true, "declined");
}

export async function hangUp() {
  const call = useCall.getState().call;
  if (!call) return;
  if (call.phase === "incoming") return declineCall();
  await endCall(call.direction === "out" && !call.connectedAt ? "cancelled" : "answered", true);
}

export function toggleMute() {
  const call = useCall.getState().call;
  if (!call || !session?.stream) return;
  const muted = !call.muted;
  session.stream.getAudioTracks().forEach((t) => (t.enabled = !muted));
  set({ muted });
}

/** Switches our voice effect during the call (the other side hears it at once). */
export async function setVoiceEffect(change: { effect?: VoiceEffect; denoise?: boolean }) {
  const s = session;
  if (!s || !useCall.getState().call || s.ended) return;
  try {
    if ((await s.fx.set(change)) && session === s) set({ voiceEffect: s.fx.effect, denoise: s.fx.denoise });
  } catch (e) {
    console.warn("voice effect unavailable", e);
    notifications.show({ color: "red", message: i18n.t("voiceFx.error") });
    await s.fx.set({ effect: "none", denoise: false }).catch(() => undefined);
    if (session === s) set({ voiceEffect: "none", denoise: false });
  }
}

/** Uses another microphone (null: the system's default) for the rest of the call; `remember`
 *  saves it as the choice for later calls. The voice effects follow it; no renegotiation. */
export async function switchMicrophone(deviceId: string | null, remember = true) {
  const s = session;
  if (!s?.stream || s.ended) return;
  const stream = s.stream;
  const swapped = await replaceDeviceTrack(stream, "audio", AUDIO, deviceId, () => session === s && !s.ended && s.stream === stream);
  if (!swapped) {
    if (session === s) notifications.show({ color: "red", message: i18n.t("voice.micError") });
    return;
  }
  // Saved once it works (a device that cannot be opened is not kept as the choice).
  if (remember && !swapped.fellBack) useDevicePrefs.getState().setPref("mic", deviceId);
  swapped.next.enabled = !useCall.getState().call?.muted;
  try {
    await s.fx.micChanged();
  } catch (e) {
    console.warn("call: new microphone", e);
  }
  if (session !== s) return;
  set({ localStream: stream, voiceEffect: s.fx.effect, denoise: s.fx.denoise });
  if (swapped.fellBack) deviceFallbackNotice();
}

/** Uses another camera (null: the default) while ours is in the call; `remember` saves it. The
 *  new picture replaces the old one on the call's video sender (not while the screen is shared:
 *  the camera is back on the wire when sharing stops). */
export async function switchCamera(deviceId: string | null, remember = true) {
  const s = session;
  if (!s?.stream || s.ended || !hasCamera(s.stream)) return;
  const stream = s.stream;
  const swapped = await replaceDeviceTrack(stream, "video", VIDEO, deviceId, () => session === s && !s.ended && s.stream === stream && hasCamera(stream));
  if (!swapped) {
    if (session === s) notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    return;
  }
  // Saved once it works (a device that cannot be opened is not kept as the choice).
  if (remember && !swapped.fellBack) useDevicePrefs.getState().setPref("camera", deviceId);
  const sender = swapped.prev ? s.pc?.getSenders().find((x) => x.track === swapped.prev) : undefined;
  if (sender && !s.screen) await sender.replaceTrack(swapped.next).catch((e: unknown) => console.warn("call: new camera", e));
  if (session !== s) return;
  set({ localStream: stream });
  if (swapped.fellBack) deviceFallbackNotice();
}

/** Plays the peer's voice on another output (null: the default; only where the webview can). */
export async function switchSpeaker(deviceId: string | null, remember = true) {
  if (remember) useDevicePrefs.getState().setPref("speaker", deviceId);
  const s = session;
  if (!s || s.ended) return;
  s.speaker = deviceId;
  await applySpeaker(s.audio, deviceId);
}

/** A device was plugged in or out during the call: one in use that is gone is replaced by the
 *  default (and the user told); the chosen speaker plugged back in is used again. */
function devicesChanged(devices: MediaDeviceEntry[]) {
  const s = session;
  if (!s?.stream || s.ended) return;
  const mic = s.stream.getAudioTracks()[0];
  if (mic && trackDeviceGone(devices, "audioinput", mic)) {
    notifications.show({ color: "orange", message: i18n.t("call.devices.micGone") });
    void switchMicrophone(null, false);
  }
  const cam = s.stream.getVideoTracks()[0];
  if (cam && trackDeviceGone(devices, "videoinput", cam)) {
    notifications.show({ color: "orange", message: i18n.t("call.devices.cameraGone") });
    void switchCamera(null, false);
  }
  const next = speakerAfterChange(devices, s.speaker, useDevicePrefs.getState().speaker);
  if (next !== undefined) {
    if (s.speaker && next === null) notifications.show({ color: "orange", message: i18n.t("call.devices.speakerGone") });
    void switchSpeaker(next, false);
  }
}
onDeviceChange(devicesChanged);

/** Turns our camera on in a call that has none of ours yet: a voice call (or a video call whose
 *  camera was unavailable at the start). The video section is added to the call's own peer
 *  connection with a "renegotiate" offer; the peer sees the picture and can turn on its own
 *  camera the same way. Only for a peer that said it supports it (lib/callCamera.ts): an older
 *  version would answer and never show the video. */
async function startCamera() {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || s.ended || !s.pc || !s.stream || s.peerDevice === null || call.cameraStarting || call.screenOn || !inProgress(call)) return;
  if (!call.peerCanCamera) {
    notifications.show({ color: "orange", message: i18n.t("call.cameraNeedsUpdate", { name: call.peerName }) });
    return;
  }
  set({ cameraStarting: true });
  let camera: MediaStream;
  try {
    const opened = await openDevice("video", VIDEO, useDevicePrefs.getState().camera);
    camera = opened.stream;
    if (opened.fellBack) deviceFallbackNotice();
  } catch (e) {
    console.warn("camera unavailable for call", e);
    if (session === s) {
      set({ cameraStarting: false });
      notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    }
    return;
  }
  const track = camera.getVideoTracks()[0];
  const pc = s.pc;
  const stream = s.stream;
  // The call ended, or a screen share started, while the system asked for the camera.
  if (session !== s || s.ended || !pc || !stream || !track || useCall.getState().call?.screenOn || hasCamera(stream)) {
    camera.getTracks().forEach((t) => t.stop());
    if (session === s) set({ cameraStarting: false });
    return;
  }
  const videoTx = pc.getTransceivers().find((t) => t.receiver.track.kind === "video");
  const plan = cameraPlan(
    videoTx ? { currentDirection: videoTx.currentDirection, direction: videoTx.direction, hasTrack: videoTx.sender.track !== null } : null,
  );
  try {
    if (plan === "add" || !videoTx) {
      // Also takes over a section that so far only receives the peer's video, in our stream
      // (the peer sees one stream).
      pc.addTrack(track, stream);
    } else {
      await videoTx.sender.replaceTrack(track);
      if (plan === "replace-offer") videoTx.direction = "sendrecv";
    }
  } catch (e) {
    console.warn("call: camera could not be added", e);
    track.stop();
    if (session === s) {
      set({ cameraStarting: false });
      notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    }
    return;
  }
  // Kept in the call's stream: cleanup stops it, the screen share hands the wire back to it.
  stream.addTrack(track);
  set({ cameraStarting: false, cameraOn: true, autoCameraOff: false, localStream: stream });
  void signal("media", { camera: true });
  if (plan !== "replace") void renegotiate(s);
}

export function toggleCamera() {
  const call = useCall.getState().call;
  const track = session?.stream?.getVideoTracks()[0];
  if (call && !track) {
    void startCamera();
    return;
  }
  if (!call || !track) return;
  const cameraOn = !call.cameraOn;
  track.enabled = cameraOn;
  set({ cameraOn, autoCameraOff: false });
  // Before the answer the peer device is unknown: the state is sent once it answers.
  if (session?.peerDevice !== null && call.phase !== "incoming") void signal("media", { camera: cameraOn });
}

// --- adding a person: the call continues as a group call -----------------------------------

/** The move did not happen: this call goes on as it was. */
function moveFailed(s: Session, tell: boolean) {
  if (session !== s || s.ended) return;
  window.clearTimeout(s.move?.timer);
  const conversationId = s.move?.conversationId;
  s.move = null;
  set({ moving: false });
  // Out of the group call we entered for it (the added person may still be ringing: the call
  // there ends when the last one leaves).
  if (conversationId && useGroupCall.getState().call?.conversationId === conversationId) void leaveGroupCall();
  if (tell) notifications.show({ color: "orange", message: i18n.t("call.addFailed") });
}

/** We are in the group call `conversationId`: this call ends once the peer is connected there
 *  (`callMovedTo`), or goes on if that takes too long. */
function awaitMove(s: Session, conversationId: string, tell: boolean) {
  s.move = {
    conversationId,
    timer: window.setTimeout(() => moveFailed(s, tell), MOVE_TIMEOUT_MS),
  };
}

/** Adds people to the call: it continues as a group call with them (see the top of the file). */
export async function addToCall(accountIds: string[]) {
  const call = useCall.getState().call;
  const s = session;
  const added = [...new Set(accountIds)].filter((id) => id !== call?.peerAccountId).slice(0, ADD_MAX);
  if (!call || !s || s.ended || s.peerDevice === null || call.phase !== "active" || call.moving || added.length === 0 || inGroupCall()) return;
  if (!call.peerCanGroup) {
    notifications.show({ color: "orange", message: i18n.t("call.addNeedsUpdate", { name: call.peerName }) });
    return;
  }
  set({ moving: true });
  const app = getApp();
  const names = [app.profile?.name ?? "", call.peerName, ...added.map((id) => app.contacts[id]?.display_name ?? "")];
  let conversationId: string;
  let groupId: string;
  try {
    const conv = await api.groupForCall({ account_ids: [call.peerAccountId, ...added], name: callGroupName(names) });
    if (!conv.group_id) throw new Error("not a group");
    upsertConversation(conv);
    conversationId = conv.id;
    groupId = conv.group_id;
  } catch (e) {
    console.warn("call: group for the call", e);
    moveFailed(s, true);
    return;
  }
  if (session !== s || s.ended) return;
  // Our camera goes along if it is on; nobody else's starts by itself.
  await startGroupCall(conversationId, { video: useCall.getState().call?.cameraOn === true, moving: true });
  const group = useGroupCall.getState().call;
  const joined = group?.conversationId === conversationId && group.phase === "active" && !!group.callId;
  // This call ended meanwhile: the group call (if we got in) simply goes on.
  if (session !== s || s.ended) return;
  if (!joined) {
    moveFailed(s, true);
    return;
  }
  awaitMove(s, conversationId, true);
  await signal("move", { group_id: groupId, call_id: group.callId });
}

/** The peer added a person: we join the group call it started and this call ends once we are
 *  connected to the peer there. Only a call the peer itself started, in a group we are in. */
async function followMove(s: Session, groupId: string, callId: string) {
  const call = useCall.getState().call;
  if (!call) return;
  set({ moving: true });
  const deadline = Date.now() + MOVE_WAIT_MS;
  let conversationId: string | null = null;
  // The new group and its call arrive on their own (group messages), maybe after the "move".
  while (session === s && !s.ended && Date.now() < deadline) {
    const conv = Object.values(getApp().conversations).find((c) => c.group_id === groupId);
    if (conv) {
      await refreshGroupCall(conv.id);
      const info = useGroupCall.getState().ongoing[conv.id];
      if (info && !info.ended && info.call_id === callId && info.started_by === call.peerAccountId) {
        conversationId = conv.id;
        break;
      }
    }
    await new Promise((r) => window.setTimeout(r, 400));
  }
  if (session !== s || s.ended) return;
  if (!conversationId || inGroupCall()) {
    moveFailed(s, false);
    return;
  }
  notifications.show({ message: i18n.t("call.movedToGroup", { name: call.peerName }) });
  await joinGroupCall(conversationId, { video: useCall.getState().call?.cameraOn === true, moving: true });
  const group = useGroupCall.getState().call;
  if (session !== s || s.ended) return;
  if (group?.conversationId !== conversationId || group.phase !== "active") {
    moveFailed(s, false);
    return;
  }
  awaitMove(s, conversationId, false);
}

/** From the group call (store/groupCalls.ts): our pair with `accountId` is connected there. If
 *  that is the call this one is being moved into, this one is over (no gap in the voice). */
export function callMovedTo(conversationId: string, accountId: string) {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || s.ended || s.move?.conversationId !== conversationId || call.peerAccountId !== accountId) return;
  window.clearTimeout(s.move.timer);
  s.move = null;
  void endCall("answered", true, "moved");
}

/** From the group call: the user left it. If this call was being moved there, the user hung
 *  up: this call ends too (a failed move clears `move` first and keeps the call). */
export function callMoveLeft(conversationId: string) {
  const s = session;
  if (!s || s.ended || s.move?.conversationId !== conversationId) return;
  window.clearTimeout(s.move.timer);
  s.move = null;
  void hangUp();
}


function inProgress(call: CallState): boolean {
  return call.phase === "connecting" || call.phase === "active";
}

/** Shares our screen with the peer (the system asks which screen or window). In a video call the
 *  screen takes the camera's place on the wire; in a voice call a video section is added once. */
export async function startScreenShare(sound = false) {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || s.ended || !s.pc || call.screenOn || !inProgress(call)) return;
  if (!screenShareSupported()) {
    notifications.show({ color: "red", message: i18n.t("call.screenError") });
    return;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(displayOptions(sound));
  } catch (e) {
    // Cancelled in the system's picker: nothing to say.
    if (!(e instanceof DOMException && e.name === "NotAllowedError")) {
      console.warn("screen share", e);
      notifications.show({ color: "red", message: i18n.t("call.screenError") });
    }
    return;
  }
  const track = stream.getVideoTracks()[0];
  const pc = s.pc;
  if (session !== s || s.ended || !pc || !track || useCall.getState().call?.screenOn) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  // Text stays sharp: resolution before frame rate when bandwidth is short.
  track.contentHint = "detail";
  s.screen = stream;
  // Ended from the system's own "stop sharing" control.
  track.onended = () => {
    if (session === s && s.screen === stream) void stopScreenShare();
  };
  // The sound, mixed into our voice. Without it (not chosen in the picker, or it would carry
  // the call's own voices) the screen is shared all the same.
  if (sound) {
    const extra = usableSound(stream);
    try {
      if (extra) {
        await s.fx.share(extra);
        extra.onended = () => {
          if (session === s && s.screen === stream) void s.fx.share(null).catch(() => undefined);
        };
      }
    } catch (e) {
      console.warn("screen sound", e);
      extra?.stop();
      void s.fx.share(null).catch(() => undefined);
    }
    if (session !== s || s.ended || s.screen !== stream) {
      if (session !== s || s.ended) s.fx.stop();
      return;
    }
    if (!extra || extra.readyState === "ended") notifications.show({ message: i18n.t("call.noScreenSound") });
  }
  let needOffer = false;
  const videoTx = pc.getTransceivers().find((t) => t.receiver.track.kind === "video");
  try {
    if (videoTx) {
      await videoTx.sender.replaceTrack(track);
      // A video call without our camera only receives: the section now sends too.
      if (videoTx.direction === "recvonly" || videoTx.direction === "inactive") {
        videoTx.direction = "sendrecv";
        needOffer = true;
      }
    } else {
      // Voice call: the video section, in our stream (the peer sees one stream).
      pc.addTrack(track, s.stream ?? stream);
      needOffer = true;
    }
  } catch (e) {
    console.warn("screen share", e);
    s.screen = null;
    void s.fx.share(null).catch(() => undefined);
    stream.getTracks().forEach((t) => t.stop());
    notifications.show({ color: "red", message: i18n.t("call.screenError") });
    return;
  }
  set({ screenOn: true, screenRequest: false });
  void signal("media", { screen: true });
  if (needOffer) void renegotiate(s);
}

/** Stops sharing our screen; in a video call the camera is back on the wire. */
export async function stopScreenShare() {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || !call.screenOn) return;
  const stream = s.screen;
  s.screen = null;
  stream?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
  set({ screenOn: false });
  void s.fx.share(null).catch((e: unknown) => console.warn("screen sound", e));
  const pc = s.pc;
  if (!pc || s.ended) return;
  // The video section stays (sending nothing in a voice call) for a later share.
  const videoTx = pc.getTransceivers().find((t) => t.receiver.track.kind === "video");
  const camera = s.stream?.getVideoTracks()[0] ?? null;
  await videoTx?.sender.replaceTrack(camera).catch((e: unknown) => console.warn("call: camera back after screen share", e));
  void signal("media", { screen: false });
}

/** Asks the peer to share its screen (a phone answers that it cannot). */
export function askForScreen() {
  const call = useCall.getState().call;
  const s = session;
  if (!call || !s || s.peerDevice === null || call.screenAsked || call.remoteScreenOn || !inProgress(call)) return;
  set({ screenAsked: true });
  void signal("screen", { request: true });
  window.clearTimeout(s.askTimer);
  s.askTimer = window.setTimeout(() => {
    if (session === s) set({ screenAsked: false });
  }, ASK_TIMEOUT_MS);
}

/** Answers the peer's request to see our screen: shares it, or says no (also when the system's
 *  picker was cancelled). */
export async function answerScreenRequest(share: boolean) {
  if (!useCall.getState().call?.screenRequest) return;
  set({ screenRequest: false });
  if (share) await startScreenShare();
  if (!useCall.getState().call?.screenOn) void signal("screen", { declined: true });
}

// --- incoming signals -------------------------------------------------------------------

/** Well-formed remote candidates, within the per-call budget of `s`. */
function candidatesOf(s: Session, data: Record<string, unknown> | null): RTCIceCandidateInit[] {
  const list = data?.candidates;
  if (!Array.isArray(list)) return [];
  const out: RTCIceCandidateInit[] = [];
  for (const raw of list) {
    if (s.remoteIceCount >= MAX_REMOTE_ICE) break;
    const c = cleanCandidate(raw);
    if (!c) continue;
    s.remoteIceCount++;
    out.push(c);
  }
  return out;
}

function sdpOf(data: Record<string, unknown> | null): string | null {
  if (typeof data?.sdp !== "string") return null;
  if (!validSdp(data.sdp)) {
    console.warn("call: remote SDP rejected");
    return null;
  }
  return data.sdp;
}

/** The call with this peer goes through the relay because they are a stranger: the server
 *  relays such calls (its setting, off by default; the core applies the same rule to what we
 *  send) and the peer is not one of our contacts (an older core without the field: unknown,
 *  false). */
function strangerPeer(conv: object | undefined): boolean {
  return relayStrangers() && (conv as { peer_is_contact?: boolean } | undefined)?.peer_is_contact === false;
}

/** The core asks for a relay-only connection (caller not accepted); missing = false. */
function relayRequested(ev: CallSignalEvent): boolean {
  return (ev as CallSignalEvent & { relay?: boolean }).relay === true;
}

export async function handleCallSignal(ev: CallSignalEvent) {
  const call = useCall.getState().call;
  const s = session;
  const sameId = call && s && call.callId === ev.call_id ? call : null;

  if (ev.from_me) {
    // Answered or declined on another of our devices: stop ringing here.
    if (sameId?.phase === "incoming" && (ev.kind === "hangup" || ev.kind === "answer")) cleanup();
    return;
  }
  // A signal belongs to the call only when the call's peer sent it: the call id is not a secret
  // (the server sees it), so another account that learned it must not answer or end the call.
  const current = sameId?.peerAccountId === ev.account_id ? sameId : null;

  switch (ev.kind) {
    case "offer": {
      const sdp = sdpOf(ev.data);
      if (!sdp || !ev.conversation_id) return;
      // The same offer again (resent, or delivered twice): we are already handling it.
      if (call?.callId === ev.call_id) return;
      // Glare: we are calling this peer while they call us. Both sides decide the same way:
      // the lower call id wins. The winner ignores the other offer (the peer switches to it);
      // the loser drops its own call silently and rings for the winner's.
      if (call && s && call.direction === "out" && call.phase === "outgoing" && call.peerAccountId === ev.account_id) {
        if (call.callId < ev.call_id) return;
        // Stops the peer's other devices from ringing for our call; the device that called us
        // ignores it (another call id).
        await signal("hangup", { reason: "glare" });
        if (session === s) cleanup();
      }
      if (useCall.getState().call || inGroupCall()) {
        // Already in a call: tell the caller we are busy.
        await api
          .callSignal({ account_id: ev.account_id, call_id: ev.call_id, kind: "busy", target_device: ev.device_id })
          .catch(() => undefined);
        await api
          .recordCall({
            conversation_id: ev.conversation_id,
            call_id: ev.call_id,
            caller_account_id: ev.account_id,
            status: "missed",
            duration_ms: 0,
            started_at: Date.now(),
          })
          .catch(() => undefined);
        return;
      }
      if (!callsSupported()) {
        await api
          .recordCall({
            conversation_id: ev.conversation_id,
            call_id: ev.call_id,
            caller_account_id: ev.account_id,
            status: "missed",
            duration_ms: 0,
            started_at: Date.now(),
          })
          .catch(() => undefined);
        return;
      }
      const conv = getApp().conversations[ev.conversation_id];
      const contact = getApp().contacts[ev.account_id];
      session = newSession(ev.call_id);
      const ns = session;
      ns.peerDevice = ev.device_id;
      ns.offerSdp = sdp;
      ns.relay = relayRequested(ev) || strangerPeer(conv);
      ns.relayStrict = relayOnly();
      const video = ev.data?.video === true;
      // Auto-answer (lib/autoAnswer.ts): the core decided this device takes the call by itself.
      const auto = ev.auto_answer === true;
      ns.answerCamera = !auto || ev.auto_answer_video === true;
      const peerName = conv?.title ?? contact?.display_name ?? "";
      useCall.setState({
        call: {
          callId: ev.call_id,
          conversationId: ev.conversation_id,
          peerAccountId: ev.account_id,
          peerName,
          peerAvatar: conv?.avatar_path ?? contact?.avatar_path ?? null,
          direction: "in",
          phase: "incoming",
          ringing: true,
          muted: false,
          voiceEffect: "none",
          denoise: false,
          quality: "good",
          reconnecting: false,
          qualityWho: null,
          autoCameraOff: false,
          videoReduced: false,
          autoAnswered: auto,
          video,
          cameraOn: video,
          remoteCameraOn: video,
          peerCanCamera: peerSupportsCamera(ev.data),
          cameraStarting: false,
          peerCanGroup: peerSupportsGroup(ev.data),
          moving: false,
          privacy: NO_PRIVACY,
          screenOn: false,
          remoteScreenOn: false,
          screenRequest: false,
          screenAsked: false,
          localStream: null,
          remoteStream: null,
          remoteVersion: 0,
          startedAt: Date.now(),
          connectedAt: null,
        },
      });
      setPrivacy(ev.privacy);
      void signal("ringing");
      if (auto) {
        // No ringtone and no notification: the call is answered at once through the same path
        // as a click on Answer, and the window comes forward so the call is never running in a
        // hidden or minimized window. One chime tells whoever
        // is in the room that this device just opened a call (deliberate, not a setting). The
        // peer's voice plays without a click: the webview allows playback without a gesture
        // (wry's autoplay, Chromium's autoplay policy) and capture is running by then.
        playAutoAnswered();
        // "Full screen when answering" (this computer's preference): the window comes forward
        // in full screen with the call screen filling it, and goes back when the call ends. The
        // app lock is not bypassed: while it is on, the lock screen is what fills the screen.
        if (getAppearance().autoAnswerFullscreen) {
          ns.fullscreen = true;
          autoAnswerWindow(true);
        } else {
          autoAnswerBringForward();
        }
        await acceptCall();
        return;
      }
      if (callRules().prepare_ringing) ns.prepared = prepareAnswer(ns);
      ns.stopSound = startRingtone();
      ns.ringTimer = window.setTimeout(() => void endCall("missed", false), RING_TIMEOUT_MS);
      if (!document.hasFocus()) {
        // "Notification preview" off: the OS may show it on the lock screen or keep it in its
        // history, so not who is calling.
        if (getAppearance().notifPreview) {
          void showNotification(i18n.t(video ? "call.incomingVideoTitle" : "call.incomingTitle"), peerName);
        } else {
          void showNotification(BRAND_NAME, i18n.t("call.incomingTitle"));
        }
      }
      return;
    }
    case "ringing":
      if (current?.direction === "out") set({ ringing: true });
      return;
    case "answer": {
      if (current && s?.pc && s.renegotiatePending && !s.restartPending && ev.device_id === s.peerDevice && inProgress(current)) {
        // Answer to our renegotiation (the screen's video section).
        const sdp = sdpOf(ev.data);
        if (!sdp) return;
        s.renegotiatePending = false;
        try {
          await s.pc.setRemoteDescription({ type: "answer", sdp });
          // A video sender may be new: voice keeps its priority over it.
          void prioritizeAudio(s.pc, capsOf(s), { step: s.video.step });
        } catch (e) {
          console.warn("call: renegotiation answer rejected", e);
        }
        return;
      }
      if (current?.direction === "out" && s?.restartPending && s.pc && ev.device_id === s.peerDevice) {
        // Answer to our ICE restart.
        const sdp = sdpOf(ev.data);
        if (!sdp) return;
        s.restartPending = false;
        try {
          await s.pc.setRemoteDescription({ type: "answer", sdp });
        } catch (e) {
          console.warn("call: restart answer rejected", e);
          return;
        }
        s.holdIce = false;
        await applyRemoteIce();
        flushLocalIce();
        return;
      }
      if (!current || current.direction !== "out" || current.phase !== "outgoing" || !s) return;
      const sdp = sdpOf(ev.data);
      if (!sdp || !s.pc) return;
      s.peerDevice = ev.device_id;
      if (resendEarlyIce(s.earlyIce.length)) s.localIce.unshift(...s.earlyIce);
      s.earlyIce = [];
      s.diag.answered(Date.now());
      stopSound();
      window.clearTimeout(s.ringTimer);
      set({ phase: "connecting", peerCanCamera: peerSupportsCamera(ev.data), peerCanGroup: peerSupportsGroup(ev.data) });
      setPrivacy(ev.privacy);
      // Asked while the call was ringing.
      if (current.privacy.asked_by_me && !s.askedInOffer) void signal("protect", { on: true });
      if (current.video && !useCall.getState().call?.cameraOn) void signal("media", { camera: false });
      await s.pc.setRemoteDescription({ type: "answer", sdp });
      await applyRemoteIce();
      flushLocalIce();
      return;
    }
    case "reoffer": {
      // The caller restarts ICE on the call in progress (same peer connection).
      if (!current || !s || current.direction !== "in" || ev.device_id !== s.peerDevice || !s.pc) return;
      if (current.phase !== "connecting" && current.phase !== "active") return;
      const sdp = sdpOf(ev.data);
      if (!sdp) return;
      // The caller restarts at most every RESTART_EVERY_MS: anything faster is not ours.
      if (Date.now() - s.lastRestart < 4_000) return;
      s.lastRestart = Date.now();
      // New candidates (with a fresh budget) wait until the new description is set.
      s.holdIce = true;
      s.remoteIce = [];
      s.remoteIceCount = 0;
      const pc = s.pc;
      try {
        await yieldToOffer(s, pc);
        await pc.setRemoteDescription({ type: "offer", sdp });
        preferVideoCodecs(pc);
        const answer = tuned(await pc.createAnswer());
        if (session !== s || s.ended) return;
        await pc.setLocalDescription(answer);
        if (session !== s || s.ended) return;
        s.holdIce = false;
        await signal("answer", { sdp: answer.sdp });
      } catch (e) {
        console.warn("call: restart offer rejected", e);
        s.holdIce = false;
        return;
      }
      await applyRemoteIce();
      flushLocalIce();
      return;
    }
    case "renegotiate": {
      // The media of the call in progress changed (the peer's screen): a new offer from the
      // device we talk to, on the same peer connection.
      if (!current || !s || ev.device_id !== s.peerDevice || !s.pc || !inProgress(current)) return;
      const sdp = sdpOf(ev.data);
      if (!sdp) return;
      const pc = s.pc;
      try {
        if (!(await yieldToOffer(s, pc))) return;
        await pc.setRemoteDescription({ type: "offer", sdp });
        preferVideoCodecs(pc);
        const answer = tuned(await pc.createAnswer());
        if (session !== s || s.ended) return;
        await pc.setLocalDescription(answer);
        if (session !== s || s.ended) return;
        await signal("answer", { sdp: answer.sdp });
      } catch (e) {
        console.warn("call: renegotiation offer rejected", e);
        return;
      }
      void prioritizeAudio(pc, capsOf(s), { step: s.video.step });
      await applyRemoteIce();
      flushLocalIce();
      return;
    }
    case "ice": {
      if (!current || !s) return;
      // Before the answer, only candidates from the device we will talk to matter.
      if (s.peerDevice !== null && ev.device_id !== s.peerDevice) return;
      s.remoteIce.push(...candidatesOf(s, ev.data));
      await applyRemoteIce();
      return;
    }
    case "media": {
      if (!current || !s || ev.device_id !== s.peerDevice) return;
      if (typeof ev.data?.camera === "boolean") {
        // A voice call: the screen changes to the peer's picture, say why.
        if (ev.data.camera && !current.remoteCameraOn && !current.video && inProgress(current)) {
          notifications.show({ message: i18n.t("call.peerCameraStarted", { name: current.peerName }) });
        }
        set({ remoteCameraOn: ev.data.camera });
      }
      if (typeof ev.data?.screen === "boolean") {
        set({ remoteScreenOn: ev.data.screen });
        if (ev.data.screen && current.screenAsked) {
          window.clearTimeout(s.askTimer);
          set({ screenAsked: false });
        }
      }
      return;
    }
    case "protect": {
      if (!current || !s || ev.device_id !== s.peerDevice) return;
      setPrivacy(ev.privacy);
      const captured = ev.data?.captured;
      if (captured === "screenshot" || captured === "recording") {
        notifications.show({ message: i18n.t(`system.${captured}`, { actor: current.peerName }) });
      }
      return;
    }
    case "react": {
      if (!current || !s || ev.device_id !== s.peerDevice || !inProgress(current)) return;
      const emoji = cleanReaction(ev.data);
      if (emoji) showReaction("peer", emoji);
      return;
    }
    case "screen": {
      if (!current || !s || ev.device_id !== s.peerDevice || !inProgress(current)) return;
      if (ev.data?.request === true) {
        if (current.screenOn) return;
        if (!screenShareSupported()) {
          void signal("screen", { declined: true, unsupported: true });
          return;
        }
        set({ screenRequest: true });
      } else if (ev.data?.declined === true && current.screenAsked) {
        window.clearTimeout(s.askTimer);
        set({ screenAsked: false });
        const key = ev.data.unsupported === true ? "call.screenUnsupported" : "call.screenDeclined";
        notifications.show({ color: "orange", message: i18n.t(key, { name: current.peerName }) });
      }
      return;
    }
    case "move": {
      // The peer added a person: the call continues as a group call.
      if (!current || !s || ev.device_id !== s.peerDevice || current.phase !== "active" || current.moving || inGroupCall()) return;
      const target = moveTarget(ev.data);
      if (target) void followMove(s, target.groupId, target.callId);
      return;
    }
    case "busy":
      if (current?.direction === "out" && current.phase === "outgoing") {
        notifications.show({ message: i18n.t("call.busy", { name: current.peerName }) });
        await endCall("busy", false);
      }
      return;
    case "hangup": {
      if (!current || !s) return;
      // Once connected, only the device we talk to can end the call.
      if (s.peerDevice !== null && ev.device_id !== s.peerDevice && current.phase !== "incoming") return;
      const reason = typeof ev.data?.reason === "string" ? ev.data.reason : "";
      if (current.direction === "out" && current.phase === "outgoing" && reason === "calls_disabled") {
        // The callee turned calls off (no device of theirs rings).
        notifications.show({ color: "orange", message: i18n.t("call.callsDisabledBy", { name: current.peerName }) });
        if (!document.hasFocus()) void showNotification(i18n.t("call.title"), i18n.t("call.callsDisabledBy", { name: current.peerName }));
        await endCall("unavailable", false);
        return;
      }
      if (current.direction === "out" && current.phase === "outgoing" && reason === "need_permission") {
        // The callee has not accepted our conversation and our first calls are used up: the
        // call did not ring there. Say why, or it looks like nobody answered.
        notifications.show({ color: "orange", message: i18n.t("call.needPermissionBy", { name: current.peerName }) });
      }
      // The peer gave up on a connection that stayed down: dropped for us too.
      if (reason === "failed" && current.phase !== "incoming" && current.phase !== "outgoing") {
        await endCall("failed", false, undefined, true);
        return;
      }
      const status: CallRecordStatus =
        current.direction === "out" ? (reason === "declined" ? "declined" : "missed") : current.phase === "incoming" ? "missed" : "answered";
      await endCall(status, false);
      return;
    }
  }
}
