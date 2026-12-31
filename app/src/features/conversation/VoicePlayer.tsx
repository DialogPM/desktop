import { Loader } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatDuration } from "../../lib/format";
import { useMediaSrc } from "../../lib/media";
import { endPlayback, takePlayback } from "../../lib/playingNow";
import type { Attachment, Message } from "../../lib/types";
import { nextVoiceId } from "../../lib/voiceQueue";
import { getApp } from "../../store/app";
import { TranscribeOffer, TranscriptSection, useVoiceTextShown } from "../voiceText/VoiceTranscript";
import { downloadAttachment } from "./attachmentActions";

const SPEEDS = [1, 1.5, 2];
const BARS = 34;
/** In the wider player, which has the button for the text (features/voiceText). */
const WIDE_BARS = 52;

// Continuous playback (lib/voiceQueue.ts): the players on screen, by message id, and the voice
// messages played in this run of the app. The speed carries over to the next message.
const players = new Map<string, (speed: number) => void>();
const played = new Set<string>();

function resample(wave: number[] | null, n: number): number[] {
  if (!wave || wave.length === 0) return Array.from({ length: n }, () => 0.3);
  return Array.from({ length: n }, (_, i) => {
    const v = wave[Math.floor((i / n) * wave.length)] ?? 0.2;
    return Math.max(0.1, Math.min(1, v));
  });
}

export function Waveform({
  wave,
  progress,
  onSeek,
  count = BARS,
}: {
  wave: number[] | null;
  progress: number;
  onSeek?: (p: number) => void;
  count?: number;
}) {
  const bars = resample(wave, count);
  return (
    <div
      className="waveform"
      onPointerDown={(e) => {
        if (!onSeek) return;
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
      }}
    >
      {bars.map((v, i) => (
        <i key={i} data-played={i / count < progress} style={{ height: 5 + Math.round(v * 21) }} />
      ))}
    </div>
  );
}

/** A voice message in a bubble; when it ends, the next unplayed voice message plays on its own. */
export function VoicePlayer({ message, a, selecting }: { message: Message; a: Attachment; selecting?: boolean }) {
  const { t } = useTranslation();
  const wide = useVoiceTextShown();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState((a.duration_ms ?? 0) / 1000);
  const [speed, setSpeed] = useState(1);
  const src = useMediaSrc(a.local_path, a.mime);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = audioRef.current;
    return () => endPlayback(el);
  }, []);

  const start = (rate: number) => {
    const el = audioRef.current;
    if (!el) return;
    takePlayback(el);
    played.add(message.id);
    el.playbackRate = rate;
    el.play().catch((e: unknown) => {
      console.warn("voice playback failed", e);
      setPlaying(false);
    });
  };

  // Reachable by the message before this one when it ends (only once the audio is loaded).
  useEffect(() => {
    if (!src) return;
    const play = (rate: number) => {
      setSpeed(rate);
      rootRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      start(rate);
    };
    players.set(message.id, play);
    return () => {
      if (players.get(message.id) === play) players.delete(message.id);
    };
  });

  const playNext = () => {
    const s = getApp();
    const ids = s.convMessages[message.conversation_id]?.ids ?? [];
    const next = nextVoiceId(ids, s.messages, message.id, played);
    if (next) players.get(next)?.(speed);
  };

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) start(speed);
    else el.pause();
  };

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const progress = duration > 0 ? time / duration : 0;

  return (
    <>
      <div className="voice" data-wide={wide || undefined} ref={rootRef} onClick={(e) => e.stopPropagation()}>
        {!src ? (
          a.download_state === "downloading" ? (
            <span className="voice-play">
              <Loader size="sm" color="currentColor" />
            </span>
          ) : (
            <button type="button" className="voice-play" onClick={() => downloadAttachment(message, a)} aria-label={t("message.download")}>
              <IconDownload size={19} />
            </button>
          )
        ) : (
          <button type="button" className="voice-play" onClick={toggle} aria-label={isPlaying ? t("voice.pause") : t("voice.play")}>
            <Icon name={isPlaying ? "pause" : "play"} size={18} />
          </button>
        )}
        <div className="voice-body">
          <Waveform
            wave={a.waveform}
            progress={progress}
            count={wide ? WIDE_BARS : undefined}
            onSeek={
              src
                ? (p) => {
                    const el = audioRef.current;
                    if (el && duration) el.currentTime = p * duration;
                  }
                : undefined
            }
          />
          <div className="voice-foot">
            <span>{formatDuration((isPlaying || time > 0 ? time : duration) * 1000)}</span>
            {src && (isPlaying || speed !== 1) && (
              <button type="button" className="speed-btn" onClick={cycleSpeed} aria-label={t("voice.speed")}>
                {speed}×
              </button>
            )}
          </div>
        </div>
        <TranscribeOffer message={message} a={a} disabled={selecting} />
        {src && (
          <audio
            ref={audioRef}
            src={src}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setTime(0);
              endPlayback(audioRef.current);
              playNext();
            }}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
          />
        )}
      </div>
      <TranscriptSection message={message} a={a} disabled={selecting} />
    </>
  );
}
