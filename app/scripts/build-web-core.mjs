// Builds crates/chat-web (the client core for the browser) to WebAssembly and generates its
// JavaScript bindings into src/lib/web/core (not committed), imported by the core's Web Worker
// as "chat-web-core" (vite.config.ts).
//
// Needs: the wasm32-unknown-unknown Rust target, wasm-bindgen-cli of the version in Cargo.lock
// (`cargo install wasm-bindgen-cli --version <v> --locked`), and a C compiler that targets
// wasm32 for the bundled SQLite (Homebrew's LLVM on macOS: `brew install llvm`; set CC to
// another one with CC_wasm32_unknown_unknown).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const env = { ...process.env };
if (!env.CC_wasm32_unknown_unknown) {
  for (const dir of ["/opt/homebrew/opt/llvm/bin", "/usr/local/opt/llvm/bin", "/usr/lib/llvm-18/bin", "/usr/lib/llvm-19/bin"]) {
    if (existsSync(`${dir}/clang`)) {
      env.CC_wasm32_unknown_unknown = `${dir}/clang`;
      env.AR_wasm32_unknown_unknown = `${dir}/llvm-ar`;
      break;
    }
  }
}
const debug = process.argv.includes("--debug");
execFileSync(
  "cargo",
  ["build", "-p", "chat-web", "--target", "wasm32-unknown-unknown", ...(debug ? [] : ["--release"])],
  { stdio: "inherit", env, cwd: root },
);
const targetDir = resolve(root, process.env.CARGO_TARGET_DIR || "target");
const wasm = resolve(targetDir, `wasm32-unknown-unknown/${debug ? "debug" : "release"}/chat_web.wasm`);

// The CLI must match the wasm-bindgen crate exactly.
const lock = readFileSync(resolve(root, "Cargo.lock"), "utf8");
const want = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock)?.[1];
const have = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ").pop();
if (want && have !== want) {
  console.error(`wasm-bindgen ${have} does not match the crate (${want}): cargo install wasm-bindgen-cli --version ${want} --locked`);
  process.exit(1);
}
const out = fileURLToPath(new URL("../src/lib/web/core", import.meta.url));
mkdirSync(out, { recursive: true });
execFileSync("wasm-bindgen", ["--target", "web", "--no-typescript", "--out-dir", out, wasm], { stdio: "inherit" });
console.log(`web core: ${out}`);
