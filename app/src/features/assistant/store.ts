// Virtual assistant state shared by the conversation view and the settings screens:
// the per-conversation state (reason, suggestion, approval) and the general settings.
// Kept in sync by the assistant_state / assistant_settings events (store/events.ts).

import { useEffect } from "react";
import { create } from "zustand";
import { api } from "../../lib/api";
import type { AssistantConvState, AssistantMode, AssistantSettings } from "../../lib/types";
import { attempt } from "../../store/actions";

interface AssistantStore {
  conv: Record<string, AssistantConvState>;
  settings: AssistantSettings | null;
}

export const useAssistant = create<AssistantStore>(() => ({ conv: {}, settings: null }));

export function applyAssistantState(s: AssistantConvState) {
  useAssistant.setState((st) => ({ conv: { ...st.conv, [s.conversation_id]: s } }));
}

export function applyAssistantSettings(settings: AssistantSettings) {
  // Settings saved by an older core have no handoff_text: read it as "".
  useAssistant.setState({ settings: { ...settings, handoff_text: typeof settings.handoff_text === "string" ? settings.handoff_text : "" } });
}

/**
 * The state of a conversation the assistant engaged in: fetched once when the mode is known
 * and refreshed when the mode changes (the event usually arrives first).
 */
export function useConvAssistantState(conversationId: string, mode: AssistantMode | null): AssistantConvState | null {
  const state = useAssistant((s) => s.conv[conversationId] ?? null);
  const stale = !!mode && state?.mode !== mode;
  useEffect(() => {
    if (!stale) return;
    let alive = true;
    api
      .assistantConversationState({ conversation_id: conversationId })
      .then((s) => alive && applyAssistantState(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId, stale]);
  return state;
}

async function run(fn: () => Promise<AssistantConvState>) {
  const s = await attempt(fn);
  if (s) applyAssistantState(s);
  return s;
}

export const takeOver = (conversation_id: string) => run(() => api.assistantTakeOver({ conversation_id }));
export const handBack = (conversation_id: string) => run(() => api.assistantHandBack({ conversation_id }));
export const sendSuggestion = (conversation_id: string) => run(() => api.assistantSendSuggestion({ conversation_id }));
export const approve = (conversation_id: string, approval_id: string, ok: boolean) =>
  run(() => api.assistantApprove({ conversation_id, approval_id, approve: ok }));
