// Knowledge documents: the results lines and the "Upload documents" button (the reading,
// checks and the picker live in useDocUpload.tsx).

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import type { DocResult } from "./useDocUpload";

/** The lines under a list after an upload: "Added: X", "Updated: Y", or why a file was refused. */
export function DocResults({ results }: { results: DocResult[] }) {
  if (!results.length) return null;
  return (
    <div className="asst-doc-results" role="status">
      {results.map((r, i) => (
        <div key={i} className="asst-msg" data-tone={r.tone}>
          <Icon name={r.tone === "ok" ? "check" : "alert"} size={14} />
          <span className="flex1">{r.text}</span>
        </div>
      ))}
    </div>
  );
}

/** "Upload documents" as a link (rules screen header) or a dashed button (editor, empty states). */
export function UploadButton({ onClick, busy, dashed, children }: { onClick: () => void; busy: boolean; dashed?: boolean; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={dashed ? "asst-dashed" : "asst-link-add"} onClick={onClick} disabled={busy} aria-busy={busy}>
      <Icon name={dashed ? "plus" : "share"} size={14} />
      {children ?? t("assistant.src.upload")}
    </button>
  );
}
