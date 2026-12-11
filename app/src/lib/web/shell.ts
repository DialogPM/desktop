// Entry of the web client's top-level page (shell.html, served as "/"): starts the core
// (host.ts) and shows the interface (app.html, the desktop's index.html) in a frame.

import { startHost, type CoreHost } from "./host";

(window as Window & { __dialogCore?: CoreHost }).__dialogCore = startHost();

const frame = document.createElement("iframe");
frame.src = import.meta.env.DEV ? "/index.html" : "/app.html";
frame.title = "Dialog";
// Calls (microphone, camera, screen sharing), clipboard, full screen video.
frame.allow = "camera; microphone; display-capture; autoplay; clipboard-read; clipboard-write; fullscreen; screen-wake-lock";
document.body.appendChild(frame);

// The tab shows the interface's title (unread count) and keeps the keyboard focus in it.
frame.addEventListener("load", () => {
  const doc = frame.contentDocument;
  if (!doc) return;
  const sync = () => {
    document.title = doc.title || "Dialog";
  };
  sync();
  new MutationObserver(sync).observe(doc.head, { childList: true, characterData: true, subtree: true });
  frame.contentWindow?.focus();
});
