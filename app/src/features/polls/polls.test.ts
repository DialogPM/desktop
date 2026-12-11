import { describe, expect, it } from "vitest";
import { pollDraft, pollPercents, pollPreview, toggleChoice } from "./pollText";

const t = ((key: string, o?: Record<string, string>) => (key === "poll.preview" ? `Poll: ${o?.question}` : key)) as never;

describe("polls", () => {
  it("previews the question on one line", () => {
    expect(pollPreview("Where\n do  we eat?", t)).toBe("Poll: Where do we eat?");
    expect(pollPreview("", t)).toBe("poll.label");
  });

  it("works out shares of the voters", () => {
    const options = [{ votes: 2 }, { votes: 1 }, { votes: 0 }] as never;
    expect(pollPercents({ options, voters: 3 })).toEqual([67, 33, 0]);
    expect(pollPercents({ options: [{ votes: 0 }] as never, voters: 0 })).toEqual([0]);
  });

  it("needs a question and 2-12 options", () => {
    expect(pollDraft(" Q ", ["A", " ", "B "])).toEqual({ question: "Q", options: ["A", "B"] });
    expect(pollDraft("Q", ["A", ""])).toBeNull();
    expect(pollDraft("  ", ["A", "B"])).toBeNull();
    expect(pollDraft("Q", Array.from({ length: 13 }, (_, i) => `o${i}`))).toBeNull();
  });

  it("toggles one or several choices", () => {
    const order = ["1", "2", "3"];
    expect(toggleChoice([], "2", false, order)).toEqual(["2"]);
    expect(toggleChoice(["2"], "3", false, order)).toEqual(["3"]);
    expect(toggleChoice(["2"], "2", false, order)).toEqual([]);
    expect(toggleChoice(["3"], "1", true, order)).toEqual(["1", "3"]);
    expect(toggleChoice(["1", "3"], "1", true, order)).toEqual(["3"]);
  });
});
