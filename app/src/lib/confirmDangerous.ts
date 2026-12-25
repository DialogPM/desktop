// The question before saving received files that can harm the computer (fileSafety.ts).

import { modals } from "@mantine/modals";
import i18n from "../i18n";
import { isFileDangerous } from "./fileSafety";

/** How many names the question shows; a transfer can have many files. */
const MAX_NAMES = 3;

/** Asks once if any of the files is dangerous, naming those; true when saving may go on. */
export function confirmDangerous(fileNames: string[]): Promise<boolean> {
  const dangerous = fileNames.filter(isFileDangerous);
  if (dangerous.length === 0) return Promise.resolve(true);
  const name = dangerous.slice(0, MAX_NAMES).join(", ") + (dangerous.length > MAX_NAMES ? ", …" : "");
  const t = i18n.t.bind(i18n);
  return new Promise((resolve) => {
    let confirmed = false;
    modals.openConfirmModal({
      title: t("message.dangerousTitle"),
      children: t("message.dangerousBody", { name }),
      labels: { confirm: t("message.dangerousConfirm"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => {
        confirmed = true;
      },
      onClose: () => resolve(confirmed),
    });
  });
}
