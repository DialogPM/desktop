// What happens on top of a call besides voice and video: emoji reactions floating over the
// sender's tile, the active speaker of the speaker view, the "lower your hand?" hint.
//
// Reactions travel end-to-end encrypted as call signals ("react", crates/chat-core/src/engine/
// group_calls.rs and calls.rs). The core lets at most REACTIONS_PER_WINDOW per sender device
// through in REACTION_WINDOW_MS; we hold ours to the same limit before sending. The same emoji
// again from the same sender while it is still shown counts up ("👍 ×4") instead of stacking.

import { create } from "zustand";

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "👏", "🎉"];
/** Same limit as the core (engine/group_calls.rs). */
export const REACTIONS_PER_WINDOW = 5;
export const REACTION_WINDOW_MS = 3_000;
/** How long a reaction floats. */
export const REACTION_SHOWN_MS = 3_000;
/** The speaker view moves to someone who has been speaking this long. */
export const SPEAKER_HOLD_MS = 1_500;
/** "Lower your hand?" after speaking this long with the hand up... */
export const LOWER_HAND_AFTER_MS = 5_000;
/** ...where pauses up to this long (breathing, a word) do not count as stopping. */
const SPEAKING_GAP_MS = 1_200;

/** Whether one more fits in a burst limit; `times` are the earlier ones (pruned here). The
 *  new one is counted when it fits. */
export function burstOk(times: number[], now: number, max = REACTIONS_PER_WINDOW, window = REACTION_WINDOW_MS): boolean {
  const recent = times.filter((t) => now - t < window);
  times.splice(0, times.length, ...recent);
  if (times.length >= max) return false;
  times.push(now);
  return true;
}

export interface FloatingReaction {
  id: number;
  /** Whose tile it floats over: a peer key, or "me". */
  sender: string;
  emoji: string;
  count: number;
  until: number;
}

let nextId = 1;

/** Adds a reaction: the same emoji from the same sender while it is shown counts up and stays
 *  longer; anything else floats on its own. Expired ones are dropped. */
export function addReaction(list: FloatingReaction[], sender: string, emoji: string, now: number): FloatingReaction[] {
  const live = list.filter((r) => r.until > now);
  const same = live.find((r) => r.sender === sender && r.emoji === emoji);
  if (same) return live.map((r) => (r === same ? { ...r, count: r.count + 1, until: now + REACTION_SHOWN_MS } : r));
  // A few per sender at most: a burst never covers the tile.
  const mine = live.filter((r) => r.sender === sender);
  const kept = mine.length >= 3 ? live.filter((r) => r !== mine[0]) : live;
  return [...kept, { id: nextId++, sender, emoji, count: 1, until: now + REACTION_SHOWN_MS }];
}

interface ReactionStore {
  items: FloatingReaction[];
}

export const useCallReactions = create<ReactionStore>(() => ({ items: [] }));

let pruneTimer = 0;

function schedulePrune() {
  window.clearTimeout(pruneTimer);
  const items = useCallReactions.getState().items;
  if (items.length === 0) return;
  const next = Math.min(...items.map((r) => r.until));
  pruneTimer = window.setTimeout(() => {
    const now = Date.now();
    useCallReactions.setState((s) => ({ items: s.items.filter((r) => r.until > now) }));
    schedulePrune();
  }, Math.max(50, next - Date.now()));
}

/** Shows a reaction over `sender`'s tile. */
export function showReaction(sender: string, emoji: string) {
  useCallReactions.setState((s) => ({ items: addReaction(s.items, sender, emoji, Date.now()) }));
  schedulePrune();
}

/** The call is over: nothing floats anymore. */
export function clearReactions() {
  window.clearTimeout(pruneTimer);
  useCallReactions.setState({ items: [] });
}

/** Since when each one has been speaking (with short pauses forgiven), for the speaker view
 *  and the hand hint. */
export class SpeakingTracker {
  private since = new Map<string, number>();
  private last = new Map<string, number>();

  /** Feeds who speaks at `now`. */
  update(speaking: Iterable<string>, now: number) {
    for (const k of speaking) {
      if (!this.since.has(k) || now - (this.last.get(k) ?? 0) > SPEAKING_GAP_MS) this.since.set(k, now);
      this.last.set(k, now);
    }
    for (const [k, t] of this.last) {
      if (now - t > SPEAKING_GAP_MS) {
        this.last.delete(k);
        this.since.delete(k);
      }
    }
  }

  /** How long `key` has been speaking (0: not speaking). */
  streak(key: string, now: number): number {
    const since = this.since.get(key);
    return since === undefined ? 0 : now - since;
  }

  speaking(): string[] {
    return [...this.since.keys()];
  }

  reset() {
    this.since.clear();
    this.last.clear();
  }
}

/**
 * The active speaker after a new reading: the current one stays while they speak; someone
 * else takes over after SPEAKER_HOLD_MS of speaking (the one speaking longest), so that a cough
 * does not flip the view. Nobody speaking: the last one stays.
 */
export function nextSpeaker(current: string | null, tracker: SpeakingTracker, present: Set<string>, now: number): string | null {
  const keep = current !== null && present.has(current) ? current : null;
  if (keep && tracker.streak(keep, now) > 0) return keep;
  let best: string | null = null;
  let longest = SPEAKER_HOLD_MS - 1;
  for (const k of tracker.speaking()) {
    const streak = tracker.streak(k, now);
    if (present.has(k) && streak > longest) {
      best = k;
      longest = streak;
    }
  }
  return best ?? keep ?? (present.values().next().value as string | undefined) ?? null;
}
