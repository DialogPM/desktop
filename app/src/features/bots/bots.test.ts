import { describe, expect, it } from "vitest";
import { botSlug, commandQuery, looksLikeBotName, matchingCommands, snippet } from "./botText";

const commands = [
  { command: "today", description: "" },
  { command: "tomorrow", description: "" },
  { command: "alerts", description: "" },
];

describe("bots", () => {
  it("offers commands only for a slash at the start, before any space", () => {
    expect(commandQuery("/")).toBe("");
    expect(commandQuery("/To")).toBe("to");
    expect(commandQuery("/today now")).toBeNull();
    expect(commandQuery("see /today")).toBeNull();
    expect(commandQuery("hello")).toBeNull();
    expect(matchingCommands(commands, "").length).toBe(3);
    expect(matchingCommands(commands, "to").map((c) => c.command)).toEqual(["today", "tomorrow"]);
    expect(matchingCommands(commands, null)).toEqual([]);
  });

  it("turns a name into a bot address", () => {
    expect(botSlug("Alarmă casă")).toBe("alarma_casa");
    expect(botSlug("  Server alerts bot ")).toBe("server_alerts");
    expect(botSlug("9 lives")).toBe("lives");
  });

  it("quotes everything in the program it offers to copy", () => {
    const curl = (base: string, token: string | null, chat: string | null, text: string) => snippet("curl", base, token, chat, text);
    expect(curl("https://chat.example.org/", "12:aB_c-d", "c1", "it's $(id) `id` \"x\"")).toBe(
      [
        "curl 'https://chat.example.org/bot/12:aB_c-d/sendMessage' \\",
        "  -d 'chat_id=c1' \\",
        "  --data-urlencode 'text=it'\\''s $(id) `id` \"x\"'",
      ].join("\n"),
    );
    // What the server says goes in only when it looks right.
    const bad = curl("javascript:alert(1)", "x; rm -rf ~", "$(id)", "hi");
    expect(bad).toBe("curl 'https://<SERVER>/bot/<TOKEN>/sendMessage' \\\n  -d 'chat_id=<CHAT_ID>' \\\n  --data-urlencode 'text=hi'");
    expect(curl("https://a.example/$(id)'", null, null, "hi")).toContain("curl 'https://a.example/$(id)'\\''/bot/<TOKEN>/sendMessage'");
    for (const lang of ["js", "py"] as const) {
      expect(snippet(lang, "https://a.example/\"", "t", "c", "a\"b\\\nc")).toContain("https://a.example/%22/bot/t/sendMessage");
      expect(snippet(lang, "https://a.example", "t", "c", "a\"b\\\nc")).toContain('"a\\"b\\\\\\nc"');
    }
  });

  it("tells a bot's name from a person's", () => {
    expect(looksLikeBotName("weather_bot")).toBe(true);
    expect(looksLikeBotName("maria.01")).toBe(false);
    expect(looksLikeBotName("bot")).toBe(false);
  });
});
