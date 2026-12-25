import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The app's version is the one of the Tauri bundle (what the installers and the stores carry),
// not package.json's: the About screen, crash reports and the update prompt all compare with it.
const pkg = JSON.parse(readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { version: string };

// Tauri-friendly Vite config, see https://v2.tauri.app/start/frontend/vite/
const host = process.env.TAURI_DEV_HOST;

// The web client (`pnpm build:web`, `pnpm dev:web`): the same interface, with the core compiled
// to WebAssembly in a Web Worker (src/lib/web). Its Content-Security-Policy is built here.
const WEB = process.env.VITE_WEB === "1";

/** Origins of the servers the web client may talk to (HTTP API and its WebSocket). */
function serverOrigins(): string[] {
  const list = (process.env.VITE_WEB_SERVERS || process.env.VITE_DEFAULT_SERVER || "https://chat.dialog.pm")
    .split(/[\s,]+/)
    .filter(Boolean);
  const out: string[] = [];
  for (const s of list) {
    const u = new URL(s);
    out.push(u.origin, `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`);
  }
  return out;
}

/** Origins of the media servers of large group calls (VITE_WEB_SFU, comma separated; the
 *  core joins them over HTTP, docs/SFU.md). Media itself goes over WebRTC, which CSP does not
 *  govern. */
function sfuOrigins(): string[] {
  return (process.env.VITE_WEB_SFU || "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((s) => new URL(s).origin);
}

/** The web client's CSP: only this origin's scripts and wasm, only the configured servers. */
export function webCsp(): string {
  const connect = ["'self'", ...serverOrigins(), ...sfuOrigins()];
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob: data:",
    `connect-src ${connect.join(" ")}`,
    "font-src 'self' data:",
    "manifest-src 'self'",
    "object-src 'none'",
    // The page shows the interface in a frame of its own origin (src/lib/web/shell.ts).
    "frame-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Puts the CSP in the page itself too (the server's header, public-web/_headers, adds frame-ancestors). */
function webCspMeta(): Plugin {
  return {
    name: "dialog-web-csp",
    // Only in builds: the dev server needs inline scripts (React refresh).
    apply: "build",
    transformIndexHtml(html) {
      const meta = `<meta http-equiv="Content-Security-Policy" content="${webCsp()}" />`;
      return html.replace("<head>", `<head>\n    ${meta}\n    <link rel="manifest" href="/manifest.webmanifest" />`);
    },
  };
}

/**
 * After a web build: Subresource Integrity on the page's own script and style tags, the
 * server's security headers (`_headers`, the format of Cloudflare Pages and Netlify), and
 * `hashes.txt`, the SHA-256 of every file served, to publish with each release so anyone can
 * check that the site serves exactly the released files.
 */
function webRelease(): Plugin {
  let outDir = "dist-web";
  return {
    name: "dialog-web-release",
    apply: "build",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    async closeBundle() {
      const { createHash } = await import("node:crypto");
      const { readdirSync, readFileSync: read, renameSync, writeFileSync, statSync } = await import("node:fs");
      const { join, relative, resolve } = await import("node:path");
      const root = resolve(fileURLToPath(new URL(".", import.meta.url)), outDir);
      // "/" is the page that holds the core (shell.html); the interface is app.html in its frame.
      renameSync(join(root, "index.html"), join(root, "app.html"));
      renameSync(join(root, "shell.html"), join(root, "index.html"));
      for (const page of ["index.html", "app.html"]) {
        const path = join(root, page);
        const html = read(path, "utf8").replace(
          /<(script|link)([^>]*?)(src|href)="(\/[^"]+\.(?:js|css))"([^>]*)>/g,
          (all, tag: string, pre: string, attr: string, url: string, post: string) => {
            if (/integrity=/.test(all)) return all;
            const sri = createHash("sha384").update(read(join(root, url))).digest("base64");
            const cors = /\bcrossorigin\b/.test(all) ? "" : ' crossorigin="anonymous"';
            return `<${tag}${pre}${attr}="${url}" integrity="sha384-${sri}"${cors}${post}>`;
          },
        );
        writeFileSync(path, html);
      }
      // A 404 page, so that the host answers a missing file with 404 and not with the start
      // page: for a moment after a release, a new script can be asked for before it is there,
      // and the start page served in its place under /assets/ would be cached for a year.
      writeFileSync(
        join(root, "404.html"),
        '<!doctype html>\n<meta charset="utf-8">\n<title>404</title>\n<p>Not found. <a href="/">Dialog</a></p>\n',
      );
      writeFileSync(
        join(root, "_headers"),
        [
          "/*",
          `  Content-Security-Policy: ${webCsp()}; frame-ancestors 'self'`,
          "  Strict-Transport-Security: max-age=31536000; includeSubDomains",
          "  X-Content-Type-Options: nosniff",
          "  Referrer-Policy: no-referrer",
          "  X-Frame-Options: SAMEORIGIN",
          "  Cross-Origin-Opener-Policy: same-origin",
          "  Cross-Origin-Resource-Policy: same-origin",
          "  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=(self)",
          "/index.html",
          "  Cache-Control: no-cache",
          "/app.html",
          "  Cache-Control: no-cache",
          "/",
          "  Cache-Control: no-cache",
          "/assets/*",
          "  Cache-Control: public, max-age=31536000, immutable",
          "",
        ].join("\n"),
      );
      const files: string[] = [];
      const walk = (d: string) => {
        for (const n of readdirSync(d)) {
          const p = join(d, n);
          if (statSync(p).isDirectory()) walk(p);
          else if (n !== "hashes.txt") files.push(p);
        }
      };
      walk(root);
      const lines = files.sort().map((p) => `${createHash("sha256").update(read(p)).digest("hex")}  ${relative(root, p)}`);
      writeFileSync(join(root, "hashes.txt"), lines.join("\n") + "\n");
    },
  };
}

/**
 * Desktop builds: the web client's modules (its worker and the 11 MB wasm core) are replaced
 * by a stub, so that they are neither bundled nor needed (src/lib/ipc.ts loads them only when
 * VITE_WEB=1).
 */
function withoutWebClient(): Plugin {
  const STUB = "\0dialog-no-web-client";
  return {
    name: "dialog-no-web-client",
    enforce: "pre",
    resolveId(id) {
      return /(^|\/)web\/(client|WebGate)(\.tsx?)?$/.test(id) ? STUB : null;
    },
    load(id) {
      if (id !== STUB) return null;
      return "const no = () => Promise.reject(new Error('internal: not the web client'));\nexport const webInvoke = no, webListen = no, startWebCore = no;\nexport const WebGate = () => null;\n";
    },
  };
}

export default defineConfig(() => ({
  plugins: [react(), ...(WEB ? [webCspMeta(), webRelease()] : [withoutWebClient()])],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // The Mac App Store build (scripts/build-mas.sh) sends no crash reports: see src/lib/sentry.ts,
    // and init_sentry in src-tauri/src/lib.rs for the native side.
    __STORE_BUILD__: JSON.stringify(!!process.env.DIALOG_STORE_BUILD),
  },
  // Prevent Vite from obscuring Rust errors.
  clearScreen: false,
  resolve: {
    // The core compiled to WebAssembly (crates/chat-web; `pnpm web:core` generates it).
    alias: { "chat-web-core": fileURLToPath(new URL("./src/lib/web/core/chat_web.js", import.meta.url)) },
  },
  publicDir: WEB ? "public-web" : "public",
  worker: { format: "es" as const },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: WEB
    ? {
        outDir: "dist-web",
        // Workers with ES modules, top-level await, OPFS sync access handles.
        target: "es2022",
        sourcemap: false,
        chunkSizeWarningLimit: 1500,
        // The wasm file is big; never inline anything as data: URLs (the CSP is strict).
        assetsInlineLimit: 0,
        rollupOptions: {
          input: {
            index: fileURLToPath(new URL("./index.html", import.meta.url)),
            shell: fileURLToPath(new URL("./shell.html", import.meta.url)),
          },
        },
      }
    : {
        // Tauri uses Chromium on Windows and WebKit on macOS and Linux.
        target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
        minify: !process.env.TAURI_ENV_DEBUG,
        sourcemap: !!process.env.TAURI_ENV_DEBUG,
        chunkSizeWarningLimit: 1500,
      },
}));
