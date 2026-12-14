// Under the conversation list: the direct file transfers running on this device, so that one is
// not forgotten once its conversation is left. A row opens the conversation at the transfer.

import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { timeLeft } from "../../lib/transferProtocol";
import { openConversation } from "../../store/actions";
import { setApp, useApp } from "../../store/app";
import { useTransfers, type TransferView } from "../../store/transfers";
import "./transfers.css";

export function TransferBar() {
  const runs = useTransfers((s) => s.runs);
  const list = Object.values(runs);
  if (list.length === 0) return null;
  return (
    <div className="transfer-bar-list">
      {list.map((run) => (
        <TransferBarRow key={run.id} run={run} />
      ))}
    </div>
  );
}

function TransferBarRow({ run }: { run: TransferView }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const title = useApp((s) => s.conversations[run.conversationId]?.title ?? "");
  const percent = run.total > 0 ? Math.min(100, (run.done / run.total) * 100) : 0;
  const moving = run.phase === "transferring";
  const left = moving ? timeLeft(run.total - run.done, run.rate) : "";
  const status = moving
    ? [`${formatBytes(run.done, locale)} / ${formatBytes(run.total, locale)}`, run.rate > 0 ? `${formatBytes(run.rate, locale)}/s` : "", left]
        .filter(Boolean)
        .join(" · ")
    : t(`transfer.${run.phase}`);
  return (
    <button
      type="button"
      className="transfer-bar-row"
      data-direction={run.direction}
      aria-label={`${t("transfer.title")}: ${title}`}
      onClick={() => {
        openConversation(run.conversationId);
        setApp({ highlightId: `sys-ft-${run.id}` });
      }}
    >
      <span className="transfer-bar-icon">
        <Icon name="download" size={16} />
      </span>
      <span className="transfer-bar-text">
        <span className="transfer-bar-title truncate">{title || t("transfer.title")}</span>
        <span className="transfer-bar-status truncate">{status}</span>
        <span className="transfer-bar" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${percent}%` }} />
        </span>
      </span>
    </button>
  );
}
