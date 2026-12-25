// The pre-join screen of group calls, conferences and call links (1:1 calls do not have one):
// a camera preview, microphone and camera on or off, the devices (DeviceButton.tsx), who is in
// the call already and whether it is full; then Join. Opened from a call link's link by someone
// not in it yet, it also asks to join when an admin's approval is needed and waits in the lobby
// until an admin lets them in (or turns them away).

import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { UserAvatar } from "../../components/UserAvatar";
import i18n from "../../i18n";
import { api, parseError } from "../../lib/api";
import { callPresence, linkStanding, namesLine, type LinkStanding } from "../../lib/callLinks";
import { openDevice, refreshDevices, useDevicePrefs } from "../../lib/mediaDevices";
import type { InvitePreview } from "../../lib/types";
import { errorText, reloadConversations } from "../../store/actions";
import { useApp } from "../../store/app";
import { joinGroupCall, refreshGroupCall, startGroupCall, useGroupCall } from "../../store/groupCalls";
import { DeviceButton } from "./DeviceButton";
import "./call-links.css";

const PREVIEW_VIDEO: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 360 } };
/** How often the lobby asks whether an admin answered. */
const LOBBY_POLL_MS = 3_000;

/** The camera alone, for the preview (the call opens its own devices). */
function useCameraPreview(on: boolean): MediaStream | null {
  const camera = useDevicePrefs((s) => s.camera);
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    if (!on || !navigator.mediaDevices?.getUserMedia) {
      setStream(null);
      return;
    }
    let alive = true;
    let opened: MediaStream | null = null;
    openDevice("video", PREVIEW_VIDEO, camera)
      .then(({ stream }) => {
        opened = stream;
        if (alive) setStream(stream);
        else stream.getTracks().forEach((t) => t.stop());
        void refreshDevices();
      })
      .catch((e) => {
        console.warn("camera preview", e);
        if (alive) setStream(null);
      });
    return () => {
      alive = false;
      opened?.getTracks().forEach((t) => t.stop());
    };
  }, [on, camera]);
  return stream;
}

function PreviewVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay muted playsInline className="prejoin-video" data-testid="prejoin-video" />;
}

interface Props {
  /** The group's conversation, when we are in it. */
  conversationId: string | null;
  /** Opened from a call link's link by someone not in it (yet). */
  link?: string;
  preview?: InvitePreview;
  video: boolean;
  /** Start a large call (through the media server). */
  large?: boolean;
}

function PreJoin({ conversationId: initialConv, link, preview: initialPreview, video, large }: Props) {
  const { t } = useTranslation();
  const [conversationId, setConversationId] = useState(initialConv);
  const [preview, setPreview] = useState(initialPreview ?? null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(video);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stream = useCameraPreview(camOn);
  const setPref = useDevicePrefs((s) => s.setPref);
  const conv = useApp((s) => (conversationId ? s.conversations[conversationId] : undefined));
  const info = useGroupCall((s) => (conversationId ? s.ongoing[conversationId] : undefined));
  const contacts = useApp((s) => s.contacts);
  const members = useApp((s) => (conversationId ? s.groups[conversationId]?.members : undefined));
  const standing: LinkStanding = conversationId ? "join" : preview ? linkStanding(preview) : "join";

  useEffect(() => {
    if (conversationId) void refreshGroupCall(conversationId);
  }, [conversationId]);

  // The lobby: until an admin answers.
  useEffect(() => {
    if (standing !== "waiting" || !link) return;
    let alive = true;
    const timer = window.setInterval(() => {
      api
        .previewGroupInvite({ link })
        .then(async (p) => {
          if (!alive) return;
          if (p.is_member) {
            await reloadConversations();
            if (!alive) return;
            setConversationId(p.conversation_id);
          }
          // Turned away: the server no longer says what the link leads to, so the name we have stays.
          setPreview((old) => (old && p.banned && !p.is_member ? { ...old, requested: false, banned: true } : p));
        })
        .catch(() => undefined);
    }, LOBBY_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [standing, link]);

  const presence = callPresence(info);
  const names = presence.people.map(
    (id) => members?.find((m) => m.account_id === id)?.display_name ?? contacts[id]?.display_name ?? t("common.someone"),
  );
  const { shown, more } = namesLine(names);
  const title = conv?.title ?? preview?.name ?? "";
  const live = !!info && !info.ended;

  const enter = (convId: string) => {
    modals.closeAll();
    const opts = { video: camOn, muted: !micOn, large };
    const ongoing = useGroupCall.getState().ongoing[convId];
    if (ongoing && !ongoing.ended) void joinGroupCall(convId, opts);
    else void startGroupCall(convId, opts);
  };

  /** Joins the call link's group with the link (or asks to), then the call. */
  const viaLink = async () => {
    if (!link) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.joinGroupByLink({ link });
      if (r.status === "requested") {
        setPreview((p) => (p ? { ...p, requested: true } : p));
      } else {
        await reloadConversations();
        if (r.conversation_id) {
          setConversationId(r.conversation_id);
          enter(r.conversation_id);
        }
      }
    } catch (e) {
      const code = parseError(e).code;
      if (code === "banned") setPreview((p) => (p ? { ...p, banned: true } : p));
      else setError(errorText(e));
    }
    setBusy(false);
  };

  const cancelRequest = async () => {
    if (!preview) return;
    setBusy(true);
    await api.cancelJoinRequest({ group_id: preview.group_id }).catch(() => undefined);
    setPreview({ ...preview, requested: false });
    setBusy(false);
  };

  let status: string;
  if (standing === "ended") status = t("errors.call_link_ended");
  else if (standing === "denied") status = t("preJoin.denied");
  else if (standing === "waiting") status = t("preJoin.waiting");
  else if (presence.full) status = t("preJoin.full");
  else if (presence.people.length > 0)
    status = more > 0 ? t("preJoin.inCallMore", { names: shown.join(", "), count: more }) : t("preJoin.inCall", { names: shown.join(", ") });
  else if (live || !conversationId) status = standing === "ask" ? t("invite.needsApproval") : "";
  else status = t("preJoin.nobody");

  return (
    <div className="prejoin" data-testid="prejoin">
      <div className="prejoin-stage">
        {camOn && stream ? (
          <PreviewVideo stream={stream} />
        ) : (
          <div className="prejoin-off">
            <UserAvatar name={title} path={conv?.avatar_path ?? null} seed={conversationId ?? preview?.group_id ?? title} size={72} group />
            {!camOn && <span className="hint">{t("preJoin.cameraOff")}</span>}
          </div>
        )}
        <div className="prejoin-controls">
          <button
            type="button"
            className="call-btn"
            data-tone="soft"
            data-size="sm"
            data-on={!micOn}
            aria-pressed={!micOn}
            onClick={() => setMicOn((m) => !m)}
            aria-label={micOn ? t("call.mute") : t("call.unmute")}
            data-testid="prejoin-mic"
          >
            <Icon name={micOn ? "mic" : "micoff"} size={20} />
            <span>{micOn ? t("call.mute") : t("call.unmute")}</span>
          </button>
          <button
            type="button"
            className="call-btn"
            data-tone="soft"
            data-size="sm"
            data-on={!camOn}
            aria-pressed={camOn}
            onClick={() => setCamOn((c) => !c)}
            aria-label={camOn ? t("call.cameraOff") : t("call.cameraOn")}
            data-testid="prejoin-camera"
          >
            <Icon name={camOn ? "video" : "videooff"} size={20} />
            <span>{camOn ? t("call.cameraOff") : t("call.cameraOn")}</span>
          </button>
          <DeviceButton
            small
            stream={stream}
            onMic={(id) => setPref("mic", id)}
            onCamera={(id) => setPref("camera", id)}
            onSpeaker={(id) => setPref("speaker", id)}
          />
        </div>
      </div>
      <div className="prejoin-info">
        <div className="prejoin-title">{title}</div>
        {status && (
          <div className="hint" data-testid="prejoin-status" data-full={presence.full} style={standing === "denied" || standing === "ended" ? { color: "var(--danger)" } : undefined}>
            {status}
          </div>
        )}
        {standing === "waiting" && <Loader size="sm" />}
        {error && <div className="error-text">{error}</div>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        {standing === "waiting" ? (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void cancelRequest()}>
            {t("invite.cancelRequest")}
          </button>
        ) : standing === "ask" ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void viaLink()} data-testid="prejoin-ask">
            {t("invite.askToJoin")}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || presence.full || standing !== "join"}
            onClick={() => (conversationId ? enter(conversationId) : void viaLink())}
            data-testid="prejoin-join"
          >
            {conversationId && !live ? t("preJoin.start") : t("groupCall.join")}
          </button>
        )}
      </div>
    </div>
  );
}

/** The pre-join screen of a group's call (a group we are in). */
/** `large`: a large call through the media server, if the server has one (store/groupCalls.ts). */
export function openPreJoin(conversationId: string, opts: { video?: boolean; large?: boolean } = {}) {
  const conv = useApp.getState().conversations[conversationId];
  // Already in a call: the call functions say why not.
  if (!conv || conv.kind !== "group" || useGroupCall.getState().call) {
    void startGroupCall(conversationId, opts);
    return;
  }
  modals.open({
    title: i18n.t("preJoin.title"),
    size: "lg",
    children: <PreJoin conversationId={conversationId} video={opts.video === true} large={opts.large} />,
  });
}

/** The pre-join screen of a call link opened from its link. */
export function openCallLinkPreJoin(link: string, preview: InvitePreview) {
  modals.closeAll();
  modals.open({
    title: i18n.t("preJoin.title"),
    size: "lg",
    children: <PreJoin conversationId={preview.is_member ? preview.conversation_id : null} link={link} preview={preview} video />,
  });
}
