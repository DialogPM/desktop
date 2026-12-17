// The demo backend follows the core for the group admin tools (member labels, removing a member
// with their messages, ending a group), so the screens built on it show what the app shows.
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Backend } from "../backend";

let api: Backend;
let admin = "";
let member = "";

beforeAll(async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { search: "?mock=ready" }, localStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval }));
  api = (await import("./index")).mockBackend;
  for (const c of (await api.listConversations()).filter((c) => c.kind === "group")) {
    const g = await api.getGroupInfo({ conversation_id: c.id }).catch(() => null);
    if (!g || g.conference) continue;
    if (g.my_role === "admin" && !admin && g.members.length > 2) admin = c.id;
    if (g.my_role === "member" && !member) member = c.id;
  }
  expect(admin && member).toBeTruthy();
});

describe("mock: group admin tools", () => {
  it("sets labels: our own, anyone's as an admin, and only admins when the rule says so", async () => {
    const g = await api.getGroupInfo({ conversation_id: admin });
    const other = g.members.find((m) => !m.is_me)!;
    let after = await api.setMemberLabel({ conversation_id: admin, account_id: other.account_id, label: "🎤 Host" });
    expect(after.members.find((m) => m.account_id === other.account_id)?.label).toBe("🎤 Host");
    after = await api.setMemberLabel({ conversation_id: admin, account_id: other.account_id, label: null });
    expect(after.members.find((m) => m.account_id === other.account_id)?.label).toBeNull();

    const mg = await api.getGroupInfo({ conversation_id: member });
    const me = mg.members.find((m) => m.is_me)!;
    const someone = mg.members.find((m) => !m.is_me)!;
    await expect(api.setMemberLabel({ conversation_id: member, account_id: someone.account_id, label: "x" })).rejects.toBeTruthy();
    const mine = await api.setMemberLabel({ conversation_id: member, account_id: me.account_id, label: "🎸 Guitar" });
    expect(mine.members.find((m) => m.is_me)?.label).toBe("🎸 Guitar");
    const rule = await api.setLabelsAdminsOnly({ conversation_id: admin, admins_only: true });
    expect(rule.settings.labels_admins_only).toBe(true);
  });

  it("removes a member with their messages", async () => {
    const g = await api.getGroupInfo({ conversation_id: admin });
    const other = g.members.find((m) => !m.is_me)!;
    const after = await api.removeGroupMember({ conversation_id: admin, account_id: other.account_id, delete_messages: true });
    expect(after.members.some((m) => m.account_id === other.account_id)).toBe(false);
    const msgs = await api.getMessages({ conversation_id: admin, limit: 500 });
    expect(msgs.filter((m) => m.sender_account_id === other.account_id && m.kind !== "system").every((m) => m.deleted)).toBe(true);
  });

  it("ends a group for good: the link goes and a notice says who ended it", async () => {
    await api.setGroupInvite({ conversation_id: admin, enabled: true });
    const g = await api.endGroup({ conversation_id: admin });
    expect(g.ended?.by_name).toBe("You");
    expect(g.invite_link).toBeNull();
    const msgs = await api.getMessages({ conversation_id: admin, limit: 500 });
    expect(msgs.some((m) => m.system?.type === "group_ended")).toBe(true);
  });
});
