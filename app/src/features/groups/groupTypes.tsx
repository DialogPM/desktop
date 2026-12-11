// Group types: presets of the existing group rules (who writes, who changes the name and
// picture). Nothing new is stored: the type is read from the rules, so every app version and
// every member sees the same thing. Adding members is for admins in every type.

import { useTranslation } from "react-i18next";
import type { GroupSettings } from "../../lib/types";

export type GroupType = "standard" | "controlled" | "announcements" | "custom";

export const GROUP_PRESETS: Exclude<GroupType, "custom">[] = ["standard", "controlled", "announcements"];

type Rules = Pick<GroupSettings, "only_admins_send" | "only_admins_edit">;

export function presetRules(type: Exclude<GroupType, "custom">): Rules {
  switch (type) {
    case "standard":
      return { only_admins_send: false, only_admins_edit: false };
    case "controlled":
      return { only_admins_send: false, only_admins_edit: true };
    case "announcements":
      return { only_admins_send: true, only_admins_edit: true };
  }
}

/** The type the rules make (custom: a combination none of the presets has). */
export function groupTypeOf(s: Rules): GroupType {
  return GROUP_PRESETS.find((p) => {
    const r = presetRules(p);
    return r.only_admins_send === s.only_admins_send && r.only_admins_edit === s.only_admins_edit;
  }) ?? "custom";
}

/** Radio rows for the presets; "Custom" is shown (selected) when the switches make no preset. */
export function GroupTypePicker({ value, onPick, disabled }: { value: GroupType; onPick: (t: Exclude<GroupType, "custom">) => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const rows: GroupType[] = value === "custom" ? [...GROUP_PRESETS, "custom"] : GROUP_PRESETS;
  return (
    <div className="group-types" role="radiogroup" aria-label={t("groupType.title")}>
      {rows.map((type) => (
        <button
          key={type}
          type="button"
          role="radio"
          aria-checked={value === type}
          className="group-type"
          data-on={value === type}
          data-group-type={type}
          disabled={disabled || type === "custom"}
          onClick={() => type !== "custom" && type !== value && onPick(type)}
        >
          <span className="group-type-dot" />
          <span className="flex1">
            <span className="toggle-label">{t(`groupType.${type}`)}</span>
            <span className="toggle-sub">{t(`groupType.${type}Hint`)}</span>
          </span>
        </button>
      ))}
      <div className="toggle-sub group-type-note">{t("groupType.addHint")}</div>
    </div>
  );
}
