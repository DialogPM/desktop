import { modals } from "@mantine/modals";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot, TextAreaField } from "../../components/Field";
import { DELETION_REASONS, type DeletionReason } from "../../lib/types";

export interface DeletionAnswer {
  reason: DeletionReason | null;
  comment: string;
}

/** A reason is picked, with a few words when it is none of those listed. */
export const isAnswered = (a: DeletionAnswer) => a.reason !== null && (a.reason !== "other" || a.comment.trim() !== "");

/** First step of deleting the account: why. The server keeps the answer without the account. */
export function DeletionReasonStep({ answer, onChange, onContinue }: { answer: DeletionAnswer; onChange: (a: DeletionAnswer) => void; onContinue: () => void }) {
  const { t } = useTranslation();
  const label = useId();
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (isAnswered(answer)) onContinue();
      }}
    >
      <div>
        <div className="field-label" id={label}>
          {t("settings.account.deleteWhy")}
        </div>
        <div role="radiogroup" aria-labelledby={label}>
          {DELETION_REASONS.map((r) => (
            <button type="button" key={r} className="option-row" role="radio" aria-checked={answer.reason === r} onClick={() => onChange({ ...answer, reason: r })}>
              <RadioDot on={answer.reason === r} />
              <span>{t(`settings.account.deleteReasons.${r}`)}</span>
            </button>
          ))}
        </div>
      </div>
      <TextAreaField
        label={t("settings.account.deleteWhyMore")}
        placeholder={answer.reason === "other" ? undefined : t("common.optional")}
        description={t("settings.account.deleteWhyNote")}
        value={answer.comment}
        onChange={(e) => onChange({ ...answer, comment: e.currentTarget.value })}
        maxLength={500}
        rows={2}
      />
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!isAnswered(answer)}>
          {t("common.continue")}
        </button>
      </div>
    </form>
  );
}
