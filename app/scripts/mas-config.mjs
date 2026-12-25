// The Tauri config overlay of the Mac App Store build, printed as JSON (scripts/build-mas.sh
// passes it with --config). That build sends no crash reports, so its Content-Security-Policy is
// the one of src-tauri/tauri.conf.json without the crash report host. Derived, not copied: the
// two cannot drift apart (src/lib/masConfig.test.ts).

import { readFileSync } from "node:fs";

const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const REPORT_HOST = / https:\/\/[a-z0-9.-]+\.sentry\.io(?=[ ;]|$)/g;

const base = conf.app.security.csp;
const found = base.match(REPORT_HOST)?.length ?? 0;
if (found !== 1) {
  console.error(`mas-config: expected the crash report host once in the CSP, found it ${found} times`);
  process.exit(1);
}
const csp = base.replace(REPORT_HOST, "");
if (/sentry/i.test(csp)) {
  console.error("mas-config: the store CSP still names the crash report service");
  process.exit(1);
}
console.log(JSON.stringify({ app: { security: { csp } } }));
