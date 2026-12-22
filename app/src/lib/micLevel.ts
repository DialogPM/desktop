// How loud a microphone is right now (the microphone test in settings, the rings of a call). The
// analyser only reads the stream it is given: it opens no capture and has no output, so what is
// sent stays as it is.

export interface MicMeter {
  /** RMS of the last few milliseconds, 0..1. */
  level(): number;
  close(): void;
}

export function micMeter(stream: MediaStream): MicMeter {
  const ctx = new AudioContext();
  const close = () => void ctx.close().catch(() => undefined);
  try {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    const buf = new Float32Array(analyser.fftSize);
    return {
      level() {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        return Math.sqrt(sum / buf.length);
      },
      close() {
        source.disconnect();
        close();
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
