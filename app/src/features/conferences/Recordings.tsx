// Recordings of a conference kept on this computer (encrypted, engine/recordings.rs in the
// core): send one to the conference's chat, save a copy as a file, delete it. Opened when a
// recording stops and from the conference's menu.

import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime, formatDuration } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { pickSavePath } from "../../lib/platform";
import type { Recording } from "../../lib/types";
import { attempt, notifyOk } from "../../store/actions";

function RecordingsList({ conversationId, fresh }: { conversationId: string; fresh: string[] }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [list, setList] = useState<Recording[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .recordingsList({ conversation_id: conversationId })
      .then(setList)
      .catch(() => setList([]));
  }, [conversationId]);
  useEffect(load, [load]);

  const act = async (r: Recording, what: "send" | "save" | "delete") => {
    setBusy(r.id);
    if (what === "send") {
      if (await attempt(() => api.recordingSend({ id: r.id }))) notifyOk(t("recording.sent"));
    } else if (what === "save") {
      const dest = await pickSavePath(r.file_name);
      if (dest && (await attempt(() => api.recordingExport({ id: r.id, dest_path: dest }).then(() => true)))) notifyOk(t("recording.saved"));
    } else {
      await attempt(() => api.recordingDelete({ id: r.id }));
    }
    setBusy(null);
    load();
  };

  if (!list) return <Loader m="lg" />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="hint" style={{ fontSize: 13 }}>
        {t("recording.listHint")}
      </div>
      {list.length === 0 && <div className="hint" style={{ padding: "12px 0" }}>{t("recording.none")}</div>}
      <div className="conf-list" data-testid="recordings-list">
        {list.map((r) => (
          <div key={r.id} className="rec-item" data-fresh={fresh.includes(r.id)}>
            <Icon name={r.video ? "video" : "mic"} size={18} />
            <div className="flex1" style={{ minWidth: 0 }}>
              <div className="row-title truncate">{formatDateTime(r.started_at, locale)}</div>
              <div className="row-sub">
                {r.state === "ready"
                  ? `${formatDuration(r.duration_ms)} · ${formatBytes(r.size, locale)}${r.sent ? ` · ${t("recording.wasSent")}` : ""}`
                  : t("recording.inProgress")}
              </div>
            </div>
            {r.state === "ready" && (
              <>
                <button type="button" className="btn btn-primary rec-btn" disabled={busy === r.id} onClick={() => void act(r, "send")} data-testid="recording-send">
                  {t("recording.send")}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy === r.id}
                  aria-label={t("recording.save")}
                  title={t("recording.save")}
                  onClick={() => void act(r, "save")}
                >
                  <Icon name="download" size={18} />
                </button>
              </>
            )}
            <button
              type="button"
              className="icon-btn"
              data-tone="muted"
              disabled={busy === r.id}
              aria-label={t("common.delete")}
              title={t("common.delete")}
              onClick={() =>
                modals.openConfirmModal({
                  zIndex: 1100,
                  title: t("recording.deleteTitle"),
                  children: <div className="hint">{t("recording.deleteBody")}</div>,
                  labels: { confirm: t("common.delete"), cancel: t("common.cancel") },
                  confirmProps: { color: "red" },
                  onConfirm: () => void act(r, "delete"),
                })
              }
            >
              <Icon name="trash" size={18} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** `fresh`: the parts of the recording that just stopped (highlighted). */
export function openRecordings(conversationId: string, fresh: string[] = []) {
  modals.open({
    // Above the call screen (z-index 400): a recording can be stopped while the call goes on.
    zIndex: 1000,
    title: i18n.t(fresh.length ? "recording.savedTitle" : "recording.listTitle"),
    children: <RecordingsList conversationId={conversationId} fresh={fresh} />,
  });
}
