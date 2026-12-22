// Rings spreading from the peer's avatar while we speak: the microphone hears us. None while it
// is muted. The level is that of the microphone itself, before the voice effects; the animation
// writes the rings' styles directly, without rendering anything again.

import { useEffect, useRef } from "react";
import { USE_MOCK } from "../../lib/api";
import { micMeter, type MicMeter } from "../../lib/micLevel";
import { RING_COUNT, VoiceRings } from "../../lib/voiceRings";
import type { CallState } from "../../store/calls";

/** Previews without a microphone: phrases with pauses between them. */
function mockMeter(): MicMeter {
  return {
    level() {
      const t = performance.now() / 1000;
      if (t % 6 > 4) return 0;
      return 0.07 + 0.06 * Math.sin(t * 2.1) * Math.sin(t * 7.3);
    },
    close: () => undefined,
  };
}

/** Behind the avatar (inside .call-avatar). */
export function VoiceWaves({ call }: { call: CallState }) {
  // The same stream gets another track when the microphone is switched.
  const track = call.localStream?.getAudioTracks()[0] ?? null;
  if (call.phase !== "active" || call.muted || (!track && !USE_MOCK)) return null;
  return <Waves track={track} />;
}

function Waves({ track }: { track: MediaStreamTrack | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = [...(ref.current?.children ?? [])] as HTMLElement[];
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let meter: MicMeter | null = null;
    let raf = 0;
    const stop = () => {
      cancelAnimationFrame(raf);
      meter?.close();
      meter = null;
      for (const el of els) el.style.opacity = "0";
    };
    const start = () => {
      try {
        meter = track ? micMeter(new MediaStream([track])) : mockMeter();
      } catch (e) {
        console.warn("call: microphone level", e);
        return;
      }
      const m = meter;
      const waves = new VoiceRings();
      let last = performance.now();
      let shown = 0;
      const tick = (now: number) => {
        waves.step(m.level(), now - last);
        last = now;
        const rings = still.matches ? waves.still() : waves.rings();
        for (let i = 0; i < Math.max(shown, rings.length); i++) {
          const r = rings[i];
          els[i].style.opacity = r ? r.opacity.toFixed(3) : "0";
          if (r) els[i].style.transform = `scale(${r.scale.toFixed(4)})`;
        }
        shown = rings.length;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    // Nothing is measured while the window is not on screen.
    const onVisibility = () => {
      stop();
      if (!document.hidden) start();
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [track]);
  return (
    <div ref={ref} className="call-waves" aria-hidden>
      {Array.from({ length: RING_COUNT }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}
