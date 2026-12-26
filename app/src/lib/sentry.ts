// Error reporting (Sentry) for release builds. Only errors and their stack traces are sent:
// no breadcrumbs (console output and UI events could contain message text), no IP address,
// no user or device name. Message contents, keys and contacts never reach it.

import * as Sentry from "@sentry/react";

const DSN = "https://4f8a30c181936139f3975d9ffe193254@o667654.ingest.us.sentry.io/4512205459750912";

// Not in the web client: it sends no crash reports (and its CSP allows no other host). Not in the
// Mac App Store build either: its privacy manifest says that it collects nothing.
const ENABLED = import.meta.env.PROD && import.meta.env.VITE_WEB !== "1" && !__STORE_BUILD__;

// A path in someone's home directory holds their user name and often a file's name. File names may
// have spaces, so a path goes on until a quote, a colon, a bracket or the end of the line.
const HOME_PATH = /(^|[^\w.])(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]+)[^"'`“”:()<>|\r\n]+/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** An error's text without local paths and without the ids of accounts, chats and messages. */
export function scrubText(text: string): string {
  return text.replace(HOME_PATH, "$1<path>").replace(UUID, "<id>");
}

/** Default integrations that send more than an error: what led to it, and that the app was opened. */
export const DROPPED_INTEGRATIONS = ["Breadcrumbs", "BrowserSession"];

let allowed = false;

/** With the user's proxy on, nothing connects around it: reports, which the webview would send
 *  directly, are dropped. So they are until the setting is known. */
export function allowReports(on: boolean) {
  allowed = on;
}

if (ENABLED) {
  Sentry.init({
    dsn: DSN,
    release: `dialog-desktop@${__APP_VERSION__}`,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    // No breadcrumbs, and no sessions: the SDK would report each start of the app apart from errors.
    integrations: (defaults) => defaults.filter((i) => !DROPPED_INTEGRATIONS.includes(i.name)),
    // Nor its counts of the events it dropped.
    sendClientReports: false,
    maxBreadcrumbs: 0,
    beforeSend(event) {
      if (!allowed) return null;
      delete event.user;
      delete event.server_name;
      if (event.request) event.request = { url: event.request.url?.split(/[?#]/)[0] };
      // A thrown value that is not an Error is attached whole by the SDK (extra.__serialized__).
      delete event.extra;
      // Of the contexts only what is meant to be sent: React's version and component names.
      const { react, trace } = event.contexts ?? {};
      event.contexts = { ...(react && { react }), ...(trace && { trace }) };
      if (event.message) event.message = scrubText(event.message);
      for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubText(ex.value);
      return event;
    },
  });
}

export function reportError(error: unknown, componentStack?: string | null) {
  if (!ENABLED) return;
  Sentry.captureException(error, componentStack ? { contexts: { react: { componentStack } } } : undefined);
}
