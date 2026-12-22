// The video of a notice. It may be hundreds of megabytes, so it is downloaded only when the user
// presses play; the tile says how large it is first. The core checks that the file is the one the
// operator signed before it is played.

import { RingProgress } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { formatBytes } from "../../lib/format";
import { useLocale } from "../../lib/hooks";
import { readVideoBlob, videoStreamUrl } from "../../lib/media";
import type { Notice, NoticeMedia } from "../../lib/types";
import { downloadNoticeVideo, useNotices } from "../../store/notices";

export function NoticeVideo({ n, media }: { n: Notice; media: NoticeMedia }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const download = useNotices((s) => s.downloads[n.id]);
  // Asked for in this view: it plays as soon as it is here. One downloaded earlier waits.
  const [asked, setAsked] = useState(false);
  const running = !!download && !download.failed;

  if (asked && media.local_path) return <Player path={media.local_path} media={media} />;
  const percent = running ? Math.floor((download.done / Math.max(1, download.total)) * 100) : 0;
  const size = formatBytes(media.size, locale);
  return (
    <>
      <button
        type="button"
        className="op-notice-video"
        disabled={running}
        aria-label={`${t("notices.playVideo")}, ${size}`}
        onClick={() => {
          setAsked(true);
          void downloadNoticeVideo(n);
        }}
      >
        {running ? (
          <RingProgress
            size={56}
            thickness={4}
            roundCaps
            sections={[{ value: percent, color: "white" }]}
            rootColor="rgba(255, 255, 255, 0.25)"
            label={<span className="op-notice-video-percent">{percent}%</span>}
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        ) : (
          <Icon name="play" size={40} />
        )}
        <small>{running ? `${formatBytes(download.done, locale)} / ${size}` : t("notices.video", { size })}</small>
      </button>
      {download?.failed && (
        <div className="op-notice-video-error" role="alert">
          <span>{t("notices.videoFailed")}</span>
          <button
            type="button"
            onClick={() => {
              setAsked(true);
              void downloadNoticeVideo(n);
            }}
          >
            {t("message.retry")}
          </button>
        </div>
      )}
    </>
  );
}

/** Plays the file as it is read; where the webview refuses that, from a copy in memory. */
function Player({ path, media }: { path: string; media: NoticeMedia }) {
  const { t } = useTranslation();
  const stream = videoStreamUrl(path);
  const [src, setSrc] = useState<string | null>(stream);
  const [copy, setCopy] = useState(stream === null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!copy) return;
    let alive = true;
    let url: string | null = null;
    readVideoBlob(path, media.size, media.mime)
      .then((blob) => {
        if (!alive) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch((e) => {
        console.warn("notice video", e);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [copy, path, media.size, media.mime]);

  if (failed) {
    return (
      <div className="op-notice-video-error" role="alert">
        {t("notices.videoUnplayable")}
      </div>
    );
  }
  return (
    <video
      className="op-notice-player"
      src={src ?? undefined}
      controls
      autoPlay
      playsInline
      onError={() => {
        if (!src) return;
        if (copy) setFailed(true);
        else {
          setSrc(null);
          setCopy(true);
        }
      }}
    />
  );
}
