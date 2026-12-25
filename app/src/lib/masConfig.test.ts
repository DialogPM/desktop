// The Mac App Store build's Content-Security-Policy (scripts/mas-config.mjs).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const APP = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(resolve(APP, path), "utf8");

const directives = (csp: string) => new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]));

it("the store build allows all that the others do, except the crash report host", () => {
  const base = (JSON.parse(read("src-tauri/tauri.conf.json")) as { app: { security: { csp: string } } }).app.security.csp;
  const overlay = JSON.parse(execFileSync(process.execPath, [resolve(APP, "scripts/mas-config.mjs")], { encoding: "utf8" })) as unknown;
  const csp = (overlay as { app: { security: { csp: string } } }).app.security.csp;
  // Nothing else of the app's configuration is overridden.
  expect(overlay).toEqual({ app: { security: { csp } } });

  const host = `https://${/DSN = "https:\/\/\w+@([a-z0-9.-]+)\//.exec(read("src/lib/sentry.ts"))![1]}`;
  const expected = directives(base);
  expect(expected.get("connect-src")).toContain(host);
  expected.set("connect-src", expected.get("connect-src")!.filter((s) => s !== host));
  expect(directives(csp)).toEqual(expected);
  expect(csp).not.toMatch(/sentry/i);
});

it("the store build script passes it to tauri", () => {
  const sh = read("../scripts/build-mas.sh");
  expect(sh).toContain('node scripts/mas-config.mjs >"$MAS_CONFIG"');
  expect(sh).toMatch(/^pnpm tauri build .*--config "\$MAS_CONFIG"/m);
});
