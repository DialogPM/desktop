// Messages between the page (client.ts) and the core's Web Worker (worker.ts).

export type WorkerRequest =
  | { type: "start"; server: string }
  | { type: "invoke"; id: number; cmd: string; req: unknown }
  | { type: "read_media"; id: number; path: string }
  | { type: "put_picked"; id: number; name: string; data: ArrayBuffer }
  | { type: "forget_picked"; id: number }
  | { type: "save_target"; id: number; name: string };

export type WorkerReply =
  | { type: "started" }
  | { type: "failed"; kind: "other_tab" | "storage" | "unsupported"; detail: string }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: string }
  | { type: "event"; event: string; payload: unknown }
  | { type: "download"; name: string; data: ArrayBuffer };
