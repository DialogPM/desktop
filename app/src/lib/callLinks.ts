// Call links and the pre-join screen: what the screens decide, kept apart from them so that it
// can be tested (crates/chat-core/src/engine/call_links.rs has the rules the core enforces).

import type { GroupCallInfo } from "./backend";
import type { InvitePreview } from "./types";

/** How long a new call link works. */
export const EXPIRY_CHOICES = ["never", "1h", "1d", "7d", "30d"] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

const HOUR = 3_600_000;
const SPANS: Record<Exclude<ExpiryChoice, "never">, number> = { "1h": HOUR, "1d": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR };

/** The expiry (UTC milliseconds) of a choice made at `now`; null: it does not expire. */
export function expiresAtOf(choice: ExpiryChoice, now: number): number | null {
  return choice === "never" ? null : now + SPANS[choice];
}

/** A call in progress, as the pre-join screen tells it. */
export interface CallPresence {
  /** Accounts in the call (someone on two devices counts once), us excluded. */
  people: string[];
  /** No more devices fit (the call is a full mesh). */
  full: boolean;
}

/** Who is in the call (`info` as the core reports it; null or ended: nobody). */
export function callPresence(info: GroupCallInfo | null | undefined): CallPresence {
  if (!info || info.ended) return { people: [], full: false };
  const others = info.participants.filter((p) => !p.me);
  const people = [...new Set(others.map((p) => p.account_id))];
  return { people, full: !info.joined && others.length >= info.max_participants };
}

/**
 * Where someone who opened a call link's link stands:
 * - "ended": the link expired or was deleted;
 * - "denied": an admin turned them away (or removed them);
 * - "ask": joining needs an admin's approval, not asked yet;
 * - "waiting": asked, in the lobby until an admin answers;
 * - "join": they may come in (already a member, or no approval needed).
 */
export type LinkStanding = "ended" | "denied" | "ask" | "waiting" | "join";

export function linkStanding(p: Pick<InvitePreview, "is_member" | "approval" | "requested" | "banned" | "call_link">): LinkStanding {
  if (p.is_member) return "join";
  if (p.call_link?.ended) return "ended";
  if (p.banned) return "denied";
  if (!p.approval) return "join";
  return p.requested ? "waiting" : "ask";
}

/** Names of the people in the call for one line: "Ana, Bob and 3 more" is left to the
 *  translation; this gives the first `max` names and how many are left. */
export function namesLine(names: string[], max = 3): { shown: string[]; more: number } {
  return { shown: names.slice(0, max), more: Math.max(0, names.length - max) };
}
