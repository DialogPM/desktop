// Sessions in direct conversations, in the mock backend (features/sessions). Follows the shared
// contract: the legacy session on the first enable, the automatic title from the first
// outgoing text, empty sessions removed when they stop being current, search with snippets.

import type { EventPayloads } from "../backend";
import type { Conversation, Message, Session, SessionTitleSource } from "../types";
import { autoTitle, TITLE_MAX } from "../../features/sessions/sessionLogic";
import { newId } from "./data";

interface MockSession {
  id: string;
  conversation_id: string;
  title: string;
  title_source: SessionTitleSource;
  pinned: boolean;
  legacy: boolean;
  created_at: number;
  unread: number;
}

interface ConvSessions {
  sessions: MockSession[];
  current: string | null;
}

export interface SessionsMockDeps {
  conv: (id: string) => Conversation;
  list: (id: string) => Message[];
  emit: <K extends keyof EventPayloads>(event: K, payload: EventPayloads[K]) => void;
  fail: (code: string, message: string) => never;
  /** Recomputes the conversation's last message and emits conversation_updated. */
  refresh: (c: Conversation) => void;
  latency: () => Promise<unknown>;
}

/** The contract's limit per conversation. */
const MAX_SESSIONS = 500;
/** Characters kept before and after a search match in the snippet (as in the design). */
const SNIP_BEFORE = 30;
const SNIP_AFTER = 60;

const textOf = (m: Message): string => m.text ?? m.prompt?.text ?? m.attachments[0]?.file_name ?? m.location?.name ?? "";

export function createSessionsMock(d: SessionsMockDeps) {
  const byConv = new Map<string, ConvSessions>();
  const clone = <T>(v: T): T => structuredClone(v);

  const state = (convId: string): ConvSessions => {
    let st = byConv.get(convId);
    if (!st) byConv.set(convId, (st = { sessions: [], current: null }));
    return st;
  };

  const belongs = (m: Message, s: MockSession) => m.session_id === s.id || (s.legacy && !m.session_id);
  const messagesOf = (s: MockSession) => d.list(s.conversation_id).filter((m) => m.kind !== "system" && belongs(m, s));

  function findSession(id: string): MockSession {
    for (const st of byConv.values()) {
      const s = st.sessions.find((x) => x.id === id);
      if (s) return s;
    }
    return d.fail("not_found", "Session not found");
  }

  function create(convId: string, init: Partial<MockSession> = {}): MockSession {
    const st = state(convId);
    if (st.sessions.length >= MAX_SESSIONS) d.fail("limit", "At most 500 sessions per conversation");
    const s: MockSession = { id: newId("ses"), conversation_id: convId, title: "", title_source: "auto", pinned: false, legacy: false, created_at: Date.now(), unread: 0, ...init };
    st.sessions.push(s);
    return s;
  }

  function view(s: MockSession, snippet?: string | null): Session {
    const msgs = messagesOf(s);
    const last = msgs[msgs.length - 1];
    return {
      id: s.id,
      conversation_id: s.conversation_id,
      title: s.title,
      title_source: s.title_source,
      pinned: s.pinned,
      legacy: s.legacy,
      created_at: s.created_at,
      updated_at: last ? last.sent_at : s.created_at,
      message_count: msgs.length,
      unread_count: s.unread,
      snippet: snippet !== undefined ? snippet : last ? textOf(last).split("\n")[0] || null : null,
      current: state(s.conversation_id).current === s.id,
    };
  }

  /** An empty session that stops being current is removed. */
  function dropIfEmpty(s: MockSession | undefined) {
    if (!s || messagesOf(s).length > 0) return;
    const st = state(s.conversation_id);
    st.sessions = st.sessions.filter((x) => x !== s);
  }

  const currentOf = (convId: string) => {
    const st = state(convId);
    return st.sessions.find((s) => s.id === st.current);
  };

  const newest = (convId: string) =>
    state(convId)
      .sessions.map((s) => view(s))
      .sort((a, b) => b.updated_at - a.updated_at)[0]?.id ?? null;

  /** Puts the current session on the conversation (called before each conversation_updated). */
  function sync(c: Conversation) {
    if (c.kind !== "direct" || c.bot) return;
    c.sessions_enabled = !!c.sessions_enabled;
    const cur = c.sessions_enabled ? currentOf(c.id) : undefined;
    c.session = cur ? view(cur) : null;
  }

  function changed(c: Conversation) {
    sync(c);
    d.emit("conversation_updated", clone(c));
    d.emit("sessions_changed", { conversation_id: c.id });
  }

  function requireOn(c: Conversation) {
    if (!c.sessions_enabled) d.fail("invalid_input", "sessions are off in this conversation");
  }

  return {
    sync,

    /**
     * A message is about to be stored: with sessions on, it goes to the session it names when
     * that is one of ours here, else to the current one. The first outgoing text of an untitled
     * session becomes its title; a new incoming message counts as unread in its session.
     */
    assign(m: Message, isNew: boolean) {
      const c = d.conv(m.conversation_id);
      if (!c.sessions_enabled || m.kind === "system") return;
      const st = state(c.id);
      const named = m.session_id ? st.sessions.find((s) => s.id === m.session_id) : undefined;
      const s = named ?? currentOf(c.id);
      if (!s) return;
      m.session_id = s.id;
      if (m.outgoing && !s.legacy && !s.title && m.text?.trim()) {
        s.title = autoTitle(m.text);
        s.title_source = "auto";
      }
      if (isNew && !m.outgoing) s.unread += 1;
    },

    /** After a message was added, edited or removed: the open panel reloads its list. */
    touched(convId: string) {
      const c = d.conv(convId);
      if (c.sessions_enabled) d.emit("sessions_changed", { conversation_id: convId });
    },

    /** get_messages with session_id. */
    filter(convId: string, sessionId: string, msgs: Message[]): Message[] {
      const s = state(convId).sessions.find((x) => x.id === sessionId);
      return s ? msgs.filter((m) => belongs(m, s)) : [];
    },

    /** mark_read: the current session is read too. */
    markRead(convId: string) {
      const cur = currentOf(convId);
      if (cur?.unread) {
        cur.unread = 0;
        d.emit("sessions_changed", { conversation_id: convId });
      }
    },

    /** Demo data: a session with a given title and time, made current. */
    seed(convId: string, init: Partial<MockSession>): string {
      const s = create(convId, init);
      state(convId).current = s.id;
      return s.id;
    },

    /** Demo data: sessions on, with the messages so far in the legacy session. */
    seedEnable(c: Conversation, at: number) {
      const s = create(c.id, { legacy: true, created_at: at });
      state(c.id).current = s.id;
      c.sessions_enabled = true;
    },

    api: {
      async sessionsSetEnabled(req: { conversation_id: string; enabled: boolean }): Promise<Conversation> {
        await d.latency();
        const c = d.conv(req.conversation_id);
        if (c.kind !== "direct" || c.bot) d.fail("invalid_input", "sessions are for direct conversations with an ordinary account");
        const st = state(c.id);
        if (req.enabled && !c.sessions_enabled) {
          const hasLoose = d.list(c.id).some((m) => m.kind !== "system" && !m.session_id);
          if (hasLoose && !st.sessions.some((s) => s.legacy)) {
            // Messages from before sessions (or written while they were off) become "Earlier conversation".
            const first = d.list(c.id)[0];
            st.sessions.unshift({ id: newId("ses"), conversation_id: c.id, title: "", title_source: "auto", pinned: false, legacy: true, created_at: first?.sent_at ?? Date.now(), unread: 0 });
          }
          if (st.sessions.length === 0) st.current = create(c.id).id;
          else if (!st.sessions.some((s) => s.id === st.current)) st.current = newest(c.id);
          c.sessions_enabled = true;
        } else if (!req.enabled && c.sessions_enabled) {
          dropIfEmpty(currentOf(c.id));
          if (!st.sessions.some((s) => s.id === st.current)) st.current = newest(c.id);
          c.sessions_enabled = false;
        }
        changed(c);
        return clone(c);
      },

      async sessionsList(req: { conversation_id: string; query?: string }): Promise<Session[]> {
        await d.latency();
        const c = d.conv(req.conversation_id);
        const st = state(c.id);
        const q = (req.query ?? "").trim().toLowerCase();
        const out: Session[] = [];
        for (const s of st.sessions) {
          const msgs = messagesOf(s);
          if (msgs.length === 0 && s.id !== st.current) continue;
          if (!q) {
            out.push(view(s));
            continue;
          }
          if (s.title.toLowerCase().includes(q)) {
            out.push(view(s, null));
            continue;
          }
          // The newest message that matches gives the snippet.
          const hit = [...msgs].reverse().find((m) => textOf(m).toLowerCase().includes(q));
          if (!hit) continue;
          const text = textOf(hit);
          const i = text.toLowerCase().indexOf(q);
          const snip = (i > SNIP_BEFORE ? "…" : "") + text.slice(Math.max(0, i - SNIP_BEFORE), i + q.length + SNIP_AFTER).replace(/\n/g, " ");
          out.push(view(s, snip));
        }
        return clone(out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at - a.updated_at));
      },

      async sessionNew(req: { conversation_id: string }): Promise<Conversation> {
        await d.latency();
        const c = d.conv(req.conversation_id);
        requireOn(c);
        const cur = currentOf(c.id);
        if (cur && messagesOf(cur).length === 0) return clone(c);
        state(c.id).current = create(c.id).id;
        changed(c);
        return clone(c);
      },

      async sessionOpen(req: { conversation_id: string; session_id: string }): Promise<Conversation> {
        await d.latency();
        const c = d.conv(req.conversation_id);
        requireOn(c);
        const st = state(c.id);
        const target = st.sessions.find((s) => s.id === req.session_id) ?? d.fail("not_found", "Session not found");
        const cur = currentOf(c.id);
        if (cur !== target) dropIfEmpty(cur);
        st.current = target.id;
        target.unread = 0;
        changed(c);
        return clone(c);
      },

      async sessionRename(req: { session_id: string; title: string }): Promise<Session> {
        await d.latency();
        const s = findSession(req.session_id);
        const title = req.title.replace(/\s+/g, " ").trim();
        if (title.length < 1 || title.length > TITLE_MAX) d.fail("invalid_input", "a session title has 1 to 80 characters");
        s.title = title;
        s.title_source = "user";
        changed(d.conv(s.conversation_id));
        return clone(view(s));
      },

      /**
       * Deletes the session and its messages (the legacy one too). The current one deleted: the
       * most recently updated session with messages becomes current, else a new empty one.
       */
      async sessionDelete(req: { session_id: string }): Promise<Conversation> {
        await d.latency();
        const s = findSession(req.session_id);
        const c = d.conv(s.conversation_id);
        const st = state(c.id);
        const msgs = d.list(c.id);
        const gone = msgs.filter((m) => m.kind !== "system" && belongs(m, s));
        for (const m of gone) {
          msgs.splice(msgs.indexOf(m), 1);
          d.emit("message_deleted", { conversation_id: c.id, message_id: m.id });
        }
        st.sessions = st.sessions.filter((x) => x !== s);
        if (st.current === s.id) {
          const next = st.sessions
            .map((x) => view(x))
            .filter((x) => x.message_count > 0)
            .sort((a, b) => b.updated_at - a.updated_at)[0];
          // Empty sessions that are not current do not survive (the contract's rule).
          st.sessions = st.sessions.filter((x) => x.id === next?.id || messagesOf(x).length > 0);
          st.current = next ? next.id : create(c.id).id;
        }
        c.unread_count = Math.min(c.unread_count, msgs.filter((m) => !m.outgoing).length);
        d.refresh(c);
        d.emit("sessions_changed", { conversation_id: c.id });
        return clone(c);
      },

      async sessionPin(req: { session_id: string; pinned: boolean }): Promise<Session> {
        await d.latency();
        const s = findSession(req.session_id);
        s.pinned = req.pinned;
        changed(d.conv(s.conversation_id));
        return clone(view(s));
      },
    },
  };
}
