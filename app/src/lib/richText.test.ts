import { describe, expect, it } from "vitest";

import { parseBlocks, parseRich, plainText, type Seg, SPOILER_MASK } from "./richText";

describe("rich text formatting", () => {
  it("formats marks, markdown bold and links", () => {
    expect(parseRich("hi *bold* and _it_ ~gone~")).toEqual([
      { t: "text", text: "hi " },
      { t: "bold", children: [{ t: "text", text: "bold" }] },
      { t: "text", text: " and " },
      { t: "italic", children: [{ t: "text", text: "it" }] },
      { t: "text", text: " " },
      { t: "strike", children: [{ t: "text", text: "gone" }] },
    ]);
    expect(parseRich("**strong** text")[0]).toEqual({ t: "bold", children: [{ t: "text", text: "strong" }] });
    const link = parseRich("see [docs](https://example.org/x) now");
    expect(link[1]).toMatchObject({ t: "link", text: "docs", href: "https://example.org/x" });
    // Marks before a markdown link are still formatted.
    expect(parseRich("*a* [b](https://example.org)")[0]).toEqual({ t: "bold", children: [{ t: "text", text: "a" }] });
  });

  it("nests and keeps plain text intact", () => {
    expect(plainText("*bold _in_ here* and `co*de`")).toBe("bold in here and co*de");
    expect(parseRich("a * b * c")).toEqual([{ t: "text", text: "a * b * c" }]);
    expect(plainText("snake_case_name stays")).toBe("snake_case_name stays");
  });

  it("survives a message with thousands of spans (no stack growth)", () => {
    const text = "*a* ".repeat(16_000);
    const segs = parseRich(text);
    expect(segs.length).toBeGreaterThan(500);
    expect(plainText(text).length).toBeLessThan(text.length);
    expect(parseBlocks(text)).toHaveLength(1);
  });

  it("bounds the work for unclosed markers", () => {
    for (const text of [" *a".repeat(21_845), " **a".repeat(16_384), " _a".repeat(21_845)]) {
      const t0 = performance.now();
      plainText(text);
      parseBlocks(text);
      expect(performance.now() - t0).toBeLessThan(2000);
    }
  });

  it("shows the text unformatted if the parser throws", () => {
    // A string whose `matchAll` is sabotaged stands in for any unexpected parser failure.
    const text = Object.assign(new String("*x*"), { matchAll: () => { throw new Error("boom"); } }) as unknown as string;
    expect(parseBlocks(text)).toEqual([{ t: "para", segs: [{ t: "text", text }] }]);
  });

  it("hides ||spoilers|| until revealed, and in every preview", () => {
    expect(parseRich("the end: ||he was the *ghost*|| ok")).toEqual([
      { t: "text", text: "the end: " },
      {
        t: "spoiler",
        children: [
          { t: "text", text: "he was the " },
          { t: "bold", children: [{ t: "text", text: "ghost" }] },
        ],
      },
      { t: "text", text: " ok" },
    ]);
    // Previews, notifications and quotes never carry the hidden text, nor its length.
    expect(plainText("a ||secret|| b ||x||")).toBe(`a ${SPOILER_MASK} b ${SPOILER_MASK}`);
    expect(plainText("||a much longer secret here||")).toBe(SPOILER_MASK);
    // Links and mentions inside stay links and mentions (shown once revealed).
    const link = parseRich("||https://example.org/a_b||")[0];
    expect(link).toMatchObject({ t: "spoiler", children: [{ t: "link", href: "https://example.org/a_b" }] });
  });

  it("leaves code, pipes and broken spoiler markers alone", () => {
    expect(plainText("`||not hidden||` and ```||nor this||```")).toBe("||not hidden|| and ||nor this||");
    for (const text of ["a || b", "|| a||", "||a ||", "||||", "a ||| b |||", "||a\nb||", "x | y | z"]) {
      expect(parseRich(text).some((g) => g.t === "spoiler"), text).toBe(false);
    }
    // A Markdown table still works.
    expect(parseBlocks("| a | b |\n|---|---|\n| ||c|| | d |")[0]).toMatchObject({ t: "table" });
  });

  it("never shows a spoiler because of a bound or of a table", () => {
    const hidden = (text: string) => {
      const shown = (segs: Seg[]): string => segs.map((g) => (g.t === "spoiler" ? "" : "children" in g ? shown(g.children) : g.text)).join("");
      const blocks = parseBlocks(text);
      const all = blocks.flatMap((b) => ("segs" in b ? [b.segs] : b.t === "table" ? [...b.head, ...b.rows.flat()] : b.t === "list" ? b.items : []));
      return !shown(parseRich(text)).includes("secret") && !all.some((segs) => shown(segs).includes("secret")) && !plainText(text).includes("secret");
    };
    // A line under a spoiler that reads as a table separator does not make it a table header.
    expect(parseBlocks("||secret||\n---").map((b) => b.t)).toEqual(["para", "hr"]);
    expect(hidden("||secret||\n---")).toBe(true);
    expect(hidden("||secret||\n|---|")).toBe(true);
    expect(hidden("| a | b |\n|---|---|\n| ||secret|| | d |")).toBe(true);
    // Longer than the span bound, after more spans than the span bound, nested past the depth bound.
    expect(hidden(`||${"secret ".repeat(300)}x||`)).toBe(true);
    expect(hidden(`${"*a* ".repeat(600)}||secret||`)).toBe(true);
    expect(hidden(`${"||a|| ".repeat(600)}||secret||`)).toBe(true);
    expect(hidden("*_~*_||secret||_*~_*")).toBe(true);
    // An unclosed marker is not a spoiler (nothing was hidden).
    expect(plainText("||not closed")).toBe("||not closed");
  });

  it("bounds the work for closed spoilers", () => {
    const text = "||a|| ".repeat(10_900);
    const t0 = performance.now();
    plainText(text);
    parseBlocks(text);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it("bounds the work for unclosed spoiler markers", () => {
    const text = " ||a".repeat(16_384);
    const t0 = performance.now();
    plainText(text);
    parseBlocks(text);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
