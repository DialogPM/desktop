// Settings → Privacy → Calls → "Call statistics": the technical summary of the last
// one-to-one call on this device (lib/callStats.ts), to see why a call was bad. Held in memory
// only: nothing here is saved, and it is gone when the app closes.

import { Modal } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatDuration } from "../../lib/format";
import type { CallSummary } from "../../lib/callStats";
import { useLastCallStats } from "../../store/callFeedback";

/** "80 / 140 ms"; "–" without a reading. */
function pair(a: number | null, b: number | null, unit: string): string {
  if (a === null || b === null) return "–";
  return `${a} / ${b} ${unit}`;
}

export function CallStatsRow() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const last = useLastCallStats((s) => s.last);
  return (
    <>
      <button type="button" className="btn btn-secondary" style={{ marginTop: 10 }} onClick={() => setOpen(true)}>
        {t("call.stats.title")}
      </button>
      {open && (
        <Modal opened onClose={() => setOpen(false)} title={t("call.stats.title")} centered size="sm">
          {last ? <StatsTable s={last} /> : <p className="hint">{t("call.stats.none")}</p>}
          <p className="hint">{t("call.stats.hint")}</p>
        </Modal>
      )}
    </>
  );
}

function StatsTable({ s }: { s: CallSummary }) {
  const { t } = useTranslation();
  const codecs = [s.audio_codec, s.video_codec].filter(Boolean).join(", ") || "–";
  const rows: [string, string][] = [
    [t("call.stats.duration"), formatDuration(s.duration_s * 1000)],
    [t("call.stats.rtt"), pair(s.rtt_p50, s.rtt_p90, "ms")],
    [t("call.stats.jitter"), pair(s.jitter_p50, s.jitter_p90, "ms")],
    [t("call.stats.loss"), pair(s.loss_p50, s.loss_p90, "%")],
    [t("call.stats.freezes"), s.freezes > 0 ? `${s.freezes} (${s.freeze_s} s)` : "0"],
    [t("call.stats.relayed"), s.relayed === null ? "–" : t(s.relayed ? "call.stats.yes" : "call.stats.no")],
    [t("call.stats.codecs"), codecs],
    [t("call.stats.videoAdapt"), s.video_down > 0 ? `${s.video_down}× (${s.video_reduced_s} s)` : "0"],
    [t("call.stats.end"), t(`call.stats.end_${s.end}`)],
  ];
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td style={{ padding: "4px 8px 4px 0", color: "var(--muted)" }}>{k}</td>
            <td style={{ padding: "4px 0", textAlign: "end", fontVariantNumeric: "tabular-nums" }}>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
