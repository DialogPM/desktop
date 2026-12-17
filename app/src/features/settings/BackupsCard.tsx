import { Loader, Progress } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { IconDatabaseExport, IconFolder, IconRestore } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToggleRow } from "../../components/Field";
import { api, onEvent, parseError } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { IS_WEB } from "../../lib/ipc";
import { pickedPath, pickFiles, pickFolder } from "../../lib/platform";
import type { LocalBackupProgress, LocalBackupSettings, RestoreResult } from "../../lib/types";
import { errorText, notifyOk } from "../../store/actions";
import { useApp } from "../../store/app";
import i18n from "../../i18n";

const KEEP = [1, 2, 3, 5] as const;
const SCHEDULES = ["off", "daily", "weekly"] as const;

/** A backup error in the user's words (codes from engine/backup.rs). */
export function backupErrorText(e: unknown): string {
  const t = i18n.t.bind(i18n);
  const { message } = parseError(e);
  const code = typeof e === "string" && !e.includes(":") ? e : message;
  switch (code) {
    case "backup_wrong_account":
      return t("backups.errWrongAccount");
    case "backup_corrupt":
    case "backup_version":
      return t("backups.errCorrupt");
    case "not_a_backup":
      return t("backups.errNotBackup");
    case "backup_folder_invalid":
    case "backup_no_folder":
      return t("backups.errFolder");
    case "backup_temporary_mode":
      return t("backups.temporary");
    default:
      return errorText(e);
  }
}

/** A restore checks the whole file first (the first half of its progress), then applies it. */
function percent(p: LocalBackupProgress | null): number {
  if (!p || p.total <= 0) return 0;
  const part = Math.min(1, p.done / p.total);
  const whole = p.phase === "verify" ? part / 2 : p.phase === "restore" ? 0.5 + part / 2 : part;
  return Math.round(whole * 100);
}

/** Follows the progress events of a backup or restore while `active`. */
function useProgress(active: boolean): LocalBackupProgress | null {
  const [p, setP] = useState<LocalBackupProgress | null>(null);
  useEffect(() => {
    if (!active) {
      setP(null);
      return;
    }
    const un = onEvent("local_backup_progress", setP);
    return () => void un.then((f) => f());
  }, [active]);
  return p;
}

/**
 * Picks a backup file, shows when it was made, and restores it after the user agrees.
 * Returns the result, or null when cancelled or failed (the error is shown).
 */
export async function restoreFromFile(setBusy: (b: boolean) => void): Promise<RestoreResult | null> {
  const t = i18n.t.bind(i18n);
  const [f] = await pickFiles({ kind: "backup" });
  if (!f) return null;
  const path = pickedPath(f);
  let info: { created_at: number; with_media: boolean };
  try {
    info = await api.localBackupInspect({ path });
  } catch (e) {
    notifyErrorText(backupErrorText(e));
    return null;
  }
  const ok = await new Promise<boolean>((resolve) => {
    modals.openConfirmModal({
      title: t("backups.restore"),
      children: t("backups.restoreConfirm", { date: formatDateTime(info.created_at, i18n.language) }),
      labels: { confirm: t("backups.restore"), cancel: t("common.cancel") },
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
    });
  });
  if (!ok) return null;
  setBusy(true);
  try {
    const r = await api.localBackupRestore({ path });
    notifyOk(t("backups.restored", { messages: r.messages, media: r.media }));
    return r;
  } catch (e) {
    notifyErrorText(backupErrorText(e));
    return null;
  } finally {
    setBusy(false);
  }
}

/** Shown once after signing in on a new installation: restore a backup before going on. */
export function RestoreOffer({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const progress = useProgress(busy);
  return (
    <div className="onb-stack">
      <div>
        <h2 className="onb-h2">{t("backups.restoreOffer")}</h2>
        <p className="onb-lead">{t("backups.restoreHint")}</p>
      </div>
      {busy ? (
        <div className="list-card-body">
          <div className="hint">{t("backups.restoring", { percent: percent(progress) })}</div>
          <Progress value={percent(progress)} />
        </div>
      ) : (
        <>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void restoreFromFile(setBusy).then((r) => r && onDone())}
          >
            <IconRestore size={18} />
            {t("backups.restore")}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onDone}>
            {t("backups.skip")}
          </button>
        </>
      )}
    </div>
  );
}

/** Settings → Chats → Backups: encrypted backups to a folder, and restoring one. */
export function BackupsCard() {
  const { t } = useTranslation();
  const locale = useLocale();
  const temporary = useApp((s) => s.temporaryMode);
  const [s, setS] = useState<LocalBackupSettings | null>(null);
  const [running, setRunning] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const progress = useProgress(running || restoring);

  useEffect(() => {
    void api.localBackupSettings().then(setS, () => undefined);
    const un = onEvent("local_backup_settings", setS);
    return () => void un.then((f) => f());
  }, []);

  const update = async (patch: Parameters<typeof api.localBackupSetSettings>[0]) => {
    try {
      setS(await api.localBackupSetSettings(patch));
    } catch (e) {
      notifyErrorText(backupErrorText(e));
    }
  };

  const chooseFolder = async () => {
    const f = await pickFolder();
    if (f) await update({ folder: f.path });
  };

  const runNow = async () => {
    setRunning(true);
    try {
      const r = await api.localBackupRun();
      notifyOk(t("backups.done", { messages: r.messages, media: r.media }));
    } catch (e) {
      notifyErrorText(backupErrorText(e));
    } finally {
      setRunning(false);
    }
  };

  const restoreRow = (
    <button type="button" className="btn btn-secondary" data-size="sm" style={{ alignSelf: "flex-start" }} disabled={restoring || running} onClick={() => void restoreFromFile(setRestoring)}>
      <IconRestore size={18} />
      {t("backups.restore")}
    </button>
  );

  // The browser has no folder to write to: restoring a file is all it can do.
  if (IS_WEB) {
    return (
      <>
        <div className="sub-label" style={{ marginTop: 8 }}>
          {t("backups.title")}
        </div>
        <div className="list-card">
          <div className="list-card-body">
            <div className="hint">{t("backups.restoreHint")}</div>
            {restoring ? <Progress value={percent(progress)} /> : restoreRow}
          </div>
        </div>
      </>
    );
  }
  if (!s) return null;
  const busy = running || restoring;
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("backups.title")}
      </div>
      <div className="list-card">
        <div className="list-card-body">
          <div className="hint" style={{ fontSize: 13.5 }}>
            {t("backups.hint")}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <IconFolder size={18} />
            <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.folder ?? undefined}>
              {s.folder ?? t("backups.noFolder")}
            </span>
            <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => void chooseFolder()} disabled={busy}>
              {t("backups.chooseFolder")}
            </button>
          </div>
          {temporary && <div className="hint">{t("backups.temporary")}</div>}
          {busy && progress ? (
            <div>
              <div className="hint">{t(running ? "backups.running" : "backups.restoring", { percent: percent(progress) })}</div>
              <Progress value={percent(progress)} />
            </div>
          ) : null}
          <button type="button" className="btn btn-primary" data-size="sm" style={{ alignSelf: "flex-start" }} onClick={() => void runNow()} disabled={!s.folder || busy || temporary}>
            {running ? <Loader size="xs" /> : <IconDatabaseExport size={18} />}
            {t("backups.now")}
          </button>
          <div className="hint">
            {s.last_backup_at
              ? t("backups.last", { date: formatDateTime(s.last_backup_at, locale), size: formatBytes(s.last_size ?? 0, locale) })
              : t("backups.never")}
          </div>
          {s.last_error && <div className="hint" style={{ color: "var(--danger, #d33)" }}>{t("backups.failed", { error: backupErrorText(s.last_error) })}</div>}
        </div>
      </div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("backups.auto")}
      </div>
      <div className="seg" role="radiogroup" aria-label={t("backups.auto")}>
        {SCHEDULES.map((v) => (
          <button type="button" key={v} role="radio" aria-checked={s.schedule === v} data-active={s.schedule === v} disabled={!s.folder} onClick={() => void update({ schedule: v })}>
            {t(`backups.auto_${v}`)}
          </button>
        ))}
      </div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("backups.keep")}
      </div>
      <div className="seg" role="radiogroup" aria-label={t("backups.keep")}>
        {KEEP.map((v) => (
          <button type="button" key={v} role="radio" aria-checked={s.keep === v} data-active={s.keep === v} onClick={() => void update({ keep: v })}>
            {v}
          </button>
        ))}
      </div>
      <div className="list-card" style={{ marginTop: 8 }}>
        <ToggleRow label={t("backups.media")} sub={t("backups.mediaHint")} on={s.include_media} onToggle={() => void update({ include_media: !s.include_media })} />
        <ToggleRow label={t("backups.purge")} sub={t("backups.purgeHint")} on={s.purge_on_emergency} onToggle={() => void update({ purge_on_emergency: !s.purge_on_emergency })} />
      </div>
      <div className="list-card" style={{ marginTop: 8 }}>
        <div className="list-card-body">
          <div className="hint">{t("backups.restoreHint")}</div>
          {restoreRow}
        </div>
      </div>
    </>
  );
}

function notifyErrorText(message: string) {
  notifications.show({ color: "red", title: i18n.t("errors.title"), message });
}
