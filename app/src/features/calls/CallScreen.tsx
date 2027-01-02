// Full-window call screen: incoming (accept / decline), outgoing, connecting, active.
// Video calls show the peer's video full-window and our camera picture-in-picture; a shared
// screen (ours or the peer's) uses the same layout, the peer's screen in place of its camera.
// A voice call moves to that layout when either side turns its camera on (and back when all
// video is off). "Add a person" picks contacts and continues the call as a group call
// (store/calls.ts `addToCall`).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { ContactPicker } from "../chats/ContactPicker";
import { ConvOfficialBadge } from "../chats/ConvOfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import { isProtected } from "../../lib/callPrivacy";
import { videoLayout } from "../../lib/callCamera";
import {
  ADD_MAX,
  acceptCall,
  addToCall,
  answerScreenRequest,
  askForScreen,
  declineCall,
  hangUp,
  sendCallReaction,
  setVoiceEffect,
  startScreenShare,
  stopScreenShare,
  switchCamera,
  switchMicrophone,
  switchSpeaker,
  toggleCamera,
  toggleMute,
  useCall,
  type CallState,
} from "../../store/calls";
import { openCallChat, useCallView } from "../../store/callView";
import { statusText, useElapsed } from "./callStatus";
import { CapturePrivacy } from "./CapturePrivacy";
import { DeviceButton, SwitchCameraButton } from "./DeviceButton";
import { DeclineWithMessage } from "./DeclineWithMessage";
import { ScreenShareButton } from "./ScreenShareButton";
import { VoiceFxButton } from "./VoiceFxButton";
import { VoiceWaves } from "./VoiceWaves";
import { PipButton } from "./PipButton";
import { usePictureInPicture } from "./usePictureInPicture";
import { FloatingReactions, ReactionButton } from "./CallReactions";

/** Reactions of both sides float up from the bottom: the peer's on the left, ours on the right. */
function CallReactionsLayer() {
  return (
    <div className="call-reactions-layer" aria-hidden={false}>
      <FloatingReactions sender="peer" className="call-reactions-peer" />
      <FloatingReactions sender="me" className="call-reactions-me" />
    </div>
  );
}

/** "Weak connection" notice of an active call (lib/callAudio.ts), why our camera stopped, and
 *  that the video we send is reduced (lib/callVideo.ts). */
function QualityNotice({ call }: { call: CallState }) {
  const { t } = useTranslation();
  if (call.phase !== "active") return null;
  const weak = call.quality !== "good";
  if (!weak && !call.autoCameraOff && !call.videoReduced) return null;
  const text = call.autoCameraOff
    ? t("call.quality.cameraStopped")
    : call.videoReduced
      ? t("call.quality.videoReduced")
      : call.qualityWho === "me"
      ? t("call.quality.mine")
      : call.qualityWho === "peer"
        ? t("call.quality.peer", { name: call.peerName })
        : t("call.quality.weak");
  return (
    <div className="call-quality" data-level={!weak ? "poor" : call.quality} role="status">
      <span className="call-quality-bars" aria-hidden>
        <i />
        <i data-on={call.quality !== "bad"} />
        <i data-on={false} />
      </span>
      {text}
    </div>
  );
}

/** Muted <video> bound to a MediaStream (audio plays elsewhere). `version` changes when a track
 *  was added to the same stream (or replaced: another camera): the element is bound again so it
 *  picks the track up. */
export function StreamVideo({ stream, className, mirror, version }: { stream: MediaStream; className: string; mirror?: boolean; version?: number | string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [stream, version]);
  return <video ref={ref} className={className} data-mirror={mirror} autoPlay playsInline muted />;
}

function MuteButton({ call }: { call: CallState }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-on={call.muted}
      onClick={toggleMute}
      disabled={call.phase === "outgoing" && !call.video}
      aria-pressed={call.muted}
      aria-label={call.muted ? t("call.unmute") : t("call.mute")}
    >
      <Icon name={call.muted ? "micoff" : "mic"} size={24} />
      <span>{call.muted ? t("call.unmute") : t("call.mute")}</span>
    </button>
  );
}

/** Our camera: on / off; in a voice call the first press turns it on (store/calls.ts). With a
 *  peer on an older version the button stays, dimmed: pressing it says the peer must update. */
function CameraButton({ call }: { call: CallState }) {
  const { t } = useTranslation();
  const hasCamera = !!call.localStream && call.localStream.getVideoTracks().length > 0;
  const inProgress = call.phase === "active" || call.phase === "connecting";
  const needsUpdate = !hasCamera && inProgress && !call.peerCanCamera;
  const label = call.cameraOn ? t("call.cameraOff") : t("call.cameraOn");
  return (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-on={call.video && !call.cameraOn}
      data-dim={needsUpdate || undefined}
      onClick={toggleCamera}
      disabled={call.screenOn || call.cameraStarting || (!hasCamera && !inProgress)}
      aria-pressed={call.cameraOn}
      aria-label={label}
      title={needsUpdate ? t("call.cameraNeedsUpdate", { name: call.peerName }) : undefined}
    >
      <Icon name={call.cameraOn || !call.video ? "video" : "videooff"} size={24} />
      <span>{label}</span>
    </button>
  );
}

/** Adds people to the call, which then continues as a group call. With a peer on an older
 *  version the button stays, dimmed: pressing it says the peer must update. */
function AddPersonButton({ call, small }: { call: CallState; small?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const needsUpdate = call.phase === "active" && !call.peerCanGroup;
  const label = call.moving ? t("call.adding") : t("call.addPerson");
  const close = () => {
    setOpen(false);
    setPicked([]);
  };
  return (
    <>
      <button
        type="button"
        className="call-btn"
        data-tone="soft"
        data-size={small ? "sm" : undefined}
        data-dim={needsUpdate || undefined}
        // An older peer: the action itself says why it cannot be done.
        onClick={() => (needsUpdate ? void addToCall(["-"]) : setOpen(true))}
        disabled={call.phase !== "active" || call.moving}
        aria-label={label}
        title={needsUpdate ? t("call.addNeedsUpdate", { name: call.peerName }) : undefined}
      >
        <Icon name="plus" size={small ? 20 : 24} />
        <span>{label}</span>
      </button>
      {open && (
        <div className="call-add" role="dialog" aria-modal="true" aria-label={t("call.addTitle")}>
          <div className="call-add-card">
            <div className="call-add-title">{t("call.addTitle")}</div>
            <div className="call-add-hint">{t("call.addHint", { name: call.peerName })}</div>
            <ContactPicker selected={picked} onChange={(ids) => setPicked(ids.slice(0, ADD_MAX))} exclude={[call.peerAccountId]} height={300} />
            <div className="call-add-actions">
              <button type="button" className="link-btn" onClick={close}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn"
                disabled={picked.length === 0}
                onClick={() => {
                  const ids = picked;
                  close();
                  void addToCall(ids);
                }}
              >
                {t("call.addConfirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Share / stop sharing our screen (desktop webviews only). */
function ScreenButton({ call, small }: { call: CallState; small?: boolean }) {
  return (
    <ScreenShareButton
      on={call.screenOn}
      small={small}
      disabled={call.phase !== "active" && call.phase !== "connecting"}
      start={(sound) => void startScreenShare(sound)}
      stop={() => void stopScreenShare()}
    />
  );
}

/** Opens the conversation with the peer; the call goes on in the call bar (CallBar.tsx). */
/** Microphone / camera / speaker of this call (DeviceButton.tsx). */
function Devices({ call, small }: { call: CallState; small?: boolean }) {
  return (
    <DeviceButton
      stream={call.localStream}
      onMic={(id) => void switchMicrophone(id)}
      onCamera={(id) => void switchCamera(id)}
      onSpeaker={(id) => void switchSpeaker(id)}
      disabled={!call.localStream}
      small={small}
    />
  );
}

function ChatButton({ call, small }: { call: CallState; small?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-size={small ? "sm" : undefined}
      data-testid="call-chat"
      onClick={() => openCallChat(call.conversationId)}
      aria-label={t("call.chat")}
    >
      <Icon name="chat" size={small ? 20 : 24} />
      <span>{t("call.chat")}</span>
    </button>
  );
}

/** Asks the peer to share its screen. */
function AskScreenButton({ call, small }: { call: CallState; small?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="call-btn"
      data-tone="soft"
      data-size={small ? "sm" : undefined}
      onClick={askForScreen}
      disabled={call.screenAsked || call.remoteScreenOn || (call.phase !== "active" && call.phase !== "connecting")}
      aria-label={t("call.askScreen")}
    >
      <Icon name="eye" size={small ? 20 : 24} />
      <span>{t("call.askScreen")}</span>
    </button>
  );
}

/** The peer asks to see our screen: share, or not now. */
function ScreenRequest({ call }: { call: CallState }) {
  const { t } = useTranslation();
  if (!call.screenRequest) return null;
  return (
    <div className="call-screen-request" role="alertdialog" aria-label={t("call.screenRequest", { name: call.peerName })}>
      <Icon name="screen" size={20} />
      <span>{t("call.screenRequest", { name: call.peerName })}</span>
      <button type="button" className="btn" onClick={() => void answerScreenRequest(true)}>
        {t("call.screenRequestShare")}
      </button>
      <button type="button" className="link-btn" onClick={() => void answerScreenRequest(false)}>
        {t("call.screenRequestNo")}
      </button>
    </div>
  );
}

/** Under the status: we share our screen, or we asked for the peer's. */
function ScreenStatus({ call }: { call: CallState }) {
  const { t } = useTranslation();
  if (call.screenOn) {
    return (
      <div className="call-sharing" role="status">
        <Icon name="screen" size={14} />
        {t("call.sharingScreen")}
        <button type="button" className="link-btn" onClick={() => void stopScreenShare()}>
          {t("call.stopSharing")}
        </button>
      </div>
    );
  }
  if (call.screenAsked) return <div className="call-status">{t("call.askedScreen", { name: call.peerName })}</div>;
  return null;
}

function EndButton() {
  const { t } = useTranslation();
  return (
    <button type="button" className="call-btn" data-tone="danger" onClick={() => void hangUp()} aria-label={t("call.end")}>
      <Icon name="phone" size={26} style={{ transform: "rotate(135deg)" }} />
      <span>{t("call.end")}</span>
    </button>
  );
}

function VideoCall({ call, elapsed }: { call: CallState; elapsed: number }) {
  const { t } = useTranslation();
  const hasCamera = !!call.localStream && call.localStream.getVideoTracks().length > 0;
  const remoteTracks = !!call.remoteStream && call.remoteStream.getVideoTracks().length > 0;
  // The peer's video is its screen (shown whole, never cropped) or its camera.
  const remoteScreen = remoteTracks && call.remoteScreenOn;
  const remoteVideo = remoteTracks && !remoteScreen && call.remoteCameraOn;
  // The system's floating window is not ours to keep out of captures.
  const pip = usePictureInPicture(".call-video .call-remote", (remoteScreen || remoteVideo) && call.phase !== "incoming" && !isProtected(call.privacy));
  return (
    <div className="call-screen call-video" role="dialog" aria-modal="true" aria-label={t("call.videoTitle")}>
      {remoteScreen ? (
        <>
          <StreamVideo stream={call.remoteStream!} className="call-remote call-remote-screen" version={call.remoteVersion} />
          <div className="call-screen-label">
            <Icon name="screen" size={14} />
            {t("call.peerScreen", { name: call.peerName })}
          </div>
        </>
      ) : remoteVideo ? (
        <StreamVideo stream={call.remoteStream!} className="call-remote" version={call.remoteVersion} />
      ) : (
        <div className="call-video-placeholder">
          <div className="call-avatar" data-pulse={call.phase !== "active"}>
            <VoiceWaves call={call} />
            <UserAvatar name={call.peerName} path={call.peerAvatar} seed={call.conversationId} size={128} />
          </div>
          {call.phase === "active" && (call.video || call.cameraOn) && !call.remoteCameraOn && (
            <div className="call-status">{t("call.peerCameraOff")}</div>
          )}
        </div>
      )}
      <div className="call-video-top" data-compact={remoteScreen}>
        <div className="call-kind">
          <Icon name="lock" size={13} />
          {t("call.encrypted")}
        </div>
        <div className="call-name-line">
          <div className="call-name">{call.peerName}</div>
          <ConvOfficialBadge conversationId={call.conversationId} size={20} />
        </div>
        <div className="call-status" data-active={call.phase === "active"}>
          {statusText(call, elapsed, t)}
        </div>
        <CapturePrivacy call={call} />
        <QualityNotice call={call} />
        <ScreenStatus call={call} />
      </div>
      <ScreenRequest call={call} />
      {/* Our camera is not on the wire while the screen is shared. */}
      {hasCamera && call.cameraOn && !call.screenOn && (
        <StreamVideo stream={call.localStream!} className="call-local" mirror version={call.localStream!.getVideoTracks()[0]?.id} />
      )}
      <div className="call-actions call-video-actions">
        <MuteButton call={call} />
        {/* As soon as our microphone is open, so the voice is already changed when the other side answers. */}
        <VoiceFxButton effect={call.voiceEffect} denoise={call.denoise} onChange={(c) => void setVoiceEffect(c)} disabled={!call.localStream} />
        <CameraButton call={call} />
        <SwitchCameraButton stream={call.localStream} cameraOn={call.cameraOn && !call.screenOn} onCamera={(id) => void switchCamera(id)} />
        <Devices call={call} />
        <ScreenButton call={call} />
        <AskScreenButton call={call} />
        <AddPersonButton call={call} />
        <PipButton pip={pip} />
        <ReactionButton onReact={sendCallReaction} disabled={call.phase !== "active"} />
        <ChatButton call={call} />
        <EndButton />
      </div>
      <CallReactionsLayer />
    </div>
  );
}

export function CallScreen() {
  const { t } = useTranslation();
  const call = useCall((s) => s.call);
  const elapsed = useElapsed(call?.connectedAt ?? null);
  const minimized = useCallView((s) => s.minimized);
  if (!call) return null;
  const incoming = call.phase === "incoming";
  // The user is in the chat: the call bar stands for this screen (an incoming call always rings here).
  if (minimized && !incoming) return null;
  // A shared screen (either side's) needs the full window too.
  if (videoLayout(call) && !incoming) return <VideoCall call={call} elapsed={elapsed} />;

  return (
    <div className="call-screen" role="dialog" aria-modal="true" aria-label={t(call.video ? "call.videoTitle" : "call.title")}>
      <div className="call-card">
        <div className="call-kind">
          <Icon name={call.video ? "video" : "lock"} size={13} />
          {t("call.encrypted")}
        </div>
        <div className="call-avatar" data-pulse={call.phase !== "active"}>
          <VoiceWaves call={call} />
          <UserAvatar name={call.peerName} path={call.peerAvatar} seed={call.conversationId} size={112} />
        </div>
        <div className="call-name-line">
          <div className="call-name">{call.peerName}</div>
          <ConvOfficialBadge conversationId={call.conversationId} size={20} />
        </div>
        <div className="call-status" data-active={call.phase === "active"}>
          {statusText(call, elapsed, t)}
        </div>
        <CapturePrivacy call={call} />
        <QualityNotice call={call} />
        <ScreenStatus call={call} />
        <ScreenRequest call={call} />
        <div className="call-actions">
          {incoming ? (
            <>
              <button type="button" className="call-btn" data-tone="danger" onClick={() => void declineCall()} aria-label={t("call.decline")}>
                <Icon name="phone" size={26} style={{ transform: "rotate(135deg)" }} />
                <span>{t("call.decline")}</span>
              </button>
              <button type="button" className="call-btn" data-tone="accept" onClick={() => void acceptCall()} aria-label={t("call.accept")}>
                <Icon name={call.video ? "video" : "phone"} size={26} />
                <span>{t("call.accept")}</span>
              </button>
            </>
          ) : (
            <>
              <MuteButton call={call} />
              <CameraButton call={call} />
              <VoiceFxButton effect={call.voiceEffect} denoise={call.denoise} onChange={(c) => void setVoiceEffect(c)} disabled={!call.localStream} />
              <EndButton />
            </>
          )}
        </div>
        {incoming && <DeclineWithMessage key={call.callId} call={call} />}
        {!incoming && (
          <div className="call-actions call-actions-secondary">
            <ChatButton call={call} small />
            <Devices call={call} small />
            <ScreenButton call={call} small />
            <AskScreenButton call={call} small />
            <AddPersonButton call={call} small />
            <ReactionButton onReact={sendCallReaction} disabled={call.phase !== "active"} small />
          </div>
        )}
      </div>
      {!incoming && <CallReactionsLayer />}
    </div>
  );
}
