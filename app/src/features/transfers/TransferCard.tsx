// The entry of a direct file transfer in a conversation: what is offered, the answer buttons,
// the progress while it runs on this device, and how it ended.

import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { parseEntry, RATE_CHOICES, timeLeft, totalSize, type TransferEntry } from "../../lib/transferProtocol";
import type { Message } from "../../lib/types";
import {
  acceptTransfer,
  cancelTransfer,
  declineTransfer,
  revealTransferFolder,
  setTransferLimit,
  TRANSFERS_AVAILABLE,
  useTransfers,
  type TransferView,
} from "../../store/transfers";
import "./transfers.css";

type TFn = (key: string, opts?: Record<string, unknown>) => string;

/** The one line under the file names. */
function statusText(entry: TransferEntry, run: TransferView | undefined, t: TFn): string {
  switch (entry.status) {
    case "done":
      return t(entry.from_me ? "transfer.sent" : "transfer.received");
    case "declined":
      return t("transfer.declined");
    case "cancelled":
      return t("transfer.cancelled");
    case "failed":
      return t("transfer.failed");
  }
  if (!run) {
    if (entry.status === "active") return t("transfer.interrupted");
    if (entry.from_me) return t("transfer.waiting");
    return t(TRANSFERS_AVAILABLE ? "transfer.incoming" : "transfer.unsupported");
  }
  switch (run.phase) {
    case "waiting":
      return t("transfer.waiting");
    case "connecting":
      return t("transfer.connecting");
    case "reconnecting":
      return t("transfer.reconnecting");
    case "transferring":
      return t("transfer.keepOpen");
  }
}

export function TransferCard({ m }: { m: Message }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const entry = parseEntry(m.system?.value);
  const run = useTransfers((s) => (entry ? s.runs[entry.id] : undefined));
  const folder = useTransfers((s) => (entry ? s.folders[entry.id] : undefined));
  const limit = useTransfers((s) => s.limit);
  if (!entry) return null;
  const total = totalSize(entry.files);
  const open = entry.status === "offered" || entry.status === "active";
  const moving = run?.phase === "transferring" || run?.phase === "reconnecting";
  const percent = total > 0 && run ? Math.min(100, (run.done / total) * 100) : 0;
  const left = run && moving ? timeLeft(total - run.done, run.rate) : "";
  const conv = m.conversation_id;
  // Accept an offer, or pick an interrupted transfer up again (from what is already on disk).
  const canAccept = TRANSFERS_AVAILABLE && open && !entry.from_me && !run;
  return (
    <div className="sys-row" style={{ paddingBottom: 6 }}>
      <div className="transfer-card" data-status={entry.status} data-transfer={entry.id}>
        <div className="transfer-head">
          <Icon name="file" size={14} />
          <span>{t("transfer.title")}</span>
        </div>
        <div className="transfer-files">
          {entry.files.slice(0, 3).map((f, i) => (
            <div key={i} className="transfer-file">
              <span className="truncate">{f.name}</span>
              <span className="transfer-size">{formatBytes(f.size, locale)}</span>
            </div>
          ))}
          {entry.files.length > 3 && (
            <div className="transfer-file">
              <span className="truncate">{t("transfer.more", { count: entry.files.length - 3 })}</span>
              <span className="transfer-size">{formatBytes(total, locale)}</span>
            </div>
          )}
        </div>
        {run && moving && (
          <>
            <div className="transfer-bar" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${percent}%` }} />
            </div>
            <div className="transfer-numbers">
              <span>
                {formatBytes(run.done, locale)} / {formatBytes(total, locale)}
              </span>
              {run.phase === "transferring" && run.rate > 0 && (
                <span>
                  {formatBytes(run.rate, locale)}/s{left && ` · ${left}`}
                </span>
              )}
            </div>
          </>
        )}
        <div className="transfer-status" data-status={entry.status}>
          {statusText(entry, run, t)}
        </div>
        {run && open && (
          // For every transfer of this device, in both directions; the other side has its own.
          <label className="transfer-limit">
            <span>{t("transfer.speedLimit")}</span>
            <select value={limit} onChange={(e) => setTransferLimit(Number(e.target.value))}>
              {RATE_CHOICES.map((r) => (
                <option key={r} value={r}>
                  {r === 0 ? t("transfer.speedNone") : `${formatBytes(r, locale)}/s`}
                </option>
              ))}
            </select>
          </label>
        )}
        {(open || folder) && (
          <div className="transfer-actions">
            {canAccept && (
              <button type="button" className="prompt-btn" data-tone="approve" onClick={() => void acceptTransfer(conv, entry)}>
                {t(entry.status === "active" ? "transfer.resume" : "transfer.accept")}
              </button>
            )}
            {open && !entry.from_me && !run && entry.status === "offered" && (
              <button type="button" className="prompt-btn" data-tone="deny" onClick={() => void declineTransfer(conv, entry)}>
                {t("transfer.decline")}
              </button>
            )}
            {open && (run || entry.from_me || entry.status === "active") && (
              <button type="button" className="prompt-btn" data-tone="deny" onClick={() => void cancelTransfer(conv, entry)}>
                {t("transfer.cancel")}
              </button>
            )}
            {!open && folder && (
              <button type="button" className="prompt-btn" data-tone="always" onClick={() => revealTransferFolder(entry.id)}>
                {t("transfer.showFolder")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
