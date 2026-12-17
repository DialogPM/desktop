import { describe, expect, it } from "vitest";
import type { GroupCallInfo } from "./backend";
import { callPresence, expiresAtOf, linkStanding, namesLine } from "./callLinks";
import type { InvitePreview } from "./types";

const NOW = 1_800_000_000_000;

function call(participants: { account_id: string; device_id: number; me?: boolean }[], extra: Partial<GroupCallInfo> = {}): GroupCallInfo {
  return {
    group_id: "g",
    conversation_id: "c",
    call_id: "x",
    started_by: "a",
    started_at: NOW,
    video: false,
    participants: participants.map((p) => ({ account_id: p.account_id, device_id: p.device_id, me: !!p.me, relay: false, recording: false })),
    joined: false,
    ringing: false,
    ended: false,
    max_participants: 8,
    ...extra,
  } as GroupCallInfo;
}

const preview = (p: Partial<InvitePreview>): InvitePreview => ({
  group_id: "g",
  name: "Team",
  description: "",
  member_count: 2,
  approval: true,
  is_member: false,
  requested: false,
  banned: false,
  conversation_id: null,
  call_link: { expires_at: null, ended: false, max_people: 8 },
  ...p,
});

describe("call links", () => {
  it("expiry choices count from now", () => {
    expect(expiresAtOf("never", NOW)).toBeNull();
    expect(expiresAtOf("1h", NOW)).toBe(NOW + 3_600_000);
    expect(expiresAtOf("7d", NOW)).toBe(NOW + 7 * 86_400_000);
  });

  it("tells who is in the call and when it is full", () => {
    expect(callPresence(null)).toEqual({ people: [], full: false });
    // Someone on two devices is one person; our own device is not counted.
    const two = call([
      { account_id: "ana", device_id: 1 },
      { account_id: "ana", device_id: 2 },
      { account_id: "me", device_id: 1, me: true },
    ]);
    expect(callPresence(two)).toEqual({ people: ["ana"], full: false });
    const eight = call(Array.from({ length: 8 }, (_, i) => ({ account_id: `p${i}`, device_id: 1 })));
    expect(callPresence(eight).full).toBe(true);
    // Already in it: not full for us.
    expect(callPresence({ ...eight, joined: true }).full).toBe(false);
    expect(callPresence({ ...eight, ended: true })).toEqual({ people: [], full: false });
  });

  it("knows where someone who opened the link stands", () => {
    expect(linkStanding(preview({}))).toBe("ask");
    expect(linkStanding(preview({ requested: true }))).toBe("waiting");
    expect(linkStanding(preview({ requested: true, banned: true }))).toBe("denied");
    expect(linkStanding(preview({ approval: false }))).toBe("join");
    expect(linkStanding(preview({ call_link: { expires_at: NOW, ended: true, max_people: 8 } }))).toBe("ended");
    // Already in it: whatever else the link says.
    expect(linkStanding(preview({ is_member: true, call_link: { expires_at: NOW, ended: true, max_people: 8 } }))).toBe("join");
  });

  it("shortens the names line", () => {
    expect(namesLine(["a", "b"])).toEqual({ shown: ["a", "b"], more: 0 });
    expect(namesLine(["a", "b", "c", "d", "e"])).toEqual({ shown: ["a", "b", "c"], more: 2 });
  });
});
