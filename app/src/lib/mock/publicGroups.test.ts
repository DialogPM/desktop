// The demo backend behaves like the core for invite links and public groups, so the screens
// built on it (and checked in the preview) show what the real app shows.
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Backend } from "../backend";
import { isInviteLink } from "../inviteLinks";

let api: Backend;
let admin = "";
let member = "";

beforeAll(async () => {
  // The demo opens signed in when the page asks for it (?mock=ready).
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { search: "?mock=ready" }, localStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval }));
  api = (await import("./index")).mockBackend;
  const convs = (await api.listConversations()).filter((c) => c.kind === "group");
  for (const c of convs) {
    const g = await api.getGroupInfo({ conversation_id: c.id }).catch(() => null);
    if (!g || g.conference) continue;
    if (g.my_role === "admin" && !admin) admin = c.id;
    if (g.my_role === "member" && !member) member = c.id;
  }
  expect(admin && member).toBeTruthy();
});

describe("mock: invite links and public groups", () => {
  it("creates a web link, resets it and turns it off", async () => {
    const on = await api.setGroupInvite({ conversation_id: admin, enabled: true });
    expect(isInviteLink(on.invite_link!)).toBe(true);
    expect(on.invite_link).toMatch(/^https:\/\/dialog\.pm\/join\/#/);
    const kept = await api.setGroupInvite({ conversation_id: admin, enabled: true });
    expect(kept.invite_link).toBe(on.invite_link);
    const reset = await api.setGroupInvite({ conversation_id: admin, enabled: true, reset: true });
    expect(reset.invite_link).not.toBe(on.invite_link);
    const off = await api.setGroupInvite({ conversation_id: admin, enabled: false });
    expect(off.invite_link).toBeNull();
  });

  it("makes a group public and private again", async () => {
    // Making it public turns the link on by itself.
    const g = await api.setGroupPublic({ conversation_id: admin, name: "aurora" });
    expect([g.public_name, g.public_link]).toEqual(["aurora", "https://dialog.pm/@aurora"]);
    expect(isInviteLink(g.invite_link!)).toBe(true);
    // A new link keeps the name.
    const reset = await api.setGroupInvite({ conversation_id: admin, enabled: true, reset: true });
    expect(reset.public_name).toBe("aurora");
    // Private: the name goes, the link stays.
    const priv = await api.setGroupPublic({ conversation_id: admin, name: null });
    expect([priv.public_name, priv.public_link]).toEqual([null, null]);
    expect(priv.invite_link).toBe(reset.invite_link);
    // No link, no name.
    await api.setGroupPublic({ conversation_id: admin, name: "aurora" });
    const off = await api.setGroupInvite({ conversation_id: admin, enabled: false });
    expect([off.invite_link, off.public_name, off.public_link]).toEqual([null, null, null]);
  });

  it("refuses a taken name and a member who is not an admin", async () => {
    await expect(api.setGroupPublic({ conversation_id: admin, name: "taken" })).rejects.toMatch(/^conflict/);
    await expect(api.setGroupPublic({ conversation_id: member, name: "hikers" })).rejects.toMatch(/^forbidden/);
    expect((await api.getGroupInfo({ conversation_id: member })).public_name).toBeNull();
    expect(await api.findPublicGroup({ name: "nobody" })).toBeNull();
  });
});
