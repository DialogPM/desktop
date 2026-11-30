import { IconAt } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";

/**
 * "Found you through @alias": which of our aliases led this person to us (Contact.via_alias,
 * checked by the core). Nothing when they reached us some other way.
 */
export function ViaAliasLine({ alias }: { alias: string | null | undefined }) {
  const { t } = useTranslation();
  if (!alias) return null;
  return (
    <div className="via-alias" data-via-alias={alias}>
      <IconAt size={14} aria-hidden />
      <bdi className="truncate">{t("contact.viaAlias", { alias })}</bdi>
    </div>
  );
}
