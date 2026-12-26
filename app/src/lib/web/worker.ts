// The core's Web Worker (web client): loads crates/chat-web (chat-core compiled to
// WebAssembly) and runs every command of backend.ts in it. Keys, the Signal sessions and the
// decrypted messages exist only in this worker and in the encrypted store on the Origin
// Private File System; the page gets what the desktop's webview gets from the native core.
//
// One tab at a time: the store's files are opened exclusively. The worker takes a Web Lock
// first; a second tab is told so instead of corrupting the store.

import init, { forget_picked, invoke, put_picked, save_target, start, take_saved } from "chat-web-core";
import type { WorkerReply, WorkerRequest } from "./protocol";

// The worker's global scope (typed by hand: the app is compiled with the DOM library).
const scope = self as unknown as {
  postMessage(m: WorkerReply, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
};

const LOCK = "dialog-core-store";
/** Commands that write a file for the user to a save token (then offered as a download). */
const SAVES = new Set(["save_attachment", "export_conversation", "recording_export"]);
const saveNames = new Map<string, string>();

function reply(m: WorkerReply, transfer: Transferable[] = []) {
  scope.postMessage(m, transfer);
}

function errorText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

let ready: Promise<boolean> | null = null;

function startCore(server: string): Promise<boolean> {
  ready ??= new Promise<boolean>((resolve) => {
    void navigator.locks
      .request(LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          reply({ type: "failed", kind: "other_tab", detail: "Dialog is already open in another tab or window" });
          resolve(false);
          return;
        }
        try {
          await init();
          await start(server, "web", (event, payload) => reply({ type: "event", event, payload: JSON.parse(payload) as unknown }));
        } catch (e) {
          reply({ type: "failed", kind: "storage", detail: errorText(e) });
          resolve(false);
          return;
        }
        reply({ type: "started" });
        resolve(true);
        // Held for the life of the worker (the tab): released when it closes.
        await new Promise(() => undefined);
      })
      .catch((e: unknown) => {
        reply({ type: "failed", kind: "unsupported", detail: errorText(e) });
        resolve(false);
      });
  });
  return ready;
}

async function handle(m: Exclude<WorkerRequest, { type: "start" }>): Promise<{ value: unknown; transfer?: Transferable[] }> {
  if (!(await ready)) throw "internal: the core is not running";
  switch (m.type) {
    case "invoke": {
      const out = (await invoke(m.cmd, m.req == null ? "" : JSON.stringify(m.req))) as string;
      if (SAVES.has(m.cmd)) {
        const token = (m.req as { dest_path?: string } | null)?.dest_path;
        const data = token ? take_saved(token) : undefined;
        if (token && data) {
          const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
          reply({ type: "download", name: saveNames.get(token) ?? "file", data: buf }, [buf]);
          saveNames.delete(token);
        }
      }
      return { value: out };
    }
    case "read_media": {
      const bytes = (await invoke("read_media", JSON.stringify({ path: m.path }))) as Uint8Array;
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return { value: buf, transfer: [buf] };
    }
    case "put_picked":
      return { value: put_picked(m.name, new Uint8Array(m.data)) };
    case "forget_picked":
      return { value: forget_picked() };
    case "save_target": {
      const token = save_target(m.name);
      saveNames.set(token, m.name.split(/[\\/]/).pop() || "file");
      return { value: token };
    }
  }
  throw "internal: unknown request";
}

scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  if (m.type === "start") {
    void startCore(m.server);
    return;
  }
  handle(m).then(
    ({ value, transfer }) => reply({ type: "result", id: m.id, ok: true, value }, transfer ?? []),
    (err: unknown) => reply({ type: "result", id: m.id, ok: false, error: errorText(err) }),
  );
};
