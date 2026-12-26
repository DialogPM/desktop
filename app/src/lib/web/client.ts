// The web client's side of lib/ipc.ts, in the interface's frame: core commands go to the core
// held by the top-level page (host.ts), and the commands the desktop's native shell answers
// (app/src-tauri: file dialogs, media, notifications, badge, updater) are answered here.

import type { CoreHost, StartProblem } from "./host";

export type { StartProblem };

function host(): CoreHost {
  const h = (window.parent as Window & { __dialogCore?: CoreHost }).__dialogCore;
  if (!h || window.parent === window) throw new Error("internal: the web client must run inside its page (shell.html)");
  return h;
}

export function startWebCore(): Promise<void> {
  try {
    return host().ready;
  } catch (e) {
    return Promise.reject(e);
  }
}

export function startProblem(): { kind: StartProblem; detail: string } | null {
  try {
    return host().problem();
  } catch {
    return { kind: "unsupported", detail: "the page was opened without its frame" };
  }
}

/** Deletes the picked files, which wait in the core's store in the clear until they are used. */
export function forgetPicked(): void {
  host().forgetPicked();
}

function pickFiles(multiple: boolean, extensions: string[] | null): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    if (extensions?.length) input.accept = extensions.map((e) => `.${e}`).join(",");
    input.style.display = "none";
    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => finish([]));
    document.body.appendChild(input);
    input.click();
  });
}

async function nativeCommand(cmd: string, args: Record<string, unknown>): Promise<{ handled: boolean; value?: unknown }> {
  switch (cmd) {
    case "pick_files": {
      // The browser's file chooser; the bytes go into the core's file store, the UI gets
      // tokens (as from the desktop's native dialog, src-tauri/src/picked.rs).
      const files = await pickFiles(!!args.multiple, (args.extensions as string[] | null) ?? null);
      const out = [];
      for (const f of files) {
        const path = await host().putPicked(f.name, await f.arrayBuffer());
        out.push({ path, name: f.name, size: f.size });
      }
      return { handled: true, value: out };
    }
    case "pick_save_path":
      // No save dialog on the web: the file is offered as a download once written.
      return { handled: true, value: await host().saveTarget(String(args.defaultName ?? "file")) };
    case "read_media":
      return { handled: true, value: await host().readMedia(String(args.path ?? "")) };
    case "notify_permission":
      // The UI then uses the Notifications API itself (platform.ts).
      return { handled: true, value: "plugin" };
    case "set_unread_badge": {
      const n = Number(args.count) || 0;
      const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
      if (n > 0) void nav.setAppBadge?.(n).catch(() => undefined);
      else void nav.clearAppBadge?.().catch(() => undefined);
      return { handled: true };
    }
    case "update_status":
    case "update_check":
      // The page itself is the update: a reload gets the deployed version.
      return { handled: true, value: { enabled: false, available: null } };
    case "update_install":
      throw "forbidden: the web version updates when the page is reloaded";
    case "take_launch_link":
      return { handled: true, value: null };
    case "ui_log":
    case "play_sound":
    case "stop_sound":
    case "call_attention":
      return { handled: true };
    case "voice_mask": {
      const out = await host().invoke("voice_mask", JSON.stringify({ data_base64: args.dataBase64 }));
      return { handled: true, value: (JSON.parse(out) as { data_base64: string }).data_base64 };
    }
    default:
      return { handled: false };
  }
}

/** lib/ipc.ts `invoke` for the web client. */
export async function webInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  await startWebCore();
  const a = args ?? {};
  const native = await nativeCommand(cmd, a);
  if (native.handled) return native.value as T;
  const out = await host().invoke(cmd, a.req === undefined || a.req === null ? "" : JSON.stringify(a.req));
  return (out === "" ? undefined : JSON.parse(out)) as T;
}

type Handler = (payload: unknown) => void;
const listeners = new Map<string, Set<Handler>>();
let subscribed = false;

/** lib/ipc.ts `listen` for the web client. */
export async function webListen<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  if (!subscribed) {
    subscribed = true;
    const stop = host().listen((name, payload) => {
      const set = listeners.get(name);
      if (!set?.size) return;
      const value = JSON.parse(payload) as unknown;
      set.forEach((h) => {
        try {
          h(value);
        } catch (e) {
          console.error(`event ${name}`, e);
        }
      });
    });
    // The frame reloads after a profile switch: stop receiving into this document then.
    window.addEventListener("pagehide", stop);
  }
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  const h = handler as Handler;
  set.add(h);
  return () => set.delete(h);
}
