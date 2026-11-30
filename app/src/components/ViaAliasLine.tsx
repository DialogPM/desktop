import { IconAt } from "@tabler/icons-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

/** "Found you through Name (@alias)", or without the name when the alias has none. */
// eslint-disable-next-line react-refresh/only-export-components
export function viaAliasText(t: TFunction, alias: string, name?: string | null): string {
  return name ? t("contact.viaAliasNamed", { alias, name }) : t("contact.viaAlias", { alias });
}

/**
 * "Found you through @alias": which of our aliases led this person to us (Contact.via_alias,
 * checked by the core). Nothing when they reached us some other way.
 */
export function ViaAliasLine({ alias, name }: { alias: string | null | undefined; name?: string | null }) {
  const { t } = useTranslation();
  if (!alias) return null;
  return (
    <div className="via-alias" data-via-alias={alias}>
      <IconAt size={14} aria-hidden />
      <bdi className="truncate">{viaAliasText(t, alias, name)}</bdi>
    </div>
  );
}
