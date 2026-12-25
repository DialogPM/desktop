// Settings → Storage: what the app keeps on this device, by kind and by chat, and clearing it.
// The core (crates/chat-core/src/engine/storage.rs) deletes only what can be downloaded again;
// files the server no longer has go only when the user asks for it, after a plain warning.

import { Button, Checkbox, Group, Loader, Modal, Stack, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { UserAvatar } from "../../components/UserAvatar";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import type { StorageCategoryName, StorageCleared, StorageClearRequest, StorageUsage } from "../../lib/types";
import { attempt, errorText, notifyOk } from "../../store/actions";
import { useApp } from "../../store/app";
import "./storage.css";

const DAY_MS = 86_400_000;
const AGES = [
  { key: "week", days: 7 },
  { key: "month", days: 30 },
  { key: "months3", days: 90 },
  { key: "months6", days: 180 },
] as const;

const LABEL: Record<StorageCategoryName, string> = {
  photos: "mediaSettings.photos",
  videos: "mediaSettings.videos",
  voice: "mediaSettings.voice",
  files: "mediaSettings.files",
  recordings: "storage.recordings",
  other: "storage.other",
  database: "storage.database",
};

type Clearable = NonNullable<StorageClearRequest["categories"]>[number];
const isClearable = (c: StorageCategoryName): c is Clearable => c !== "recordings" && c !== "database";

/** A clearing being confirmed: what it is about, and what the core says it would free. */
interface Pending {
  what: string;
  req: StorageClearRequest;
  /** Without and with the files that cannot be downloaded again. */
  plain: StorageCleared;
  all: StorageCleared | null;
}

function ConfirmClear({ pending, onClose, onDone }: { pending: Pending; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [permanent, setPermanent] = useState(false);
  const [busy, setBusy] = useState(false);
  const { what, req, plain, all } = pending;
  const amount = permanent && all ? all.freed : plain.freed;
  const run = async () => {
    setBusy(true);
    const out = await attempt(() => api.storageClear({ ...req, include_permanent: permanent }));
    setBusy(false);
    if (out) notifyOk(t("storage.freed", { size: formatBytes(out.freed, locale) }));
    onDone();
  };
  return (
    <Modal opened onClose={onClose} title={t("storage.confirmTitle")} size="sm">
      <Stack gap="sm">
        <div>
          <Text size="sm" c="dimmed">
            {what}
          </Text>
          <Text fw={700} size="xl" data-testid="storage-amount">
            {formatBytes(amount, locale)}
          </Text>
        </div>
        <Text size="sm">{t("storage.again")}</Text>
        {all && (
          <>
            <Text size="sm">{t("storage.kept", { size: formatBytes(plain.kept_permanent, locale) })}</Text>
            <Checkbox color="red" checked={permanent} onChange={(e) => setPermanent(e.currentTarget.checked)} label={t("storage.permanent")} data-testid="storage-permanent" />
            {permanent && (
              <Text size="sm" c="red" role="alert">
                {t("storage.permanentWarn")}
              </Text>
            )}
          </>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button color={permanent ? "red" : undefined} loading={busy} disabled={amount === 0} onClick={() => void run()}>
            {permanent ? t("storage.deleteForGood") : t("storage.clear")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function StorageSection() {
  const { t } = useTranslation();
  const locale = useLocale();
  const conversations = useApp((s) => s.conversations);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .storageUsage()
      .then((u) => alive && setUsage(u))
      .catch((e: unknown) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [version]);

  if (error) return <div className="error-text">{error}</div>;
  if (!usage) return <Loader m="lg" />;

  /** Asks the core how much it would free, then the user. */
  const ask = async (what: string, req: StorageClearRequest) => {
    setAsking(true);
    const found = await attempt(async () => {
      const plain = await api.storageClear({ ...req, dry_run: true });
      const all = plain.kept_permanent > 0 ? await api.storageClear({ ...req, dry_run: true, include_permanent: true }) : null;
      return { plain, all };
    });
    setAsking(false);
    if (!found) return;
    if (found.plain.freed === 0 && !found.all) notifyOk(t("storage.nothing"));
    else setPending({ what, req, ...found });
  };

  const size = (n: number) => formatBytes(n, locale);
  return (
    <>
      <div className="storage-total">
        <b>{size(usage.total)}</b>
        <span className="hint">{t("storage.total")}</span>
      </div>
      <div className="storage-bar" aria-hidden>
        {usage.categories
          .filter((c) => c.size > 0)
          .map((c) => (
            <i key={c.category} data-kind={c.category} style={{ flexGrow: c.size }} />
          ))}
      </div>
      <div className="list-card">
        {usage.categories.map((c) => {
          const kind = c.category;
          return (
            <div key={kind} className="storage-row">
              <i className="storage-dot" data-kind={kind} aria-hidden />
              <span className="flex1">{t(LABEL[kind])}</span>
              <span className="storage-size">{size(c.size)}</span>
              {isClearable(kind) && c.clearable + c.permanent > 0 && (
                <button type="button" className="btn btn-secondary" data-size="sm" disabled={asking} onClick={() => void ask(t(LABEL[kind]), { categories: [kind] })} aria-label={`${t("storage.clear")}: ${t(LABEL[kind])}`}>
                  {t("storage.clear")}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button type="button" className="btn btn-secondary" style={{ alignSelf: "flex-start" }} disabled={asking || usage.clearable + usage.permanent === 0} onClick={() => void ask(t("storage.allMedia"), {})}>
        {t("storage.clearCache")}
      </button>
      <div className="hint">{t("storage.clearCacheHint")}</div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("storage.olderThan")}
      </div>
      <div className="storage-ages">
        {AGES.map((a) => (
          <button type="button" key={a.key} className="btn btn-secondary" data-size="sm" disabled={asking} onClick={() => void ask(`${t("storage.olderThan")}: ${t(`storage.age.${a.key}`)}`, { before: Date.now() - a.days * DAY_MS })}>
            {t(`storage.age.${a.key}`)}
          </button>
        ))}
      </div>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("storage.byChat")}
      </div>
      {usage.conversations.length === 0 ? (
        <div className="hint">{t("storage.empty")}</div>
      ) : (
        <div className="list-card" data-testid="storage-chats">
          {usage.conversations.map((c) => {
            const conv = conversations[c.conversation_id];
            const title = conv?.title ?? "—";
            return (
              <div key={c.conversation_id} className="storage-row">
                <UserAvatar name={title} path={conv?.avatar_path ?? null} seed={c.conversation_id} size={36} group={conv?.kind === "group"} />
                <span className="flex1 truncate">{title}</span>
                <span className="storage-size">{size(c.size)}</span>
                {c.clearable + c.permanent > 0 && (
                  <button type="button" className="btn btn-secondary" data-size="sm" disabled={asking} onClick={() => void ask(title, { conversation_ids: [c.conversation_id] })} aria-label={`${t("storage.clear")}: ${title}`}>
                    {t("storage.clear")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {pending && (
        <ConfirmClear
          pending={pending}
          onClose={() => setPending(null)}
          onDone={() => {
            setPending(null);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
