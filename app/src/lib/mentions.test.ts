import { describe, expect, it } from "vitest";
import { collectMentions, EVERYONE, knownPerson, matchesEveryone, mentionQuery, picksFromMentions, shownMentions, splitMentions } from "./mentions";
import { parseRich } from "./richText";
import type { Contact, GroupInfo } from "./types";

const ana = { accountId: "ana", name: "Ana" };
const all = { accountId: EVERYONE, name: "toți" };

describe("mentions of everyone", () => {
  it("travel apart from the mentions of members, once", () => {
    const text = "@toți și @Ana, da, @toți";
    const found = splitMentions(collectMentions(text, [ana, all]));
    expect(found).toEqual({ mentions: [{ account_id: "ana", start: 9, length: 4 }], everyone: { start: 0, length: 5 } });
    // Typed by hand (never picked), it is plain text.
    expect(splitMentions(collectMentions(text, [ana]))).toEqual({ mentions: [{ account_id: "ana", start: 9, length: 4 }] });
    // Editing the message keeps both.
    expect(picksFromMentions(text, shownMentions(found))).toEqual([ana, all]);
  });

  it("are highlighted in the text", () => {
    const segs = parseRich("@toți salut", shownMentions({ mentions: [], everyone: { start: 0, length: 5 } }));
    expect(segs[0]).toEqual({ t: "mention", text: "@toți", accountId: EVERYONE });
  });

  it("are suggested by our word and by the English ones", () => {
    for (const q of ["", "to", "TOTI", "eve", "al"]) expect(matchesEveryone("toți", q), q).toBe(true);
    expect(matchesEveryone("toți", "ana")).toBe(false);
    // Vowel signs do not end the word being typed.
    expect(mentionQuery("@सभी", 4)).toEqual({ start: 0, query: "सभी" });
  });
});

describe("the person behind a mention", () => {
  const member = { account_id: "ana", number: "1", display_name: "Ana", avatar_path: null, role: "member", is_me: false };
  const group = (names: string) => ({ members: [member], settings: { member_names: names } }) as unknown as GroupInfo;
  const contacts = { ana: { account_id: "ana" }, dan: { account_id: "dan" } } as unknown as Record<string, Contact>;

  it("is a member of the group or a contact, else unknown", () => {
    expect(knownPerson(group("number"), contacts, "ana")).toEqual({ member, contact: contacts.ana, firstNames: false });
    expect(knownPerson(group("number"), contacts, "dan")?.contact).toBe(contacts.dan);
    expect(knownPerson(group("number"), contacts, "zoe")).toBeNull();
    expect(knownPerson(undefined, contacts, "zoe")).toBeNull();
    expect(knownPerson(group("first_name"), contacts, "dan"), "not told apart in a first-name group").toBeNull();
  });
});
