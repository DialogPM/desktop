import { describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ro from "../../locales/ro.json";
import { confirmOptions, confirmTone, promptOptionLabel } from "../prompts/promptText";
import { commandQuery, matchingCommands } from "../bots/botText";
import { STATUS_MAX, workingStatus } from "./agentLogic";
import type { TFunction } from "i18next";

const t = ((key: string) => key) as unknown as TFunction;

describe("agent working status", () => {
  it("is null without typing, or with ordinary typing (people)", () => {
    expect(workingStatus(undefined)).toBeNull();
    expect(workingStatus({})).toBeNull();
    expect(workingStatus({ a: { name: "Ana", at: 1 } })).toBeNull();
    expect(workingStatus({ a: { name: "Ana", at: 1, status: null } })).toBeNull();
  });

  it("takes the newest status, on one line and at most 120 characters", () => {
    expect(workingStatus({ a: { name: "A", at: 1, status: "Reading" }, b: { name: "B", at: 5, status: "Bash: npm\n test" } })).toBe("Bash: npm test");
    expect(workingStatus({ a: { name: "A", at: 1, status: "x".repeat(300) } })).toHaveLength(STATUS_MAX);
  });

  it("an empty status still means working (the app's own word is shown)", () => {
    expect(workingStatus({ a: { name: "A", at: 1, status: "" } })).toBe("");
  });

  it("has its strings in English and Romanian", () => {
    for (const d of [en, ro]) {
      expect(d.agent.stop).toBeTruthy();
      expect(d.agent.working).toBeTruthy();
      expect(d.prompt.always).toBeTruthy();
    }
  });
});

describe("always approve", () => {
  it("orders the buttons approve, always, deny whatever the sender's order", () => {
    const ids = confirmOptions([{ id: "deny", label: "" }, { id: "always", label: "" }, { id: "approve", label: "" }]).map((o) => o.id);
    expect(ids).toEqual(["approve", "always", "deny"]);
    expect(confirmOptions([{ id: "deny", label: "" }, { id: "approve", label: "" }]).map((o) => o.id)).toEqual(["approve", "deny"]);
  });

  it("labels and tones", () => {
    expect(promptOptionLabel({ id: "always", label: "" }, t)).toBe("prompt.always");
    expect(promptOptionLabel({ id: "always", label: "Allow for this session" }, t)).toBe("Allow for this session");
    expect(confirmTone("approve")).toBe("approve");
    expect(confirmTone("always")).toBe("always");
    expect(confirmTone("deny")).toBe("deny");
  });
});

describe("agent commands after /", () => {
  const cmds = [
    { command: "stop", description: "" },
    { command: "status", description: "" },
    { command: "new", description: "" },
  ];
  it("offers the commands that start with what is typed, only at the start of the text", () => {
    expect(matchingCommands(cmds, commandQuery("/")).map((c) => c.command)).toEqual(["stop", "status", "new"]);
    expect(matchingCommands(cmds, commandQuery("/st")).map((c) => c.command)).toEqual(["stop", "status"]);
    expect(matchingCommands(cmds, commandQuery("/stop now"))).toEqual([]);
    expect(matchingCommands(cmds, commandQuery("hello /st"))).toEqual([]);
  });
});
