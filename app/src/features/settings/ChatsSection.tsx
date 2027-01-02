import { Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconAddressBook } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { sendShortcutLabel, setEnterSends, useEnterSends } from "../../lib/enterKey";
import { pickedPath, pickFiles } from "../../lib/platform";
import type { ContactImportResult } from "../../lib/types";
import { attempt, reloadContacts } from "../../store/actions";
import { setApp, useApp } from "../../store/app";
import { MediaSettingsBlock } from "./MediaSettingsBlock";
import { WipeAllCard } from "./WipeAllCard";
import { BackupsCard } from "./BackupsCard";
import { FoldersSettings } from "../chats/folders";
import i18n from "../../i18n";

/**
 * Asked at the moment of an address book import, before anything leaves the device: what is
 * sent (hashes of the phone numbers, never names) and what the server could learn from it.
 */
export function confirmContactImport(): Promise<boolean> {
  const t = i18n.t.bind(i18n);
  return new Promise((resolve) => {
    modals.openConfirmModal({
      title: t("settings.chats.importConfirmTitle"),
      children: (
        <Text size="sm" c="dimmed" style={{ whiteSpace: "pre-line" }}>
          {t("settings.chats.importConfirmBody")}
        </Text>
      ),
      labels: { confirm: t("settings.chats.importConfirm"), cancel: t("common.cancel") },
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    });
  });
}

export function ChatsSection() {
  const { t } = useTranslation();
  const backup = useApp((s) => s.details?.backup_enabled ?? false);
  const enterSends = useEnterSends((s) => s.enterSends);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ContactImportResult | null>(null);

  const toggleBackup = async (enabled: boolean) => {
    const ok = await attempt(async () => {
      await api.setBackupEnabled({ enabled });
      return true;
    });
    if (ok) setApp((s) => (s.details ? { details: { ...s.details, backup_enabled: enabled } } : {}));
  };

  const importBook = async () => {
    const [f] = await pickFiles({ kind: "contacts" });
    if (!f) return;
    if (!(await confirmContactImport())) return;
    setBusy(true);
    setResult(null);
    const res = await attempt(() => api.importContacts({ path: pickedPath(f) }));
    setBusy(false);
    if (res) {
      setResult(res);
      void reloadContacts();
    }
  };

  return (
    <>
      <FoldersSettings />
      <div className="list-card" style={{ marginTop: 8 }}>
        <ToggleRow
          icon={<Icon name="send" size={19} />}
          label={t("settings.chats.enterSends")}
          sub={t("settings.chats.enterSendsHint", { key: sendShortcutLabel() })}
          on={enterSends}
          onToggle={() => setEnterSends(!enterSends)}
        />
      </div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("settings.chats.backup")}
      </div>
      <div className="list-card">
        <ToggleRow icon={<Icon name="lock" size={19} />} label={t("settings.chats.backupLabel")} sub={t("settings.chats.backupHint")} on={backup} onToggle={() => void toggleBackup(!backup)} />
      </div>
      <BackupsCard />
      <MediaSettingsBlock />
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("settings.chats.import")}
      </div>
      <div className="list-card">
        <div className="list-card-body">
          <div className="hint" style={{ fontSize: 13.5 }}>
            {t("settings.chats.importHint")}
          </div>
          <button type="button" className="btn btn-secondary" data-size="sm" style={{ alignSelf: "flex-start" }} onClick={importBook} disabled={busy}>
            <IconAddressBook size={18} />
            {t("settings.chats.importButton")}
          </button>
          {result && (
            <div className="notice">
              <span>
                <Icon name="okcircle" size={16} />
              </span>
              <span style={{ color: "var(--ink)" }}>
                {t("settings.chats.importResult", { total: result.total, withPhone: result.with_phone, matched: result.matched })}
                {result.unchecked > 0 && ` ${t("settings.chats.importUnchecked", { count: result.unchecked })}`}
              </span>
            </div>
          )}
          <div className="hint">{t("settings.chats.importPrivacy")}</div>
        </div>
      </div>
      <WipeAllCard />
    </>
  );
}
