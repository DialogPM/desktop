// Pure helpers of the virtual assistant screens (settings and conversation), kept apart for tests.

import type { TFunction } from "i18next";
import type {
  Assistant,
  AssistantConvState,
  AssistantSchedule,
  AssistantSettings,
  AssistantSource,
  AssistantStyle,
  AssistantScope,
  ConnectorTool,
  ProviderConnection,
  ProviderKind,
  ToolPermission,
} from "../../lib/types";

// --- providers ---------------------------------------------------------------

export interface ProviderMeta {
  /** Brand name (not translated); null for "OpenAI compatible", which is a translated label. */
  name: string | null;
  mono: string;
  /** Hue of the monogram tile (design's oklch formula, see assistant.css .asst-tile). */
  hue: number;
  /** Placeholder of the key field. */
  ph: string;
  /** Default API host, shown under the name in the provider grid. */
  host: string | null;
}

/** Alphabetical, "OpenAI compatible" last: no provider is favoured (design, screen 4). */
export const PROVIDER_KINDS: ProviderKind[] = ["anthropic", "deepseek", "google", "mistral", "openai", "openai_compatible"];

export const PROVIDERS: Record<ProviderKind, ProviderMeta> = {
  anthropic: { name: "Anthropic", mono: "An", hue: 45, ph: "sk-ant-…", host: "api.anthropic.com" },
  deepseek: { name: "DeepSeek", mono: "DS", hue: 260, ph: "sk-…", host: "api.deepseek.com" },
  google: { name: "Google AI", mono: "G", hue: 230, ph: "AIza…", host: "generativelanguage.googleapis.com" },
  mistral: { name: "Mistral", mono: "Mi", hue: 35, ph: "…", host: "api.mistral.ai" },
  openai: { name: "OpenAI", mono: "OA", hue: 170, ph: "sk-proj-…", host: "api.openai.com" },
  openai_compatible: { name: null, mono: "</>", hue: 120, ph: "", host: null },
};

export function providerName(kind: ProviderKind, t: TFunction): string {
  return PROVIDERS[kind].name ?? t("assistant.prov.compatible");
}

/** "200K context", "1M context"; "" when the provider does not say. */
export function formatContext(tokens: number | null | undefined, t: TFunction): string {
  if (!tokens || tokens <= 0) return "";
  let size: string;
  if (tokens >= 1_000_000) size = `${trimNum(tokens / 1_000_000)}M`;
  else if (tokens >= 1000) size = `${trimNum(tokens / 1000)}K`;
  else size = String(tokens);
  return t("assistant.prov.context", { size });
}

function trimNum(n: number): string {
  return (Math.round(n * 10) / 10).toString();
}

/** The wizard's "Save": only after a successful test and with at least one model chosen. */
export function canSaveProvider(test: "idle" | "testing" | "ok" | "err", chosen: string[]): boolean {
  return test === "ok" && chosen.length > 0;
}

/** Models an assistant can use: the enabled models of the connected providers, in order. */
export function modelOptions(providers: ProviderConnection[]): { value: string; connection_id: string; model_id: string; label: string }[] {
  const out: { value: string; connection_id: string; model_id: string; label: string }[] = [];
  for (const p of providers)
    for (const m of p.enabled_models) out.push({ value: `${p.id}/${m}`, connection_id: p.id, model_id: m, label: `${p.label} · ${m}` });
  return out;
}

export function hasUsableModel(a: Assistant, providers: ProviderConnection[]): boolean {
  if (!a.connection_id || !a.model_id) return false;
  const p = providers.find((x) => x.id === a.connection_id);
  return !!p && p.enabled_models.includes(a.model_id);
}

/** What is missing for the assistant to answer at all (the rules screen guides the user there). */
export function setupGap(assistants: Assistant[], providers: ProviderConnection[]): "provider" | "assistant" | null {
  if (providers.length === 0 || providers.every((p) => p.enabled_models.length === 0)) return "provider";
  if (!assistants.some((a) => a.active && hasUsableModel(a, providers))) return "assistant";
  return null;
}

// --- connectors --------------------------------------------------------------

/** Default permission of a tool: reading allowed, destructive blocked, anything else asks. */
export function defaultPermission(tool: Pick<ConnectorTool, "read_only" | "destructive">): ToolPermission {
  if (tool.destructive) return "block";
  if (tool.read_only) return "allow";
  return "ask";
}

export function permissionCounts(tools: Pick<ConnectorTool, "permission">[]): Record<ToolPermission, number> {
  const c: Record<ToolPermission, number> = { allow: 0, ask: 0, block: 0 };
  for (const x of tools) c[x.permission]++;
  return c;
}

/** "2 allowed · 1 with approval" (design: connector list). */
export function permissionSummary(tools: Pick<ConnectorTool, "permission">[], t: TFunction): string {
  const c = permissionCounts(tools);
  const parts = [t("assistant.conn.sumAllowed", { count: c.allow })];
  if (c.ask) parts.push(t("assistant.conn.sumAsk", { count: c.ask }));
  return parts.join(" · ");
}

/** https, or http only on this computer (same rule as the core). */
export function validConnectorUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return false;
  }
  if (!u.hostname) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export function urlHost(url: string): string {
  try {
    return new URL(url.trim()).host;
  } catch {
    return url.trim().replace(/^[a-z]+:\/\//i, "").split("/")[0] ?? "";
  }
}

/** Two letters for a tile ("Notion docs" -> "ND", "mcp.example.org" -> "ME"). */
export function monogram(name: string): string {
  const words = name
    .replace(/https?:\/\//, "")
    .split(/[\s.\-_/]+/)
    .filter((w) => /\p{L}|\d/u.test(w));
  if (words.length >= 2) return (first(words[0]) + first(words[1])).toUpperCase();
  const w = words[0] ?? "";
  return (w.slice(0, 2) || "MC").toUpperCase();
}

function first(s: string): string {
  return [...s][0] ?? "";
}

// --- assistants --------------------------------------------------------------

export function newAssistant(name: string, prompt: string, providers: ProviderConnection[]): Assistant {
  const opt = modelOptions(providers)[0];
  return {
    id: "",
    name,
    active: false,
    connection_id: opt?.connection_id ?? null,
    model_id: opt?.model_id ?? null,
    prompt,
    style: "balanced",
    scope: "all",
    scope_account_ids: [],
    source_ids: [],
    connector_ids: [],
    created_at: Date.now(),
  };
}

/** "Balanced · everyone", "Precise · only 3 people", "Creative · not 2 people". */
export function behaviourSummary(style: AssistantStyle, scope: AssistantScope, people: number, t: TFunction): string {
  const s = t(`assistant.ed.style.${style}`);
  if (scope === "all") return `${s} · ${t("assistant.ed.scopeSum.all")}`;
  return `${s} · ${t(`assistant.ed.scopeSum.${scope}`, { count: people })}`;
}

export function sameAssistant(a: Assistant, b: Assistant): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// --- rules -------------------------------------------------------------------

export const DEFAULT_SETTINGS: AssistantSettings = {
  enabled: false,
  when: "off_hours",
  late_minutes: 5,
  schedule: { days: [true, true, true, true, true, false, false], start: "08:00", end: "20:00" },
  tone: "friendly",
  escalate: { ask: true, pay: true, complaint: true, unsure: true },
  answer_unknown: false,
  handback_minutes: 60,
  limit_per_hour: 30,
  limit_per_conversation_hour: 10,
  notice_text: "",
  handoff_text: "",
};

/** Weekday names, Monday first (2024-01-01 was a Monday). */
export function weekdayNames(locale: string, width: "narrow" | "short"): string[] {
  const f = new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))));
}

/**
 * The working days and hours in a few characters: "M–F 08:00–20:00" (ro: "L–V 08:00–20:00").
 * Runs of 3+ days become a range of narrow names, the rest short names. "" when no day is set.
 */
export function scheduleSummary(schedule: AssistantSchedule, locale: string): string {
  const narrow = weekdayNames(locale, "narrow");
  const short = weekdayNames(locale, "short");
  const parts: string[] = [];
  let i = 0;
  while (i < 7) {
    if (!schedule.days[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < 7 && schedule.days[j + 1]) j++;
    if (j - i >= 2) parts.push(`${narrow[i]}–${narrow[j]}`);
    else for (let k = i; k <= j; k++) parts.push(short[k]);
    i = j + 1;
  }
  if (!parts.length) return "";
  return `${parts.join(", ")} ${schedule.start}–${schedule.end}`;
}

/** "12 Sept" (with the year when it is not this year). */
export function shortDate(ts: number, locale: string, now = Date.now()): string {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(locale, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** "08:00" style check (the inputs are type=time, but the core gets strings). */
export function validTime(v: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  return !!m && Number(m[1]) < 24 && Number(m[2]) < 60;
}

export function clampInt(v: string | number, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// --- knowledge documents ---------------------------------------------------

/** Characters one source may hold (same limit as the core). */
export const SOURCE_MAX = 100_000;
/** File types accepted as documents (picker filter and the check below). */
export const DOC_EXTS = ["md", "markdown", "mdx", "txt"];
export const DOC_ACCEPT = ".md,.markdown,.mdx,.txt,text/markdown,text/plain";
const DOC_MIMES = ["text/markdown", "text/plain", "text/x-markdown"];

/** "Notes.v2.md" -> "Notes.v2"; a name that is only an extension (".md") stays as is. */
export function docName(fileName: string): string {
  const n = fileName.trim();
  const dot = n.lastIndexOf(".");
  const base = dot > 0 ? n.slice(0, dot).trim() : n;
  return (base || n).slice(0, 120);
}

function docExt(fileName: string): string {
  const n = fileName.trim();
  const dot = n.lastIndexOf(".");
  return dot > 0 ? n.slice(dot + 1).toLowerCase() : "";
}

export type DocCheck =
  | { ok: true; name: string; text: string; /** The source with the same name, replaced. */ id: string | null }
  | { ok: false; name: string; reason: "type" | "empty" | "large" };

/**
 * A file read on this computer, as a knowledge source: name without the extension, its text
 * (BOM dropped, line ends as \n). Rejects non-text files, empty ones and those over SOURCE_MAX
 * characters (never truncated). A source with the same name (any case) is replaced.
 * `mime` only helps a file without an extension (a plain-text "README").
 */
export function checkDocument(fileName: string, raw: string, existing: Pick<AssistantSource, "id" | "name">[], mime = ""): DocCheck {
  const name = docName(fileName);
  const ext = docExt(fileName);
  const typeOk = ext ? DOC_EXTS.includes(ext) : DOC_MIMES.includes(mime.toLowerCase());
  if (!typeOk || raw.includes("\0")) return { ok: false, name, reason: "type" };
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return { ok: false, name, reason: "empty" };
  if (text.length > SOURCE_MAX) return { ok: false, name, reason: "large" };
  const key = name.toLocaleLowerCase();
  const same = existing.find((s) => s.name.trim().toLocaleLowerCase() === key);
  return { ok: true, name, text, id: same?.id ?? null };
}

/** Markdown-looking text (headings, lists, links, code), shown in the mono font. */
export function looksMarkdown(text: string): boolean {
  return /^(#{1,6}\s|\s*[-*+]\s|\s*\d+\.\s|>\s|```)|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*\n]+\*\*/m.test(text);
}

/** "today" / "yesterday" / "12 Sept": how long ago a source was updated. */
export function updatedWhen(ts: number, now = Date.now()): "today" | "yesterday" | "date" {
  const day = (x: number) => {
    const d = new Date(x);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  const diff = Math.round((day(now) - day(ts)) / 86_400_000);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  return "date";
}

// --- conversations -----------------------------------------------------------

/** Our assistant's local history entries (assistant_started, _escalated, _taken_over, _handed_back). */
export function isAssistantSystem(type: string): boolean {
  return type.startsWith("assistant_");
}

/** Why the assistant asked for help, as the escalation card says it. */
export function reasonText(state: Pick<AssistantConvState, "reason_code" | "reason"> | null | undefined, t: TFunction): string {
  const reason = state?.reason?.trim() || "";
  switch (state?.reason_code) {
    case "asked_human":
      return t("assistant.conv.reasonAsked");
    case "limit":
      return t("assistant.conv.reasonLimit");
    case "error":
      return reason ? `${t("assistant.conv.reasonError")} ${reason}` : t("assistant.conv.reasonError");
    default:
      return reason || t("assistant.conv.reasonUnknown");
  }
}

/**
 * Pretty-prints the JSON arguments of a tool call waiting for approval (as is when not JSON).
 * The core's text is already pretty and stays untouched: parsing it here would round long
 * numbers and undo the escapes of invisible characters, so the owner would not see what runs.
 */
export function prettyArgs(args: string): string {
  if (args.includes("\n")) return args;
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}
