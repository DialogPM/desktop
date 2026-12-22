import { Checkbox } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot, TextAreaField } from "../../components/Field";
import { api } from "../../lib/api";
import { REPORT_REASONS, type ReportReason } from "../../lib/types";
import { attempt, notifyOk } from "../../store/actions";
import { upsertContact } from "../../store/app";

/**
 * "Report and block" dialog body: why, a comment and, only when ticked, the last messages of the
 * conversation (the core reads and sends them; the operator can then read them).
 */
export function ReportDialog({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<ReportReason>("spam");
  const [comment, setComment] = useState("");
  const [withMessages, setWithMessages] = useState(false);
  const [busy, setBusy] = useState(false);
  const reasonLabel = useId();
  const send = async () => {
    setBusy(true);
    const c = await attempt(() =>
      api.reportSpam({ account_id: accountId, block: true, reason, comment: comment.trim() || null, include_messages: withMessages }),
    );
    setBusy(false);
    if (!c) return;
    upsertContact(c);
    modals.closeAll();
    notifyOk(t("security.reported"));
  };
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="hint" style={{ fontSize: 13.5, lineHeight: 1.45 }}>
        {t("security.reportBody")}
      </div>
      <div>
        <div className="field-label" id={reasonLabel}>
          {t("security.reportReason")}
        </div>
        <div role="radiogroup" aria-labelledby={reasonLabel}>
          {REPORT_REASONS.map((r) => (
            <button type="button" key={r} className="option-row" role="radio" aria-checked={reason === r} onClick={() => setReason(r)}>
              <RadioDot on={reason === r} />
              <span>{t(`security.reportReasons.${r}`)}</span>
            </button>
          ))}
        </div>
      </div>
      <TextAreaField label={t("security.reportComment")} value={comment} onChange={(e) => setComment(e.currentTarget.value)} maxLength={500} rows={2} />
      <Checkbox
        label={t("security.reportMessages")}
        description={t("security.reportMessagesHint")}
        checked={withMessages}
        onChange={(e) => setWithMessages(e.currentTarget.checked)}
      />
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn btn-danger" disabled={busy}>
          {t("security.reportConfirm")}
        </button>
      </div>
    </form>
  );
}
