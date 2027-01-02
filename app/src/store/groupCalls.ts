// Group voice and video calls: full mesh, one WebRTC peer connection per pair of participants
// (no media server; see crates/chat-core/src/engine/group_calls.rs for the signaling).
//
// The core tracks who is in the call (join / leave / heartbeats) and emits `group_call` with
// the participant list; for every other participant we keep one peer connection. The device
// with the smaller (account_id, device_id) makes the offer of a pair, so late joiners and
// people already in the call never offer to each other at the same time.
//
// Screen sharing (a computer shares, everyone watches): every pair has a video section, also
// in a voice call (it carries nothing until someone shares), so a screen needs no new offer.
// The screen takes the camera's place on that section and the camera comes back when sharing
// stops; "media" `{screen: bool}` tells the others what the video is. A pair with an app from
// before this (a voice call it offered has no video section) simply does not get the screen.
//
// Camera in a voice call: the same video section carries our camera when we turn it on later
// (no new offer); "media" `{camera: true}` tells the others, each of whom turns on only its own.
// Pairs say in their offer / answer whether they show it (`caps`, lib/callCamera.ts): people on
// an older version keep hearing us and we are told that not everyone sees the camera.
//
// A one-to-one call that a person is added to continues here (store/calls.ts `addToCall`): both
// sides enter the group call while their call is still up (`moving`), and that call ends when
// their pair here is connected.
//
// Recording (conferences only): whoever the conference's rule allows records on their own
// computer (lib/callRecorder.ts mixes the call, the core stores it encrypted). The core tells
// everyone in the call who records, for as long as they do (`participants[].recording`), also
// people who join later: `recorders` below, shown the whole time on the call screen.
//
// In the call (signals in the core's module docs): raised hands come with the participant list
// (`participants[].hand`, since when, which orders the queue); reactions float over the
// sender's tile (lib/callReactions.ts); anyone may ask someone to mute ("mute": that device
// mutes itself and says who asked; nobody can unmute anyone else); a group admin may remove an
// account from the call ("remove": its devices leave, the others drop their pairs; the core
// checks the sender against its own admin list). Joining with AUTO_MUTE_FROM (from the core)
// or more people already in the call starts muted. The grid or speaker view is our choice,
// kept on this device; pinning a tile shows it large whatever the view.
//
// Large calls (`info.sfu`, crates/chat-core/src/engine/group_calls.rs): no pairs, one connection
// to the media server (lib/sfuLink.ts) that carries our voice and video out and everyone
// else's in, every frame end-to-end encrypted (lib/frameCrypto.ts) with the keys the core hands
// out (`group_call_key`). Everything else (hands, reactions, mute requests, removal, recording,
// camera and screen announcements) stays on the core's encrypted signaling as in a mesh call.
// The screen tells the media server which videos it shows and how large
// (`setGroupVisibleTiles`): only those are sent, each in the layer the tile needs. An app that
// cannot encrypt frames does not join a large call.
//
// Calls without captures (lib/callPrivacy.ts, `protectGroupCall`): anyone in the call asks, and
// every device that can keeps the call out of screenshots and recordings until it ends. Who can,
// and that it was asked, comes with the core's participant list, so also to who joins later. Our
// own recording of a conference stops, and none starts. In a conference the organiser decides:
// everyone else's request goes to them (`captureRequests`, `answerCaptureRequest`).
// Who records a conference has only the people who agreed: while we have not (`consentTo`), our
// microphone, camera and screen send nothing, and the core leaves the call after a while. A one-to-one call without captures that
// continues here brings that along.

import { BRAND_NAME } from "../brand";
import { notifications } from "@mantine/notifications";
import { create } from "zustand";
import i18n from "../i18n";
import { api, parseError } from "../lib/api";
import { getAppearance } from "../lib/appearance";
import type { GroupCallInfo, GroupCallKeyEvent, GroupCallPairKind, GroupCallParticipant, GroupCallPrivacyRequest, GroupCallSignalEvent } from "../lib/backend";
import { FrameCrypto, frameEncryptionSupported } from "../lib/frameCrypto";
import { SfuLink } from "../lib/sfuLink";
import { alwaysAsk, groupPrivacyOf, isProtected, NO_GROUP_PRIVACY, saysNoCapture, type GroupPrivacy } from "../lib/callPrivacy";
import { holdScreenProtection } from "../lib/screenProtection";
import { CALL_CAPS, peerSupportsCamera } from "../lib/callCamera";
import { cleanCandidate, cleanReaction, isSingleEmoji, MAX_REMOTE_ICE, validSdp } from "../lib/callChecks";
import { burstOk, clearReactions, LOWER_HAND_AFTER_MS, nextSpeaker, showReaction, SpeakingTracker } from "../lib/callReactions";
import { blockedByCallSettings, callsAllowed, lowData, relayCandidate, relayOnly } from "../lib/callSettings";
import { blobToBase64, showNotification } from "../lib/platform";
import { CallMix, PartWriter, recorderMime, type RecordingMode, type RecordingSink, type RecordingSource } from "../lib/callRecorder";
import type { RecordingRule } from "../lib/types";
import { startRingtone } from "../lib/sounds";
import { getApp } from "./app";
import { AUDIO, callMovedTo, callMoveLeft, callsSupported, deviceFallbackNotice, hasTurn, iceServers, localMedia, screenShareSupported, useCall } from "./calls";
import { applySpeaker, onDeviceChange, openDevice, replaceDeviceTrack, speakerAfterChange, trackDeviceGone, useDevicePrefs, watchDevices, type MediaDeviceEntry } from "../lib/mediaDevices";
import { displayOptions, usableSound } from "../lib/screenSound";
import { audioSenders, CallVoiceFx, useCallAudioPrefs, type VoiceEffect } from "../lib/voiceFx";
import { AudioBitrate, onCellular, peerBitrateCap, prioritizeAudio, QualityMeter, tuned, videoBudget, type SenderCaps } from "../lib/callAudio";
import { preferVideoCodecs, VideoAdapter } from "../lib/callVideo";

/** Groups with more members than this start large calls (through the media server, when the
 *  server has one and this app can encrypt frames). */
export const LARGE_CALL_GROUP_SIZE = 6;
/** How often a lost connection to the media server is rebuilt before giving up. */
const SFU_RETRIES = 3;

/** Above this many participants the UI suggests audio only (each pair carries its own video). */
export const VIDEO_SUGGESTED_MAX = 4;
const ICE_BATCH_MS = 120;
const HEARTBEAT_MS = 10_000;
const STATS_MS = 600;
/** A pair that stays down this long is rebuilt from scratch (new peer connection). Before
 *  that, the offerer restarts ICE on the same connection (an offer with `restart: true`). */
const DISCONNECT_GRACE_MS = 20_000;
/** "disconnected" often recovers by itself: the restart waits this long first. */
const RESTART_DELAY_MS = 2_000;
/** At most one ICE restart of a pair this often. */
const RESTART_EVERY_MS = 8_000;
const MAX_PAIR_RETRIES = 3;
/** Audio level (0..1) above which someone counts as speaking. */
const SPEAKING_LEVEL = 0.04;

export interface GroupPeer {
  key: string;
  accountId: string;
  deviceId: number;
  name: string;
  avatar: string | null;
  stream: MediaStream | null;
  cameraOn: boolean;
  /** Their video is their screen, not their camera. */
  screenOn: boolean;
  connected: boolean;
  /** The pair was connected and went down: being restored ("Reconnecting…" on the tile). */
  reconnecting?: boolean;
  speaking: boolean;
  /** Their hand is raised, since (orders the queue); null: down. */
  hand: number | null;
  /** Large call: their app cannot take part (needs an update). */
  outdated?: boolean;
}

/** Everyone the same size, or the active speaker (or a pinned tile) large. */
export type GroupCallLayout = "grid" | "speaker";

/** Our own tile among the peers' keys (pinning, reactions, the active speaker). */
export const ME = "me";

export interface GroupCallUi {
  conversationId: string;
  groupId: string;
  callId: string;
  title: string;
  avatar: string | null;
  /** The call was started as a video call. */
  video: boolean;
  phase: "incoming" | "joining" | "active";
  startedBy: string;
  muted: boolean;
  /** Our voice effect (lib/voiceFx.ts), "none" at the start of every call. */
  voiceEffect: VoiceEffect;
  /** AI noise reduction of our microphone (starts from the setting, lib/voiceFx.ts). */
  denoise: boolean;
  cameraOn: boolean;
  /** Our camera is being turned on (the system may be asking for permission). */
  cameraStarting: boolean;
  /** We are sharing our screen (its video replaces the camera's on the wire). */
  screenOn: boolean;
  /** The video we send to someone is at a lower resolution / frame rate (their connection or
   *  ours, lib/callVideo.ts). */
  videoReduced: boolean;
  localStream: MediaStream | null;
  speaking: boolean;
  peers: Record<string, GroupPeer>;
  joinedAt: number | null;
  maxParticipants: number;
  /** Devices in the call that say they record it (ours included). */
  recorders: { key: string; accountId: string; name: string; me: boolean }[];
  /** The conference's rule (null: an ordinary group call, nobody records). */
  recordingRule: RecordingRule | null;
  /** Whether the call is kept out of captures, and who cannot. */
  privacy: GroupPrivacy;
  /** People who ask us, the conference's organiser, to keep it out of captures. */
  captureRequests: { accountId: string; name: string }[];
  /** Names of those who record and wait for us to agree. */
  consentTo: string[];
  /** Peers our recording has (they agreed). */
  recorded: string[];
  /** The rule lets us record. */
  canRecord: boolean;
  /** Our own recording in progress. */
  recording: { mode: RecordingMode; startedAt: number } | null;
  /** Our recording is starting or being saved. */
  recordingBusy: boolean;
  /** Our hand is raised, since; null: down. */
  hand: number | null;
  /** We have spoken a while with our hand up: "Lower your hand?". */
  lowerHandAsk: boolean;
  /** We are a group admin: we may remove someone from the call. */
  canRemove: boolean;
  layout: GroupCallLayout;
  /** The tile shown large, whatever speaks (a peer's key or ME); null: none. */
  pinned: string | null;
  /** The peer the speaker view shows large (switched with some delay, lib/callReactions.ts). */
  activeSpeaker: string | null;
  /** A large call through the media server. */
  sfu: boolean;
  /** How loud we hear someone (by account; absent: as they are). Only here, for this call. */
  volumes: Record<string, PeerVolume>;
}

/** `level` 0-1; `muted`: "mute for me". */
export interface PeerVolume {
  level: number;
  muted: boolean;
}

interface GroupCallStore {
  call: GroupCallUi | null;
  /** Calls in progress by conversation (for the "Join" banner). */
  ongoing: Record<string, GroupCallInfo>;
}

export const useGroupCall = create<GroupCallStore>(() => ({ call: null, ongoing: {} }));

const setCall = (patch: Partial<GroupCallUi>) =>
  useGroupCall.setState((s) => (s.call ? { call: { ...s.call, ...patch } } : s));

const setPeer = (key: string, patch: Partial<GroupPeer>) =>
  useGroupCall.setState((s) => {
    const peer = s.call?.peers[key];
    if (!s.call || !peer) return s;
    return { call: { ...s.call, peers: { ...s.call.peers, [key]: { ...peer, ...patch } } } };
  });

/** This device is in (or ringing for) a group call. */
export function inGroupCall(): boolean {
  return useGroupCall.getState().call !== null;
}

// --- non-reactive session state -------------------------------------------------------

interface Pair {
  key: string;
  accountId: string;
  deviceId: number;
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  remoteIce: RTCIceCandidateInit[];
  remoteIceCount: number;
  localIce: RTCIceCandidateInit[];
  iceTimer: number;
  disconnectTimer: number;
  restartTimer: number;
  /** Remote candidates wait (a restart's new description is not set yet). */
  holdIce: boolean;
  lastRestart: number;
  /** We make the offer of this pair. */
  offerer: boolean;
  relay: boolean;
  /** The other side shows a camera turned on during a voice call (its offer / answer said so). */
  camera: boolean;
  meter: QualityMeter;
  /** The voice's bitrate to this peer, lowered while the connection is weak. */
  audioRate: AudioBitrate;
  /** The step of the video we send to this peer (lib/callVideo.ts). */
  video: VideoAdapter;
  /** The connection in use goes through the TURN relay (from the stats). */
  relayed: boolean;
}

interface Session {
  conversationId: string;
  callId: string;
  me: { accountId: string; deviceId: number } | null;
  stream: MediaStream | null;
  /** Our screen while we share it. */
  screen: MediaStream | null;
  servers: RTCIceServer[] | null;
  pairs: Map<string, Pair>;
  retries: Map<string, number>;
  heartbeat: number;
  stats: number;
  quality: number;
  stopSound: (() => void) | null;
  ended: boolean;
  /** Ends the window's protection of a call without captures. */
  unprotect: (() => void) | null;
  /** The core was asked, as we entered, for a call without captures. */
  asked: boolean;
  fx: CallVoiceFx;
  /** Our recording of this call, while it runs. */
  rec: { mix: CallMix; writer: PartWriter; conversationId: string } | null;
  /** Our recent reactions (the core's limit, applied before sending). */
  reactionTimes: number[];
  /** Who has been speaking since when (speaker view, the hand hint). */
  speakers: SpeakingTracker;
  /** "Lower your hand?" was asked for the hand that is up now. */
  handAsked: boolean;
  /** The output everyone's voice plays on (null: the system's default). */
  speaker: string | null;
  /** Large call: the media server connection and the keys. */
  sfu: SfuState | null;
}

interface SfuState {
  crypto: FrameCrypto;
  link: SfuLink | null;
  /** Our tag on the media server (from the core). */
  tag: string;
  /** Tag -> peer key, from the participant list. */
  byTag: Map<string, string>;
  /** What arrived per tag (it may arrive before the participant list names the tag). */
  streams: Map<string, MediaStream>;
  /** Voice of each tag. */
  audios: Map<string, HTMLAudioElement>;
  /** Received track id -> tag (who speaks, from the stats). */
  tracks: Map<string, string>;
  /** Tiles shown now: peer key -> height in device pixels. */
  view: Record<string, number>;
  switchTimer: number;
  retries: number;
  reconnectTimer: number;
}

let session: Session | null = null;

const keyOf = (accountId: string, deviceId: number) => `${accountId}:${deviceId}`;

/** Same rule as the core: the smaller (account, device) offers. */
export function isOfferer(a: { accountId: string; deviceId: number }, b: { accountId: string; deviceId: number }): boolean {
  if (a.accountId !== b.accountId) return a.accountId < b.accountId;
  return a.deviceId < b.deviceId;
}

function peerName(accountId: string, conversationId: string): { name: string; avatar: string | null } {
  const app = getApp();
  const member = app.groups[conversationId]?.members.find((m) => m.account_id === accountId);
  const contact = app.contacts[accountId];
  if (member?.is_me || accountId === app.appState?.account?.account_id) {
    return { name: i18n.t("common.you"), avatar: app.profile?.avatar_path ?? null };
  }
  return {
    name: contact?.display_name ?? member?.display_name ?? "",
    avatar: contact?.avatar_path ?? member?.avatar_path ?? null,
  };
}

function signal(pair: Pair, kind: GroupCallPairKind, data?: unknown) {
  const s = session;
  if (!s) return Promise.resolve();
  return api
    .groupCallSignal({
      conversation_id: s.conversationId,
      call_id: s.callId,
      account_id: pair.accountId,
      device_id: pair.deviceId,
      kind,
      data: data ?? null,
    })
    .catch((e: unknown) => console.warn(`group call signal ${kind} failed`, e));
}

function flushLocalIce(pair: Pair) {
  if (pair.localIce.length === 0) return;
  void signal(pair, "ice", { candidates: pair.localIce.splice(0) });
}

function closePair(pair: Pair) {
  window.clearTimeout(pair.iceTimer);
  window.clearTimeout(pair.disconnectTimer);
  window.clearTimeout(pair.restartTimer);
  pair.pc.onicecandidate = null;
  pair.pc.ontrack = null;
  pair.pc.onconnectionstatechange = null;
  pair.pc.close();
  pair.audio.srcObject = null;
  session?.pairs.delete(pair.key);
}

function newPair(accountId: string, deviceId: number, relay: boolean): Pair | null {
  const s = session;
  if (!s?.stream || !s.servers || !s.me) return null;
  const key = keyOf(accountId, deviceId);
  // Pairs with people who are not our contacts, and every pair with our relay-only setting on,
  // go through the relay only (no IP address leak), like one-to-one calls, whatever the
  // setting says. Without a TURN server a stranger's pair does not connect (the core sends
  // relay candidates only to them; relay-only calls are refused in `enter`).
  let iceTransportPolicy: RTCIceTransportPolicy = "all";
  if (relay || relayOnly()) {
    if (hasTurn(s.servers)) iceTransportPolicy = "relay";
    else console.warn("group call: relay-only requested but no TURN server is configured");
  }
  const pc = new RTCPeerConnection({ iceServers: s.servers, iceTransportPolicy });
  const offerer = isOfferer(s.me, { accountId, deviceId });
  for (const track of s.stream.getAudioTracks()) pc.addTrack(s.fx.outgoing(track), s.stream);
  // The video section carries our screen while we share it, else our camera. Without either
  // it is still there (the offerer creates it here, the other side opens its half in
  // `openVideoSection`): it receives the others' video and can carry a screen later.
  const video = s.screen?.getVideoTracks()[0] ?? s.stream.getVideoTracks()[0];
  if (video) pc.addTrack(video, s.stream);
  // Named after our stream, so that what we send on it later reaches the other side in the
  // stream of our voice (a phone shows only video that comes in a stream).
  else if (offerer) pc.addTransceiver("video", { direction: "sendrecv", streams: [s.stream] });
  const audio = new Audio();
  audio.autoplay = true;
  void applySpeaker(audio, s.speaker);
  applyVolume(audio, accountId);
  const pair: Pair = {
    key,
    accountId,
    deviceId,
    pc,
    audio,
    remoteIce: [],
    remoteIceCount: 0,
    localIce: [],
    iceTimer: 0,
    disconnectTimer: 0,
    restartTimer: 0,
    holdIce: false,
    lastRestart: 0,
    offerer,
    relay,
    camera: false,
    meter: new QualityMeter(),
    audioRate: new AudioBitrate(),
    video: new VideoAdapter(),
    relayed: false,
  };
  pc.onicecandidate = (e) => {
    if (!e.candidate || session !== s || s.pairs.get(key) !== pair) return;
    const c = e.candidate.toJSON();
    // Defense in depth: with the relay policy WebRTC gathers nothing else.
    if (iceTransportPolicy === "relay" && !relayCandidate(c)) return;
    pair.localIce.push(c);
    window.clearTimeout(pair.iceTimer);
    pair.iceTimer = window.setTimeout(() => flushLocalIce(pair), ICE_BATCH_MS);
  };
  pc.ontrack = (e) => {
    if (session !== s || s.pairs.get(key) !== pair) return;
    const remote = e.streams[0] ?? new MediaStream([e.track]);
    // The voice plays through the hidden element. A video section without a stream of its own
    // (nothing was sent on it at first) must not take the voice's place there.
    if (audio.srcObject !== remote && remote.getAudioTracks().length > 0) {
      audio.srcObject = remote;
      void audio.play().catch((err: unknown) => console.warn("group call audio playback", err));
    }
    if (e.track.kind === "video" || remote.getVideoTracks().length > 0 || !useGroupCall.getState().call?.peers[key]?.stream) {
      setPeer(key, { stream: remote });
    }
  };
  pc.onconnectionstatechange = () => {
    if (session !== s || s.pairs.get(key) !== pair) return;
    const state = pc.connectionState;
    if (state === "connected") {
      window.clearTimeout(pair.disconnectTimer);
      pair.disconnectTimer = 0;
      window.clearTimeout(pair.restartTimer);
      pair.restartTimer = 0;
      setPeer(key, { connected: true, reconnecting: false });
      void prioritizeAudio(pc, capsOf(pair), { step: pair.video.step });
      // A one-to-one call with this person that is being moved here is over now.
      callMovedTo(s.conversationId, accountId);
    } else if (state === "disconnected" || state === "failed") {
      // An ICE restart first (the offerer makes it, the other side waits for it); the pair is
      // rebuilt if it is still down after the grace period.
      const was = useGroupCall.getState().call?.peers[key];
      setPeer(key, { connected: false, reconnecting: !!(was?.connected || was?.reconnecting) });
      if (!pair.disconnectTimer) pair.disconnectTimer = window.setTimeout(() => rebuildPair(pair), DISCONNECT_GRACE_MS);
      if (pair.offerer) {
        window.clearTimeout(pair.restartTimer);
        pair.restartTimer = window.setTimeout(() => void restartPair(pair), state === "failed" ? 0 : RESTART_DELAY_MS);
      }
    }
  };
  s.pairs.set(key, pair);
  const { name, avatar } = peerName(accountId, s.conversationId);
  useGroupCall.setState((st) =>
    st.call
      ? {
          call: {
            ...st.call,
            peers: {
              ...st.call.peers,
              [key]: {
                key,
                accountId,
                deviceId,
                name,
                avatar,
                stream: null,
                cameraOn: st.call.peers[key]?.cameraOn ?? st.call.video,
                screenOn: st.call.peers[key]?.screenOn ?? false,
                connected: false,
                speaking: false,
                hand: st.call.peers[key]?.hand ?? null,
              },
            },
          },
        }
      : st,
  );
  return pair;
}

/** ICE restart of a pair that went down, on the same peer connection (offerer side): an offer
 *  marked `restart`, answered in place by the other side. Retried while the pair stays down. */
async function restartPair(pair: Pair) {
  pair.restartTimer = 0;
  const s = session;
  if (!s || s.pairs.get(pair.key) !== pair || !pair.offerer || !pair.pc.remoteDescription) return;
  if (pair.pc.connectionState === "connected") return;
  const wait = pair.lastRestart + RESTART_EVERY_MS - Date.now();
  if (wait > 0) {
    pair.restartTimer = window.setTimeout(() => void restartPair(pair), wait);
    return;
  }
  pair.lastRestart = Date.now();
  try {
    preferVideoCodecs(pair.pc);
    const offer = tuned(await pair.pc.createOffer({ iceRestart: true }));
    if (session !== s || s.pairs.get(pair.key) !== pair) return;
    await pair.pc.setLocalDescription(offer);
    if (session !== s || s.pairs.get(pair.key) !== pair) return;
    pair.holdIce = true;
    pair.remoteIce = [];
    pair.remoteIceCount = 0;
    await signal(pair, "offer", { sdp: offer.sdp, video: useGroupCall.getState().call?.video ?? false, restart: true, caps: CALL_CAPS });
  } catch (e) {
    console.warn("group call: ICE restart failed", e);
  }
  if (session === s && s.pairs.get(pair.key) === pair && pair.disconnectTimer) {
    window.clearTimeout(pair.restartTimer);
    pair.restartTimer = window.setTimeout(() => void restartPair(pair), RESTART_EVERY_MS);
  }
}

/** Answers an ICE restart offer on the existing peer connection; false if it could not be
 *  applied (the caller then replaces the pair). */
async function answerRestart(s: Session, pair: Pair, sdp: string): Promise<boolean> {
  // The offerer restarts at most every RESTART_EVERY_MS: anything faster is not ours.
  if (Date.now() - pair.lastRestart < 4_000) return true;
  pair.lastRestart = Date.now();
  pair.holdIce = true;
  pair.remoteIce = [];
  pair.remoteIceCount = 0;
  try {
    await pair.pc.setRemoteDescription({ type: "offer", sdp });
    preferVideoCodecs(pair.pc);
    const answer = tuned(await pair.pc.createAnswer());
    if (session !== s || s.pairs.get(pair.key) !== pair) return true;
    await pair.pc.setLocalDescription(answer);
    if (session !== s || s.pairs.get(pair.key) !== pair) return true;
    pair.holdIce = false;
    await signal(pair, "answer", { sdp: answer.sdp });
  } catch (e) {
    console.warn("group call: restart offer rejected", e);
    pair.holdIce = false;
    return false;
  }
  await applyRemoteIce(pair);
  flushLocalIce(pair);
  return true;
}

/** A failed pair starts over: the offerer offers again (a few times at most); the other side
 * asks it to. */
function rebuildPair(pair: Pair) {
  const s = session;
  if (!s || s.pairs.get(pair.key) !== pair) return;
  closePair(pair);
  setPeer(pair.key, { connected: false, stream: null });
  if (!pair.offerer) {
    void signal(pair, "hangup", { reason: "restart" });
    return;
  }
  reoffer(s, pair);
}

function reoffer(s: Session, pair: Pair) {
  const retries = s.retries.get(pair.key) ?? 0;
  if (retries >= MAX_PAIR_RETRIES) return;
  s.retries.set(pair.key, retries + 1);
  window.setTimeout(() => {
    if (session !== s || s.pairs.has(pair.key)) return;
    const next = newPair(pair.accountId, pair.deviceId, pair.relay);
    if (next) void makeOffer(next);
  }, 1500);
}

/** The transceiver of the pair's video section, if it has one. */
function videoSection(pair: Pair): RTCRtpTransceiver | undefined {
  return pair.pc.getTransceivers().find((t) => t.receiver.track.kind === "video");
}

/** Answering side, after the offer is set: a video section we send nothing on yet is opened
 *  for sending, so that our screen can go out on it later without a new offer. */
function openVideoSection(pair: Pair) {
  const tx = videoSection(pair);
  if (tx && !tx.sender.track && (tx.direction === "recvonly" || tx.direction === "inactive")) {
    tx.direction = "sendrecv";
    // In our stream, as on the offering side (see newPair); older webviews lack setStreams.
    const stream = session?.stream;
    if (stream && typeof tx.sender.setStreams === "function") tx.sender.setStreams(stream);
  }
}

/** What our video is, for a pair that just came up (the defaults are: camera on in a video
 *  call, no screen). */
function announceMedia(pair: Pair) {
  const call = useGroupCall.getState().call;
  if (!call) return;
  if (call.video && !call.cameraOn) void signal(pair, "media", { camera: false });
  // A camera turned on in a voice call, for someone who joined afterwards.
  if (!call.video && call.cameraOn) void signal(pair, "media", { camera: true });
  if (call.screenOn) void signal(pair, "media", { screen: true });
}

async function makeOffer(pair: Pair) {
  const s = session;
  preferVideoCodecs(pair.pc);
  const offer = tuned(await pair.pc.createOffer());
  await pair.pc.setLocalDescription(offer);
  if (session !== s || s?.pairs.get(pair.key) !== pair) return;
  await signal(pair, "offer", { sdp: offer.sdp, video: useGroupCall.getState().call?.video ?? false, caps: CALL_CAPS });
  announceMedia(pair);
}

async function applyRemoteIce(pair: Pair) {
  if (!pair.pc.remoteDescription || pair.holdIce) return;
  for (const c of pair.remoteIce.splice(0)) {
    await pair.pc.addIceCandidate(c).catch((e: unknown) => console.warn("bad ICE candidate", e));
  }
}

/** Brings the peer connections in line with the participant list from the core. */
function syncParticipants(info: GroupCallInfo) {
  const s = session;
  if (!s || !s.stream || info.call_id !== s.callId) return;
  const me = info.participants.find((p) => p.me);
  if (me) s.me = { accountId: me.account_id, deviceId: me.device_id };
  if (!s.me) return;
  if (s.sfu) {
    syncSfuParticipants(s, info);
    return;
  }
  const present = new Set<string>();
  for (const p of info.participants) {
    if (p.me) continue;
    const key = keyOf(p.account_id, p.device_id);
    present.add(key);
    if (s.pairs.has(key)) continue;
    // Only the offerer opens the pair; the other side waits for its offer.
    if (isOfferer(s.me, { accountId: p.account_id, deviceId: p.device_id })) {
      const pair = newPair(p.account_id, p.device_id, p.relay);
      if (pair) void makeOffer(pair);
    }
  }
  for (const pair of [...s.pairs.values()]) {
    if (!present.has(pair.key)) closePair(pair);
  }
  useGroupCall.setState((st) => {
    if (!st.call) return st;
    const peers = Object.fromEntries(Object.entries(st.call.peers).filter(([k]) => present.has(k)));
    // Tiles for everyone in the call, also before their connection is up.
    for (const p of info.participants) {
      const key = keyOf(p.account_id, p.device_id);
      if (p.me || peers[key]) continue;
      const { name, avatar } = peerName(p.account_id, info.conversation_id);
      peers[key] = { key, accountId: p.account_id, deviceId: p.device_id, name, avatar, stream: null, cameraOn: info.video, screenOn: false, connected: false, speaking: false, hand: null };
    }
    // A pinned tile that left is not pinned anymore.
    const pinned = st.call.pinned !== null && st.call.pinned !== ME && !peers[st.call.pinned] ? null : st.call.pinned;
    return { call: { ...st.call, peers, pinned } };
  });
}

/** Raised hands from the core's participant list; says once when someone else raises one.
 *  `quiet`: hands that were up before we joined are not announced. */
function applyHands(info: GroupCallInfo, quiet = false) {
  const call = useGroupCall.getState().call;
  if (!call || info.call_id !== call.callId) return;
  const hands = new Map<string, number>();
  let mine: number | null = null;
  for (const p of info.participants) {
    if (typeof p.hand !== "number") continue;
    if (p.me) mine = p.hand;
    else hands.set(keyOf(p.account_id, p.device_id), p.hand);
  }
  const canRemove = info.can_remove ?? false;
  const raised: string[] = [];
  useGroupCall.setState((st) => {
    if (!st.call) return st;
    let changed = st.call.hand !== mine || st.call.canRemove !== canRemove;
    const peers = { ...st.call.peers };
    for (const [k, p] of Object.entries(peers)) {
      const hand = hands.get(k) ?? null;
      if (p.hand === hand) continue;
      if (hand !== null && p.hand === null) raised.push(p.name || i18n.t("common.someone"));
      peers[k] = { ...p, hand };
      changed = true;
    }
    if (!changed) return st;
    return { call: { ...st.call, peers, hand: mine, canRemove, lowerHandAsk: mine === null ? false : st.call.lowerHandAsk } };
  });
  if (mine === null && session) session.handAsked = false;
  if (quiet || call.phase !== "active") return;
  for (const name of raised) notifications.show({ message: `✋ ${i18n.t("groupCall.handRaised", { name })}` });
}

function stopSound() {
  session?.stopSound?.();
  if (session) session.stopSound = null;
}

function cleanup() {
  const s = session;
  if (!s) return;
  s.ended = true;
  stopSound();
  // A recording in progress is closed and kept (its last piece is taken before the tracks stop).
  if (s.rec) {
    const rec = s.rec;
    s.rec = null;
    void finishRecording(rec, false);
  }
  window.clearInterval(s.heartbeat);
  window.clearInterval(s.stats);
  window.clearInterval(s.quality);
  for (const pair of [...s.pairs.values()]) closePair(pair);
  closeSfu(s);
  s.fx.stop();
  s.stream?.getTracks().forEach((t) => t.stop());
  s.screen?.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
  s.screen = null;
  session = null;
  s.unprotect?.();
  s.unprotect = null;
  clearReactions();
  useGroupCall.setState({ call: null });
}

function newSession(conversationId: string, callId: string): Session {
  watchDevices();
  const s: Session = {
    conversationId,
    callId,
    me: null,
    stream: null,
    screen: null,
    servers: null,
    pairs: new Map(),
    retries: new Map(),
    heartbeat: 0,
    stats: 0,
    quality: 0,
    stopSound: null,
    ended: false,
    unprotect: null,
    asked: false,
    rec: null,
    reactionTimes: [],
    speakers: new SpeakingTracker(),
    handAsked: false,
    speaker: useDevicePrefs.getState().speaker,
    sfu: null,
    fx: new CallVoiceFx(
      () => s.stream?.getAudioTracks()[0],
      () => [...[...s.pairs.values()].flatMap((p) => audioSenders(p.pc)), ...(s.sfu?.link ? [s.sfu.link.audio] : [])],
    ),
  };
  return s;
}

function uiFor(info: GroupCallInfo, phase: GroupCallUi["phase"]): GroupCallUi {
  const conv = getApp().conversations[info.conversation_id];
  return {
    conversationId: info.conversation_id,
    groupId: info.group_id,
    callId: info.call_id,
    title: conv?.title ?? "",
    avatar: conv?.avatar_path ?? null,
    video: info.video,
    phase,
    startedBy: info.started_by,
    muted: false,
    voiceEffect: "none",
    denoise: false,
    cameraOn: info.video,
    cameraStarting: false,
    screenOn: false,
    videoReduced: false,
    localStream: null,
    speaking: false,
    peers: {},
    joinedAt: null,
    maxParticipants: info.max_participants,
    recorders: recordersOf(info),
    privacy: privacyOf(NO_GROUP_PRIVACY, info),
    captureRequests: [],
    consentTo: [],
    recorded: [],
    recordingRule: info.recording_rule ?? null,
    canRecord: info.can_record ?? false,
    recording: null,
    recordingBusy: false,
    hand: null,
    lowerHandAsk: false,
    canRemove: info.can_remove ?? false,
    layout: savedLayout(),
    pinned: null,
    activeSpeaker: null,
    volumes: {},
    sfu: info.sfu ?? false,
  };
}

const LAYOUT_KEY = "chatapp-group-call-layout";

function savedLayout(): GroupCallLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "speaker" ? "speaker" : "grid";
  } catch {
    return "grid";
  }
}

/** Who says they record, from the core's participant list. */
export function recordersOf(info: GroupCallInfo): GroupCallUi["recorders"] {
  return info.participants
    .filter((p) => p.recording)
    .map((p) => ({ key: keyOf(p.account_id, p.device_id), accountId: p.account_id, me: p.me, name: peerName(p.account_id, info.conversation_id).name }));
}

const privacyOf = (now: GroupPrivacy, info: GroupCallInfo) => groupPrivacyOf(now, info, (id) => peerName(id, info.conversation_id).name);

/** Where the call stands with captures. Once it is kept out of them, the window stays protected
 *  until the call ends, whatever "Block screenshots" says, and our recording stops. */
function setPrivacy(privacy: GroupPrivacy) {
  const s = session;
  if (!s || !useGroupCall.getState().call) return;
  setCall({ privacy });
  if (!privacy.protected) {
    // "Always ask" in a conference: held while we entered, but it is the organiser's to say.
    s.unprotect?.();
    s.unprotect = null;
    return;
  }
  s.unprotect ??= holdScreenProtection();
  if (s.rec) void stopGroupRecording();
}

function applyPrivacy(info: GroupCallInfo) {
  const call = useGroupCall.getState().call;
  if (call) setPrivacy(privacyOf(call.privacy, info));
}

/** Entering a call: "always ask", or what the one-to-one call that continues here was. */
function bringPrivacy(moving?: boolean) {
  const call = useGroupCall.getState().call;
  if (!call) return;
  const from = moving ? useCall.getState().call?.privacy : undefined;
  const askedByMe = call.privacy.askedByMe || alwaysAsk() || (from?.asked_by_me ?? false);
  setPrivacy({ ...call.privacy, askedByMe, protected: call.privacy.protected || askedByMe || (!!from && isProtected(from)) });
}

/** What the core is told as we enter: what is asked by then. */
function privacyRequest(): GroupCallPrivacyRequest {
  const p = useGroupCall.getState().call?.privacy;
  const ask = p?.askedByMe ?? false;
  if (session) session.asked = ask;
  return { can: saysNoCapture(p?.protected ?? false), ask, carry: p?.protected ?? false, consent: true };
}

/** Asks that the call is kept out of captures by everyone in it (a conference: asks its
 *  organiser, unless that is us). */
export function protectGroupCall() {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase === "incoming" || call.privacy.askedByMe) return;
  if (call.phase === "active" && !call.privacy.decides) {
    if (call.privacy.asking) return;
    setPrivacy({ ...call.privacy, asking: true });
    callAction(s, "protect", { on: true }).catch((e: unknown) => {
      console.warn("group call: ask the organiser", e);
      const now = useGroupCall.getState().call?.privacy;
      if (session !== s || !now) return;
      setPrivacy({ ...now, asking: false });
      // They said no a moment ago.
      notifications.show({ message: i18n.t(parseError(e).code === "rate_limited" ? "call.noCapture.declined" : "errors.title") });
    });
    return;
  }
  setPrivacy({ ...call.privacy, protected: true, askedByMe: true });
  // While we are still entering, `enter` tells the core.
  if (call.phase === "active") sendProtect(s);
}

function sendProtect(s: Session) {
  callAction(s, "protect", { on: true }).catch((e: unknown) => console.warn("group call: protect", e));
}

/** The organiser's answer to a participant who asks for a conference without captures. */
export function answerCaptureRequest(accountId: string, allow: boolean) {
  const s = session;
  if (!s || s.ended) return;
  if (allow) return protectGroupCall();
  callAction(s, "protect", { decline: true }, accountId).catch((e: unknown) => {
    console.warn("group call: decline", e);
    notifications.show({ color: "red", message: i18n.t("errors.title") });
  });
}

/** We agree to be recorded: the core tells whoever records, and our microphone is back. */
export function agreeToRecording() {
  const s = session;
  if (!s || s.ended) return;
  callAction(s, "consent", { agree: true }).catch((e: unknown) => {
    console.warn("group call: agree", e);
    notifications.show({ color: "red", message: i18n.t("errors.title") });
  });
}

/** Our microphone, camera and screen send what the buttons say, and nothing while someone
 *  records and we have not agreed. */
function syncTracks(s: Session) {
  const call = useGroupCall.getState().call;
  if (!call || session !== s) return;
  const held = call.consentTo.length > 0;
  s.stream?.getAudioTracks().forEach((t) => (t.enabled = !held && !call.muted));
  s.stream?.getVideoTracks().forEach((t) => (t.enabled = !held && call.cameraOn));
  s.screen?.getTracks().forEach((t) => (t.enabled = !held));
}

/** Recordings that wait for us, requests that wait for us, and who agreed to ours. */
function applyConsent(info: GroupCallInfo) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call) return;
  const nameOf = (id: string) => peerName(id, info.conversation_id).name || i18n.t("common.someone");
  const consentTo = (info.consent_to ?? []).map(nameOf);
  setCall({
    consentTo,
    captureRequests: (info.capture_requests ?? []).map((accountId) => ({ accountId, name: nameOf(accountId) })),
    recorded: info.participants.filter((p) => p.recorded).map((p) => keyOf(p.account_id, p.device_id)),
  });
  syncTracks(s);
  if (consentTo.length > 0 && call.consentTo.length === 0 && !document.hasFocus()) {
    void showNotification(getAppearance().notifPreview ? call.title : BRAND_NAME, i18n.t("recording.wants", { name: consentTo[0] }));
  }
}

/** Keeps "who records" current and says once when someone else starts. */
function applyRecorders(info: GroupCallInfo) {
  const call = useGroupCall.getState().call;
  if (!call) return;
  const next = recordersOf(info);
  const before = new Set(call.recorders.map((r) => r.key));
  const same = next.length === call.recorders.length && next.every((r) => before.has(r.key));
  const canRecord = info.can_record ?? false;
  const recordingRule = info.recording_rule ?? null;
  if (same && canRecord === call.canRecord && recordingRule === call.recordingRule) return;
  setCall({ recorders: next, canRecord, recordingRule });
  if (call.phase !== "active") return;
  for (const r of next) {
    // Who waits for us to agree is asked about on the call screen.
    if (!r.me && !before.has(r.key) && !info.consent_to?.includes(r.accountId)) {
      notifications.show({ color: "red", autoClose: 8000, message: i18n.t("recording.peerStarted", { name: r.name }) });
    }
  }
}

const QUALITY_MS = 2_000;

/** The bitrate limits towards one peer (each peer gets its own copy of what we send): the
 *  voice under congestion, "use less data for calls" and the relay, like one-to-one calls. */
function capsOf(pair: Pair): SenderCaps {
  return { audio: pair.audioRate.bitrate, total: peerBitrateCap(lowData(), onCellular(), pair.relay || relayOnly() || pair.relayed) };
}

/** Every QUALITY_MS: each connected peer's quality adjusts the bitrates sent to it, and the
 *  resolution / frame rate of the video it gets from us (each pair on its own: one weak
 *  connection does not lower what the others see). A changed setting or network counts at the
 *  next check too. */
async function checkQuality(s: Session) {
  // Large call: one connection; the media server adapts what each receiver gets.
  if (s.sfu) {
    await s.sfu.link?.setLowData(sfuLowData());
    return;
  }
  let reduced = false;
  for (const pair of [...s.pairs.values()]) {
    if (session !== s || pair.pc.connectionState !== "connected") continue;
    try {
      const q = await pair.meter.sample(pair.pc);
      pair.relayed = q.relayed;
      pair.audioRate.update(q.level);
      const caps = capsOf(pair);
      const call = useGroupCall.getState().call;
      if (call && (call.cameraOn || call.screenOn)) pair.video.update(q, videoBudget(caps));
      else pair.video.idle();
      reduced ||= !!call && (call.cameraOn || call.screenOn) && pair.video.reduced;
      await prioritizeAudio(pair.pc, caps, { step: pair.video.step });
    } catch {
      // Closed meanwhile.
    }
  }
  const call = useGroupCall.getState().call;
  if (session === s && call && call.videoReduced !== reduced) setCall({ videoReduced: reduced });
}

/** Audio levels from the stats: who is speaking right now. */
async function pollSpeaking(s: Session) {
  const call = useGroupCall.getState().call;
  if (!call || session !== s) return;
  const speaking: Record<string, boolean> = {};
  let me = false;
  const conns: { pc: RTCPeerConnection; key: (r: { trackIdentifier?: string }) => string | undefined }[] = [...s.pairs.values()].map((pair) => ({
    pc: pair.pc,
    key: () => pair.key,
  }));
  const sfu = s.sfu;
  if (sfu?.link) conns.push({ pc: sfu.link.pc, key: (r) => sfu.byTag.get(sfu.tracks.get(r.trackIdentifier ?? "") ?? "") });
  for (const c of conns) {
    try {
      const stats = await c.pc.getStats();
      stats.forEach((r: RTCStats & { kind?: string; audioLevel?: number; trackIdentifier?: string }) => {
        if (r.kind !== "audio" || typeof r.audioLevel !== "number") return;
        const key = r.type === "inbound-rtp" ? c.key(r) : undefined;
        if (key) speaking[key] = (speaking[key] ?? false) || r.audioLevel > SPEAKING_LEVEL;
        if (r.type === "media-source" && r.audioLevel > SPEAKING_LEVEL) me = true;
      });
    } catch {
      // Closed meanwhile.
    }
  }
  if (session !== s) return;
  const now = Date.now();
  const talking = Object.keys(speaking).filter((k) => speaking[k]);
  if (me && !call.muted) talking.push(ME);
  s.speakers.update(talking, now);
  // Speaking a while with our hand up: the hand was probably for this.
  let ask = false;
  if (call.hand !== null && !s.handAsked && s.speakers.streak(ME, now) >= LOWER_HAND_AFTER_MS) {
    s.handAsked = true;
    ask = true;
  }
  useGroupCall.setState((st) => {
    if (!st.call) return st;
    let changed = st.call.speaking !== (me && !st.call.muted) || ask;
    const peers = { ...st.call.peers };
    for (const [k, p] of Object.entries(peers)) {
      const on = speaking[k] ?? false;
      if (p.speaking !== on) {
        peers[k] = { ...p, speaking: on };
        changed = true;
      }
    }
    const activeSpeaker = nextSpeaker(st.call.activeSpeaker, s.speakers, new Set(Object.keys(peers)), now);
    if (activeSpeaker !== st.call.activeSpeaker) changed = true;
    if (!changed) return st;
    return { call: { ...st.call, peers, speaking: me && !st.call.muted, activeSpeaker, lowerHandAsk: ask || st.call.lowerHandAsk } };
  });
}

/** Microphone (and camera), ICE servers, then into the call through the core. */
async function enter(s: Session, conversationId: string, video: boolean, join: () => Promise<GroupCallInfo>, muted = false) {
  const stream = await localMedia(video);
  if (session !== s) {
    stream?.getTracks().forEach((t) => t.stop());
    return;
  }
  if (!stream) {
    cleanup();
    return;
  }
  s.stream = stream;
  // Muted on the pre-join screen (features/calls/PreJoin.tsx): we come in muted.
  if (muted) {
    stream.getAudioTracks().forEach((t) => (t.enabled = false));
    setCall({ muted: true });
  }
  // The noise reduction setting applies from the start (before any peer connection).
  if (useCallAudioPrefs.getState().denoise) await setGroupVoiceEffect({ denoise: true });
  setCall({ localStream: stream, cameraOn: stream.getVideoTracks().length > 0 });
  s.servers = await iceServers();
  if (session !== s) return;
  if (relayOnly() && !hasTurn(s.servers)) {
    // Relay-only calls never fall back to a direct connection.
    notifications.show({ color: "red", message: i18n.t("call.relayUnavailable") });
    cleanup();
    return;
  }
  let info: GroupCallInfo;
  try {
    info = await join();
  } catch (e) {
    console.warn("group call join failed", e);
    // A conference that is not open yet (or was cancelled) says so.
    const code = parseError(e).code;
    const known = code === "conference_not_open" || code === "conference_cancelled" || code === "call_link_ended";
    const large = useGroupCall.getState().ongoing[conversationId]?.sfu && !frameEncryptionSupported();
    notifications.show({ color: "red", message: i18n.t(large ? "groupCall.large.unsupported" : known ? `errors.${code}` : "groupCall.joinFailed") });
    cleanup();
    return;
  }
  if (session !== s) {
    void api.groupCallLeave({ conversation_id: conversationId }).catch(() => undefined);
    return;
  }
  s.callId = info.call_id;
  setCall({
    callId: info.call_id,
    phase: "active",
    joinedAt: Date.now(),
    startedBy: info.started_by,
    // Someone may be recording already: shown from the first moment.
    recorders: recordersOf(info),
    recordingRule: info.recording_rule ?? null,
    canRecord: info.can_record ?? false,
  });
  // Asked while the core was letting us in.
  if (useGroupCall.getState().call?.privacy.askedByMe && !s.asked) sendProtect(s);
  applyPrivacy(info);
  // Before anyone hears us.
  applyConsent(info);
  useGroupCall.setState((st) => ({ ongoing: { ...st.ongoing, [conversationId]: info } }));
  s.heartbeat = window.setInterval(() => {
    void api.groupCallHeartbeat({ conversation_id: conversationId }).catch(() => undefined);
  }, HEARTBEAT_MS);
  s.stats = window.setInterval(() => void pollSpeaking(s), STATS_MS);
  s.quality = window.setInterval(() => void checkQuality(s), QUALITY_MS);
  if (info.sfu) {
    setCall({ sfu: true, maxParticipants: info.max_participants });
    if (!(await startSfu(s, info))) return;
  }
  syncParticipants(info);
  applyHands(info, true);
  // A crowded call: one more open microphone is mostly noise.
  const others = info.participants.filter((p) => !p.me).length;
  if (info.auto_mute_from && others >= info.auto_mute_from && !useGroupCall.getState().call?.muted) {
    toggleGroupMute();
    notifications.show({ message: i18n.t("groupCall.autoMuted") });
  }
}

// --- large calls (media server) -------------------------------------------------------------

/** "Use less data for calls" applies now (always, or on a cellular network). */
function sfuLowData(): boolean {
  const l = lowData();
  return l === "always" || (l === "mobile" && onCellular());
}

/** Our video for the media server: the screen while we share it, else the camera (if any). */
function sfuVideoTrack(s: Session): MediaStreamTrack | null {
  return s.screen?.getVideoTracks()[0] ?? s.stream?.getVideoTracks()[0] ?? null;
}

/** Frame encryption, the keys we have, then the connection to the media server. False when
 *  that failed (the call was left). */
async function startSfu(s: Session, info: GroupCallInfo): Promise<boolean> {
  let crypto: FrameCrypto;
  try {
    crypto = new FrameCrypto();
  } catch (e) {
    console.warn("frame encryption unavailable", e);
    notifications.show({ color: "orange", autoClose: 12_000, message: i18n.t("groupCall.large.unsupported") });
    void leaveGroupCall();
    return false;
  }
  s.sfu = { crypto, link: null, tag: "", byTag: new Map(), streams: new Map(), audios: new Map(), tracks: new Map(), view: {}, switchTimer: 0, retries: 0, reconnectTimer: 0 };
  try {
    for (const k of await api.groupCallKeys({ conversation_id: info.conversation_id })) applyKey(s, k);
  } catch (e) {
    console.warn("sfu: keys", e);
  }
  if (session !== s) return false;
  return connectSfu(s);
}

async function connectSfu(s: Session): Promise<boolean> {
  const sfu = s.sfu;
  if (!sfu || !s.stream) return false;
  try {
    const mic = s.stream.getAudioTracks()[0];
    const conversationId = s.conversationId;
    const link = await SfuLink.connect({
      join: async (offer) => {
        const r = await api.groupCallSfuJoin({ conversation_id: conversationId, offer });
        sfu.tag = r.tag;
        return r.answer;
      },
      servers: s.servers ?? [],
      relay: relayOnly() && hasTurn(s.servers ?? []),
      stream: s.stream,
      // What the others hear: with a voice effect on, the processed voice.
      audio: mic ? s.fx.outgoing(mic) : null,
      video: sfuVideoTrack(s),
      lowData: sfuLowData(),
      crypto: sfu.crypto,
      cb: {
        onTrack: (tag, track, stream) => sfuTrack(s, tag, track, stream),
        onSpeakers: () => undefined,
        onState: (state) => sfuState(s, state),
      },
    });
    if (session !== s || s.sfu !== sfu) {
      link.close();
      return false;
    }
    sfu.link = link;
    applySfuView(s);
    return true;
  } catch (e) {
    console.warn("sfu: connect", e);
    if (session !== s || s.sfu !== sfu) return false;
    // Our previous connection is still known there for a few seconds: try again later.
    const code = parseError(e).code;
    if (code === "conflict" && sfu.retries < SFU_RETRIES) {
      sfu.retries++;
      sfu.reconnectTimer = window.setTimeout(() => void connectSfu(s), 8_000);
      return true;
    }
    const full = code === "conference_full";
    notifications.show({ color: "red", message: i18n.t(full ? "groupCall.bannerFull" : "groupCall.large.connectFailed") });
    void leaveGroupCall();
    return false;
  }
}

/** A track from the media server: the voice plays, the video goes on the sender's tile. */
function sfuTrack(s: Session, tag: string, track: MediaStreamTrack, stream: MediaStream) {
  const sfu = s.sfu;
  if (!sfu || session !== s) return;
  sfu.streams.set(tag, stream);
  sfu.tracks.set(track.id, tag);
  if (track.kind === "audio") {
    let audio = sfu.audios.get(tag);
    if (!audio) {
      audio = new Audio();
      audio.autoplay = true;
      void applySpeaker(audio, s.speaker);
      sfu.audios.set(tag, audio);
      applyVolume(audio, accountOfTag(sfu, tag));
    }
    if (audio.srcObject !== stream) {
      audio.srcObject = stream;
      void audio.play().catch((err: unknown) => console.warn("group call audio playback", err));
    }
  }
  const key = sfu.byTag.get(tag);
  if (key) setPeer(key, { stream, connected: true, reconnecting: false });
}

function sfuState(s: Session, state: "connected" | "disconnected" | "failed") {
  const sfu = s.sfu;
  if (!sfu || session !== s) return;
  window.clearTimeout(sfu.reconnectTimer);
  if (state === "connected") {
    sfu.retries = 0;
    for (const key of sfu.byTag.values()) setPeer(key, { reconnecting: false });
    return;
  }
  // "disconnected" often comes back by itself; "failed" does not.
  sfu.reconnectTimer = window.setTimeout(() => reconnectSfu(s), state === "failed" ? 0 : 10_000);
}

/** A new connection to the media server (same tag, a new token). */
function reconnectSfu(s: Session) {
  const sfu = s.sfu;
  if (!sfu || session !== s) return;
  if (sfu.retries >= SFU_RETRIES) {
    notifications.show({ color: "red", message: i18n.t("groupCall.large.connectFailed") });
    void leaveGroupCall();
    return;
  }
  sfu.retries++;
  sfu.link?.close();
  sfu.link = null;
  for (const a of sfu.audios.values()) a.srcObject = null;
  sfu.audios.clear();
  sfu.streams.clear();
  sfu.tracks.clear();
  for (const key of sfu.byTag.values()) setPeer(key, { stream: null, connected: false, reconnecting: true });
  sfu.reconnectTimer = window.setTimeout(() => void connectSfu(s), 1_500);
}

function closeSfu(s: Session) {
  const sfu = s.sfu;
  if (!sfu) return;
  s.sfu = null;
  window.clearTimeout(sfu.switchTimer);
  window.clearTimeout(sfu.reconnectTimer);
  sfu.link?.close();
  for (const a of sfu.audios.values()) a.srcObject = null;
  sfu.crypto.close();
}

/** Large call: tiles from the participant list (tag -> person), the voices of who left stop. */
function syncSfuParticipants(s: Session, info: GroupCallInfo) {
  const sfu = s.sfu;
  if (!sfu) return;
  const byTag = new Map<string, string>();
  const present = new Map<string, GroupCallParticipant>();
  for (const p of info.participants) {
    if (p.me) continue;
    const key = keyOf(p.account_id, p.device_id);
    present.set(key, p);
    if (p.tag) byTag.set(p.tag, key);
  }
  sfu.byTag = byTag;
  // A voice may arrive before the list says whose it is.
  for (const [tag, audio] of sfu.audios) applyVolume(audio, accountOfTag(sfu, tag));
  for (const [tag, audio] of [...sfu.audios.entries()]) {
    if (byTag.has(tag)) continue;
    audio.srcObject = null;
    sfu.audios.delete(tag);
    sfu.streams.delete(tag);
    sfu.crypto.forget(tag);
  }
  const before = useGroupCall.getState().call?.peers ?? {};
  const newcomers: GroupCallParticipant[] = [];
  useGroupCall.setState((st) => {
    if (!st.call) return st;
    const peers: Record<string, GroupPeer> = {};
    for (const [key, p] of present) {
      const stream = p.tag ? (sfu.streams.get(p.tag) ?? null) : null;
      const old = st.call.peers[key];
      if (!old) newcomers.push(p);
      const { name, avatar } = old ?? peerName(p.account_id, info.conversation_id);
      peers[key] = {
        ...(old ?? { key, accountId: p.account_id, deviceId: p.device_id, cameraOn: info.video, screenOn: false, speaking: false, hand: null }),
        name,
        avatar,
        stream: stream ?? old?.stream ?? null,
        connected: !!stream || (old?.connected ?? false),
        outdated: p.outdated ?? false,
      };
    }
    const pinned = st.call.pinned !== null && st.call.pinned !== ME && !peers[st.call.pinned] ? null : st.call.pinned;
    return { call: { ...st.call, peers, pinned } };
  });
  // What our video is, for who just came (the defaults: camera on in a video call, no screen).
  const call = useGroupCall.getState().call;
  if (call) {
    for (const p of newcomers) {
      if (before[keyOf(p.account_id, p.device_id)] || p.outdated) continue;
      const media: Record<string, boolean>[] = [];
      if (call.video && !call.cameraOn) media.push({ camera: false });
      if (!call.video && call.cameraOn) media.push({ camera: true });
      if (call.screenOn) media.push({ screen: true });
      for (const data of media) signalPeer(s, p.account_id, p.device_id, "media", data);
    }
  }
  applySfuView(s);
}

function signalPeer(s: Session, accountId: string, deviceId: number, kind: GroupCallPairKind, data: unknown) {
  void api
    .groupCallSignal({ conversation_id: s.conversationId, call_id: s.callId, account_id: accountId, device_id: deviceId, kind, data })
    .catch((e: unknown) => console.warn(`group call signal ${kind} failed`, e));
}

/** Tells everyone in the call what our video is now (pairs, or every participant of a large
 *  call). */
function announceAll(s: Session, data: { camera?: boolean; screen?: boolean }) {
  if (!s.sfu) {
    for (const pair of s.pairs.values()) void signal(pair, "media", data);
    return;
  }
  const call = useGroupCall.getState().call;
  for (const p of Object.values(call?.peers ?? {})) {
    if (!p.outdated) signalPeer(s, p.accountId, p.deviceId, "media", data);
  }
}

/** The videos the screen shows now and how tall (device pixels), by peer key: in a large call
 *  only those are sent to us, each in the layer its tile needs. */
export function setGroupVisibleTiles(view: Record<string, number>) {
  const s = session;
  if (!s?.sfu) return;
  s.sfu.view = view;
  applySfuView(s);
}

function applySfuView(s: Session) {
  const sfu = s.sfu;
  if (!sfu?.link) return;
  const tiles: Record<string, number> = {};
  for (const [tag, key] of sfu.byTag) {
    const h = sfu.view[key];
    if (h) tiles[tag] = h;
  }
  sfu.link.setView(tiles);
}

function applyKey(s: Session, k: GroupCallKeyEvent) {
  const sfu = s.sfu;
  if (!sfu) return;
  if (!k.me) {
    sfu.crypto.setKey(k.tag, k.index, k.key);
    return;
  }
  // Our own key: the others get it at the same moment; a replaced key is used a little later,
  // once they had time to receive it.
  sfu.crypto.setKey("self", k.index, k.key);
  window.clearTimeout(sfu.switchTimer);
  if (k.switch_in_ms > 0) sfu.switchTimer = window.setTimeout(() => sfu.crypto.setSendIndex(k.index), k.switch_in_ms);
  else sfu.crypto.setSendIndex(k.index);
}

/** A media key from the core (`group_call_key`). */
export function handleGroupCallKey(k: GroupCallKeyEvent) {
  const s = session;
  if (!s?.sfu || s.conversationId !== k.conversation_id || (s.callId && s.callId !== k.call_id)) return;
  applyKey(s, k);
}

// --- public actions ---------------------------------------------------------------------

/** `moving`: a one-to-one call in progress is being moved into this group call. */
function canCall(moving = false): boolean {
  if ((useCall.getState().call && !moving) || useGroupCall.getState().call) return false;
  if (!callsSupported()) {
    notifications.show({ color: "red", message: i18n.t("call.unsupported") });
    return false;
  }
  return !blockedByCallSettings();
}

/** Starts a call in a group conversation (or joins the one in progress). */
export async function startGroupCall(conversationId: string, opts: { video?: boolean; moving?: boolean; muted?: boolean; large?: boolean } = {}) {
  const conv = getApp().conversations[conversationId];
  if (!conv || conv.kind !== "group" || !canCall(opts.moving)) return;
  const ongoing = useGroupCall.getState().ongoing[conversationId];
  if (ongoing && !ongoing.ended) return joinGroupCall(conversationId, opts);
  const video = opts.video === true;
  // A large call for a large group (or when asked), if this app can encrypt frames; the core
  // falls back to a mesh call when the server has no media server.
  const members = getApp().groups[conversationId]?.members.length ?? 0;
  const sfu = frameEncryptionSupported() && (opts.large === true || members > LARGE_CALL_GROUP_SIZE);
  session = newSession(conversationId, "");
  const s = session;
  useGroupCall.setState({
    call: uiFor(
      {
        group_id: conv.group_id ?? "",
        conversation_id: conversationId,
        call_id: "",
        started_by: "",
        started_at: Date.now(),
        video,
        participants: [],
        joined: false,
        ringing: false,
        ended: false,
        max_participants: 8,
      },
      "joining",
    ),
  });
  bringPrivacy(opts.moving);
  await enter(s, conversationId, video, () => api.groupCallStart({ conversation_id: conversationId, video, sfu, privacy: privacyRequest() }), opts.muted);
}

/** Joins the call in progress in a group conversation (from the banner or the ring screen). */
export async function joinGroupCall(conversationId: string, opts: { video?: boolean; moving?: boolean; muted?: boolean } = {}) {
  const current = useGroupCall.getState().call;
  const ringing = current?.phase === "incoming" && current.conversationId === conversationId;
  if (ringing && !callsAllowed()) {
    cleanup();
    blockedByCallSettings();
    return;
  }
  if (!ringing && !canCall(opts.moving)) return;
  const info = useGroupCall.getState().ongoing[conversationId];
  if (!info || info.ended) {
    if (ringing) cleanup();
    return;
  }
  if (info.sfu && !frameEncryptionSupported()) {
    // No frame encryption here: joining would show the media server our voice and video.
    notifications.show({ color: "orange", autoClose: 12_000, message: i18n.t("groupCall.large.unsupported") });
    if (ringing) await declineGroupCall();
    return;
  }
  const video = opts.video ?? info.video;
  if (ringing) stopSound();
  else session = newSession(conversationId, info.call_id);
  const s = session!;
  useGroupCall.setState({ call: { ...uiFor(info, "joining"), video: info.video } });
  bringPrivacy(opts.moving);
  await enter(
    s,
    conversationId,
    video,
    () => api.groupCallJoin({ conversation_id: conversationId, call_id: info.call_id, video, sfu_capable: frameEncryptionSupported(), privacy: privacyRequest() }),
    opts.muted,
  );
}

export async function declineGroupCall() {
  const call = useGroupCall.getState().call;
  if (!call || call.phase !== "incoming") return;
  cleanup();
  await api.groupCallDecline({ conversation_id: call.conversationId }).catch(() => undefined);
}

export async function leaveGroupCall() {
  const call = useGroupCall.getState().call;
  if (!call) return;
  if (call.phase === "incoming") return declineGroupCall();
  const s = session;
  if (s) {
    for (const pair of s.pairs.values()) void signal(pair, "hangup", { reason: "left" });
  }
  cleanup();
  // Left while a one-to-one call was being moved here: that call is hung up too.
  callMoveLeft(call.conversationId);
  await api.groupCallLeave({ conversation_id: call.conversationId }).catch((e: unknown) => console.warn("group call leave", e));
}

export function toggleGroupMute() {
  const call = useGroupCall.getState().call;
  if (!call || !session?.stream) return;
  const muted = !call.muted;
  setCall({ muted, speaking: false });
  syncTracks(session);
}

/** Switches our voice effect for everyone in the call. */
export async function setGroupVoiceEffect(change: { effect?: VoiceEffect; denoise?: boolean }) {
  const s = session;
  if (!s || !useGroupCall.getState().call || s.ended) return;
  try {
    if ((await s.fx.set(change)) && session === s) setCall({ voiceEffect: s.fx.effect, denoise: s.fx.denoise });
  } catch (e) {
    console.warn("voice effect unavailable", e);
    notifications.show({ color: "red", message: i18n.t("voiceFx.error") });
    await s.fx.set({ effect: "none", denoise: false }).catch(() => undefined);
    if (session === s) setCall({ voiceEffect: "none", denoise: false });
  }
}

/** Turns our camera on in a call we entered without one (a voice call): it goes out on the
 *  video section every pair already has. People on an older version do not see it. */
async function startGroupCamera() {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase !== "active" || call.cameraStarting || !s.stream) return;
  setCall({ cameraStarting: true });
  let camera: MediaStream;
  try {
    const opened = await openDevice("video", CAMERA, useDevicePrefs.getState().camera);
    camera = opened.stream;
    if (opened.fellBack) deviceFallbackNotice();
  } catch (e) {
    console.warn("camera unavailable for group call", e);
    if (session === s) {
      setCall({ cameraStarting: false });
      notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    }
    return;
  }
  const track = camera.getVideoTracks()[0];
  if (session !== s || s.ended || !s.stream || !track || s.stream.getVideoTracks().length > 0) {
    camera.getTracks().forEach((t) => t.stop());
    if (session === s) setCall({ cameraStarting: false });
    return;
  }
  // In the call's stream: cleanup stops it, new pairs send it, the screen share hands the wire
  // back to it.
  s.stream.addTrack(track);
  setCall({ cameraStarting: false, cameraOn: true, localStream: s.stream });
  syncTracks(s);
  if (s.sfu) {
    if (!s.screen) await s.sfu.link?.video.replaceTrack(track).catch((e: unknown) => console.warn("sfu: camera", e));
    announceAll(s, { camera: true });
    return;
  }
  let missed = 0;
  for (const pair of [...s.pairs.values()]) {
    // While our screen is shared it keeps the wire; the camera follows when sharing stops.
    const sent = s.screen ? !!videoSection(pair) : await sendVideo(pair, track);
    if (sent) void signal(pair, "media", { camera: true });
    if (!sent || !pair.camera) missed++;
  }
  if (missed > 0 && session === s) notifications.show({ color: "yellow", message: i18n.t("groupCall.cameraNotAll") });
}

export function toggleGroupCamera() {
  const call = useGroupCall.getState().call;
  const track = session?.stream?.getVideoTracks()[0];
  if (call && session && !track) {
    void startGroupCamera();
    return;
  }
  if (!call || !track || !session) return;
  const cameraOn = !call.cameraOn;
  setCall({ cameraOn });
  syncTracks(session);
  announceAll(session, { camera: cameraOn });
}

/** Uses another microphone (null: the default) for the rest of the call, towards everyone;
 *  `remember` saves it for later calls. The voice effects follow it; no renegotiation. */
export async function switchGroupMicrophone(deviceId: string | null, remember = true) {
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
  syncTracks(s);
  try {
    // Every pair's audio sender gets the new microphone (or its processed track).
    await s.fx.micChanged();
  } catch (e) {
    console.warn("group call: new microphone", e);
  }
  if (session !== s) return;
  setCall({ localStream: stream, voiceEffect: s.fx.effect, denoise: s.fx.denoise });
  if (swapped.fellBack) deviceFallbackNotice();
}

/** Uses another camera (null: the default) while ours is on, for every pair (not while the
 *  screen is shared: the camera is back on the wire when sharing stops). */
export async function switchGroupCamera(deviceId: string | null, remember = true) {
  const s = session;
  if (!s?.stream || s.ended || s.stream.getVideoTracks().length === 0) return;
  const stream = s.stream;
  const swapped = await replaceDeviceTrack(stream, "video", CAMERA, deviceId, () => session === s && !s.ended && s.stream === stream && stream.getVideoTracks().length > 0);
  if (!swapped) {
    if (session === s) notifications.show({ color: "orange", message: i18n.t("call.cameraError") });
    return;
  }
  // Saved once it works (a device that cannot be opened is not kept as the choice).
  if (remember && !swapped.fellBack) useDevicePrefs.getState().setPref("camera", deviceId);
  syncTracks(s);
  if (!s.screen && swapped.prev && s.sfu?.link?.video.track === swapped.prev) {
    await s.sfu.link.video.replaceTrack(swapped.next).catch((e: unknown) => console.warn("sfu: new camera", e));
  }
  if (!s.screen && swapped.prev) {
    for (const pair of [...s.pairs.values()]) {
      const tx = videoSection(pair);
      if (tx?.sender.track === swapped.prev) await tx.sender.replaceTrack(swapped.next).catch((e: unknown) => console.warn("group call: new camera", e));
    }
  }
  if (session !== s) return;
  setCall({ localStream: stream });
  if (swapped.fellBack) deviceFallbackNotice();
}

const accountOfTag = (sfu: SfuState, tag: string) => {
  const key = sfu.byTag.get(tag);
  // An account id has no colon (keyOf).
  return key ? key.slice(0, key.lastIndexOf(":")) : null;
};

function applyVolume(audio: HTMLAudioElement, accountId: string | null) {
  const v = accountId ? useGroupCall.getState().call?.volumes[accountId] : undefined;
  audio.volume = v?.level ?? 1;
  audio.muted = v?.muted ?? false;
}

/** How loud we hear one person, on all their devices: nobody else notices. */
export function setPeerVolume(accountId: string, patch: Partial<PeerVolume>) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call) return;
  const next: PeerVolume = { ...(call.volumes[accountId] ?? { level: 1, muted: false }), ...patch };
  setCall({ volumes: { ...call.volumes, [accountId]: { ...next, level: Math.min(1, Math.max(0, next.level)) } } });
  for (const p of s.pairs.values()) if (p.accountId === accountId) applyVolume(p.audio, accountId);
  if (s.sfu) for (const [tag, audio] of s.sfu.audios) if (accountOfTag(s.sfu, tag) === accountId) applyVolume(audio, accountId);
}

/** Plays everyone's voice on another output (null: the default; only where the webview can). */
export async function switchGroupSpeaker(deviceId: string | null, remember = true) {
  if (remember) useDevicePrefs.getState().setPref("speaker", deviceId);
  const s = session;
  if (!s || s.ended) return;
  s.speaker = deviceId;
  await Promise.all([...[...s.pairs.values()].map((p) => p.audio), ...(s.sfu ? [...s.sfu.audios.values()] : [])].map((a) => applySpeaker(a, deviceId)));
}

/** A device was plugged in or out during the call (see store/calls.ts `devicesChanged`). */
function groupDevicesChanged(devices: MediaDeviceEntry[]) {
  const s = session;
  if (!s?.stream || s.ended) return;
  const mic = s.stream.getAudioTracks()[0];
  if (mic && trackDeviceGone(devices, "audioinput", mic)) {
    notifications.show({ color: "orange", message: i18n.t("call.devices.micGone") });
    void switchGroupMicrophone(null, false);
  }
  const cam = s.stream.getVideoTracks()[0];
  if (cam && trackDeviceGone(devices, "videoinput", cam)) {
    notifications.show({ color: "orange", message: i18n.t("call.devices.cameraGone") });
    void switchGroupCamera(null, false);
  }
  const next = speakerAfterChange(devices, s.speaker, useDevicePrefs.getState().speaker);
  if (next !== undefined) {
    if (s.speaker && next === null) notifications.show({ color: "orange", message: i18n.t("call.devices.speakerGone") });
    void switchGroupSpeaker(next, false);
  }
}
onDeviceChange(groupDevicesChanged);

const CAMERA: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: "user" };

/** Puts `track` (our screen, our camera, or nothing) on the video section of a pair. False
 *  when the pair has none (an app from before screen sharing in group calls). */
async function sendVideo(pair: Pair, track: MediaStreamTrack | null): Promise<boolean> {
  const tx = videoSection(pair);
  if (!tx) return false;
  try {
    await tx.sender.replaceTrack(track);
    return true;
  } catch (e) {
    console.warn("group call: video track", e);
    return false;
  }
}

/** Shares our screen with everyone in the call (the system asks which screen or window). */
export async function startGroupScreenShare(sound = false) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase !== "active" || call.screenOn) return;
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
  if (session !== s || s.ended || !track || s.screen) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  // Text stays sharp: resolution before frame rate when bandwidth is short.
  track.contentHint = "detail";
  s.screen = stream;
  // Ended from the system's own "stop sharing" control.
  track.onended = () => {
    if (session === s && s.screen === stream) void stopGroupScreenShare();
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
  setCall({ screenOn: true });
  syncTracks(s);
  if (s.sfu) {
    await s.sfu.link?.video.replaceTrack(track).catch((e: unknown) => console.warn("sfu: screen", e));
    announceAll(s, { screen: true });
    return;
  }
  let missed = 0;
  for (const pair of [...s.pairs.values()]) {
    if (await sendVideo(pair, track)) void signal(pair, "media", { screen: true });
    else missed++;
  }
  if (missed > 0 && session === s && s.screen === stream) {
    notifications.show({ color: "yellow", message: i18n.t("groupCall.screenNotAll") });
  }
}

/** Stops sharing our screen; our camera (if any) is back on the wire. */
export async function stopGroupScreenShare() {
  const s = session;
  if (!s || !s.screen) return;
  const stream = s.screen;
  s.screen = null;
  stream.getTracks().forEach((t) => {
    t.onended = null;
    t.stop();
  });
  setCall({ screenOn: false });
  if (s.ended) return;
  void s.fx.share(null).catch((e: unknown) => console.warn("screen sound", e));
  const camera = s.stream?.getVideoTracks()[0] ?? null;
  if (s.sfu) {
    await s.sfu.link?.video.replaceTrack(camera).catch((e: unknown) => console.warn("sfu: camera back", e));
    announceAll(s, { screen: false });
    return;
  }
  for (const pair of [...s.pairs.values()]) {
    if (await sendVideo(pair, camera)) void signal(pair, "media", { screen: false });
  }
}

// --- recording (conferences) ------------------------------------------------------------------

/** Us and everyone in the call who agreed, as the recording sees them. */
function recordingSources(s: Session): RecordingSource[] {
  const call = useGroupCall.getState().call;
  if (!call || !s.stream) return [];
  const mic = s.stream.getAudioTracks()[0];
  const ownVideo = call.screenOn && s.screen ? s.screen : call.cameraOn && s.stream.getVideoTracks().length > 0 ? s.stream : null;
  const out: RecordingSource[] = [
    {
      key: "me",
      name: getApp().profile?.name || i18n.t("common.you"),
      // What the others hear: with a voice effect on, the recording has the changed voice too.
      audio: mic ? s.fx.outgoing(mic) : null,
      video: ownVideo,
      screen: call.screenOn,
    },
  ];
  for (const p of Object.values(call.peers)) {
    if (!call.recorded.includes(p.key)) continue;
    const tag = s.sfu ? [...s.sfu.byTag.entries()].find(([, k]) => k === p.key)?.[0] : undefined;
    const voice = (tag !== undefined ? s.sfu?.audios.get(tag) : s.pairs.get(p.key)?.audio)?.srcObject;
    const hasVideo = !!p.stream && p.stream.getVideoTracks().length > 0 && (p.cameraOn || p.screenOn);
    out.push({
      key: p.key,
      name: p.name,
      audio: voice instanceof MediaStream ? (voice.getAudioTracks()[0] ?? null) : null,
      video: hasVideo ? p.stream : null,
      screen: p.screenOn,
    });
  }
  return out;
}

// The mix follows the call: people joining or leaving, cameras, screens, a voice effect.
useGroupCall.subscribe(() => {
  const s = session;
  if (s?.rec) s.rec.mix.sync(recordingSources(s));
});

async function finishRecording(rec: NonNullable<Session["rec"]>, announce: boolean) {
  let parts: string[] = [];
  try {
    parts = await rec.writer.stop();
  } catch (e) {
    console.warn("recording: stop", e);
  }
  rec.mix.close();
  if (announce) {
    await api
      .groupCallRecording({ conversation_id: rec.conversationId, on: false, notice: i18n.t("recording.noticeStopped") })
      .catch((e: unknown) => console.warn("recording: stop announcement", e));
  }
  if (parts.length === 0) return;
  // What to do with it: send it to the conference's chat, save it, delete it.
  void import("../features/conferences/Recordings").then((m) => m.openRecordings(rec.conversationId, parts));
}

/**
 * Records the call on this computer. Everyone in the call is told first (the core refuses when
 * the conference's rule does not let us); nothing is recorded if that fails.
 */
export async function startGroupRecording(mode: RecordingMode) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase !== "active" || s.rec || call.recordingBusy) return;
  const mime = recorderMime(mode);
  if (!mime) {
    notifications.show({ color: "red", message: i18n.t("recording.unsupported") });
    return;
  }
  setCall({ recordingBusy: true });
  const conversationId = s.conversationId;
  try {
    await api.groupCallRecording({ conversation_id: conversationId, on: true, notice: i18n.t("recording.noticeStarted") });
  } catch (e) {
    console.warn("recording refused", e);
    const code = parseError(e).code;
    notifications.show({ color: "red", message: i18n.t(code === "recording_not_allowed" ? "errors.recording_not_allowed" : "recording.failed") });
    if (session === s) setCall({ recordingBusy: false });
    return;
  }
  const unannounce = () =>
    api.groupCallRecording({ conversation_id: conversationId, on: false }).catch((e: unknown) => console.warn("recording: unannounce", e));
  if (session !== s || s.ended) {
    void unannounce();
    return;
  }
  let mix: CallMix | null = null;
  try {
    mix = new CallMix(mode, call.title);
    mix.sync(recordingSources(s));
    const made = mix;
    const sink: RecordingSink = {
      begin: async (m, video) => (await api.recordingBegin({ conversation_id: conversationId, mime: m, video })).id,
      append: async (id, data) => {
        // Without the blob's type: "video/webm;codecs=vp8,opus" has a comma, which the data
        // URL that carries the base64 is split at.
        await api.recordingAppend({ id, data_base64: await blobToBase64(new Blob([data])) });
      },
      finish: async (id, duration_ms) => {
        await api.recordingFinish({ id, duration_ms });
      },
    };
    const writer = new PartWriter(sink, () => made.encoder(mime), mime, mode === "video", (e) => {
      console.warn("recording failed", e);
      notifications.show({ color: "red", autoClose: false, message: i18n.t("recording.failed") });
      void stopGroupRecording();
    });
    await writer.start();
    if (session !== s || s.ended) {
      await writer.stop().catch(() => undefined);
      made.close();
      return;
    }
    s.rec = { mix: made, writer, conversationId };
    setCall({ recording: { mode, startedAt: Date.now() }, recordingBusy: false });
    // Someone asked for a call without captures while it was starting.
    if (useGroupCall.getState().call?.privacy.protected) void stopGroupRecording();
  } catch (e) {
    console.warn("recording could not start", e);
    mix?.close();
    void unannounce();
    notifications.show({ color: "red", message: i18n.t("recording.failed") });
    if (session === s) setCall({ recordingBusy: false });
  }
}

/** Stops our recording: the others see the mark go away, the file is kept on this computer. */
export async function stopGroupRecording() {
  const s = session;
  if (!s?.rec) return;
  const rec = s.rec;
  s.rec = null;
  setCall({ recording: null, recordingBusy: true });
  await finishRecording(rec, !s.ended);
  if (session === s) setCall({ recordingBusy: false });
}

/** Loads the call in progress of a conversation (for the banner when it is opened). */
export async function refreshGroupCall(conversationId: string) {
  try {
    const info = await api.groupCallState({ conversation_id: conversationId });
    useGroupCall.setState((st) => {
      const ongoing = { ...st.ongoing };
      if (info && !info.ended) ongoing[conversationId] = info;
      else delete ongoing[conversationId];
      return { ongoing };
    });
  } catch {
    // Not a group, or logged out.
  }
}

// --- events from the core ------------------------------------------------------------------

export function handleGroupCall(info: GroupCallInfo) {
  useGroupCall.setState((st) => {
    const ongoing = { ...st.ongoing };
    if (info.ended) delete ongoing[info.conversation_id];
    else ongoing[info.conversation_id] = info;
    return { ongoing };
  });
  const call = useGroupCall.getState().call;
  if (call && call.conversationId === info.conversation_id) {
    if (call.phase === "incoming") {
      // Answered or declined on another device, the ring timed out, or everyone left.
      if (info.ended || !info.ringing || info.call_id !== call.callId) cleanup();
      else applyPrivacy(info);
      return;
    }
    if (call.phase === "active" && session && info.call_id !== session.callId && !info.ended) {
      // Two calls were started at once and ours lost: move over to the other one.
      const video = call.video;
      cleanup();
      void joinGroupCall(info.conversation_id, { video });
      return;
    }
    if (call.phase === "active") {
      if (info.call_id === session?.callId) applyConsent(info);
      syncParticipants(info);
      applyHands(info);
    }
    if (info.call_id === useGroupCall.getState().call?.callId) applyPrivacy(info);
    applyRecorders(info);
    return;
  }
  if (!info.ringing || info.ended || call || useCall.getState().call || !callsSupported() || !callsAllowed()) return;
  // Incoming ring.
  session = newSession(info.conversation_id, info.call_id);
  const s = session;
  useGroupCall.setState({ call: uiFor(info, "incoming") });
  applyPrivacy(info);
  s.stopSound = startRingtone();
  if (!document.hasFocus()) {
    const title = getApp().conversations[info.conversation_id]?.title ?? "";
    if (getAppearance().notifPreview) void showNotification(i18n.t("groupCall.incomingTitle"), title);
    else void showNotification(BRAND_NAME, i18n.t("groupCall.incomingTitle"));
  }
}

function sdpOf(data: Record<string, unknown> | null): string | null {
  if (typeof data?.sdp !== "string" || !validSdp(data.sdp)) return null;
  return data.sdp;
}

function participantRelay(ev: GroupCallSignalEvent): boolean {
  const info = useGroupCall.getState().ongoing[ev.conversation_id];
  const p: GroupCallParticipant | undefined = info?.participants.find(
    (x) => x.account_id === ev.account_id && x.device_id === ev.device_id,
  );
  return ev.relay || (p?.relay ?? false);
}

export async function handleGroupCallSignal(ev: GroupCallSignalEvent) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || call.phase !== "active" || ev.call_id !== s.callId || !s.me) return;
  // A large call has no peer-to-peer connections.
  if (s.sfu && (ev.kind === "offer" || ev.kind === "answer" || ev.kind === "ice" || ev.kind === "hangup")) return;
  const key = keyOf(ev.account_id, ev.device_id);
  let pair = s.pairs.get(key);
  switch (ev.kind) {
    case "offer": {
      const sdp = sdpOf(ev.data);
      if (!sdp || isOfferer(s.me, { accountId: ev.account_id, deviceId: ev.device_id })) return;
      // ICE restart of a pair that is up (or was): answered on the same peer connection.
      if (pair && pair.pc.remoteDescription && ev.data?.restart === true) {
        if (await answerRestart(s, pair, sdp)) return;
        if (s.pairs.get(key) !== pair) return;
      }
      // A new offer replaces the pair (the other side rebuilt it).
      if (pair) closePair(pair);
      pair = newPair(ev.account_id, ev.device_id, participantRelay(ev)) ?? undefined;
      if (!pair) return;
      pair.camera = peerSupportsCamera(ev.data);
      await pair.pc.setRemoteDescription({ type: "offer", sdp });
      openVideoSection(pair);
      preferVideoCodecs(pair.pc);
      const answer = tuned(await pair.pc.createAnswer());
      await pair.pc.setLocalDescription(answer);
      if (session !== s || s.pairs.get(key) !== pair) return;
      await signal(pair, "answer", { sdp: answer.sdp, caps: CALL_CAPS });
      announceMedia(pair);
      await applyRemoteIce(pair);
      flushLocalIce(pair);
      return;
    }
    case "answer": {
      const sdp = sdpOf(ev.data);
      if (!sdp || !pair || !pair.offerer || pair.pc.signalingState !== "have-local-offer") return;
      try {
        await pair.pc.setRemoteDescription({ type: "answer", sdp });
      } catch (e) {
        // An answer from a new peer connection (an older app rebuilt the pair instead of
        // restarting ICE) does not fit: rebuild here too.
        console.warn("group call: answer rejected", e);
        if (pair.holdIce) rebuildPair(pair);
        return;
      }
      pair.holdIce = false;
      if (ev.data?.caps !== undefined) pair.camera = peerSupportsCamera(ev.data);
      await applyRemoteIce(pair);
      flushLocalIce(pair);
      return;
    }
    case "ice": {
      if (!pair) return;
      const list = ev.data?.candidates;
      if (!Array.isArray(list)) return;
      for (const raw of list) {
        if (pair.remoteIceCount >= MAX_REMOTE_ICE) break;
        const c = cleanCandidate(raw);
        if (!c) continue;
        pair.remoteIceCount++;
        pair.remoteIce.push(c);
      }
      await applyRemoteIce(pair);
      return;
    }
    case "media":
      if (typeof ev.data?.camera === "boolean") setPeer(key, { cameraOn: ev.data.camera });
      if (typeof ev.data?.screen === "boolean") setPeer(key, { screenOn: ev.data.screen });
      return;
    case "hangup":
      if (!pair) return;
      closePair(pair);
      setPeer(key, { connected: false, stream: null });
      // The other side lost the connection and is still in the call: offer again.
      if (pair.offerer && ev.data?.reason === "restart") reoffer(s, pair);
      return;
    case "react": {
      const emoji = cleanReaction(ev.data);
      if (emoji && call.peers[key]) showReaction(key, emoji);
      return;
    }
    case "protect": {
      if (ev.data?.declined === true) {
        notifications.show({ message: i18n.t("call.noCapture.declined") });
        return;
      }
      const captured = ev.data?.captured;
      if ((captured !== "screenshot" && captured !== "recording") || ev.account_id === s.me.accountId) return;
      notifications.show({ message: i18n.t(`system.${captured}`, { actor: peerName(ev.account_id, s.conversationId).name || i18n.t("common.someone") }) });
      return;
    }
    case "consent": {
      // We did not agree to a recording in time: the core has left the call.
      if (ev.data?.left !== true || ev.account_id !== s.me.accountId) return;
      notifications.show({ autoClose: 10_000, message: i18n.t("recording.left") });
      const conversationId = s.conversationId;
      cleanup();
      callMoveLeft(conversationId);
      return;
    }
    case "mute": {
      // Asked to mute: we do (nothing can unmute us) and say who asked.
      const peer = call.peers[key];
      if (!peer) return;
      if (!call.muted) toggleGroupMute();
      notifications.show({ message: i18n.t("groupCall.mutedBy", { name: peer.name || i18n.t("common.someone") }) });
      return;
    }
    case "remove": {
      // A group admin (the core checked) removed someone: us, or the core drops their devices.
      const target = typeof ev.data?.account_id === "string" ? ev.data.account_id : null;
      if (!target) return;
      const someone = i18n.t("common.someone");
      if (target === s.me.accountId) {
        const by = peerName(ev.account_id, s.conversationId).name || someone;
        notifications.show({ color: "orange", autoClose: 10_000, message: i18n.t("groupCall.removedBy", { name: by }) });
        const conversationId = s.conversationId;
        cleanup();
        callMoveLeft(conversationId);
        return;
      }
      if (ev.account_id === s.me.accountId) return;
      notifications.show({ message: i18n.t("groupCall.removed", { name: peerName(target, s.conversationId).name || someone }) });
      return;
    }
  }
}

// --- hands, reactions, moderation, layout -----------------------------------------------------

/** A signal of ours to the whole call (not to one pair). */
function callAction(s: Session, kind: "hand" | "react" | "remove" | "protect" | "consent", data: unknown, accountId?: string) {
  return api.groupCallSignal({
    conversation_id: s.conversationId,
    call_id: s.callId,
    account_id: accountId ?? s.me?.accountId ?? "",
    device_id: s.me?.deviceId ?? 0,
    kind,
    data,
  });
}

/** Raises or lowers our hand. */
export function toggleGroupHand() {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase !== "active") return;
  const up = call.hand === null;
  const before = call.hand;
  s.handAsked = false;
  setCall({ hand: up ? Date.now() : null, lowerHandAsk: false });
  callAction(s, "hand", { up }).catch((e: unknown) => {
    console.warn("group call: hand", e);
    if (session === s) setCall({ hand: before });
  });
}

/** "Lower your hand?" answered "no": not asked again for this hand. */
export function dismissLowerHand() {
  setCall({ lowerHandAsk: false });
}

/** Sends an emoji reaction to everyone in the call; it floats over our tile too. Beyond the
 *  core's limit nothing is sent. */
export function sendGroupReaction(emoji: string) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || s.ended || call.phase !== "active" || !isSingleEmoji(emoji)) return;
  if (!burstOk(s.reactionTimes, Date.now())) return;
  showReaction(ME, emoji);
  callAction(s, "react", { emoji }).catch((e: unknown) => console.warn("group call: reaction", e));
}

/** Asks one participant to mute (their app mutes and says who asked). */
export function askGroupMute(key: string) {
  const s = session;
  const peer = useGroupCall.getState().call?.peers[key];
  if (!s || !peer) return;
  void api
    .groupCallSignal({ conversation_id: s.conversationId, call_id: s.callId, account_id: peer.accountId, device_id: peer.deviceId, kind: "mute", data: {} })
    .catch((e: unknown) => {
      console.warn("group call: ask to mute", e);
      notifications.show({ color: "red", message: i18n.t("errors.title") });
    });
}

/** A group admin removes a person (every device of theirs) from the call. */
export async function removeFromGroupCall(accountId: string) {
  const s = session;
  const call = useGroupCall.getState().call;
  if (!s || !call || !call.canRemove || accountId === s.me?.accountId) return;
  try {
    await callAction(s, "remove", null, accountId);
  } catch (e) {
    console.warn("group call: remove", e);
    notifications.show({ color: "red", message: i18n.t("errors.title") });
  }
}

/** Grid or speaker view, kept on this device for the next calls. */
export function setGroupLayout(layout: GroupCallLayout) {
  setCall({ layout, ...(layout === "grid" ? { pinned: null } : {}) });
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Private mode: for this call only.
  }
}

/** Shows one tile large (null: none); for this call only. */
export function pinGroupTile(key: string | null) {
  setCall({ pinned: key });
}
