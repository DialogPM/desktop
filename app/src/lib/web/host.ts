// The web client's top-level page (shell.html): it owns the core's Web Worker, like the
// desktop's native process owns the core, and shows the interface in a same-origin frame.
// The interface reloads itself after a profile switch (lib/profiles.ts); only the frame
// reloads, the core (and the profile just opened with its password) stays.
//
// The frame reaches the core through `window.parent.__dialogCore` (lib/web/client.ts). Values
// crossing between the two documents are JSON text, ArrayBuffers and plain strings.

import type { WorkerReply, WorkerRequest } from "./protocol";

/** The server new accounts use unless the user picks another (`VITE_DEFAULT_SERVER`). */
const DEFAULT_SERVER: string =
  import.meta.env.VITE_DEFAULT_SERVER || (import.meta.env.DEV ? "http://localhost:8080" : "https://chat.dialog.pm");

export type StartProblem = "other_tab" | "storage" | "unsupported";

/** What the frame uses (window.__dialogCore). */
export interface CoreHost {
  /** Resolves when the core runs; rejects with a StartProblem. */
  ready: Promise<void>;
  problem(): { kind: StartProblem; detail: string } | null;
  /** A core command: `req` as JSON text (or ""); the result as JSON text. */
  invoke(cmd: string, req: string): Promise<string>;
  readMedia(path: string): Promise<ArrayBuffer>;
  putPicked(name: string, data: ArrayBuffer): Promise<string>;
  saveTarget(name: string): Promise<string>;
  /** Deletes the picked files from the core's store, where they wait in the clear. */
  forgetPicked(): void;
  /** Events as (name, payload JSON text). */
  listen(handler: (event: string, payload: string) => void): () => void;
}

type Call = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

export function startHost(): CoreHost {
  let worker: Worker | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  const handlers = new Set<(event: string, payload: string) => void>();
  let problem: { kind: StartProblem; detail: string } | null = null;

  const request = <T>(msg: Call, transfer: Transferable[] = []): Promise<T> => {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker?.postMessage({ ...msg, id } as WorkerRequest, transfer);
    });
  };

  const download = (data: ArrayBuffer, name: string) => {
    const url = URL.createObjectURL(new Blob([data]));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const ready = new Promise<void>((resolve, reject) => {
    const fail = (kind: StartProblem, detail: string) => {
      problem = { kind, detail };
      reject(new Error(`${kind}: ${detail}`));
    };
    if (typeof Worker === "undefined" || !navigator.storage?.getDirectory || !navigator.locks) {
      fail("unsupported", "this browser lacks Web Workers, the Origin Private File System or Web Locks");
      return;
    }
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "dialog-core" });
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      const m = e.data;
      switch (m.type) {
        case "started":
          resolve();
          return;
        case "failed":
          fail(m.kind, m.detail);
          return;
        case "result": {
          const p = pending.get(m.id);
          if (!p) return;
          pending.delete(m.id);
          if (m.ok) p.resolve(m.value);
          else p.reject(m.error);
          return;
        }
        case "event": {
          const text = JSON.stringify(m.payload);
          handlers.forEach((h) => h(m.event, text));
          return;
        }
        case "download":
          download(m.data, m.name);
          return;
      }
    };
    worker.onerror = (e) => fail("storage", e.message || "the core could not be loaded");
    worker.postMessage({ type: "start", server: DEFAULT_SERVER } satisfies WorkerRequest);
    // Ask the browser to keep the store when space runs low (best effort).
    void navigator.storage.persist?.().catch(() => undefined);
  });
  ready.catch(() => undefined);

  const forgetPicked = () => {
    // Before the core runs nothing was picked.
    ready.then(
      () => void request({ type: "forget_picked" }).catch(() => undefined),
      () => undefined,
    );
  };

  return {
    ready,
    problem: () => problem,
    invoke: (cmd, req) => request<string>({ type: "invoke", cmd, req: req ? (JSON.parse(req) as unknown) : null }),
    readMedia: (path) => request<ArrayBuffer>({ type: "read_media", path }),
    putPicked: (name, data) => request<string>({ type: "put_picked", name, data }, [data]),
    forgetPicked,
    saveTarget: (name) => request<string>({ type: "save_target", name }),
    listen(h) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
  };
}
