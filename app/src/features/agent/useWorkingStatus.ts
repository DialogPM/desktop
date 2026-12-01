// The working status of an AI agent in a conversation, from the store (features/agent).

import { useApp } from "../../store/app";
import { workingStatus } from "./agentLogic";

/** The agent's status in a direct conversation, or null when no agent is working there. */
export function useWorkingStatus(conversationId: string): string | null {
  return useApp((s) => (s.conversations[conversationId]?.kind === "direct" ? workingStatus(s.typing[conversationId]) : null));
}
