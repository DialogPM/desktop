// What an AI agent at the other end of a direct chat says it is doing, shown quietly as the
// last row of the message list, where its next message will come (like Claude Code): a small
// spinner, the status in small muted type, and a discreet Stop at the end of the row
// (shared contract, "working status" and "Stop"). Ordinary typing (people) is not this.

import { Loader } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { notifyError } from "../../store/actions";
import "./agent.css";

/** How long Stop stays busy when the agent keeps sending its status. */
const STOP_BUSY_MS = 5000;

export function AgentWorkingRow({ conversationId, status }: { conversationId: string; status: string }) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);

  // Busy until the row goes away (the agent stopped sending its status), or at most 5 s.
  useEffect(() => {
    if (!stopping) return;
    const timer = window.setTimeout(() => setStopping(false), STOP_BUSY_MS);
    return () => window.clearTimeout(timer);
  }, [stopping]);

  const text = status || t("agent.working");
  return (
    <div className="agent-row" role="status" aria-live="polite">
      <Loader size={13} color="var(--muted)" className="agent-row-spin" />
      <span className="agent-row-text" title={text}>
        {text}
      </span>
      <button
        type="button"
        className="agent-row-stop"
        data-agent-stop
        disabled={stopping}
        aria-busy={stopping}
        onClick={async () => {
          setStopping(true);
          try {
            await api.agentStop({ conversation_id: conversationId });
          } catch (e) {
            setStopping(false);
            notifyError(e);
          }
        }}
      >
        <span className="agent-row-stop-glyph" aria-hidden />
        {t("agent.stop")}
      </button>
    </div>
  );
}
