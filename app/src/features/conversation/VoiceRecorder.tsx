// Records a voice note and shows a live waveform and timer. The "1" button before sending
// makes it a view-once voice message (played a single time, then erased: engine/view_once.rs).
// The ✨ button (the only one for effects) opens the list of voice effects for this note
// (lib/voiceFx.ts); "anonymous" (the default when "anonymized voice" is on, lib/voiceMask.ts)
// is done by the core's voice_mask.rs. If the effect fails nothing is sent (never the original
// voice).
//
// Audio is captured as raw PCM through Web Audio and encoded as WAV (lib/wav.ts) instead of
// using MediaRecorder: WebKit's MediaRecorder (macOS and Linux webviews) can report a format
// as supported and still deliver no data, and its formats (WebM/Opus, AAC) are not playable
// on every receiving platform.
//
// The recording can be paused and resumed (one file: the paused stretch is simply not kept),
// and "stop and listen" turns it into a draft (VoiceDraftBar) to play, delete or send. The
// draft stays in memory for its chat (uiStore.useVoiceDrafts) when the chat is left, also when
// it is left while recording; it is never written to disk.
//
// A microphone (Bluetooth headsets above all) can take a few seconds to deliver sound after it is
// opened, sending only digital silence meanwhile. The recorder shows "starting the microphone"
// and starts the timer only with the first real sound, so nothing said after it shows is lost.

import { Tooltip } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconPlayerStopFilled, IconSparkles } from "@tabler/icons-react";
import { notifications } from "@mantine/notifications";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatDuration } from "../../lib/format";
import type { OutgoingAttachment } from "../../lib/types";
import { applyEffect, VOICE_EFFECT_EMOJI, VOICE_EFFECTS, type VoiceEffect } from "../../lib/voiceFx";
import { maskVoice, useVoiceMask, VOICE_MASK_AVAILABLE } from "../../lib/voiceMask";
import { bytesToBase64, encodeWav } from "../../lib/wav";
import i18n from "../../i18n";
import { setVoiceDraft, type VoiceDraft } from "./uiStore";
import { ViewOnceIcon } from "./ViewOnceViewer";
import { Waveform } from "./VoicePlayer";

const WAVE_POINTS = 48;
const MAX_MS = 15 * 60_000;
/** After this long without any sound from the microphone, record anyway (a truly silent input). */
const MIC_WARMUP_MAX_MS = 4000;

function downsample(levels: number[], n: number): number[] {
  if (levels.length === 0) return Array(n).fill(0.1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i / n) * levels.length);
    const b = Math.max(a + 1, Math.floor(((i + 1) / n) * levels.length));
    const slice = levels.slice(a, b);
    out.push(slice.reduce((x, y) => Math.max(x, y), 0));
  }
  const max = Math.max(...out, 0.01);
  return out.map((v) => Math.max(0.05, Math.min(1, v / max)));
}

/** The effects to choose from, one row each; a new effect only needs an entry in VOICE_EFFECTS. */
function VoiceEffectPicker({ current, onPick }: { current: VoiceEffect; onPick: (e: VoiceEffect) => void }) {
  const { t } = useTranslation();
  return (
    <div className="fx-list" role="listbox" aria-label={t("voiceFx.title")}>
      {VOICE_EFFECTS.map((e) => (
        <button key={e} type="button" className="fx-item" role="option" aria-selected={e === current} onClick={() => onPick(e)}>
          <span className="fx-emoji" aria-hidden>
            {VOICE_EFFECT_EMOJI[e]}
          </span>
          <span className="fx-name">{t(`voiceFx.${e}`)}</span>
          <span className="fx-note">{e === "anonymous" ? t("voice.maskToggleOn") : ""}</span>
          {e === current && <Icon name="check" size={18} />}
        </button>
      ))}
    </div>
  );
}

interface Props {
  conversationId: string;
  onCancel: () => void;
  onSend: (att: OutgoingAttachment, viewOnce: boolean) => void;
}

/** What happens to the recording when it stops: sent, kept as a draft, or thrown away. */
type StopMode = "send" | "draft" | null;

export function VoiceRecorder({ conversationId, onCancel, onSend }: Props) {
  const { t } = useTranslation();
  const [elapsed, setElapsed] = useState(0);
  const [live, setLive] = useState(false);
  const [levels, setLevels] = useState<number[]>([]);
  const [viewOnce, setViewOnce] = useState(false);
  const [masking, setMasking] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const samplesRef = useRef(0);
  const maskByDefault = useVoiceMask((s) => s.enabled);
  const [effect, setEffect] = useState<VoiceEffect>(maskByDefault ? "anonymous" : "none");
  const effectRef = useRef(effect);
  const viewOnceRef = useRef(false);
  const chunks = useRef<Float32Array[]>([]);
  const sampleRate = useRef(48_000);
  const stopRef = useRef<(() => void) | null>(null);
  const allLevels = useRef<number[]>([]);
  const startedAt = useRef(0);
  const stopMode = useRef<StopMode>(null);
  const onSendRef = useRef(onSend);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    onSendRef.current = onSend;
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    let cancelled = false;
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let timer = 0;

    const release = () => {
      window.clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
      void ctx?.close().catch(() => undefined);
    };

    const stop = () => {
      if (stopped) return;
      stopped = true;
      release();
      const mode = stopMode.current;
      if (!mode) return;
      // The length is what was kept: paused stretches are not in it.
      const samples = chunks.current.reduce((n, c) => n + c.length, 0);
      const duration = Math.round((samples / sampleRate.current) * 1000);
      if (duration < 700 || samples === 0) {
        console.warn(`voice note discarded: ${duration} ms, ${samples} samples`);
        // Left the chat with next to nothing recorded: nothing to keep, nothing to say.
        if (mode === "draft") return;
        // Stopped while the microphone was still starting: nothing was recorded, not an error.
        if (samples === 0 && startedAt.current > 0) notifications.show({ color: "red", message: i18n.t("voice.micError") });
        onCancelRef.current();
        return;
      }
      const recorded = chunks.current;
      const rate = sampleRate.current;
      chunks.current = [];
      const send = (data: string) => {
        const att: OutgoingAttachment = {
          data_base64: data,
          file_name: `voice-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`,
          mime: "audio/wav",
          kind: "voice",
          duration_ms: duration,
          waveform: downsample(allLevels.current, WAVE_POINTS),
        };
        // A draft goes to its chat's store, where the composer shows it (now, or when the chat
        // is opened again if it was left while recording).
        if (mode === "draft") setVoiceDraft(conversationId, { att, viewOnce: viewOnceRef.current });
        else onSendRef.current(att, viewOnceRef.current);
      };
      const fx = effectRef.current;
      console.info(`voice note recorded: ${duration} ms, effect ${fx}`);
      if (fx === "none") {
        send(bytesToBase64(encodeWav(recorded, rate)));
        return;
      }
      setMasking(true);
      const processed = async (): Promise<string> => {
        if (fx === "anonymous" && VOICE_MASK_AVAILABLE) return maskVoice(bytesToBase64(encodeWav(recorded, rate)));
        const all = new Float32Array(samples);
        let off = 0;
        for (const c of recorded) {
          all.set(c, off);
          off += c.length;
        }
        return bytesToBase64(encodeWav([await applyEffect(all, rate, fx)], rate));
      };
      processed().then(send, (e: unknown) => {
        console.warn("voice effect failed", e);
        notifications.show({ color: "red", message: i18n.t("voice.maskError") });
        if (mode === "send") onCancelRef.current();
      });
    };
    stopRef.current = stop;

    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (e) {
        console.warn("microphone unavailable", e);
        notifications.show({ color: "red", message: i18n.t("voice.micError") });
        onCancelRef.current();
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      ctx = new AudioContext();
      if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
      sampleRate.current = ctx.sampleRate;
      const source = ctx.createMediaStreamSource(stream);
      // ScriptProcessorNode is deprecated but works in every WebKit/Chromium webview without
      // loading a worklet module; it must be connected to the destination to run (muted).
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      let peak = 0;
      let isLive = false;
      const opened = Date.now();
      proc.onaudioprocess = (e) => {
        if (stopped) return;
        const data = e.inputBuffer.getChannelData(0);
        if (!isLive) {
          // Digital silence (exact zeros) while the device starts up is dropped.
          let max = 0;
          for (const v of data) max = Math.max(max, Math.abs(v));
          if (max < 1e-6 && Date.now() - opened < MIC_WARMUP_MAX_MS) return;
          isLive = true;
          startedAt.current = Date.now();
          setLive(true);
        }
        // Paused: the sound is not kept (the file is the recorded stretches, one after another).
        if (pausedRef.current) return;
        chunks.current.push(new Float32Array(data));
        samplesRef.current += data.length;
        let sum = 0;
        for (const v of data) sum += v * v;
        peak = Math.max(peak, Math.min(1, Math.sqrt(sum / data.length) * 4));
      };
      source.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);

      timer = window.setInterval(() => {
        if (!isLive || pausedRef.current) return;
        const level = peak;
        peak = 0;
        allLevels.current.push(level);
        setLevels((l) => [...l.slice(-59), level]);
        const ms = (samplesRef.current / sampleRate.current) * 1000;
        setElapsed(ms);
        if (ms > MAX_MS) {
          stopMode.current = "draft";
          stop();
          onCancelRef.current();
        }
      }, 100);
    };
    void start();

    return () => {
      cancelled = true;
      // Left while recording (another chat opened): what was said is kept as a draft.
      if (!stopped && samplesRef.current > 0) stopMode.current = "draft";
      stop();
      release();
    };
  }, []);

  const finish = (mode: StopMode) => {
    stopMode.current = mode;
    stopRef.current?.();
    if (mode !== "send") onCancel();
  };

  const togglePause = () => {
    pausedRef.current = !paused;
    setPaused(!paused);
  };

  return (
    <>
      <Tooltip label={t("voice.cancel")}>
        <button type="button" className="composer-round" data-tone="danger" disabled={masking} onClick={() => finish(null)} aria-label={t("voice.cancel")}>
          <Icon name="trash" size={20} />
        </button>
      </Tooltip>
      <div className="recorder">
        <span className="rec-dot" data-waiting={!live || paused || undefined} />
        <span className="rec-time">{!live ? t("voice.starting") : formatDuration(elapsed)}</span>
        {paused && <span className="rec-time">{t("voice.paused")}</span>}
        {masking && <span className="rec-time">{t("voice.maskProcessing")}</span>}
        <div className="live-wave" aria-hidden data-paused={paused || undefined}>
          {levels.map((v, i) => (
            <i key={i} style={{ height: `${Math.max(12, v * 100)}%` }} />
          ))}
        </div>
      </div>
      <Tooltip label={paused ? t("voice.resumeRecording") : t("voice.pauseRecording")}>
        <button
          type="button"
          className="composer-round"
          disabled={masking || !live}
          aria-pressed={paused}
          aria-label={paused ? t("voice.resumeRecording") : t("voice.pauseRecording")}
          onClick={togglePause}
        >
          <Icon name={paused ? "mic" : "pause"} size={19} />
        </button>
      </Tooltip>
      <Tooltip label={t("voice.review")}>
        <button type="button" className="composer-round" disabled={masking || !live} aria-label={t("voice.review")} onClick={() => finish("draft")}>
          <IconPlayerStopFilled size={18} />
        </button>
      </Tooltip>
      <Tooltip label={effect !== "none" ? `${t("voiceFx.title")}: ${t(`voiceFx.${effect}`)}` : t("voiceFx.title")}>
        <button
          type="button"
          className="composer-round"
          disabled={masking}
          style={{ background: effect !== "none" ? "var(--accent)" : "var(--sunk)", color: effect !== "none" ? "var(--on-accent)" : undefined }}
          aria-haspopup="dialog"
          aria-label={t("voiceFx.title")}
          data-voice-fx={effect}
          onClick={() =>
            modals.open({
              title: t("voiceFx.title"),
              size: 420,
              children: (
                <VoiceEffectPicker
                  current={effect}
                  onPick={(e) => {
                    effectRef.current = e;
                    setEffect(e);
                    modals.closeAll();
                  }}
                />
              ),
            })
          }
        >
          <IconSparkles size={20} stroke={1.8} />
        </button>
      </Tooltip>
      <Tooltip label={viewOnce ? t("viewOnce.voiceToggleOn") : t("viewOnce.voiceToggle")} multiline maw={260}>
        <button
          type="button"
          className="composer-round"
          style={{ background: viewOnce ? "var(--accent)" : "var(--sunk)", color: viewOnce ? "var(--on-accent)" : undefined }}
          aria-pressed={viewOnce}
          aria-label={t("viewOnce.voiceToggle")}
          onClick={() => {
            viewOnceRef.current = !viewOnce;
            setViewOnce(!viewOnce);
          }}
        >
          <ViewOnceIcon size={20} />
        </button>
      </Tooltip>
      <Tooltip label={t("voice.send")}>
        <button type="button" className="composer-send" disabled={masking} onClick={() => finish("send")} aria-label={t("voice.send")}>
          <Icon name="send" size={19} />
        </button>
      </Tooltip>
    </>
  );
}

/**
 * A recorded voice message waiting in the composer ("stop and listen"): play it, seek in it,
 * then delete it or send it. Played from memory (a blob URL, released when the bar goes).
 */
export function VoiceDraftBar({ draft, onDelete, onSend }: { draft: VoiceDraft; onDelete: () => void; onSend: (d: VoiceDraft) => void }) {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [viewOnce, setViewOnce] = useState(draft.viewOnce);
  const duration = (draft.att.duration_ms ?? 0) / 1000;
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const bytes = Uint8Array.from(atob(draft.att.data_base64 ?? ""), (c) => c.charCodeAt(0));
    const u = URL.createObjectURL(new Blob([bytes], { type: draft.att.mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [draft.att]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch((e: unknown) => console.warn("voice draft playback failed", e));
    else el.pause();
  };

  return (
    <>
      <Tooltip label={t("voice.discard")}>
        <button type="button" className="composer-round" data-tone="danger" onClick={onDelete} aria-label={t("voice.discard")}>
          <Icon name="trash" size={20} />
        </button>
      </Tooltip>
      <div className="recorder voice-draft" role="group" aria-label={t("voice.draft")}>
        <button type="button" className="voice-draft-play" onClick={toggle} disabled={!url} aria-label={isPlaying ? t("voice.pause") : t("voice.play")}>
          <Icon name={isPlaying ? "pause" : "play"} size={16} />
        </button>
        <Waveform
          wave={draft.att.waveform ?? null}
          progress={duration > 0 ? time / duration : 0}
          onSeek={(p) => {
            const el = audioRef.current;
            if (el && duration) el.currentTime = p * duration;
          }}
        />
        <span className="rec-time">{formatDuration((isPlaying || time > 0 ? time : duration) * 1000)}</span>
        {url && (
          <audio
            ref={audioRef}
            src={url}
            preload="auto"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setTime(0);
            }}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          />
        )}
      </div>
      <Tooltip label={viewOnce ? t("viewOnce.voiceToggleOn") : t("viewOnce.voiceToggle")} multiline maw={260}>
        <button
          type="button"
          className="composer-round"
          style={{ background: viewOnce ? "var(--accent)" : "var(--sunk)", color: viewOnce ? "var(--on-accent)" : undefined }}
          aria-pressed={viewOnce}
          aria-label={t("viewOnce.voiceToggle")}
          onClick={() => setViewOnce(!viewOnce)}
        >
          <ViewOnceIcon size={20} />
        </button>
      </Tooltip>
      <Tooltip label={t("voice.send")}>
        <button type="button" className="composer-send" onClick={() => onSend({ ...draft, viewOnce })} aria-label={t("voice.send")}>
          <Icon name="send" size={19} />
        </button>
      </Tooltip>
    </>
  );
}
