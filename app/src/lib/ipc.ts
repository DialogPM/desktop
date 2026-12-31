// The transport to the core: Tauri's IPC in the desktop app, or the core compiled to
// WebAssembly running in a Web Worker in the web client (lib/web, `pnpm build:web`). Both take
// the same commands and emit the same events; backend.ts and the other modules that talk to the
// native side import `invoke` and `listen` from here instead of @tauri-apps/api.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";

/** The web client build (VITE_WEB=1): the core runs in the browser, no Tauri. */
export const IS_WEB = import.meta.env.VITE_WEB === "1";

type WebModule = typeof import("./web/client");
let web: Promise<WebModule> | null = null;
const loadWeb = (): Promise<WebModule> => (web ??= import("./web/client"));

export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (IS_WEB) return loadWeb().then((m) => m.webInvoke<T>(cmd, args));
  return tauriInvoke<T>(cmd, args);
}

/** A command that takes raw bytes as its body, and the rest of what it needs in headers. The
 *  desktop app only: the web client's core has none. */
export function invokeBytes<T>(cmd: string, bytes: Uint8Array, headers: Record<string, string>): Promise<T> {
  return tauriInvoke<T>(cmd, bytes, { headers });
}

export function listen<T>(event: string, handler: (e: { payload: T }) => void): Promise<UnlistenFn> {
  if (IS_WEB) return loadWeb().then((m) => m.webListen<T>(event, (payload) => handler({ payload })));
  return tauriListen<T>(event, handler);
}

export type { UnlistenFn };
