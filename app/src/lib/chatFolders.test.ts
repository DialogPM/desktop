import { describe, expect, it, vi } from "vitest";
import { chatRef, DEFAULT_FOLDERS, folderName, folderOfFilter, folderUnread, inFolder, isFolderMember, missingPresets, moveFolder, presetFolder, withChat } from "./chatFolders";
import type { ChatFolder, Conversation } from "./types";

// Only the rules are tested here: no core behind them.
vi.mock("./api", () => ({ api: {} }));

function conv(p: Partial<Conversation>): Conversation {
  return {
    id: p.id ?? "c",
    kind: "direct",
    title: "",
    peer_account_id: null,
    group_id: null,
    unread_count: 0,
    muted_until: null,
    archived: false,
    ...p,
  } as Conversation;
}

const alice = conv({ id: "a", peer_account_id: "alice" });
const bob = conv({ id: "b", peer_account_id: "bob", unread_count: 2 });
const team = conv({ id: "t", kind: "group", group_id: "team", unread_count: 1 });
const quiet = conv({ id: "q", kind: "group", group_id: "quiet", muted_until: -1, unread_count: 4 });
const old = conv({ id: "o", peer_account_id: "old", archived: true, unread_count: 1 });

function folder(p: Partial<ChatFolder>): ChatFolder {
  return { id: "f", name: "F", direct: false, groups: false, unread_only: false, muted: true, include: [], exclude: [], ...p };
}

describe("chat folders", () => {
  it("name chats the same way on every device", () => {
    expect(chatRef(alice)).toBe("peer:alice");
    expect(chatRef(team)).toBe("group:team");
    expect(chatRef(conv({ kind: "group" }))).toBeNull();
  });

  it("start with the tabs the app always had", () => {
    const [unread, groups] = DEFAULT_FOLDERS.folders;
    const all = [alice, bob, team, quiet, old];
    // Unread: what the old "Unread" tab showed (archived chats aside).
    expect(all.filter((c) => inFolder(unread, c)).map((c) => c.id)).toEqual(["b", "t", "q"]);
    // Groups: what the old "Groups" tab showed.
    expect(all.filter((c) => inFolder(groups, c)).map((c) => c.id)).toEqual(["t", "q"]);
    expect(folderUnread(unread, all)).toBe(3);
    expect(missingPresets(DEFAULT_FOLDERS.folders)).toEqual(["direct"]);
  });

  it("\"Add to folder\" ticks and takes out a chat whatever its state right now", () => {
    // Read, so not shown in an "unread only" folder: still in it, and the tick takes it out.
    const unread = folder({ direct: true, unread_only: true });
    expect(inFolder(unread, alice)).toBe(false);
    expect(isFolderMember(unread, alice)).toBe(true);
    const [out] = withChat([unread], "f", "peer:alice", !isFolderMember(unread, alice));
    expect(out.exclude).toEqual(["peer:alice"]);
    expect(isFolderMember(out, alice)).toBe(false);
    expect(isFolderMember(out, bob)).toBe(true);
    // Muted, in a folder that leaves muted chats out; archived.
    const loud = folder({ groups: true, muted: false });
    expect(inFolder(loud, quiet)).toBe(false);
    expect(isFolderMember(loud, quiet)).toBe(true);
    expect(isFolderMember(folder({ direct: true }), old)).toBe(true);
    // Not of the folder's kind: in only when picked; a tick puts it in.
    expect(isFolderMember(loud, alice)).toBe(false);
    const [added] = withChat([loud], "f", "peer:alice", !isFolderMember(loud, alice));
    expect(isFolderMember(added, alice)).toBe(true);
    // A call link's group is in no folder.
    expect(isFolderMember(loud, { ...team, call_link: true })).toBe(false);
  });

  it("apply the rules, picked chats and left-out chats", () => {
    const f = folder({ groups: true, include: ["peer:alice"], exclude: ["group:quiet"] });
    expect(inFolder(f, alice)).toBe(true);
    expect(inFolder(f, bob)).toBe(false);
    expect(inFolder(f, team)).toBe(true);
    expect(inFolder(f, quiet)).toBe(false);
    // Muted off and unread only apply to picked chats too.
    expect(inFolder(folder({ groups: true, muted: false }), quiet)).toBe(false);
    expect(inFolder(folder({ include: ["peer:alice"], unread_only: true }), alice)).toBe(false);
    // A mute that ended is no mute.
    expect(inFolder(folder({ groups: true, muted: false }), { ...quiet, muted_until: 1000 }, 2000)).toBe(true);
    // Archived chats are in no folder.
    expect(inFolder(folder({ direct: true, include: ["peer:old"] }), old)).toBe(false);
  });

  it("add, remove and reorder", () => {
    const list = [folder({ id: "1", direct: true }), folder({ id: "2", groups: true, exclude: ["peer:alice"] })];
    const added = withChat(list, "2", "peer:alice", true);
    expect(added[1].include).toEqual(["peer:alice"]);
    expect(added[1].exclude).toEqual([]);
    const removed = withChat(added, "2", "peer:alice", false);
    expect(removed[1].include).toEqual([]);
    expect(inFolder(removed[1], alice)).toBe(false);
    expect(withChat(list, "1", "peer:bob", false)[0].exclude).toEqual(["peer:bob"]);
    expect(moveFolder(list, "2", -1).map((f) => f.id)).toEqual(["2", "1"]);
    expect(moveFolder(list, "1", -1)).toBe(list);
    expect(folderOfFilter("folder:2", list)?.id).toBe("2");
    expect(folderOfFilter("folder:9", list)).toBeNull();
    expect(folderOfFilter("all", list)).toBeNull();
  });

  it("show a preset's translated name until renamed", () => {
    const t = (k: string) => `<${k}>`;
    expect(folderName(presetFolder("direct"), t)).toBe("<folders.preset.direct>");
    expect(folderName({ ...presetFolder("direct"), name: "People" }, t)).toBe("People");
    expect(presetFolder("unread").id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
