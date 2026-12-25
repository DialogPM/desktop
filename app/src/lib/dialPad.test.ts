import { describe, expect, it } from "vitest";
import { canExist, formatDialed, isComplete, pasteNumber, pressDigit } from "./dialPad";

describe("dial pad", () => {
  it("groups the digits by four as they are typed", () => {
    expect(formatDialed("")).toBe("");
    expect(formatDialed("8978")).toBe("8978");
    expect(formatDialed("89786")).toBe("8978\u00a06");
    expect(formatDialed("8978661549618667")).toBe("8978\u00a06615\u00a04961\u00a08667");
  });

  it("takes digits up to 16, nothing else", () => {
    let n = "";
    for (const d of "89786615496186679") n = pressDigit(n, d);
    expect(n).toBe("8978661549618667");
    expect(pressDigit("12", "a")).toBe("12");
    expect(pressDigit("12", "12")).toBe("12");
    expect(isComplete(n)).toBe(true);
    expect(isComplete("123")).toBe(false);
  });

  it("pastes a whole number in any common form", () => {
    expect(pasteNumber("12", "8978 6615 4961 8667")).toBe("8978661549618667");
    expect(pasteNumber("", "8978-6615-4961-8667")).toBe("8978661549618667");
    expect(pasteNumber("", " 8978.6615.4961.8667\n")).toBe("8978661549618667");
    expect(pasteNumber("", "8978\u00a06615\u202f4961 8667")).toBe("8978661549618667");
    expect(pasteNumber("", "8978–6615–4961–8667")).toBe("8978661549618667");
  });

  it("adds a few pasted digits to what was typed", () => {
    expect(pasteNumber("8978", "6615")).toBe("89786615");
    expect(pasteNumber("897866154961", "86671234")).toBe("8978661549618667");
  });

  it("ignores pastes that are not a number", () => {
    expect(pasteNumber("12", "hello")).toBeNull();
    expect(pasteNumber("12", "+40 721 000 000")).toBeNull();
    expect(pasteNumber("12", "https://dialog.pm/8978661549618667")).toBeNull();
    expect(pasteNumber("12", "89786615496186671")).toBeNull();
    expect(pasteNumber("12", "   ")).toBeNull();
    expect(pasteNumber("12", "- -")).toBeNull();
  });

  it("knows that no account number starts with 0", () => {
    expect(canExist("0978661549618667")).toBe(false);
    expect(canExist("8978661549618667")).toBe(true);
    expect(canExist("897866")).toBe(false);
  });
});
