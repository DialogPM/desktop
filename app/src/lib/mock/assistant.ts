// In-memory virtual assistant for the mock backend (the real one: chat-core engine/assistant).
// Seeded with settings, two providers, two assistants, a connector and a source; the seeded
// conversations (mock/data.ts) show every mode: conv-ioana "ai", conv-mihai "escalated" with a
// suggested reply, conv-corina "escalated" with an action to approve, conv-radu "human", and
// conv-victor where the other person's assistant answers us.

import type { EventName } from "../api";
import type { EventPayloads } from "../backend";
import type {
  Assistant,
  AssistantConvState,
  AssistantMeta,
  AssistantSettings,
  AssistantSource,
  Connector,
  ConnectorSession,
  ConnectorTool,
  Contact,
  Conversation,
  Message,
  ProviderConnection,
  ProviderKind,
  ProviderModel,
  SystemEvent,
} from "../types";
import type { Backend } from "../api";

export interface AssistantMockDeps {
  emit: <K extends EventName>(event: K, payload: EventPayloads[K]) => void;
  conv: (id: string) => Conversation;
  list: (id: string) => Message[];
  addMessage: (m: Message, isNew?: boolean) => void;
  incoming: (convId: string, from: Contact, text: string) => Message;
  contactOf: (id: string) => Contact;
  typing: (convId: string, who: Contact, on: boolean) => void;
  later: (ms: number, fn: () => void) => void;
  latency: () => Promise<unknown>;
  sleep: (ms: number) => Promise<unknown>;
  fail: (code: string, message: string) => never;
  meId: string;
  profileName: () => string;
}

type AssistantApi = Pick<
  Backend,
  | "assistantGetSettings"
  | "assistantSetSettings"
  | "assistantStatus"
  | "assistantSourcesList"
  | "assistantSourceSave"
  | "assistantSourceDelete"
  | "assistantList"
  | "assistantSave"
  | "assistantDelete"
  | "assistantTest"
  | "assistantProvidersList"
  | "assistantProviderTest"
  | "assistantProviderAdd"
  | "assistantProviderSetModels"
  | "assistantProviderRemove"
  | "assistantConnectorsList"
  | "assistantConnectorBegin"
  | "assistantConnectorStatus"
  | "assistantConnectorSave"
  | "assistantConnectorCancel"
  | "assistantConnectorSetPermission"
  | "assistantConnectorRemove"
  | "assistantConversationState"
  | "assistantTakeOver"
  | "assistantHandBack"
  | "assistantSendSuggestion"
  | "assistantApprove"
>;

const DAY = 86_400_000;
const clone = <T>(v: T): T => structuredClone(v);
let seq = 0;
const id = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Models each provider "lists" in the demo (the real ones come from the provider's API). */
const MODELS: Record<ProviderKind, ProviderModel[]> = {
  anthropic: [
    { id: "claude-haiku-4-5", context: 200_000 },
    { id: "claude-opus-4-1", context: 200_000 },
    { id: "claude-sonnet-4-5", context: 200_000 },
  ],
  deepseek: [
    { id: "deepseek-chat", context: 128_000 },
    { id: "deepseek-reasoner", context: 128_000 },
  ],
  google: [
    { id: "gemini-2.5-flash", context: 1_000_000 },
    { id: "gemini-2.5-pro", context: 1_000_000 },
  ],
  mistral: [
    { id: "mistral-large-latest", context: 128_000 },
    { id: "mistral-small-latest", context: null },
  ],
  openai: [
    { id: "gpt-4.1", context: 1_000_000 },
    { id: "gpt-4.1-mini", context: 1_000_000 },
    { id: "gpt-4o", context: 128_000 },
  ],
  openai_compatible: [
    { id: "llama-3.3-70b", context: null },
    { id: "qwen-2.5-72b", context: null },
  ],
};

const SAMPLE_TOOLS: ConnectorTool[] = [
  { name: "search_notes", description: "Searches your notes", read_only: true, destructive: false, permission: "allow" },
  { name: "create_note", description: "Creates a new note", read_only: false, destructive: false, permission: "ask" },
  { name: "delete_note", description: "Deletes a note", read_only: false, destructive: true, permission: "block" },
];

function mask(key: string): string {
  const k = key.trim();
  return k.length >= 12 ? `${k.slice(0, 7)}…${k.slice(-4)}` : `…${k.slice(-2)}`;
}

function validUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

export function createAssistantMock(d: AssistantMockDeps) {
  const now = Date.now();
  let settings: AssistantSettings = {
    enabled: true,
    when: "off_hours",
    late_minutes: 5,
    schedule: { days: [true, true, true, true, true, false, false], start: "08:00", end: "20:00" },
    tone: "friendly",
    escalate: { ask: true, pay: true, complaint: true, unsure: true },
    answer_unknown: false,
    handback_minutes: 60,
    limit_per_hour: 30,
    limit_per_conversation_hour: 10,
    notice_text: "You are talking to Alex Morgan's virtual assistant. Your messages are processed by an AI service. You can ask to talk to a person at any time.",
    handoff_text: "I've passed on your request. You'll get a personal reply here as soon as possible.",
  };
  let sources: AssistantSource[] = [
    {
      id: "src-1",
      name: "About me and my schedule",
      text: [
        "# About me and my schedule",
        "",
        "Sample document: replace it with your own Markdown files.",
        "",
        "## Working hours",
        "",
        "- Monday to Friday, 08:00–20:00.",
        "- For calls, mornings between 9:00 and 11:00 are best.",
        "",
        "## Things people ask to borrow",
        "",
        "- The projector can be borrowed for free.",
        "- I do not lend the car.",
      ].join("\n"),
      updated_at: now - 2 * DAY,
    },
  ];
  const providers: (ProviderConnection & { key: string })[] = [
    {
      id: "prov-1",
      kind: "openai",
      label: "OpenAI",
      base_url: null,
      key_masked: "sk-proj…bQ0a",
      key: "sk-proj-demo-bQ0a",
      created_at: now - 40 * DAY,
      models: MODELS.openai,
      enabled_models: ["gpt-4.1", "gpt-4.1-mini"],
    },
    {
      id: "prov-2",
      kind: "anthropic",
      label: "Anthropic",
      base_url: null,
      key_masked: "sk-ant-…x91F",
      key: "sk-ant-demo-x91F",
      created_at: now - 30 * DAY,
      models: MODELS.anthropic,
      enabled_models: ["claude-sonnet-4-5"],
    },
  ];
  let assistants: Assistant[] = [
    {
      id: "asst-1",
      name: "Personal assistant",
      active: true,
      connection_id: "prov-2",
      model_id: "claude-sonnet-4-5",
      prompt:
        "You are Alex Morgan's virtual assistant.\n\nAnswer the people who write to Alex while he is busy: short, friendly, in their language.\n\nRules:\n- Never promise anything in Alex's name you are not sure of.\n- For money, ask Alex.\n- If you do not know, say so and tell them Alex will answer.",
      style: "balanced",
      scope: "all",
      scope_account_ids: [],
      source_ids: ["src-1"],
      connector_ids: ["conn-1"],
      created_at: now - 20 * DAY,
    },
    {
      id: "asst-2",
      name: "Work questions",
      active: false,
      connection_id: "prov-1",
      model_id: "gpt-4.1-mini",
      prompt: "You answer Alex's colleagues about the project while he is away.\nKeep it precise; anything about deadlines goes to Alex.",
      style: "precise",
      scope: "only",
      scope_account_ids: ["acc-sarah", "acc-david"],
      source_ids: [],
      connector_ids: [],
      created_at: now - 10 * DAY,
    },
  ];
  let connectors: Connector[] = [
    { id: "conn-1", name: "Notes", url: "https://mcp.notes.example.com/mcp", host: "mcp.notes.example.com", auth: "oauth", tools: clone(SAMPLE_TOOLS), created_at: now - 15 * DAY },
  ];
  const sessions = new Map<string, ConnectorSession & { url: string; cancelled?: boolean }>();
  const states = new Map<string, AssistantConvState>([
    [
      "conv-mihai",
      {
        conversation_id: "conv-mihai",
        mode: "escalated",
        reason_code: "model",
        reason: "Mihai offers to pay for borrowing the projector; you decide about money.",
        suggestion: "Hi Mihai, it's Alex. No need to pay, you can borrow it for free. Pick it up on Friday evening?",
        approval: null,
      },
    ],
    [
      "conv-corina",
      {
        conversation_id: "conv-corina",
        mode: "escalated",
        reason_code: "approval",
        reason: "Wants to save a note with her new address.",
        suggestion: null,
        approval: {
          id: "appr-1",
          connector_name: "Notes",
          tool: "create_note",
          arguments: JSON.stringify({ title: "Corina – new address", text: "Str. Florilor 12, Cluj-Napoca" }),
        },
      },
    ],
  ]);

  const stateOf = (convId: string): AssistantConvState => {
    const c = d.conv(convId);
    const s = states.get(convId);
    if (s && s.mode === (c.assistant_mode ?? null)) return clone(s);
    return { conversation_id: convId, mode: c.assistant_mode ?? null, reason_code: null, reason: null, suggestion: null, approval: null };
  };

  const setMode = (convId: string, patch: Partial<AssistantConvState> & { mode: AssistantConvState["mode"] }) => {
    const c = d.conv(convId);
    c.assistant_mode = patch.mode;
    const s: AssistantConvState = { conversation_id: convId, reason_code: null, reason: null, suggestion: null, approval: null, ...patch };
    states.set(convId, s);
    d.emit("conversation_updated", clone(c));
    d.emit("assistant_state", clone(s));
    return clone(s);
  };

  const ownMessage = (convId: string, text: string, extra: Partial<Message> = {}): Message => {
    const m = d.incoming(convId, { account_id: d.meId, display_name: "You" } as Contact, text);
    return { ...m, outgoing: true, sender_account_id: d.meId, sender_name: "You", status: "delivered", ...extra };
  };
  const system = (convId: string, type: SystemEvent["type"], value: string | null = null) => {
    const m = d.incoming(convId, { account_id: "", display_name: "" } as Contact, "");
    d.addMessage({ ...m, kind: "system", text: null, sender_account_id: "", sender_name: "", system: { type, actor_name: null, target_names: [], value } });
  };
  const reply = (convId: string, text: string, meta: AssistantMeta = { tools: [], sources: [] }) =>
    d.addMessage(ownMessage(convId, text, { assistant: "reply", assistant_meta: meta }));

  const sourceNames = (a: Assistant | undefined) => sources.filter((s) => a?.source_ids.includes(s.id)).map((s) => s.name);
  const answering = () => assistants.find((a) => a.active) ?? assistants[0];

  /** A new message from the other person in a conversation the assistant handles. */
  function onIncoming(m: Message) {
    if (m.outgoing || m.assistant || m.kind !== "text") return;
    const c = d.conv(m.conversation_id);
    if (!settings.enabled || c.kind !== "direct") return;
    if (c.assistant_mode !== "ai") return;
    const a = answering();
    if (m.wants_human && settings.escalate.ask) {
      d.later(900, () => {
        reply(c.id, settings.handoff_text || "I've passed on your request. You'll get a personal reply here as soon as possible.");
        system(c.id, "assistant_escalated", "Asked to talk to you.");
        setMode(c.id, { mode: "escalated", reason_code: "asked_human" });
      });
      return;
    }
    d.later(1300, () => reply(c.id, `Thanks, noted. ${d.profileName()} will see it when he is back. Anything else I can help with?`, { tools: [], sources: sourceNames(a).slice(0, 1) }));
  }

  /** We wrote in a conversation ourselves: we answer from now on; the peer's assistant may reply. */
  function onOwnSend(m: Message) {
    const c = d.conv(m.conversation_id);
    if (c.assistant_mode === "ai" || c.assistant_mode === "escalated") {
      system(c.id, "assistant_taken_over");
      setMode(c.id, { mode: "human" });
    }
    if (c.peer_assistant && c.peer_account_id) {
      const who = d.contactOf(c.peer_account_id);
      d.later(1200, () => d.typing(c.id, who, true));
      d.later(3000, () => {
        d.typing(c.id, who, false);
        const text = m.wants_human
          ? `Sure, I've told ${who.display_name.split(" ")[0]}. He will write to you himself as soon as he can.`
          : "Thanks! I passed it on. Is there anything else you would like to know about the bike?";
        d.addMessage({ ...d.incoming(c.id, who, text), assistant: "reply" }, true);
      });
      if (m.wants_human) {
        d.later(9000, () => {
          d.addMessage(d.incoming(c.id, who, "Hi, it's Victor! I'm here now. What would you like to know?"), true);
          c.peer_assistant = false;
          d.emit("conversation_updated", clone(c));
        });
      }
    }
  }

  const api: AssistantApi = {
    async assistantGetSettings() {
      await d.latency();
      return clone(settings);
    },
    async assistantSetSettings(req) {
      await d.latency();
      settings = {
        ...req,
        late_minutes: Math.min(240, Math.max(1, Math.round(req.late_minutes))),
        limit_per_hour: Math.max(1, Math.round(req.limit_per_hour)),
        limit_per_conversation_hour: Math.max(1, Math.round(req.limit_per_conversation_hour)),
        handback_minutes: Math.max(0, Math.round(req.handback_minutes)),
        notice_text: typeof req.notice_text === "string" ? req.notice_text : "",
        handoff_text: typeof req.handoff_text === "string" ? req.handoff_text : "",
      };
      d.emit("assistant_settings", clone(settings));
      return clone(settings);
    },
    async assistantStatus() {
      await d.latency();
      return {
        active: settings.enabled && assistants.some((a) => a.active),
        conversations_24h: 4,
        needs_you: [...states.values()].filter((s) => s.mode === "escalated").length,
      };
    },
    async assistantSourcesList() {
      await d.latency();
      return clone(sources);
    },
    async assistantSourceSave(req) {
      await d.latency();
      if (!req.name.trim() || !req.text.trim()) d.fail("invalid_input", "name and text are required");
      if (req.text.length > 100_000) d.fail("invalid_input", "at most 100 000 characters");
      const existing = req.id ? sources.find((s) => s.id === req.id) : undefined;
      const s: AssistantSource = { id: existing?.id ?? id("src"), name: req.name.trim(), text: req.text, updated_at: Date.now() };
      sources = existing ? sources.map((x) => (x.id === s.id ? s : x)) : [...sources, s];
      return clone(s);
    },
    async assistantSourceDelete(req) {
      await d.latency();
      sources = sources.filter((s) => s.id !== req.id);
      assistants = assistants.map((a) => ({ ...a, source_ids: a.source_ids.filter((x) => x !== req.id) }));
      return null;
    },
    async assistantList() {
      await d.latency();
      return clone(assistants);
    },
    async assistantSave(req) {
      await d.latency();
      if (!req.name.trim()) d.fail("invalid_input", "a name is required");
      const a: Assistant = { ...clone(req), name: req.name.trim(), id: req.id || id("asst"), created_at: req.id ? req.created_at : Date.now() };
      assistants = assistants.some((x) => x.id === a.id) ? assistants.map((x) => (x.id === a.id ? a : x)) : [...assistants, a];
      return clone(a);
    },
    async assistantDelete(req) {
      await d.latency();
      assistants = assistants.filter((a) => a.id !== req.id);
      return null;
    },
    async assistantTest(req) {
      await d.sleep(1100);
      const p = providers.find((x) => x.id === req.assistant.connection_id);
      if (!p || !req.assistant.model_id || !p.enabled_models.includes(req.assistant.model_id)) d.fail("invalid_input", "choose a connected model first");
      const last = req.messages[req.messages.length - 1]?.text.toLowerCase() ?? "";
      const name = d.profileName().split(" ")[0];
      if (/human|person|om\b|talk to/.test(last)) return { text: `Of course, I'll let ${name} know and he will answer you himself.` };
      if (/call|meet|tomorrow|mâine/.test(last)) return { text: `${name} is free tomorrow between 9:00 and 11:00. Shall I note a time for you?` };
      return { text: `Hi! I'm ${name}'s virtual assistant. ${name} is busy right now; how can I help?` };
    },
    async assistantProvidersList() {
      await d.latency();
      return providers.map(({ key: _key, ...p }) => clone(p));
    },
    async assistantProviderTest(req) {
      await d.sleep(800);
      if (req.kind === "openai_compatible" && !(req.base_url ?? "").trim()) d.fail("assistant_bad_url", "the API address is required");
      if (req.base_url && !validUrl(req.base_url)) d.fail("assistant_bad_url", "use an https:// address");
      if (req.kind !== "openai_compatible" && req.api_key.trim().length < 8) d.fail("assistant_key_rejected", "401 Unauthorized");
      return { models: clone(MODELS[req.kind]) };
    },
    async assistantProviderAdd(req) {
      await d.sleep(500);
      if (req.kind !== "openai_compatible" && req.api_key.trim().length < 8) d.fail("assistant_key_rejected", "401 Unauthorized");
      if (!req.enabled_models.length) d.fail("invalid", "choose at least one model");
      const p = {
        id: id("prov"),
        kind: req.kind,
        label: req.label.trim() || req.kind,
        base_url: req.base_url ?? null,
        key_masked: mask(req.api_key),
        key: req.api_key,
        created_at: Date.now(),
        models: clone(MODELS[req.kind]),
        enabled_models: [...req.enabled_models],
      };
      providers.push(p);
      const { key: _key, ...shown } = p;
      return clone(shown);
    },
    async assistantProviderSetModels(req) {
      await d.latency();
      const p = providers.find((x) => x.id === req.id) ?? d.fail("not_found", "provider not found");
      p.enabled_models = [...req.enabled_models];
      const { key: _key, ...shown } = p;
      return clone(shown);
    },
    async assistantProviderRemove(req) {
      await d.latency();
      const i = providers.findIndex((x) => x.id === req.id);
      if (i >= 0) providers.splice(i, 1);
      return null;
    },
    async assistantConnectorsList() {
      await d.latency();
      return clone(connectors);
    },
    async assistantConnectorBegin(req) {
      await d.latency();
      if (!validUrl(req.url)) d.fail("assistant_bad_url", "use an https:// address");
      const host = new URL(req.url.trim()).host;
      const s: ConnectorSession & { url: string; cancelled?: boolean } = {
        session_id: id("sess"),
        state: "waiting",
        authorize_url: `https://${host}/authorize?client_id=dialog-demo&response_type=code&code_challenge_method=S256`,
        error: null,
        name: req.name?.trim() || host,
        host,
        tools: [],
        url: req.url.trim(),
      };
      sessions.set(s.session_id, s);
      const push = () => {
        const { url: _url, cancelled: _c, ...shown } = s;
        d.emit("assistant_connector", clone(shown));
      };
      // The user "authorizes" in the browser: connecting, then the tools are listed.
      d.later(1500, () => {
        if (s.cancelled) return;
        s.state = "connecting";
        s.authorize_url = null;
        push();
      });
      d.later(2400, () => {
        if (s.cancelled) return;
        s.state = "ok";
        s.tools = clone(SAMPLE_TOOLS);
        push();
      });
      const { url: _url, cancelled: _c, ...shown } = s;
      return clone(shown);
    },
    async assistantConnectorStatus(req) {
      await d.latency();
      const s = sessions.get(req.session_id) ?? d.fail("not_found", "unknown session");
      const { url: _url, cancelled: _c, ...shown } = s;
      return clone(shown);
    },
    async assistantConnectorSave(req) {
      await d.latency();
      const s = sessions.get(req.session_id) ?? d.fail("not_found", "unknown session");
      if (s.state !== "ok") d.fail("invalid_input", "the connector is not connected yet");
      const c: Connector = { id: id("conn"), name: req.name?.trim() || s.name, url: s.url, host: s.host, auth: "oauth", tools: clone(s.tools), created_at: Date.now() };
      connectors = [...connectors, c];
      sessions.delete(req.session_id);
      return clone(c);
    },
    async assistantConnectorCancel(req) {
      const s = sessions.get(req.session_id);
      if (s) s.cancelled = true;
      sessions.delete(req.session_id);
      return null;
    },
    async assistantConnectorSetPermission(req) {
      await d.latency();
      const c = connectors.find((x) => x.id === req.id) ?? d.fail("not_found", "connector not found");
      c.tools = c.tools.map((tl) => (tl.name === req.tool ? { ...tl, permission: req.permission } : tl));
      return clone(c);
    },
    async assistantConnectorRemove(req) {
      await d.latency();
      connectors = connectors.filter((c) => c.id !== req.id);
      assistants = assistants.map((a) => ({ ...a, connector_ids: a.connector_ids.filter((x) => x !== req.id) }));
      return null;
    },
    async assistantConversationState(req) {
      await d.latency();
      return stateOf(req.conversation_id);
    },
    async assistantTakeOver(req) {
      await d.latency();
      system(req.conversation_id, "assistant_taken_over");
      return setMode(req.conversation_id, { mode: "human" });
    },
    async assistantHandBack(req) {
      await d.latency();
      const convId = req.conversation_id;
      system(convId, "assistant_handed_back");
      const s = setMode(convId, { mode: "ai" });
      // The newest message is an unanswered one from them: the assistant answers it now.
      const msgs = d.list(convId).filter((m) => m.kind !== "system");
      const last = msgs[msgs.length - 1];
      if (last && !last.outgoing && last.kind === "text") {
        d.later(1200, () => reply(convId, `Hi again! ${d.profileName()} asked me to continue here. How can I help?`, { tools: [], sources: sourceNames(answering()).slice(0, 1) }));
      }
      return s;
    },
    async assistantSendSuggestion(req) {
      await d.latency();
      const s = stateOf(req.conversation_id);
      if (!s.suggestion) d.fail("invalid_input", "no suggested reply");
      d.addMessage(ownMessage(req.conversation_id, s.suggestion!));
      system(req.conversation_id, "assistant_taken_over");
      return setMode(req.conversation_id, { mode: "human" });
    },
    async assistantApprove(req) {
      await d.latency();
      const s = stateOf(req.conversation_id);
      if (!s.approval || s.approval.id !== req.approval_id) d.fail("not_found", "nothing waits for approval");
      const tool = s.approval!.tool;
      const next = setMode(req.conversation_id, { mode: "ai" });
      d.later(900, () =>
        req.approve
          ? reply(req.conversation_id, "Done, I saved your new address for Alex.", { tools: [tool], sources: [] })
          : reply(req.conversation_id, "I couldn't save that right now. Alex will take care of it himself."),
      );
      return next;
    },
  };

  return { api, onIncoming, onOwnSend };
}
