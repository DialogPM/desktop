import { modals } from "@mantine/modals";
import { useTranslation } from "react-i18next";
import i18n from "../../i18n";
import { IS_TAURI } from "../../lib/api";
import { useAppLock } from "../../lib/appLock";

export const IS_MAC = /Mac/.test(navigator.userAgent);
const MOD = IS_MAC ? "⌘" : "Ctrl";
const ALT = IS_MAC ? "⌥" : "Alt";
const SHIFT = IS_MAC ? "⇧" : "Shift";

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="shortcut-keys" dir="ltr">
      {keys.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

function ShortcutsList() {
  const { t } = useTranslation();
  const canLock = useAppLock((s) => s.enabled);
  const navigation: [string, string[], boolean?][] = [
    [t("shortcuts.nextChat"), [ALT, "↓"]],
    [t("shortcuts.prevChat"), [ALT, "↑"]],
    [t("shortcuts.nextChat"), ["Ctrl", "Tab"], !IS_TAURI],
    [t("shortcuts.prevChat"), ["Ctrl", SHIFT, "Tab"], !IS_TAURI],
    [t("shortcuts.chatByNumber"), [MOD, "1…9"], !IS_TAURI],
    [t("shortcuts.searchChats"), [MOD, "K"]],
    [t("chat.searchIn"), [MOD, "F"]],
    [t("newChat.title"), [MOD, "N"], !IS_TAURI],
    [t("settings.title"), [MOD, ","], !IS_TAURI],
    [t("lock.now"), [MOD, "L"], !IS_TAURI || !canLock],
    [t("shortcuts.close"), ["Esc"]],
    [t("shortcuts.title"), [MOD, "/"]],
  ];
  const formatting: [string, string[]][] = [
    [t("format.bold"), [MOD, "B"]],
    [t("format.italic"), [MOD, "I"]],
    [t("format.strike"), [MOD, SHIFT, "X"]],
    [t("format.mono"), [MOD, SHIFT, "M"]],
    [t("format.spoiler"), [MOD, SHIFT, "P"]],
  ];
  const row = ([label, keys]: [string, string[], boolean?]) => (
    <div className="shortcut-row" key={label + keys.join()}>
      <span>{label}</span>
      <Keys keys={keys} />
    </div>
  );
  return (
    <div className="shortcuts">
      {navigation.filter(([, , hidden]) => !hidden).map(row)}
      <div className="shortcuts-gap" />
      {formatting.map(row)}
    </div>
  );
}

/** The list of keyboard shortcuts (Settings, or Ctrl/Cmd+/). */
export function openShortcuts() {
  modals.open({ title: i18n.t("shortcuts.title"), children: <ShortcutsList />, size: 440 });
}
