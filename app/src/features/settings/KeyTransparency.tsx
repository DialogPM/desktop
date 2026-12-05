// Key transparency (docs/KEY-TRANSPARENCY.md): a banner over the whole app when the core
// detects that the server's public key log is inconsistent (event kt_alerts), and the status
// line of a contact's key on the safety number screen.

import { Modal } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api, onEvent } from "../../lib/api";
import { parseError } from "../../lib/backend";
import { formatDateTime } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { showNotification } from "../../lib/platform";
import type { KtAlert, KtContactStatus } from "../../lib/types";
import { attempt, errorText, notifyOk, openSettings } from "../../store/actions";
import { useApp } from "../../store/app";
import { SafetyNumberView } from "../info/SafetyNumberView";

export function KtAlertBanner() {
  const { t } = useTranslation();
  const [alerts, setAlerts] = useState<KtAlert[]>([]);
  const [open, setOpen] = useState(false);
  const shown = useRef<KtAlert[]>([]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    const update = (list: KtAlert[]) => {
      shown.current = list;
      setAlerts(list);
    };
    void api.ktStatus().then((o) => alive && update(o.alerts), () => {});
    void onEvent("kt_alerts", (list) => {
      const fresh = list.filter((a) => !shown.current.some((p) => p.kind === a.kind && p.at === a.at));
      if (fresh.length) void showNotification(t("kt.alertTitle"), t(`kt.kind.${fresh[0].kind}`));
      update(list);
    }).then((u) => {
      if (alive) unlisten = u;
      else u();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [t]);

  if (!alerts.length) return null;
  const last = alerts[alerts.length - 1];
  return (
    <div className="banner banner-security" role="alert">
      <Icon name="alert" size={16} />
      <span>
        <strong>{t("kt.alertTitle")}</strong>: {t(`kt.kind.${last.kind}`)}
        {alerts.length > 1 ? ` (+${alerts.length - 1})` : ""}.
      </span>
      <button type="button" className="chip-btn" onClick={() => setOpen(true)}>
        {t("kt.whatToDo")}
      </button>
      {open && <KtAlertDialog alerts={alerts} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The two log sizes a fork / split view alert compared (its evidence holds both signed heads). */
function comparedSizes(a: KtAlert): [number, number] | null {
  const ev = a.evidence as { ours?: { tree_size?: unknown }; theirs?: { tree_size?: unknown } } | null | undefined;
  const [x, y] = [ev?.ours?.tree_size, ev?.theirs?.tree_size];
  return typeof x === "number" && typeof y === "number" ? [Math.min(x, y), Math.max(x, y)] : null;
}

/**
 * What was detected and what the user can do about it. Nothing here makes an alert go away by
 * itself: "check again" repeats the checks (the core withdraws an alert only when the server
 * proves it wrong), and hiding is named as what it is.
 */
function KtAlertDialog({ alerts, onClose }: { alerts: KtAlert[]; onClose: () => void }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const contacts = useApp((s) => s.contacts);
  const me = useApp((s) => s.details?.account.account_id);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [safety, setSafety] = useState<{ accountId: string; name: string } | null>(null);

  // Newest first; the contact of the newest alert that names one gets the safety number shortcut.
  const list = [...alerts].reverse();
  const named = list.map((a) => (a.account_id && a.account_id !== me ? contacts[a.account_id] : undefined)).find(Boolean);

  const recheck = async () => {
    setBusy(true);
    setResult(null);
    try {
      const o = await api.ktCheckNow();
      if (!o.alerts.length) {
        notifyOk(t("kt.recheckCleared"));
        onClose();
        return;
      }
      setResult({ tone: "ok", text: `${t("kt.recheckOk", { size: o.tree_size ?? 0 })} ${t("kt.recheckStill")}` });
    } catch (e) {
      // "forbidden" is the core refusing the log again; anything else (offline…) is not a verdict.
      setResult({ tone: "danger", text: parseError(e).code === "forbidden" ? t("kt.recheckFailed") : errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  if (safety) {
    return (
      <Modal opened onClose={onClose} centered size="md" title={t("kt.safetyOf", { name: safety.name })}>
        <SafetyNumberView accountId={safety.accountId} name={safety.name} />
        <button type="button" className="btn btn-secondary" style={{ width: "100%" }} onClick={() => setSafety(null)}>
          {t("common.back")}
        </button>
      </Modal>
    );
  }

  return (
    <Modal opened onClose={onClose} centered size="lg" title={t("kt.alertTitle")}>
      <div className="kt-dialog">
        <h4 className="kt-h">{t("kt.detailsTitle")}</h4>
        {list.slice(0, 5).map((a) => {
          const sizes = comparedSizes(a);
          const who = a.account_id && a.account_id !== me ? contacts[a.account_id]?.display_name : undefined;
          return (
            <div className="notice" data-tone="danger" key={`${a.kind}:${a.at}`}>
              <span>
                <Icon name="alert" size={17} />
              </span>
              <span>
                <span className="notice-title kt-kind">{t(`kt.kind.${a.kind}`)}</span>
                <br />
                {t("kt.detectedAt", { date: formatDateTime(a.at, locale) })}
                {sizes && ` · ${t("kt.comparedSizes", { a: sizes[0], b: sizes[1] })}`}
                {who && ` · ${t("kt.contactInvolved", { name: who })}`}
              </span>
            </div>
          );
        })}
        <p className="hint kt-p">{t("kt.explain")}</p>

        <h4 className="kt-h">{t("kt.stepsTitle")}</h4>
        <div className="list-card">
          <button type="button" className="list-card-row" disabled={busy} onClick={() => void recheck()}>
            <span className="ic">
              <Icon name="refresh" size={19} />
            </span>
            <span style={{ flex: 1 }}>
              <span className="list-card-title">{t("kt.recheck")}</span>
              <span className="list-card-sub">{t("kt.recheckHint")}</span>
            </span>
          </button>
          {result && (
            <div className="list-card-row" role="status">
              <div className="notice" data-tone={result.tone === "danger" ? "danger" : undefined} style={{ width: "100%" }}>
                <span>
                  <Icon name={result.tone === "danger" ? "alert" : "okcircle"} size={17} />
                </span>
                <span style={result.tone === "danger" ? undefined : { color: "var(--ink)" }}>{result.text}</span>
              </div>
            </div>
          )}
          <div className="list-card-row">
            <span className="ic">
              <Icon name="shield" size={19} />
            </span>
            <span style={{ flex: 1 }}>
              <span className="list-card-title">{t("kt.numbers")}</span>
              <span className="list-card-sub">{t("kt.numbersHint")}</span>
              {named && (
                <button
                  type="button"
                  className="chip-btn"
                  style={{ marginTop: 10 }}
                  onClick={() => setSafety({ accountId: named.account_id, name: named.display_name })}
                >
                  {t("kt.safetyOf", { name: named.display_name })}
                </button>
              )}
            </span>
          </div>
          <button
            type="button"
            className="list-card-row"
            onClick={() => {
              onClose();
              openSettings("devices");
            }}
          >
            <span className="ic">
              <Icon name="devices" size={19} />
            </span>
            <span style={{ flex: 1 }}>
              <span className="list-card-title">{t("kt.devices")}</span>
              <span className="list-card-sub">{t("kt.devicesHint")}</span>
            </span>
            <span className="list-card-chev">
              <Icon name="chevron" size={16} />
            </span>
          </button>
          <div className="list-card-row">
            <span className="ic">
              <Icon name="user" size={19} />
            </span>
            <span style={{ flex: 1 }}>
              <span className="list-card-title">{t("kt.careful")}</span>
              <span className="list-card-sub">{t("kt.carefulHint")}</span>
            </span>
          </div>
        </div>

        <div className="kt-foot">
          <span className="hint">{t("kt.hideNote")}</span>
          <button
            type="button"
            className="chip-btn"
            data-tone="danger"
            onClick={() => {
              onClose();
              void attempt(() => api.ktDismissAlerts());
            }}
          >
            {t("kt.hide")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "Key transparency: verified / not verified yet / ALERT" for a contact's key. */
export function KtContactLine({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const [st, setSt] = useState<KtContactStatus | null>(null);

  useEffect(() => {
    let alive = true;
    void api.ktContactStatus({ account_id: accountId }).then((s) => alive && setSt(s), () => {});
    return () => {
      alive = false;
    };
  }, [accountId]);

  if (!st || st.status === "unavailable") return null;
  const alert = st.status === "alert";
  return (
    <div className="notice" data-tone={alert ? "danger" : undefined} style={{ width: "100%" }} role={alert ? "alert" : "status"}>
      <span>
        <Icon name={alert ? "alert" : st.status === "verified" ? "okcircle" : "shield"} size={17} />
      </span>
      <span style={alert ? undefined : { color: "var(--ink)" }}>
        <strong>{t("kt.title")}</strong>: {t(`kt.status.${st.status}`)}
        <br />
        <span className="hint" style={{ fontSize: 12.5 }}>
          {t(`kt.statusHint.${st.status}`)}
        </span>
      </span>
    </div>
  );
}
