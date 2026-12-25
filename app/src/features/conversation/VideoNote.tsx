// A video message in a chat: a circle that plays in place, with sound. Until it is played it shows
// a frame of the clip (its thumbnail), so the file is read only then, like any video.

import { Loader } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatBytes, formatDuration } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { resolveMediaSrc, useMediaSrc } from "../../lib/media";
import { endPlayback, takePlayback } from "../../lib/playingNow";
import type { Attachment, Message } from "../../lib/types";
import { keepVideoFrame } from "../../lib/videoFrame";
import { DownloadBadge } from "./Attachments";
import { downloadAttachment } from "./attachmentActions";

/** The thin ring around the circle, filled from the top (0..1). */
export function NoteRing({ progress }: { progress: number }) {
  return (
    <svg className="vnote-ring" viewBox="0 0 100 100" aria-hidden>
      <circle cx="50" cy="50" r="49" />
      {progress > 0 && <circle cx="50" cy="50" r="49" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - Math.min(1, progress)} />}
    </svg>
  );
}

interface CircleProps {
  /** What to play; undefined while there is nothing loaded. */
  src: string | undefined;
  poster: string | null;
  durationMs: number | null;
  /** Clicked with nothing loaded: load it, then `src` plays at once. */
  onOpen?: () => void;
  /** What the circle shows over the picture while there is nothing loaded (default: play). */
  waiting?: React.ReactNode;
  note?: string;
  disabled?: boolean;
}

/** The circle itself, also used for a recording not sent yet. */
export function NoteCircle({ src, poster, durationMs, onOpen, waiting, note, disabled }: CircleProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLVideoElement>(null);
  const asked = useRef(false);
  const [playing, setPlaying] = useState(false);
  // The clip is on screen (playing, or paused on the way), not its frame.
  const [shown, setShown] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState((durationMs ?? 0) / 1000);

  const play = () => {
    const el = ref.current;
    if (!el) return;
    takePlayback(el);
    el.play().catch((e: unknown) => {
      console.warn("video message playback failed", e);
      setPlaying(false);
    });
  };

  useEffect(() => {
    if (!src) return;
    const el = ref.current;
    if (asked.current) {
      asked.current = false;
      play();
    }
    return () => endPlayback(el);
  }, [src]);

  // `timeupdate` comes a few times a second: the ring would move in steps.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      if (ref.current) setTime(ref.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const toggle = () => {
    const el = ref.current;
    if (!src || !el) {
      asked.current = true;
      onOpen?.();
    } else if (el.paused) play();
    else el.pause();
  };

  return (
    <div className="vnote">
      <button
        type="button"
        className="vnote-face"
        disabled={disabled}
        aria-label={`${t("kinds.videoNote")}: ${playing ? t("voice.pause") : t("voice.play")}`}
        onClick={toggle}
      >
        {src && (
          <video
            ref={ref}
            src={src}
            playsInline
            preload="auto"
            onPlay={() => setPlaying(true)}
            onPlaying={() => setShown(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setShown(false);
              setTime(0);
              endPlayback(ref.current);
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (!durationMs && Number.isFinite(d) && d > 0) setLength(d);
            }}
          />
        )}
        {poster && !shown && <img src={poster} alt="" draggable={false} />}
        {!playing && <span className="vnote-overlay">{(!src && waiting) || <Icon name="play" size={40} />}</span>}
      </button>
      <NoteRing progress={length > 0 ? time / length : 0} />
      {(length > 0 || note) && (
        <span className="vnote-time">
          {length > 0 && formatDuration((shown ? time : length) * 1000)}
          {length > 0 && note && " · "}
          {note}
        </span>
      )}
    </div>
  );
}

export function VideoNote({ message, a, selecting }: { message: Message; a: Attachment; selecting: boolean }) {
  const locale = useLocale();
  // The file being played, by path: erased or replaced, it is no longer the one to show.
  const [file, setFile] = useState<{ path: string; url: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const src = file && file.path === a.local_path ? file.url : undefined;

  // On this device without a frame: one is taken from it and kept for the next time.
  const bare = useMediaSrc(a.thumbnail ? null : a.local_path, a.mime);
  useEffect(() => {
    if (bare && !a.thumbnail) keepVideoFrame(message.id, a.id, bare);
  }, [bare, a.thumbnail, a.id, message.id]);

  const open = async () => {
    if (loading) return;
    if (a.local_path) {
      setLoading(true);
      const url = await resolveMediaSrc(a.local_path, a.mime);
      setLoading(false);
      if (url) {
        setFile({ path: a.local_path, url });
        return;
      }
    }
    // Not here, or its file cannot be read any more.
    downloadAttachment(message, a);
  };

  return (
    <NoteCircle
      src={src}
      poster={a.thumbnail}
      durationMs={a.duration_ms}
      onOpen={() => void open()}
      // While messages are being selected a click selects this one.
      disabled={selecting}
      note={a.local_path ? undefined : formatBytes(a.size, locale)}
      waiting={
        a.download_state === "downloading" ? (
          <DownloadBadge a={a} onClick={() => undefined} />
        ) : loading ? (
          <Loader color="white" size="md" />
        ) : a.local_path ? undefined : (
          <IconDownload size={34} />
        )
      }
    />
  );
}
