import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { INVITE_LINK_RE, INVITE_LINKS_RE, isInviteLink, isWebInviteLink, publicGroupName } from "./inviteLinks";

const S = "AbCdEfGhIjKlMnOpQrStUv"; // 22 characters, like a real secret
const FORMS = [`https://dialog.pm/join/#${S}`, `dialog://join/${S}`, `chatapp://join/${S}`];

describe("group invite links", () => {
  it("recognises the three forms, alone and inside text", () => {
    for (const link of FORMS) {
      expect(isInviteLink(link), link).toBe(true);
      expect(`Join us: ${link} !`.match(INVITE_LINK_RE)?.[0], link).toBe(link);
      expect(`${link}.`.match(INVITE_LINK_RE)?.[0], link).toBe(link);
    }
    expect([...`${FORMS[0]} or ${FORMS[2]}`.matchAll(INVITE_LINKS_RE)].map((m) => m[0])).toEqual([FORMS[0], FORMS[2]]);
  });

  it("refuses everything else", () => {
    for (const bad of [
      `https://dialog.pm/join/#${S.slice(1)}`, // too short
      `https://dialog.pm/join/#${S}x`, // too long
      `https://dialog.pm/join/${S}`, // the secret must be in the fragment
      `http://dialog.pm/join/#${S}`,
      `https://dialog.pm.evil.example/join/#${S}`,
      `https://evil.example/join/#${S}`,
      `https://dialogxpm/join/#${S}`, // the dot is a dot
      `dialog://u/${S}`,
      `see ${FORMS[0]}`, // not the link alone
      "",
    ]) {
      expect(isInviteLink(bad), bad).toBe(false);
    }
    expect(`https://evil.example/join/#${S}`.match(INVITE_LINK_RE)).toBeNull();
    expect(`chatapp://join/${S}x`.match(INVITE_LINK_RE)).toBeNull();
  });

  it("tells the web forms (official server only) from the app-only form", () => {
    expect(FORMS.map(isWebInviteLink)).toEqual([true, true, false]);
    expect(isWebInviteLink("https://dialog.pm/@maria")).toBe(false);
  });
});

describe("public group names", () => {
  it("reads @name as typed", () => {
    expect(publicGroupName("@club")).toBe("club");
    expect(publicGroupName("  @Open.Club_1 ")).toBe("open.club_1");
    expect(publicGroupName(`@${"a".repeat(32)}`)).toBe("a".repeat(32));
  });

  it("refuses what cannot be a name", () => {
    for (const bad of ["club", "@ab", "@1club", "@club..x", "@club x", `@${"a".repeat(33)}`, "@", "", FORMS[0]]) {
      expect(publicGroupName(bad), bad).toBeNull();
    }
  });
});

describe("texts of the new functions", () => {
  const dir = fileURLToPath(new URL("../locales/", import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const at = (o: unknown, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);

  it("exist in every language, with their placeholders", () => {
    expect(files.length).toBe(23);
    const keys: [string, string?][] = [
      ["invite.publicTitle"],
      ["invite.publicHint"],
      ["invite.publicName"],
      ["invite.publicMake"],
      ["invite.publicOn", "{{name}}"],
      ["invite.publicOnHint", "{{name}}"],
      ["invite.publicOff"],
      ["invite.publicTaken"],
      ["invite.publicInvalid"],
      ["invite.publicNotFound", "{{name}}"],
      ["invite.notALink", "https://dialog.pm/join/"],
      ["guard.duressWhat"],
      ["guard.duressWhatLead"],
      ["guard.duressSome"],
      ["guard.duressEverything"],
      ["guard.duressEverythingHint"],
      ["settings.privacy.relock.title"],
      ["lock.enableHint"],
    ];
    for (const f of files) {
      const t = JSON.parse(readFileSync(dir + f, "utf8"));
      for (const [key, must] of keys) {
        const v = at(t, key);
        expect(typeof v === "string" && v.trim().length > 0, `${f}: ${key}`).toBe(true);
        if (must) expect(v as string, `${f}: ${key}`).toContain(must);
      }
      // The old app-only form is no longer what the apps tell people to paste.
      expect(JSON.stringify(t.invite), f).not.toContain("chatapp://");
    }
  });
});
