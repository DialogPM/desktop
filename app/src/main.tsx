import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "@mantine/dropzone/styles.css";
import "leaflet/dist/leaflet.css";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/figtree";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import { allowReports } from "./lib/sentry";
import "./lib/consoleBridge";
import "./lib/appearance";
import "./lib/screenProtection";
import "./styles/index.css";
import "./i18n";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CrashBoundary } from "./components/CrashBoundary";
import { Root } from "./Root";
import { api } from "./lib/api";
import { IS_WEB } from "./lib/ipc";
import { installCopyGuard } from "./lib/clipboard";

// Drops are accepted only by explicit drop zones (attachments, QR image) and, for text, by
// text fields: anything else dropped on the window (a file, a link) would make the webview
// navigate to it.
function dropAllowed(e: DragEvent): boolean {
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(".mantine-Dropzone-root, [data-dropzone]")) return true;
  const files = e.dataTransfer?.types.includes("Files") ?? false;
  return !files && !!target?.closest("input, textarea, [contenteditable]:not([contenteditable='false'])");
}
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (dropAllowed(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  });
}

// Text copied out of the app is marked to stay out of clipboard history and sync (lib/clipboard.ts).
installCopyGuard();

// Error reports leave only while no proxy is set (lib/sentry.ts).
if (!IS_WEB) api.proxyGet().then((s) => allowReports(!s.enabled), () => undefined);

const root = createRoot(document.getElementById("root")!);
if (IS_WEB && window.parent === window) {
  // The interface was opened outside its page (lib/web/shell.ts): go to the page.
  window.location.replace("/");
} else if (IS_WEB) {
  // Web client: the core starts first (lib/web/WebGate.tsx).
  void import("./lib/web/WebGate").then(({ WebGate }) =>
    root.render(
      <StrictMode>
        <CrashBoundary>
          <WebGate>
            <Root />
          </WebGate>
        </CrashBoundary>
      </StrictMode>,
    ),
  );
} else {
  root.render(
    <StrictMode>
      <CrashBoundary>
        <Root />
      </CrashBoundary>
    </StrictMode>,
  );
}
