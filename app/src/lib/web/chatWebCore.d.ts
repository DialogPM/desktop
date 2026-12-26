// Types of the core compiled to WebAssembly (crates/chat-web, generated into lib/web/core by
// `pnpm web:core`); "chat-web-core" is an alias of lib/web/core/chat_web.js (vite.config.ts).
declare module "chat-web-core" {
  /** Loads and instantiates the wasm module (from its own URL by default). */
  export default function init(module_or_path?: { module_or_path: RequestInfo | URL | Response | BufferSource | WebAssembly.Module | Promise<Response> }): Promise<unknown>;
  export function start(default_server_url: string, platform: string, on_event: (event: string, payload: string) => void): Promise<void>;
  /** JSON text, or the bytes for `read_media`. Rejects with "<code>: <message>". */
  export function invoke(cmd: string, req: string): Promise<string | Uint8Array>;
  export function put_picked(name: string, data: Uint8Array): string;
  /** Deletes the picked files (one being read by a command: when that command is over). */
  export function forget_picked(): void;
  export function save_target(default_name: string): string;
  export function take_saved(token: string): Uint8Array | undefined;
}
