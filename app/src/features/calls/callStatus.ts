// Shared by the call screen and the call bar: the running duration and the status line.

import { useEffect, useState } from "react";
import { formatDuration } from "../../lib/format";
import type { CallState } from "../../store/calls";

export function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [since]);
  return since ? Math.max(0, now - since) : 0;
}

export function statusText(call: CallState, elapsed: number, t: (k: string) => string): string {
  switch (call.phase) {
    case "incoming":
      return t(call.video ? "call.incomingVideo" : "call.incoming");
    case "outgoing":
      return call.ringing ? t("call.ringing") : t("call.calling");
    case "connecting":
      return call.autoAnswered ? t("autoAnswer.answered") : t("call.connecting");
    case "active":
      // The connection went down: "Reconnecting…" until it is back (or the call drops).
      if (call.reconnecting) return t("call.reconnecting");
      // Whoever is in front of a device that answered by itself sees why a call is open.
      return call.autoAnswered ? `${t("autoAnswer.answered")} · ${formatDuration(elapsed)}` : formatDuration(elapsed);
  }
}
