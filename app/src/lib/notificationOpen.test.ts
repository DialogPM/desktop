import { describe, expect, it, vi } from "vitest";
import { createNotificationOpener, type NotificationChat } from "./notificationOpen";

function setup(account: string | null, native: NotificationChat | null = null) {
  const s = { account, native, conversations: ["c1", "c2"] };
  const open = vi.fn();
  const take = vi.fn(() => {
    const chat = s.native;
    s.native = null;
    return Promise.resolve(chat);
  });
  const opener = createNotificationOpener({
    openAccount: () => s.account,
    take,
    hasConversation: (id) => s.conversations.includes(id),
    open,
  });
  return { s, open, take, opener };
}
const chat = (conversation_id: string, account_id = "me"): NotificationChat => ({ account_id, conversation_id });

describe("a clicked notification", () => {
  it("opens its chat at once when the app is unlocked", async () => {
    const { s, open, opener } = setup("me");
    await opener.drain();
    s.native = chat("c1");
    await opener.clicked();
    expect(open.mock.calls).toEqual([["c1"]]);
  });

  it("waits for the unlock, then opens once", async () => {
    const { s, open, take, opener } = setup(null, chat("c1"));
    await opener.clicked();
    expect(take).not.toHaveBeenCalled();
    s.account = "me";
    await opener.drain();
    await opener.drain();
    expect(open.mock.calls).toEqual([["c1"]]);
  });

  it("is found by a page loaded after the click", async () => {
    const { open, opener } = setup("me", chat("c2"));
    await opener.drain();
    expect(open).toHaveBeenCalledWith("c2");
  });

  it("is dropped when another account is opened", async () => {
    const { s, open, opener } = setup("other", chat("c1"));
    await opener.clicked();
    s.account = "me";
    await opener.drain();
    expect(open).not.toHaveBeenCalled();
  });

  it("does nothing for a deleted chat or a notification without one", async () => {
    const { s, open, opener } = setup("me", chat("gone"));
    await opener.clicked();
    s.native = null;
    await opener.clicked();
    expect(open).not.toHaveBeenCalled();
  });

  it("does not open over a lock that came while asking", async () => {
    const { s, open, opener } = setup("me", chat("c1"));
    const asked = opener.clicked();
    s.account = null;
    await asked;
    expect(open).not.toHaveBeenCalled();
    s.account = "me";
    await opener.drain();
    expect(open).toHaveBeenCalledWith("c1");
  });

  it("from the web page: the last one clicked while locked wins", async () => {
    const { s, open, opener } = setup(null);
    await opener.clickedChat(chat("c1"));
    await opener.clickedChat(chat("c2"));
    s.account = "me";
    await opener.drain();
    expect(open.mock.calls).toEqual([["c2"]]);
  });
});
