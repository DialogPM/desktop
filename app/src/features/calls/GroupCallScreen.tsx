// Group call screen: ringing (join / decline), then a grid of participants with video tiles or
// avatars, a speaking indicator, and mute / camera / screen / leave controls. A screen someone
// shares gets a large tile of its own row. Plus the "call in progress" banner shown in the
// group conversation. Raised hands show on the tiles and in an ordered list; reactions float
// over the sender's tile; a tile's menu pins it, asks its person to mute, or (group admins)
// removes them from the call. The speaker view shows one tile large: the pinned one, else a
// shared screen, else whoever speaks. Large calls (through the media server) page the grid and
// tell the media server which videos are on screen and how large.

import { Menu } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconVolume, IconVolumeOff } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { RangeRow } from "../../components/RangeRow";
import { UserAvatar } from "../../components/UserAvatar";
import { pageCount, pageOf, visibleTiles } from "../../lib/callPaging";
import { megabytesPerMinute, recordingSupport } from "../../lib/callRecorder";
import { useCallSettings } from "../../lib/callSettings";
import { formatDuration } from "../../lib/format";
import { useApp } from "../../store/app";
import { useCall } from "../../store/calls";
import {
  askGroupMute,
  declineGroupCall,
  dismissLowerHand,
  joinGroupCall,
  leaveGroupCall,
  ME,
  pinGroupTile,
  refreshGroupCall,
  removeFromGroupCall,
  sendGroupReaction,
  setPeerVolume,
  setGroupLayout,
  setGroupVisibleTiles,
  setGroupVoiceEffect,
  startGroupRecording,
  startGroupScreenShare,
  stopGroupRecording,
  stopGroupScreenShare,
  switchGroupCamera,
  switchGroupMicrophone,
  switchGroupSpeaker,
  toggleGroupCamera,
  toggleGroupHand,
  toggleGroupMute,
  useGroupCall,
  VIDEO_SUGGESTED_MAX,
  type GroupCallUi,
  type GroupPeer,
} from "../../store/groupCalls";
import { openCallChat, useCallView } from "../../store/callView";
import { StreamVideo } from "./CallScreen";
import { GroupCapturePrivacy } from "./CapturePrivacy";
import { CaptureRequest, RecordingConsent } from "./ConferenceConsent";
import { PipButton } from "./PipButton";
import { usePictureInPicture } from "./usePictureInPicture";
import { useElapsed } from "./callStatus";
import { DeviceButton, SwitchCameraButton } from "./DeviceButton";
import { LobbyRequests } from "./LobbyRequests";
import { openPreJoin } from "./PreJoin";
import { ScreenShareButton } from "./ScreenShareButton";
import { VoiceFxButton } from "./VoiceFxButton";
import { FloatingReactions, ReactionButton } from "./CallReactions";

/** Shown for as long as anyone records, to everyone in the call. */
function RecordingBar({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  const elapsed = useElapsed(call.recording?.startedAt ?? null);
  if (call.recorders.length === 0 && !call.recording) return null;
  const others = call.recorders.filter((r) => !r.me);
  const mine = !!call.recording || call.recorders.some((r) => r.me);
  // People, not devices: someone recording on two devices is named once.
  const names = [...new Set(others.map((r) => r.name || t("recording.someone")))];
  let text: string;
  if (mine && names.length === 0) text = t("recording.byYou");
  else if (mine) text = t("recording.byYouAnd", { names: names.join(", ") });
  else text = t("recording.by", { names: names.join(", ") });
  return (
    <div className="gcall-recording" role="status" aria-live="polite" data-testid="recording-bar">
      <span className="gcall-rec-dot" aria-hidden />
      <span>{text}</span>
      {call.recording && <span className="gcall-rec-time">{formatDuration(elapsed)}</span>}
      {call.recording && (
        <button type="button" className="link-btn" onClick={() => void stopGroupRecording()} data-testid="recording-stop">
          {t("recording.stop")}
        </button>
      )}
    </div>
  );
}

/** "Record" for whoever the conference's rule allows: audio only, or audio and video. */
function RecordButton({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  const support = useMemo(() => recordingSupport(), []);
  if (!call.canRecord) return null;
  const on = !!call.recording;
  const button = (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-on={on}
      data-testid="record-btn"
      disabled={call.phase !== "active" || call.recordingBusy || !support.audio}
      title={support.audio ? undefined : t("recording.unsupported")}
      aria-pressed={on}
      aria-label={on ? t("recording.stop") : t("recording.start")}
      onClick={on ? () => void stopGroupRecording() : undefined}
    >
      <span className="gcall-rec-icon" data-on={on} aria-hidden />
      <span>{on ? t("recording.stop") : t("recording.start")}</span>
    </button>
  );
  if (on || !support.audio) return button;
  const perMin = (mode: "audio" | "video") => t("recording.sizeHint", { mb: megabytesPerMinute(mode).toFixed(1) });
  return (
    // Above the call screen (z-index 400).
    <Menu position="top" withinPortal zIndex={1000} shadow="md">
      <Menu.Target>{button}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{t("recording.menuTitle")}</Menu.Label>
        <Menu.Item leftSection={<Icon name="mic" size={18} />} data-testid="record-audio" onClick={() => void startGroupRecording("audio")}>
          {t("recording.audio")} · {perMin("audio")}
        </Menu.Item>
        {support.video && (
          <Menu.Item leftSection={<Icon name="video" size={18} />} data-testid="record-video" onClick={() => void startGroupRecording("video")}>
            {t("recording.video")} · {perMin("video")}
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Pin, ask to mute, remove from the call (group admins): the menu of a tile. */
function TileMenu({ call, tileKey, peer }: { call: GroupCallUi; tileKey: string; peer?: GroupPeer }) {
  const { t } = useTranslation();
  const pinned = call.pinned === tileKey;
  const volume = (peer && call.volumes[peer.accountId]) ?? { level: 1, muted: false };
  const remove = () => {
    if (!peer) return;
    modals.openConfirmModal({
      title: t("groupCall.removeFromCall"),
      children: t("groupCall.removeConfirm", { name: peer.name || t("common.someone") }),
      labels: { confirm: t("groupCall.removeFromCall"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      zIndex: 1100,
      onConfirm: () => void removeFromGroupCall(peer.accountId),
    });
  };
  return (
    <Menu position="bottom-end" withinPortal zIndex={1000} shadow="md">
      <Menu.Target>
        <button type="button" className="gcall-tile-menu" aria-label={t("common.more")} data-testid="tile-menu">
          <Icon name="more" size={16} />
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<Icon name="pin" size={16} />} onClick={() => pinGroupTile(pinned ? null : tileKey)}>
          {pinned ? t("groupCall.unpin") : t("groupCall.pin")}
        </Menu.Item>
        {peer && (
          <Menu.Item leftSection={<Icon name="micoff" size={16} />} onClick={() => askGroupMute(peer.key)} data-testid="ask-mute">
            {t("groupCall.askMute")}
          </Menu.Item>
        )}
        {peer && (
          <>
            <Menu.Divider />
            <div className="gcall-volume" data-testid="peer-volume">
              <RangeRow
                label={t("groupCall.volume")}
                value={volume.muted ? 0 : Math.round(volume.level * 100)}
                max={100}
                step={5}
                text={`${volume.muted ? 0 : Math.round(volume.level * 100)}%`}
                onChange={(v) => setPeerVolume(peer.accountId, { level: v / 100, muted: false })}
              />
            </div>
            <Menu.Item
              leftSection={volume.muted ? <IconVolume size={16} /> : <IconVolumeOff size={16} />}
              onClick={() => setPeerVolume(peer.accountId, { muted: !volume.muted })}
              data-testid="mute-for-me"
            >
              {t(volume.muted ? "groupCall.unmuteForMe" : "groupCall.muteForMe")}
            </Menu.Item>
          </>
        )}
        {peer && call.canRemove && (
          <Menu.Item color="red" leftSection={<Icon name="logout" size={16} />} onClick={remove} data-testid="remove-from-call">
            {t("groupCall.removeFromCall")}
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

function Tile({ call, peer, recording, strip }: { call: GroupCallUi; peer: GroupPeer; recording: boolean; strip?: boolean }) {
  const { t } = useTranslation();
  const hasVideo = !!peer.stream && peer.stream.getVideoTracks().length > 0;
  // A shared screen is shown whole (not cropped to the tile), also in a voice call.
  const screen = peer.screenOn && hasVideo;
  // Their camera, also one turned on during a voice call (cameraOn is false there until they
  // say so).
  const showVideo = screen || (peer.cameraOn && hasVideo);
  return (
    <div className="gcall-tile" data-speaking={peer.speaking} data-screen={screen || undefined} data-pinned={call.pinned === peer.key || undefined}>
      {showVideo ? (
        <StreamVideo stream={peer.stream!} className="gcall-video" />
      ) : (
        <UserAvatar name={peer.name} path={peer.avatar} seed={peer.accountId} size={strip ? 44 : 72} />
      )}
      {peer.hand !== null && <HandBadge />}
      <TileMenu call={call} tileKey={peer.key} peer={peer} />
      <FloatingReactions sender={peer.key} />
      <div className="gcall-tile-name">
        {recording && <span className="gcall-rec-dot" title={t("recording.tile")} aria-label={t("recording.tile")} />}
        {screen && <Icon name="screen" size={13} />}
        <span>{screen ? t("call.peerScreen", { name: peer.name }) : peer.name}</span>
        {call.volumes[peer.accountId]?.muted && <IconVolumeOff size={14} role="img" aria-label={t("groupCall.mutedForMe")} />}
        {peer.outdated ? (
          <span className="gcall-tile-state" data-testid="tile-outdated">
            {t("groupCall.large.outdated")}
          </span>
        ) : (
          !peer.connected && <span className="gcall-tile-state">{t(peer.reconnecting ? "call.reconnecting" : "call.connecting")}</span>
        )}
      </div>
    </div>
  );
}

function HandBadge() {
  const { t } = useTranslation();
  return (
    <span className="gcall-hand" role="img" aria-label={t("groupCall.raiseHand")} title={t("groupCall.raiseHand")}>
      ✋
    </span>
  );
}

function SelfTile({ call, strip }: { call: GroupCallUi; strip?: boolean }) {
  const { t } = useTranslation();
  const profile = useApp((s) => s.profile);
  const hasCamera = !!call.localStream && call.localStream.getVideoTracks().length > 0;
  return (
    <div className="gcall-tile" data-speaking={call.speaking} data-pinned={call.pinned === ME || undefined}>
      {hasCamera && call.cameraOn ? (
        <StreamVideo stream={call.localStream!} className="gcall-video" mirror version={call.localStream!.getVideoTracks()[0]?.id} />
      ) : (
        <UserAvatar name={profile?.name ?? ""} path={profile?.avatar_path ?? null} seed="me" size={strip ? 44 : 72} />
      )}
      {call.hand !== null && <HandBadge />}
      <TileMenu call={call} tileKey={ME} />
      <FloatingReactions sender={ME} />
      <div className="gcall-tile-name">
        <span>{t("common.you")}</span>
        {call.muted && <Icon name="micoff" size={13} />}
      </div>
    </div>
  );
}

/** "Raised hands (2)": who, in the order they raised them. */
function RaisedHands({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  const hands = [
    ...Object.values(call.peers)
      .filter((p) => p.hand !== null)
      .map((p) => ({ key: p.key, name: p.name || t("common.someone"), at: p.hand! })),
    ...(call.hand !== null ? [{ key: ME, name: t("common.you"), at: call.hand }] : []),
  ].sort((a, b) => a.at - b.at);
  if (hands.length === 0) return null;
  return (
    <div className="gcall-hands" role="status" data-testid="raised-hands">
      <span className="gcall-hands-title">✋ {t("groupCall.raisedHands", { count: hands.length })}</span>
      <ol>
        {hands.map((h) => (
          <li key={h.key}>{h.name}</li>
        ))}
      </ol>
    </div>
  );
}

/** We have been speaking a while with our hand up. */
function LowerHandAsk() {
  const { t } = useTranslation();
  return (
    <div className="call-sharing" role="status" data-testid="lower-hand-ask">
      ✋ {t("groupCall.lowerHandAsk")}
      <button type="button" className="link-btn" onClick={toggleGroupHand}>
        {t("groupCall.lowerHand")}
      </button>
      <button type="button" className="link-btn" onClick={dismissLowerHand} aria-label={t("common.close")}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

/** The tile the speaker view shows large: pinned, else a shared screen, else whoever speaks. */
function mainTile(call: Pick<GroupCallUi, "pinned" | "peers" | "activeSpeaker">): string {
  if (call.pinned === ME || (call.pinned && call.peers[call.pinned])) return call.pinned;
  const screen = Object.values(call.peers).find((p) => p.screenOn);
  if (screen) return screen.key;
  if (call.activeSpeaker && call.peers[call.activeSpeaker]) return call.activeSpeaker;
  return Object.keys(call.peers)[0] ?? ME;
}

function Incoming({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  return (
    <div className="call-screen" role="dialog" aria-modal="true" aria-label={t("groupCall.incomingTitle")}>
      <div className="call-card">
        <div className="call-kind">
          <Icon name={call.video ? "video" : "lock"} size={13} />
          {t("call.encrypted")}
        </div>
        <div className="call-avatar" data-pulse>
          <UserAvatar name={call.title} path={call.avatar} seed={call.conversationId} size={112} />
        </div>
        <div className="call-name">{call.title}</div>
        <div className="call-status">{t(call.video ? "groupCall.incomingVideo" : "groupCall.incoming")}</div>
        <div className="call-actions">
          <button type="button" className="call-btn" data-tone="danger" onClick={() => void declineGroupCall()} aria-label={t("call.decline")}>
            <Icon name="phone" size={26} style={{ transform: "rotate(135deg)" }} />
            <span>{t("call.decline")}</span>
          </button>
          <button
            type="button"
            className="call-btn"
            data-tone="accept"
            onClick={() => void joinGroupCall(call.conversationId)}
            aria-label={t("groupCall.join")}
          >
            <Icon name={call.video ? "video" : "phone"} size={26} />
            <span>{t("groupCall.join")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// Someone else's video (ours is the mirrored one), in the order the screen shows them: the
// speaker view's large tile first, shared screens first in the grid.
const GROUP_PIP_VIDEO = '.gcall-tile .gcall-video:not([data-mirror="true"])';

/** The videos of a large call on screen now, by tile key (null: not a large call). */
function largeCallView(call: GroupCallUi, page: number, minimized: boolean): Record<string, number> | null {
  if (!call.sfu || call.phase !== "active") return null;
  if (minimized) return {};
  const peers = Object.values(call.peers).sort((a, b) => Number(b.screenOn) - Number(a.screenOn));
  const keys = [ME, ...peers.map((p) => p.key)];
  const speakerView = (call.layout === "speaker" || call.pinned !== null) && peers.length > 0;
  const main = speakerView ? mainTile(call) : null;
  const withVideo = (k: string) => {
    const p = call.peers[k];
    return !!p && !p.outdated && (p.cameraOn || p.screenOn);
  };
  const height = typeof window === "undefined" ? 800 : window.innerHeight;
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  if (main) return visibleTiles({ layout: "speaker", shown: keys.filter((k) => k !== main), main, withVideo, viewportHeight: height, dpr });
  return visibleTiles({ layout: "grid", shown: pageOf(keys, page), main: null, withVideo, viewportHeight: height, dpr });
}

/** Someone else's camera or screen is on screen (as Tile shows it). */
function anyPeerVideo(call: GroupCallUi): boolean {
  return Object.values(call.peers).some((p) => !!p.stream && p.stream.getVideoTracks().length > 0 && (p.screenOn || p.cameraOn));
}

export function GroupCallScreen() {
  const { t } = useTranslation();
  const call = useGroupCall((s) => s.call);
  const elapsed = useElapsed(call?.joinedAt ?? null);
  const minimized = useCallView((s) => s.minimized);
  // The first other person's video on screen (GROUP_PIP_VIDEO). Not of a call without captures:
  // the system draws that window, the app cannot keep it out of them.
  const pip = usePictureInPicture(GROUP_PIP_VIDEO, !!call && call.phase !== "incoming" && !minimized && !call.privacy.protected && anyPeerVideo(call));
  const [page, setPage] = useState(0);
  // Large calls: which videos are on screen now, and how tall (the media server sends only those).
  const view = useMemo(() => (call ? largeCallView(call, page, minimized) : null), [call, page, minimized]);
  const viewKey = view ? JSON.stringify(view) : "";
  useEffect(() => {
    if (view) setGroupVisibleTiles(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey]);
  if (!call) return null;
  if (call.phase === "incoming") return <Incoming call={call} />;
  // The user is in the group's chat: the call bar stands for this screen (CallBar.tsx).
  if (minimized) return null;
  // Shared screens first: they take a row of their own.
  const peers = Object.values(call.peers).sort((a, b) => Number(b.screenOn) - Number(a.screenOn));
  const hasCamera = !!call.localStream && call.localStream.getVideoTracks().length > 0;
  const count = peers.length + 1;
  // A pinned tile is shown large in either view.
  const speakerView = (call.layout === "speaker" || call.pinned !== null) && peers.length > 0;
  const main = speakerView ? mainTile(call) : null;
  // A large call shows the grid in pages.
  const allKeys = [ME, ...peers.map((p) => p.key)];
  const pages = call.sfu ? pageCount(allKeys.length) : 1;
  const shownPage = Math.min(page, pages - 1);
  const gridKeys = call.sfu ? pageOf(allKeys, shownPage) : allKeys;
  const tileOf = (key: string, strip?: boolean) =>
    key === ME ? (
      <SelfTile key={ME} call={call} strip={strip} />
    ) : (
      <Tile key={key} call={call} peer={call.peers[key]} strip={strip} recording={call.recorders.some((r) => r.key === key)} />
    );
  return (
    <div className="call-screen gcall" role="dialog" aria-modal="true" aria-label={t("groupCall.title")}>
      <div className="gcall-top">
        <div className="call-kind">
          <Icon name="lock" size={13} />
          {t("call.encrypted")}
        </div>
        <div className="call-name">{call.title}</div>
        {call.sfu && (
          <div className="call-kind" title={t("groupCall.large.hint", { max: call.maxParticipants })} data-testid="large-call-badge">
            <Icon name="users" size={13} />
            {t("groupCall.large.badge")}
          </div>
        )}
        <div className="call-status" data-active={call.phase === "active"}>
          {call.phase === "active"
            ? `${formatDuration(elapsed)} · ${t("groupCall.participants", { count, max: call.maxParticipants })}`
            : t("call.connecting")}
        </div>
        <GroupCapturePrivacy call={call} />
        <CaptureRequest call={call} />
        <RecordingBar call={call} />
        <LobbyRequests conversationId={call.conversationId} />
        <RaisedHands call={call} />
        {call.videoReduced && (
          <div className="call-quality" data-level="poor" role="status">
            <span className="call-quality-bars" aria-hidden>
              <i />
              <i data-on />
              <i data-on={false} />
            </span>
            {t("call.quality.videoReduced")}
          </div>
        )}
        {call.lowerHandAsk && call.hand !== null && <LowerHandAsk />}
        {call.screenOn && (
          <div className="call-sharing" role="status">
            <Icon name="screen" size={14} />
            {t("call.sharingScreen")}
            <button type="button" className="link-btn" onClick={() => void stopGroupScreenShare()}>
              {t("call.stopSharing")}
            </button>
          </div>
        )}
      </div>
      {main ? (
        <div className="gcall-speaker">
          <div className="gcall-main">{tileOf(main)}</div>
          <div className="gcall-strip">{[ME, ...peers.map((p) => p.key)].filter((k) => k !== main).map((k) => tileOf(k, true))}</div>
        </div>
      ) : (
        <div className="gcall-grid" data-count={Math.min(gridKeys.length, 9)}>
          {gridKeys.map((k) => tileOf(k))}
        </div>
      )}
      {!main && pages > 1 && (
        <div className="gcall-pages" role="navigation" data-testid="call-pages">
          <button type="button" className="link-btn" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)} aria-label={t("groupCall.large.prevPage")}>
            ‹
          </button>
          <span>{t("groupCall.large.page", { page: shownPage + 1, pages })}</span>
          <button type="button" className="link-btn" disabled={shownPage >= pages - 1} onClick={() => setPage(shownPage + 1)} aria-label={t("groupCall.large.nextPage")}>
            ›
          </button>
        </div>
      )}
      {call.phase === "active" && peers.length === 0 && <div className="gcall-alone">{t("groupCall.waiting")}</div>}
      <div className="call-actions gcall-actions">
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-on={call.muted}
          onClick={toggleGroupMute}
          aria-pressed={call.muted}
          aria-label={call.muted ? t("call.unmute") : t("call.mute")}
        >
          <Icon name={call.muted ? "micoff" : "mic"} size={24} />
          <span>{call.muted ? t("call.unmute") : t("call.mute")}</span>
        </button>
        <VoiceFxButton effect={call.voiceEffect} denoise={call.denoise} onChange={(c) => void setGroupVoiceEffect(c)} disabled={call.phase !== "active"} />
        {/* In a voice call the first press turns our camera on (store/groupCalls.ts). */}
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-on={call.video && !call.cameraOn}
          onClick={toggleGroupCamera}
          disabled={call.cameraStarting || (!hasCamera && call.phase !== "active")}
          aria-pressed={call.cameraOn}
          aria-label={call.cameraOn ? t("call.cameraOff") : t("call.cameraOn")}
        >
          <Icon name={call.cameraOn || !call.video ? "video" : "videooff"} size={24} />
          <span>{call.cameraOn ? t("call.cameraOff") : t("call.cameraOn")}</span>
        </button>
        <SwitchCameraButton stream={call.localStream} cameraOn={call.cameraOn && !call.screenOn} onCamera={(id) => void switchGroupCamera(id)} />
        <DeviceButton
          stream={call.localStream}
          onMic={(id) => void switchGroupMicrophone(id)}
          onCamera={(id) => void switchGroupCamera(id)}
          onSpeaker={(id) => void switchGroupSpeaker(id)}
          disabled={!call.localStream}
        />
        <ScreenShareButton
          on={call.screenOn}
          disabled={call.phase !== "active"}
          start={(sound) => void startGroupScreenShare(sound)}
          stop={() => void stopGroupScreenShare()}
        />
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-on={call.hand !== null}
          data-testid="raise-hand"
          onClick={toggleGroupHand}
          disabled={call.phase !== "active"}
          aria-pressed={call.hand !== null}
          aria-label={call.hand !== null ? t("groupCall.lowerHand") : t("groupCall.raiseHand")}
        >
          <Icon name="hand" size={24} />
          <span>{call.hand !== null ? t("groupCall.lowerHand") : t("groupCall.raiseHand")}</span>
        </button>
        <ReactionButton onReact={sendGroupReaction} disabled={call.phase !== "active"} />
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-testid="call-layout"
          onClick={() => setGroupLayout(call.layout === "grid" ? "speaker" : "grid")}
          aria-label={call.layout === "grid" ? t("groupCall.layoutSpeaker") : t("groupCall.layoutGrid")}
        >
          <Icon name={call.layout === "grid" ? "user" : "users"} size={24} />
          <span>{call.layout === "grid" ? t("groupCall.layoutSpeaker") : t("groupCall.layoutGrid")}</span>
        </button>
        <RecordButton call={call} />
        <PipButton pip={pip} />
        <button type="button" className="call-btn" data-tone="soft" data-testid="call-chat" onClick={() => openCallChat(call.conversationId)} aria-label={t("call.chat")}>
          <Icon name="chat" size={24} />
          <span>{t("call.chat")}</span>
        </button>
        <button type="button" className="call-btn" data-tone="danger" onClick={() => void leaveGroupCall()} aria-label={t("groupCall.leave")}>
          <Icon name="phone" size={26} style={{ transform: "rotate(135deg)" }} />
          <span>{t("groupCall.leave")}</span>
        </button>
      </div>
      <RecordingConsent call={call} />
    </div>
  );
}

/** "Call in progress — Join" at the top of a group conversation. */
export function GroupCallBanner({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const info = useGroupCall((s) => s.ongoing[conversationId]);
  const here = useGroupCall((s) => s.call?.conversationId === conversationId);
  const busy = useCall((s) => s.call !== null);
  const allowed = useCallSettings((s) => s.allow_calls);
  useEffect(() => {
    void refreshGroupCall(conversationId);
  }, [conversationId]);
  if (!info || info.ended || info.joined || here) return null;
  const count = info.participants.length;
  const full = count >= info.max_participants;
  // Known before joining: someone in there records.
  const recorded = info.participants.some((p) => p.recording);
  if (info.removed) {
    return (
      <div className="join-banner" role="status">
        <Icon name={info.video ? "video" : "phone"} size={17} />
        <span className="flex1">{t("groupCall.removedBanner")}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className="join-banner"
      disabled={busy || full || !allowed}
      onClick={() => openPreJoin(conversationId, { video: info.video && count < VIDEO_SUGGESTED_MAX })}
    >
      <Icon name={info.video ? "video" : "phone"} size={17} />
      <span className="flex1">
        {t(full ? "groupCall.bannerFull" : "groupCall.banner", { count })}
        {recorded && ` · ${t("recording.banner")}`}
        {!allowed && ` · ${t("call.callsOffBanner")}`}
      </span>
      {!full && allowed && <span className="link-btn">{t("groupCall.join")}</span>}
    </button>
  );
}
