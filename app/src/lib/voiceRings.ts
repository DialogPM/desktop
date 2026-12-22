// The rings spreading from the peer's avatar while we speak in a one-to-one call: they show that
// our microphone is heard (features/calls/VoiceWaves.tsx). Only numbers here: microphone level ->
// strength -> rings. Port: mobile/lib/util/voice_rings.dart.

/** RMS of the microphone (0..1) below which nothing is drawn: room noise, breathing. */
export const LEVEL_FLOOR = 0.01;
/** RMS of a loud voice: full strength. */
export const LEVEL_FULL = 0.16;
/** Time constants of the smoothing: up at once, down slowly (over the gaps between words). */
export const ATTACK_MS = 60;
export const RELEASE_MS = 380;
/** Weaker than this while going silent counts as silence. */
const SILENT = 0.02;
/** One ring lives this long; a new one leaves the avatar every third of it. */
export const RING_LIFE_MS = 2_100;
export const RING_COUNT = 3;
const RING_GAP_MS = RING_LIFE_MS / RING_COUNT;
/** How far a ring goes beyond the avatar's edge, as a part of its size: faint / loud voice. */
const REACH_MIN = 0.18;
const REACH_MAX = 0.62;
const OPACITY_MAX = 0.55;
/** The still ring shown with reduced motion. */
export const STILL_SCALE = 1.14;
const STILL_OPACITY = 0.4;
/** Longest step: after a pause (hidden window) the rings go on from where they were. */
const STEP_MAX_MS = 100;

/** Level -> strength 0..1, on a log scale like hearing. */
export function strengthOf(level: number): number {
  if (!(level > LEVEL_FLOOR)) return 0;
  return Math.min(1, Math.log(level / LEVEL_FLOOR) / Math.log(LEVEL_FULL / LEVEL_FLOOR));
}

/** The strength `dt` ms later, on its way to `target`. */
export function smoothStrength(current: number, target: number, dt: number): number {
  const tau = target > current ? ATTACK_MS : RELEASE_MS;
  const next = current + (target - current) * (1 - Math.exp(-Math.max(0, dt) / tau));
  return target === 0 && next < SILENT ? 0 : next;
}

export interface Ring {
  /** Of the avatar's size. */
  scale: number;
  opacity: number;
}

/** The rings over time: one leaves the avatar as soon as the voice starts, then one every
 *  RING_GAP_MS while it lasts. */
export class VoiceRings {
  strength = 0;
  private live: { age: number; reach: number }[] = [];
  private sinceLast = RING_GAP_MS;

  /** `dt` ms pass with the microphone at `level`. */
  step(level: number, dt: number) {
    const ms = Math.min(STEP_MAX_MS, Math.max(0, dt));
    this.strength = smoothStrength(this.strength, strengthOf(level), ms);
    if (this.strength === 0) {
      this.live = [];
      this.sinceLast = RING_GAP_MS;
      return;
    }
    const reach = REACH_MIN + (REACH_MAX - REACH_MIN) * this.strength;
    for (const r of this.live) {
      r.age += ms / RING_LIFE_MS;
      // A louder voice pushes a ring further; a weaker one never pulls it back.
      r.reach = Math.max(r.reach, reach);
    }
    this.live = this.live.filter((r) => r.age < 1);
    this.sinceLast += ms;
    if (this.sinceLast >= RING_GAP_MS && this.live.length < RING_COUNT) {
      this.live.push({ age: 0, reach });
      this.sinceLast = 0;
    }
  }

  /** What to draw, oldest first; empty in silence. */
  rings(): Ring[] {
    const top = OPACITY_MAX * Math.sqrt(this.strength);
    return this.live.map((r) => ({ scale: 1 + r.age * r.reach, opacity: top * (1 - r.age) }));
  }

  /** Reduced motion: one ring that stays in place and follows the voice with its opacity. */
  still(): Ring[] {
    return this.strength === 0 ? [] : [{ scale: STILL_SCALE, opacity: STILL_OPACITY * this.strength }];
  }
}
