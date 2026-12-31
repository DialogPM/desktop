// The microphone while the user dictates (features/voiceText/DictationPanel.tsx): opened the way
// voice messages open it (features/conversation/VoiceRecorder.tsx), with the sound handed over as
// it comes, as 16-bit samples. Nothing is kept.

/** After this long without any sound from the microphone, listen anyway (a truly silent input). */
const WARMUP_MAX_MS = 4000;
/** Longest wait for the last piece of sound once it is to be closed. */
const LAST_PIECE_MS = 250;

export function toPcm16(x: Float32Array): Int16Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, x[i])) * 32767);
  return out;
}

export interface DictationMic {
  /** Closes it, after the piece of sound that is on its way. */
  finish: () => Promise<void>;
  /** Closes it at once. */
  close: () => void;
}

/** Opens the microphone; rejects when it cannot be used. */
export async function openDictationMic(o: {
  onSound: (pcm: Int16Array, rate: number, level: number) => void;
  /** The device is gone, or the system took it away. */
  onLost: () => void;
  /** False once nobody waits for it any more. */
  wanted: () => boolean;
}): Promise<DictationMic | null> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  if (!o.wanted()) {
    release();
    return null;
  }
  const ctx = new AudioContext();
  let closed = false;
  let live = false;
  let last: (() => void) | null = null;
  const close = () => {
    if (closed) return;
    closed = true;
    release();
    void ctx.close().catch(() => undefined);
    last?.();
  };
  try {
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
    const source = ctx.createMediaStreamSource(stream);
    // Deprecated, but it works in every webview without loading a worklet module; it must be
    // connected to the destination to run (muted).
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const opened = Date.now();
    proc.onaudioprocess = (e) => {
      if (closed) return;
      const data = e.inputBuffer.getChannelData(0);
      let max = 0;
      let sum = 0;
      for (const v of data) {
        max = Math.max(max, Math.abs(v));
        sum += v * v;
      }
      // Digital silence while the device starts up.
      if (!live && max < 1e-6 && Date.now() - opened < WARMUP_MAX_MS) return;
      live = true;
      o.onSound(toPcm16(data), ctx.sampleRate, Math.min(1, Math.sqrt(sum / data.length) * 4));
      last?.();
    };
    source.connect(proc);
    proc.connect(mute);
    mute.connect(ctx.destination);
    for (const t of stream.getTracks()) t.addEventListener("ended", () => !closed && o.onLost());
  } catch (e) {
    close();
    throw e;
  }
  return {
    close,
    finish: async () => {
      if (!closed && live) {
        await new Promise<void>((done) => {
          last = done;
          window.setTimeout(done, LAST_PIECE_MS);
        });
      }
      close();
    },
  };
}
