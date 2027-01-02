// The video of a story. Its bar follows the player, so it stands still while the player waits. The
// file is played from a copy in memory, which goes away with the page.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { IS_TAURI } from "../../lib/api";
import { readVideoBlob, videoStreamUrl } from "../../lib/media";
import { endPlayback, takePlayback } from "../../lib/playingNow";
import { STORY_VIDEO_MAX, videoProgress } from "../../lib/stories";
import type { Story } from "../../lib/types";
import { downloadStory, useStories } from "../../store/stories";
import { overlayOpen } from "../layout/overlay";

interface Props {
  post: Story;
  /** Held, or a reply is being written. */
  paused: boolean;
  muted: boolean;
  /** The webview let it play only without sound. */
  onMuted: (muted: boolean) => void;
  /** 0 to 1. */
  onProgress: (part: number) => void;
  onEnd: () => void;
}

export function StoryVideoPage({ post, paused, muted, onMuted, onProgress, onEnd }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLVideoElement>(null);
  const pausedRef = useRef(paused);
  const [src, setSrc] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [moving, setMoving] = useState(false);
  const notHere = useStories((s) => !!s.failed[post.id]);
  const path = post.photo?.local_path;
  const size = post.photo?.size ?? 0;
  const thumb = post.photo?.thumbnail;

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    if (!path || broken) return;
    let alive = true;
    let url: string | null = null;
    // The mock's videos are addresses already.
    const ready = IS_TAURI ? null : videoStreamUrl(path);
    const load = ready ? Promise.resolve(ready) : readVideoBlob(path, size, "video/mp4").then((blob) => (alive ? (url = URL.createObjectURL(blob)) : null));
    load
      .then((u) => {
        if (alive) setSrc(u);
      })
      .catch((e: unknown) => {
        console.warn("story video", e);
        if (alive) setBroken(true);
      });
    return () => {
      alive = false;
      setSrc(null);
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, size, broken]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !src) return;
    let frame = 0;
    let asking = false;
    let over = false;
    const play = async () => {
      asking = true;
      takePlayback(el);
      try {
        await el.play();
      } catch (e) {
        // Refused with sound, without a click just before: it plays without, and the button says so.
        // Anything else either comes as an error of the element, or is our own pause.
        if (e instanceof DOMException && e.name === "NotAllowedError") {
          if (el.muted) setBroken(true);
          el.muted = true;
          onMuted(true);
        }
      } finally {
        asking = false;
      }
    };
    const follow = () => {
      const stop = pausedRef.current || document.hidden || overlayOpen();
      if (stop && !el.paused) el.pause();
      else if (!stop && el.paused && !el.ended && !asking) void play();
      onProgress(videoProgress(el.currentTime, el.duration));
      if (!over && (el.ended || el.currentTime >= STORY_VIDEO_MAX)) {
        over = true;
        onEnd();
      }
    };
    const tick = () => {
      follow();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // Frames stop while the window is hidden: the sound must not go on alone.
    document.addEventListener("visibilitychange", follow);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", follow);
      endPlayback(el);
      // Lets go of the decoder and of the file at once.
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [src, onMuted, onProgress, onEnd]);

  const again = () => {
    setBroken(false);
    setMoving(false);
    if (!path) void downloadStory(post);
  };
  const failed = broken || (!path && notHere);
  return (
    <div className="story-photo">
      {thumb && <img className="story-photo-back" src={thumb} alt="" aria-hidden draggable={false} />}
      {thumb && !moving && <img className="story-photo-img" src={thumb} alt="" aria-hidden draggable={false} />}
      {src && !broken && (
        <video
          ref={ref}
          className="story-photo-img"
          src={src}
          muted={muted}
          playsInline
          preload="auto"
          disablePictureInPicture
          aria-label={post.text || t("kinds.video")}
          onTimeUpdate={(e) => e.currentTarget.currentTime > 0 && setMoving(true)}
          onError={() => setBroken(true)}
        />
      )}
      {failed && (
        <div className="story-problem" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
          {broken && <span>{t("notices.videoUnplayable")}</span>}
          <button type="button" className="story-again" onClick={again}>
            <Icon name="refresh" size={18} />
            {t("profile.cameraRetry")}
          </button>
        </div>
      )}
      {!failed && !moving && <span className="story-wait" />}
    </div>
  );
}
