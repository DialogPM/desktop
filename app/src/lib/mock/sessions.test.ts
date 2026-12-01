import { describe, expect, it } from "vitest";
import type { Conversation, Message } from "../types";
import { createSessionsMock } from "./sessions";

/** A sessions mock over one direct conversation, with plain in-memory messages. */
function setup() {
  const c = { id: "c1", kind: "direct", bot: null, sessions_enabled: false, session: null, unread_count: 0 } as unknown as Conversation;
  const msgs: Message[] = [];
  const events: string[] = [];
  const mock = createSessionsMock({
    conv: () => c,
    list: () => msgs,
    emit: (e) => events.push(e),
    fail: (code) => {
      throw new Error(code);
    },
    latency: () => Promise.resolve(),
    refresh: (conv) => mock.sync(conv),
  });
  let at = 1;
  const say = (text: string, outgoing = true) => {
    const m = { id: `m${at}`, conversation_id: "c1", kind: "text", text, outgoing, sent_at: at, received_at: at, attachments: [] } as unknown as Message;
    at++;
    mock.assign(m, false);
    msgs.push(m);
  };
  return { c, msgs, mock, say, events };
}

describe("mock: deleting a session", () => {
  it("deletes a session that is not open with its messages; the current one stays", async () => {
    const { c, msgs, mock, say } = setup();
    say("before sessions");
    await mock.api.sessionsSetEnabled({ conversation_id: "c1", enabled: true });
    const legacy = c.session!.id;
    await mock.api.sessionNew({ conversation_id: "c1" });
    say("in the new one");
    const current = c.session!.id;
    await mock.api.sessionDelete({ session_id: legacy });
    expect(c.session!.id).toBe(current);
    expect(msgs.map((m) => m.text)).toEqual(["in the new one"]);
    expect((await mock.api.sessionsList({ conversation_id: "c1" })).map((s) => s.id)).toEqual([current]);
  });

  it("the current one deleted: the most recently updated with messages becomes current, else a new empty one", async () => {
    const { c, mock, say } = setup();
    await mock.api.sessionsSetEnabled({ conversation_id: "c1", enabled: true });
    say("first");
    const first = c.session!.id;
    await mock.api.sessionNew({ conversation_id: "c1" });
    say("second");
    const second = c.session!.id;
    await mock.api.sessionOpen({ conversation_id: "c1", session_id: first });
    say("first again, now the newest");
    await mock.api.sessionOpen({ conversation_id: "c1", session_id: second });
    const after = await mock.api.sessionDelete({ session_id: second });
    expect(after.session!.id).toBe(first);
    await mock.api.sessionDelete({ session_id: first });
    expect(c.session).toBeTruthy();
    expect(c.session!.message_count).toBe(0);
    expect(c.session!.title).toBe("");
    expect(await mock.api.sessionsList({ conversation_id: "c1" })).toHaveLength(1);
  });
});
