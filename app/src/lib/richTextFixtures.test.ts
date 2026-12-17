// The phone app formats messages with its own parser (mobile/lib/util/rich_text.dart), checked
// against a list of cases (mobile/test/rich_text_test.dart). This test holds the invite link
// and ||spoiler|| cases of that list to the desktop parser, so both apps open the same links
// and hide the same text: a change on one
// side that the other does not follow fails. (The other cases are not compared here: the
// desktop parser also reads Markdown, which the phone does not.)
//
//   UPDATE_FIXTURES=1 npx vitest run src/lib/richTextFixtures.test.ts   # rewrite the expected results
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseRich, plainText, type Seg } from "./richText";
import type { Mention } from "./types";

const FILE = fileURLToPath(new URL("../../../mobile/test/fixtures/rich_text_cases.json", import.meta.url));
type Norm = { k: string; c: Norm[] } | { k: string; text: string; href: string | null; id: string | null };
type Case = { text: string; mentions: Mention[]; segs: Norm[]; plain: string };

const norm = (g: Seg): Norm =>
  "children" in g
    ? { k: g.t, c: g.children.map(norm) }
    : { k: g.t, text: g.text, href: g.t === "link" ? g.href : null, id: g.t === "mention" ? g.accountId : null };

const S = "AbCdEfGhIjKlMnOpQrStUv";
/** Cases every list must hold: the invite link forms the apps open. */
const REQUIRED = [
  `join: https://dialog.pm/join/#${S} now _x_`,
  `dialog://join/${S}`,
  `*https://dialog.pm/join/#Ab_d-fGhIjKlMnOpQrStUv*`,
  `https://dialog.pm/join/#short_and_bad`,
  `https://evil.example/join/#${S}`,
  `two: chatapp://join/${S} https://dialog.pm/join/#${S}`,
  "a ||secret *b* _c_|| d",
  "||https://example.org/a_b|| x",
  "`||code||` and ||x||",
  "a || b || c",
  "||a\nb||",
  "|||a|||",
  "||a|| ||b|| ||",
  "||*||",
  // A spoiler stays hidden whatever its length and however deep it is nested: no bound of
  // either parser may show it. (After hundreds of spans too: each side's own tests.)
  `||${"a".repeat(1200)}|| b`,
  "*_~*_||x||_*~_*",
  "||secret||\n---",
];

describe("formatting cases shared with the phone app", () => {
  const all = JSON.parse(readFileSync(FILE, "utf8")) as Case[];
  for (const text of REQUIRED) if (process.env.UPDATE_FIXTURES && !all.some((c) => c.text === text)) all.push({ text, mentions: [], segs: [], plain: "" });
  const cases = all.filter((c) => c.text.includes("join/") || c.text.includes("||"));

  if (process.env.UPDATE_FIXTURES) {
    it("rewrites the list", () => {
      for (const c of cases) {
        c.segs = parseRich(c.text, c.mentions).map(norm);
        c.plain = plainText(c.text, c.mentions);
      }
      writeFileSync(FILE, `${JSON.stringify(all, null, 1)}\n`);
    });
    return;
  }

  it("match this parser", () => {
    expect(cases.length).toBeGreaterThanOrEqual(REQUIRED.length + 3);
    for (const c of cases) {
      expect(parseRich(c.text, c.mentions).map(norm), c.text).toEqual(c.segs);
      expect(plainText(c.text, c.mentions), c.text).toBe(c.plain);
    }
  });

  it("cover every form of invite link", () => {
    for (const text of REQUIRED) expect(cases.some((c) => c.text === text), text).toBe(true);
    const link = (text: string) => cases.find((c) => c.text === text)!.segs.flatMap((g) => ("c" in g ? g.c : [g])).filter((g) => g.k === "link");
    expect(link(REQUIRED[0])).toEqual([{ k: "link", text: `https://dialog.pm/join/#${S}`, href: `https://dialog.pm/join/#${S}`, id: null }]);
    expect(link(REQUIRED[1])).toHaveLength(1);
    expect(link(REQUIRED[5])).toHaveLength(2);
  });
});
