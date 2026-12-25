// Records a video message from the composer: the camera's picture in a circle above it (mirrored,
// as in a mirror; the clip itself is not), with a ring that fills up to the longest length.
//
// As with voice messages, "stop" turns it into a draft to look at before it is sent, and so do
// reaching the limit and leaving the chat while recording. The draft stays in memory for its chat
// (uiStore.useVoiceDrafts); nothing is written to disk. The camera is on only while recording.

import { Loader, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconPlayerStopFilled } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { formatDuration } from "../../lib/format";
import { endPlayback, takePlayback } from "../../lib/playingNow";
import type { OutgoingAttachment } from "../../lib/types";
import { NOTE_MAX_MS, NOTE_MIN_MS, noteAttachment, openNoteCamera, recordNote, type NoteRecording } from "../../lib/videoNote";
import { getApp } from "../../store/app";
import { setVoiceDraft, type VoiceDraft } from "./uiStore";
import { NoteCircle, NoteRing } from "./VideoNote";

/** What happens to the recording when it stops: sent, kept as a draft, or thrown away. */
type StopMode = "send" | "draft" | null;

interface Props {
  conversationId: string;
  onCancel: () => void;
  onSend: (att: OutgoingAttachment) => void;
}

export function VideoNoteRecorder({ conversationId, onCancel, onSend }: Props) {
  const { t } = useTranslation();
  const preview = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const finishRef = useRef<((mode: StopMode) => void) | null>(null);
  const onSendRef = useRef(onSend);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    onSendRef.current = onSend;
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const el = preview.current;
    let gone = false;
    let done = false;
    let stream: MediaStream | null = null;
    let recording: NoteRecording | null = null;
    let startedAt = 0;
    let timer = 0;

    const release = () => {
      window.clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
      // Not the picture of a recorder that took this one's place meanwhile.
      if (el && el.srcObject === stream) el.srcObject = null;
    };
    const close = () => {
      if (!gone) onCancelRef.current();
    };
    const fail = (key: string, e: unknown) => {
      console.warn("video message", e);
      done = true;
      release();
      if (gone) return;
      notifications.show({ color: "red", message: i18n.t(key) });
      onCancelRef.current();
    };

    const finish = async (mode: StopMode) => {
      if (done) return;
      done = true;
      const ms = startedAt ? performance.now() - startedAt : 0;
      const size = el?.videoWidth ? { width: el.videoWidth, height: el.videoHeight } : null;
      const stopped = recording?.stop();
      release();
      if (!mode || !stopped || ms < NOTE_MIN_MS) return close();
      setFinishing(true);
      try {
        const clip = await stopped;
        if (!clip) throw new Error("the webview recorded nothing");
        const att = await noteAttachment(clip, ms, size);
        if (mode === "send") return onSendRef.current(att);
        // Not into the store of an account that was signed out meanwhile.
        if (getApp().conversations[conversationId]) setVoiceDraft(conversationId, { att, viewOnce: false });
        close();
      } catch (e) {
        fail("videoNote.failed", e);
      }
    };
    finishRef.current = (mode) => void finish(mode);

    const start = async () => {
      // A message still playing would be heard in the recording.
      if (el) takePlayback(el);
      endPlayback(el);
      let opened: MediaStream;
      try {
        opened = await openNoteCamera();
      } catch (e) {
        return fail("videoNote.cameraError", e);
      }
      stream = opened;
      // Cancelled while the system was asking or starting the camera.
      if (gone || done) return release();
      if (el) {
        el.srcObject = stream;
        await el.play().catch(() => undefined);
      }
      if (gone || done) return release();
      try {
        // Ended by itself (the camera was unplugged): what there is can still be sent.
        recording = recordNote(stream, () => void finish("draft"));
      } catch (e) {
        return fail("videoNote.failed", e);
      }
      await recording.started;
      if (gone || done) return;
      startedAt = performance.now();
      setLive(true);
      timer = window.setInterval(() => {
        const ms = performance.now() - startedAt;
        setElapsed(Math.min(ms, NOTE_MAX_MS));
        // One tick early: never over the limit.
        if (ms >= NOTE_MAX_MS - 100) void finish("draft");
      }, 100);
    };
    void start();

    return () => {
      gone = true;
      void finish("draft");
    };
  }, [conversationId]);

  return (
    <>
      <div className="vnote-stage">
        <div className="vnote" data-live>
          <div className="vnote-face">
            <video ref={preview} className="vnote-mirror" muted playsInline />
            {(!live || finishing) && (
              <span className="vnote-overlay">
                <Loader color="white" size="md" />
              </span>
            )}
          </div>
          <NoteRing progress={elapsed / NOTE_MAX_MS} />
        </div>
      </div>
      <Tooltip label={t("voice.cancel")}>
        <button type="button" className="composer-round" data-tone="danger" disabled={finishing} onClick={() => finishRef.current?.(null)} aria-label={t("voice.cancel")}>
          <Icon name="trash" size={20} />
        </button>
      </Tooltip>
      <div className="recorder">
        <span className="rec-dot" data-waiting={!live || finishing || undefined} />
        <span className="rec-time">{live ? `${formatDuration(elapsed)} / ${formatDuration(NOTE_MAX_MS)}` : t("videoNote.starting")}</span>
      </div>
      <Tooltip label={t("videoNote.review")}>
        <button type="button" className="composer-round" disabled={finishing || !live} aria-label={t("videoNote.review")} onClick={() => finishRef.current?.("draft")}>
          <IconPlayerStopFilled size={18} />
        </button>
      </Tooltip>
      <Tooltip label={t("videoNote.send")}>
        <button type="button" className="composer-send" disabled={finishing || !live} onClick={() => finishRef.current?.("send")} aria-label={t("videoNote.send")}>
          <Icon name="send" size={19} />
        </button>
      </Tooltip>
    </>
  );
}

/** A recorded video message waiting in the composer: watch it, then delete it or send it. */
export function VideoNoteDraftBar({ draft, onDelete, onSend }: { draft: VoiceDraft; onDelete: () => void; onSend: (d: VoiceDraft) => void }) {
  const { t } = useTranslation();
  const { att } = draft;
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const bytes = Uint8Array.from(atob(att.data_base64 ?? ""), (c) => c.charCodeAt(0));
    const u = URL.createObjectURL(new Blob([bytes], { type: att.mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [att]);

  return (
    <>
      <div className="vnote-stage">
        <NoteCircle src={url} poster={att.thumbnail ?? null} durationMs={att.duration_ms ?? null} />
      </div>
      <Tooltip label={t("voice.discard")}>
        <button type="button" className="composer-round" data-tone="danger" onClick={onDelete} aria-label={t("voice.discard")}>
          <Icon name="trash" size={20} />
        </button>
      </Tooltip>
      <div className="recorder" role="group" aria-label={t("videoNote.draft")}>
        <span className="truncate">{t("kinds.videoNote")}</span>
        <span className="rec-time">{formatDuration(att.duration_ms ?? 0)}</span>
      </div>
      <Tooltip label={t("videoNote.send")}>
        <button type="button" className="composer-send" onClick={() => onSend(draft)} aria-label={t("videoNote.send")}>
          <Icon name="send" size={19} />
        </button>
      </Tooltip>
    </>
  );
}
