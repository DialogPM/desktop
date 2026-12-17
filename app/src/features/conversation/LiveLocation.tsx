// Live locations (crates/chat-core/src/engine/live_location.rs). The desktop app has no
// position source of its own (a computer does not move, and its webview's geolocation is not
// reliable), so it never starts one: it shows them moving, and stops ours that run from a
// phone (any of our devices may stop them).

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { api, onEvent } from "../../lib/api";
import { formatTime } from "../../lib/format";
import type { ActiveLiveLocation, Message } from "../../lib/types";
import { attempt } from "../../store/actions";
import { upsertMessage } from "../../store/app";

// --- our live locations still running ------------------------------------------------------

let active: ActiveLiveLocation[] = [];
const listeners = new Set<() => void>();
let started = false;

function setActive(list: ActiveLiveLocation[]) {
  active = list;
  listeners.forEach((l) => l());
}

function start() {
  if (started) return;
  started = true;
  void api.liveLocationsActive().then(setActive, () => undefined);
  void onEvent("live_locations", setActive);
  // Those that end by their time end without an event here: look again now and then.
  window.setInterval(() => {
    if (active.some((a) => a.until <= Date.now())) setActive(active.filter((a) => a.until > Date.now()));
  }, 15_000);
}

export function useActiveLiveLocations(): ActiveLiveLocation[] {
  start();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => active,
  );
}

export async function stopLiveLocation(messageId: string, keepLast: boolean) {
  const m = await attempt(() => api.liveLocationStop({ message_id: messageId, keep_last: keepLast }));
  if (m) {
    upsertMessage(m);
    setActive(active.filter((a) => a.message_id !== messageId));
  }
}

/** Re-renders every `ms` (for "updated N min ago"). */
function useTick(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/** "now", "5 minutes ago", "2 hours ago" in the language of the app. */
export function agoText(at: number, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" });
  const secs = Math.max(0, Math.round((now - at) / 1000));
  if (secs < 60) return rtf.format(0, "second");
  const mins = Math.floor(secs / 60);
  if (mins < 60) return rtf.format(-mins, "minute");
  return rtf.format(-Math.floor(mins / 60), "hour");
}

// --- banners -----------------------------------------------------------------------------

function StopButtons({ messageId }: { messageId: string }) {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" className="link-btn live-stop" onClick={() => void stopLiveLocation(messageId, false)}>
        {t("location.liveStop")}
      </button>
      <button type="button" className="link-btn live-stop-keep" onClick={() => void stopLiveLocation(messageId, true)}>
        {t("location.liveStopKeep")}
      </button>
    </>
  );
}

/** Across the app: every live location of ours that runs, with a one-click stop. */
export function LiveLocationBanner() {
  const { t } = useTranslation();
  const list = useActiveLiveLocations();
  if (list.length === 0) return null;
  return (
    <>
      {list.map((a) => (
        <div key={a.message_id} className="banner banner-live" role="status">
          <span className="live-dot" aria-hidden />
          <span>
            {t("location.liveBanner", { name: a.conversation_name })} · {t("location.liveUntil", { time: formatTime(a.until, i18n.language) })}
          </span>
          <StopButtons messageId={a.message_id} />
        </div>
      ))}
    </>
  );
}

/** In a chat where we share our live location. */
export function LiveLocationChatBanner({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const list = useActiveLiveLocations().filter((a) => a.conversation_id === conversationId);
  if (list.length === 0) return null;
  return (
    <>
      {list.map((a) => (
        <div key={a.message_id} className="join-banner live-chat-banner" role="status">
          <span className="live-dot" aria-hidden />
          <span className="flex1">
            {t("location.liveBannerChat")} · {t("location.liveUntil", { time: formatTime(a.until, i18n.language) })}
          </span>
          <StopButtons messageId={a.message_id} />
        </div>
      ))}
    </>
  );
}

// --- in the message ----------------------------------------------------------------------

/** The status lines of a live location message (and its stop buttons, for ours). */
export function LiveLocationStatus({ m }: { m: Message }) {
  const { t } = useTranslation();
  const now = useTick(20_000);
  const live = m.live_location;
  if (!live) return null;
  const running = live.active && live.until > now;
  return (
    <div className="live-status">
      <div className="location-title">
        {running && <span className="live-dot" aria-hidden />}
        {t("location.live")}
      </div>
      {running ? (
        <div className="location-sub">
          {m.location ? t("location.liveUpdated", { ago: agoText(live.updated_at, now) }) : t("location.liveWaiting")} ·{" "}
          {t("location.liveUntil", { time: formatTime(live.until, i18n.language) })}
          {live.accuracy != null && live.accuracy > 0 && <> · ±{Math.round(live.accuracy)} m</>}
        </div>
      ) : (
        <div className="location-sub">{live.kept ? t("location.liveEndedKept") : t("location.liveEnded")}</div>
      )}
      {running && m.outgoing && !live.this_device && <div className="location-sub">{t("location.liveOtherDevice")}</div>}
      {running && m.outgoing && (
        <div className="live-actions" onClick={(e) => e.stopPropagation()}>
          <Icon name="mappin" size={14} />
          <StopButtons messageId={m.id} />
        </div>
      )}
    </div>
  );
}
