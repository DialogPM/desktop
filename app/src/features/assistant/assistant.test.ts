import i18next from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import en from "../../locales/en.json";
import ro from "../../locales/ro.json";
import type { Assistant, ProviderConnection } from "../../lib/types";
import {
  behaviourSummary,
  canSaveProvider,
  checkDocument,
  defaultPermission,
  docName,
  formatContext,
  hasUsableModel,
  looksMarkdown,
  modelOptions,
  monogram,
  newAssistant,
  permissionCounts,
  permissionSummary,
  reasonText,
  scheduleSummary,
  setupGap,
  SOURCE_MAX,
  updatedWhen,
  validConnectorUrl,
} from "./logic";

const i18n = i18next.createInstance();
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: en }, ro: { translation: ro } }, interpolation: { escapeValue: false } });
});
const t = (...a: Parameters<typeof i18n.t>) => i18n.t(...a);
const tRo = i18n.getFixedT("ro");

const provider = (p: Partial<ProviderConnection>): ProviderConnection => ({
  id: "p1",
  kind: "openai",
  label: "OpenAI",
  base_url: null,
  key_masked: "sk-proj…bQ0a",
  created_at: 0,
  models: [],
  enabled_models: ["gpt-4.1"],
  ...p,
});

describe("assistant", () => {
  it("summarises the working hours", () => {
    const week = { days: [true, true, true, true, true, false, false], start: "08:00", end: "20:00" };
    expect(scheduleSummary(week, "ro")).toBe("L–V 08:00–20:00");
    expect(scheduleSummary(week, "en")).toBe("M–F 08:00–20:00");
    expect(scheduleSummary({ ...week, days: [true, false, true, false, false, false, true] }, "en")).toBe("Mon, Wed, Sun 08:00–20:00");
    expect(scheduleSummary({ ...week, days: Array(7).fill(false) }, "en")).toBe("");
  });

  it("gives tools their default permission and counts them", () => {
    expect(defaultPermission({ read_only: true, destructive: false })).toBe("allow");
    expect(defaultPermission({ read_only: false, destructive: false })).toBe("ask");
    expect(defaultPermission({ read_only: false, destructive: true })).toBe("block");
    const tools = [{ permission: "allow" as const }, { permission: "allow" as const }, { permission: "ask" as const }, { permission: "block" as const }];
    expect(permissionCounts(tools)).toEqual({ allow: 2, ask: 1, block: 1 });
    expect(permissionSummary(tools, tRo)).toBe("2 permise · 1 cu aprobare");
    expect(permissionSummary([{ permission: "allow" }], t)).toBe("1 allowed");
  });

  it("saves a provider only after a successful test with a model", () => {
    expect(canSaveProvider("ok", ["gpt-4.1"])).toBe(true);
    expect(canSaveProvider("ok", [])).toBe(false);
    expect(canSaveProvider("idle", ["gpt-4.1"])).toBe(false);
    expect(canSaveProvider("err", ["gpt-4.1"])).toBe(false);
  });

  it("shows the context window only when known", () => {
    expect(formatContext(200_000, t)).toBe("200K context");
    expect(formatContext(1_000_000, t)).toBe("1M context");
    expect(formatContext(null, t)).toBe("");
  });

  it("summarises who the assistant answers", () => {
    expect(behaviourSummary("balanced", "all", 0, tRo)).toBe("Echilibrat · toți");
    expect(behaviourSummary("precise", "only", 3, tRo)).toBe("Precis · doar 3 persoane");
    expect(behaviourSummary("creative", "except", 2, tRo)).toBe("Creativ · fără 2 persoane");
    expect(behaviourSummary("balanced", "only", 1, t)).toBe("Balanced · only 1 person");
  });

  it("knows what is missing before anyone gets an answer", () => {
    const ps = [provider({})];
    const a: Assistant = { ...newAssistant("A", "", ps), active: true };
    expect(a.connection_id).toBe("p1");
    expect(modelOptions(ps).map((o) => o.label)).toEqual(["OpenAI · gpt-4.1"]);
    expect(hasUsableModel(a, ps)).toBe(true);
    expect(setupGap([a], [])).toBe("provider");
    expect(setupGap([{ ...a, active: false }], ps)).toBe("assistant");
    expect(setupGap([{ ...a, model_id: "gone" }], ps)).toBe("assistant");
    expect(setupGap([a], ps)).toBeNull();
  });

  it("checks connector addresses and names their tiles", () => {
    expect(validConnectorUrl("https://mcp.example.com/mcp")).toBe(true);
    expect(validConnectorUrl("http://localhost:3000/mcp")).toBe(true);
    expect(validConnectorUrl("http://mcp.example.com")).toBe(false);
    expect(validConnectorUrl("mcp.example.com")).toBe(false);
    expect(monogram("Notion docs")).toBe("ND");
    expect(monogram("Notes")).toBe("NO");
  });

  it("explains why the assistant asked for help", () => {
    expect(reasonText({ reason_code: "asked_human", reason: null }, tRo)).toBe("A cerut să vorbească cu tine.");
    expect(reasonText({ reason_code: "limit", reason: "x" }, tRo)).toBe("S-a atins limita de răspunsuri.");
    expect(reasonText({ reason_code: "error", reason: "timeout" }, tRo)).toBe("Furnizorul AI nu a răspuns. timeout");
    expect(reasonText({ reason_code: "model", reason: "Asks for a refund" }, t)).toBe("Asks for a refund");
  });

  it("names a document after its file, without the extension", () => {
    expect(docName("About me.md")).toBe("About me");
    expect(docName("notes.v2.final.markdown")).toBe("notes.v2.final");
    expect(docName("  Prices 2026.txt ")).toBe("Prices 2026");
    expect(docName("README")).toBe("README");
    expect(docName(".md")).toBe(".md");
  });

  it("reads a Markdown file as a knowledge source", () => {
    const c = checkDocument("Schedule.MD", "\uFEFF# Hours\r\n\r\n- Mon–Fri", []);
    expect(c).toEqual({ ok: true, name: "Schedule", text: "# Hours\n\n- Mon–Fri", id: null });
    expect(checkDocument("a.b.c.mdx", "x", []).ok).toBe(true);
    expect(checkDocument("README", "plain", [], "text/plain").ok).toBe(true);
  });

  it("refuses binary, empty and too large documents without truncating", () => {
    expect(checkDocument("photo.png", "abc", [])).toEqual({ ok: false, name: "photo", reason: "type" });
    expect(checkDocument("data.bin", "abc", [], "text/plain")).toMatchObject({ ok: false, reason: "type" });
    expect(checkDocument("README", "abc", [])).toMatchObject({ ok: false, reason: "type" });
    expect(checkDocument("fake.md", "PK\u0003\u0004\0\0x", [])).toMatchObject({ ok: false, reason: "type" });
    expect(checkDocument("empty.md", "", [])).toMatchObject({ ok: false, reason: "empty" });
    expect(checkDocument("blank.txt", " \n\t\n", [])).toMatchObject({ ok: false, reason: "empty" });
    expect(checkDocument("big.md", "a".repeat(SOURCE_MAX + 1), [])).toEqual({ ok: false, name: "big", reason: "large" });
    expect(checkDocument("edge.md", "a".repeat(SOURCE_MAX), [])).toMatchObject({ ok: true });
  });

  it("replaces the source with the same name", () => {
    const existing = [
      { id: "s1", name: "About me" },
      { id: "s2", name: "Prices" },
    ];
    expect(checkDocument("about ME.md", "new", existing)).toMatchObject({ ok: true, id: "s1" });
    expect(checkDocument("Prices.v2.md", "new", existing)).toMatchObject({ ok: true, id: null, name: "Prices.v2" });
  });

  it("spots Markdown and says how recent a source is", () => {
    expect(looksMarkdown("# Title\ntext")).toBe(true);
    expect(looksMarkdown("see [docs](https://x.org)")).toBe(true);
    expect(looksMarkdown("Just a sentence.\nAnother one.")).toBe(false);
    const now = new Date(2026, 10, 30, 10).getTime();
    expect(updatedWhen(new Date(2026, 10, 30, 1).getTime(), now)).toBe("today");
    expect(updatedWhen(new Date(2026, 10, 29, 23).getTime(), now)).toBe("yesterday");
    expect(updatedWhen(new Date(2026, 10, 20).getTime(), now)).toBe("date");
  });
});
