// The call in progress while the user is in a chat (store/callView.ts): a bar at the top of the
// window with the name, the duration, mute and end. Pressing it brings the call screen back.
// The peer's camera or screen of a one-to-one call stays visible in a small floating window.

import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatDuration } from "../../lib/format";
import { hangUp, toggleMute, useCall } from "../../store/calls";
import { showCallScreen, useCallView } from "../../store/callView";
import { leaveGroupCall, toggleGroupMute, useGroupCall } from "../../store/groupCalls";
import { StreamVideo } from "./CallScreen";
import { statusText, useElapsed } from "./callStatus";

interface BarProps {
  name: string;
  status: string;
  video: boolean;
  muted: boolean;
  muteDisabled?: boolean;
  /** Someone records the call (conferences): shown here too. */
  recording?: boolean;
  onMute: () => void;
  onEnd: () => void;
  endLabel: string;
}

function Bar({ name, status, video, muted, muteDisabled, recording, onMute, onEnd, endLabel }: BarProps) {
  const { t } = useTranslation();
  const muteLabel = muted ? t("call.unmute") : t("call.mute");
  return (
    <div className="call-bar" role="region" aria-label={t("call.backToCall")} data-testid="call-bar">
      <button type="button" className="call-bar-main" onClick={showCallScreen} title={t("call.backToCall")}>
        <Icon name={video ? "video" : "phone"} size={17} />
        <span className="call-bar-name">{name}</span>
        <span className="call-bar-status">{status}</span>
        {recording && <span className="gcall-rec-dot" role="img" title={t("recording.tile")} aria-label={t("recording.tile")} />}
        <span className="call-bar-back">{t("call.backToCall")}</span>
      </button>
      <button
        type="button"
        className="call-bar-btn"
        data-on={muted}
        onClick={onMute}
        disabled={muteDisabled}
        aria-pressed={muted}
        aria-label={muteLabel}
        title={muteLabel}
      >
        <Icon name={muted ? "micoff" : "mic"} size={17} />
      </button>
      <button type="button" className="call-bar-btn" data-tone="danger" onClick={onEnd} aria-label={endLabel} title={endLabel}>
        <Icon name="phone" size={17} style={{ transform: "rotate(135deg)" }} />
      </button>
    </div>
  );
}

function OneToOneBar() {
  const { t } = useTranslation();
  const call = useCall((s) => s.call);
  const elapsed = useElapsed(call?.connectedAt ?? null);
  if (!call || call.phase === "incoming") return null;
  const remoteTracks = !!call.remoteStream && call.remoteStream.getVideoTracks().length > 0;
  const remoteVideo = remoteTracks && (call.remoteScreenOn || call.remoteCameraOn);
  return (
    <>
      <Bar
        name={call.peerName}
        status={statusText(call, elapsed, t)}
        video={call.video || call.cameraOn}
        muted={call.muted}
        muteDisabled={call.phase === "outgoing" && !call.video}
        onMute={toggleMute}
        onEnd={() => void hangUp()}
        endLabel={t("call.end")}
      />
      {remoteVideo && (
        <button type="button" className="call-pip" onClick={showCallScreen} aria-label={t("call.backToCall")} title={t("call.backToCall")}>
          <StreamVideo stream={call.remoteStream!} className="call-pip-video" version={call.remoteVersion} />
        </button>
      )}
    </>
  );
}

function GroupBar() {
  const { t } = useTranslation();
  const call = useGroupCall((s) => s.call);
  const elapsed = useElapsed(call?.joinedAt ?? null);
  if (!call || call.phase === "incoming") return null;
  return (
    <Bar
      name={call.title}
      status={call.phase === "active" ? formatDuration(elapsed) : t("call.connecting")}
      video={call.video || call.cameraOn}
      muted={call.muted}
      recording={call.recorders.length > 0 || !!call.recording}
      onMute={toggleGroupMute}
      onEnd={() => void leaveGroupCall()}
      endLabel={t("groupCall.leave")}
    />
  );
}

export function CallBar() {
  const minimized = useCallView((s) => s.minimized);
  if (!minimized) return null;
  return (
    <>
      <OneToOneBar />
      <GroupBar />
    </>
  );
}
