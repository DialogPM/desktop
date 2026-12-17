// The remote video of a call in the system's picture-in-picture window (the browser's
// Picture-in-Picture API): a button on the call screens, and by itself when the window or tab
// is hidden during a video call, where the browser allows it. The in-app floating video
// (CallBar.tsx) stays as it is.
//
// Where it works: Chromium (Chrome, Edge, Windows WebView2) and Safari. Firefox has its own
// picture-in-picture toggle on the video but not the API; WKWebView (macOS app) and WebKitGTK
// (Linux app) may lack it: the button is hidden whenever the API is missing.
//
// Entering needs a user gesture in most browsers. Chromium can enter by itself when the tab is
// hidden through the media session's "enterpictureinpicture" action (registered when known);
// elsewhere the attempt on "visibilitychange" is made and its refusal ignored.

import { useEffect, useState } from "react";

/** The parts of Document the controller uses (a fake in tests). */
export interface PipDocument {
  readonly pictureInPictureEnabled?: boolean;
  readonly pictureInPictureElement: Element | null;
  readonly visibilityState: DocumentVisibilityState;
  exitPictureInPicture?: () => Promise<void>;
  addEventListener(type: string, listener: () => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: () => void, options?: boolean | EventListenerOptions): void;
}

/** The parts of the media session the controller uses. */
export interface PipMediaSession {
  setActionHandler(action: string, handler: (() => void) | null): void;
}

type PipVideo = HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> };

/** The browser can show a video in picture-in-picture (the API is there and allowed). */
export function pipSupported(doc: PipDocument | undefined = typeof document === "undefined" ? undefined : document): boolean {
  if (!doc || doc.pictureInPictureEnabled !== true || typeof doc.exitPictureInPicture !== "function") return false;
  return typeof HTMLVideoElement !== "undefined" && typeof (HTMLVideoElement.prototype as PipVideo).requestPictureInPicture === "function";
}

/**
 * Keeps the picture-in-picture window on the video [getVideo] returns while [enabled] (a call
 * with a remote video on screen). Created once per call screen; [update] on every render.
 */
export class PipController {
  private enabled = false;
  private listening = false;
  private readonly onVisibility = () => {
    if (this.doc.visibilityState === "hidden") void this.enter();
  };
  private readonly onChange = () => this.onActive?.(this.active);

  constructor(
    private readonly doc: PipDocument,
    private getVideo: () => HTMLVideoElement | null,
    private readonly session: PipMediaSession | undefined,
    private readonly onActive?: (active: boolean) => void,
  ) {}

  /** One of our videos is in the picture-in-picture window. */
  get active(): boolean {
    return this.doc.pictureInPictureElement != null && this.doc.pictureInPictureElement === this.current();
  }

  private current(): Element | null {
    const el = this.doc.pictureInPictureElement;
    // The video in the window is gone from the page (another tile, the call ended): not ours.
    if (el && !el.isConnected) return null;
    return el;
  }

  update(enabled: boolean, getVideo: () => HTMLVideoElement | null) {
    this.getVideo = getVideo;
    if (enabled !== this.enabled) {
      this.enabled = enabled;
      if (enabled) this.listen();
      else {
        this.unlisten();
        void this.exit();
      }
    }
    if (enabled) this.follow();
  }

  /** The video in the window left the page or is not the one to show any more: move the
   *  window to the current one, or close it. */
  private follow() {
    const inWindow = this.doc.pictureInPictureElement;
    if (!inWindow) return;
    const video = this.getVideo();
    if (inWindow === video) return;
    if (video && inWindow.isConnected) return; // Another video of the page (not ours): leave it.
    if (video) void this.request(video).catch(() => this.exit());
    else void this.exit();
  }

  private listen() {
    if (this.listening) return;
    this.listening = true;
    this.doc.addEventListener("visibilitychange", this.onVisibility);
    // The events bubble from the video to the document.
    this.doc.addEventListener("enterpictureinpicture", this.onChange, true);
    this.doc.addEventListener("leavepictureinpicture", this.onChange, true);
    try {
      this.session?.setActionHandler("enterpictureinpicture", () => void this.enter());
    } catch {
      // An action this browser does not know.
    }
  }

  private unlisten() {
    if (!this.listening) return;
    this.listening = false;
    this.doc.removeEventListener("visibilitychange", this.onVisibility);
    this.doc.removeEventListener("enterpictureinpicture", this.onChange, true);
    this.doc.removeEventListener("leavepictureinpicture", this.onChange, true);
    try {
      this.session?.setActionHandler("enterpictureinpicture", null);
    } catch {
      // As above.
    }
  }

  private async request(video: HTMLVideoElement) {
    const v = video as PipVideo;
    if (typeof v.requestPictureInPicture !== "function") throw new Error("unsupported");
    await v.requestPictureInPicture();
  }

  /** Opens the window on the video (no-op when there is none or it is already there). Refusals
   *  (no user gesture, not allowed) are ignored. */
  async enter(): Promise<boolean> {
    if (!this.enabled) return false;
    const video = this.getVideo();
    if (!video) return false;
    if (this.doc.pictureInPictureElement === video) return true;
    try {
      await this.request(video);
      return true;
    } catch {
      return false;
    }
  }

  async exit() {
    if (!this.doc.pictureInPictureElement || typeof this.doc.exitPictureInPicture !== "function") return;
    try {
      await this.doc.exitPictureInPicture();
    } catch {
      // Already closed.
    }
  }

  async toggle() {
    if (this.doc.pictureInPictureElement) await this.exit();
    else await this.enter();
  }

  /** The call screen goes away: the window goes with it. */
  dispose() {
    const wasEnabled = this.enabled;
    this.enabled = false;
    this.unlisten();
    if (wasEnabled && this.current()) void this.exit();
  }
}

/**
 * Picture-in-picture of a call screen. [selector]: the remote video to show (the first match),
 * [enabled]: the call is in progress with that video on screen.
 */
export function usePictureInPicture(selector: string, enabled: boolean) {
  const [supported] = useState(() => pipSupported());
  const [active, setActive] = useState(false);
  const [controller] = useState(() =>
    supported
      ? new PipController(
          document,
          () => document.querySelector<HTMLVideoElement>(selector),
          typeof navigator !== "undefined" ? (navigator.mediaSession as PipMediaSession | undefined) : undefined,
          setActive,
        )
      : null,
  );
  // Every render: the video element may have been replaced.
  useEffect(() => {
    controller?.update(enabled, () => document.querySelector<HTMLVideoElement>(selector));
  });
  useEffect(() => () => controller?.dispose(), [controller]);
  return {
    /** Show the button. */
    available: supported && enabled,
    active,
    toggle: () => void controller?.toggle(),
  };
}
