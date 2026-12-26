import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/react", () => sdk);

/** The module as a build with these settings has it. */
async function build(o: { prod?: boolean; web?: boolean; store?: boolean }) {
  vi.stubEnv("PROD", o.prod ?? true);
  vi.stubEnv("VITE_WEB", o.web ? "1" : "");
  vi.stubGlobal("__STORE_BUILD__", o.store ?? false);
  return import("./sentry");
}

describe("error reports", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("are sent by an ordinary release build", async () => {
    const { reportError } = await build({});
    expect(sdk.init).toHaveBeenCalledOnce();
    reportError(new Error("x"));
    expect(sdk.captureException).toHaveBeenCalledOnce();
  });

  it.each([
    ["the Mac App Store build", { store: true }],
    ["the web client", { web: true }],
    ["a development build", { prod: false }],
  ])("never start in %s", async (_name, o) => {
    const { reportError } = await build(o);
    reportError(new Error("x"));
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  it("are dropped while the proxy is on, and until that is known", async () => {
    const { allowReports } = await build({});
    const { beforeSend } = sdk.init.mock.calls[0][0] as { beforeSend: (e: object) => object | null };
    expect(beforeSend({ message: "x" })).toBeNull();
    allowReports(true);
    expect(beforeSend({ message: "x" })).not.toBeNull();
    allowReports(false);
    expect(beforeSend({ message: "x" })).toBeNull();
  });

  it("carry no home directory paths and no ids", async () => {
    (await build({})).allowReports(true);
    const { beforeSend } = sdk.init.mock.calls[0][0] as { beforeSend: (e: object) => object };
    const id = "3F2504E0-4f89-41d3-9a0c-0305e82c3301";
    const out = beforeSend({
      message: `no conversation ${id}`,
      exception: { values: [{ type: "Error", value: 'open "/Users/ana/My Files/a.png": denied' }, { type: "Error" }] },
    });
    expect(out).toEqual({
      message: "no conversation <id>",
      exception: { values: [{ type: "Error", value: 'open "<path>": denied' }, { type: "Error" }] },
      contexts: {},
    });
  });

  it("leave out what was attached from a thrown object", async () => {
    (await build({})).allowReports(true);
    const { beforeSend } = sdk.init.mock.calls[0][0] as { beforeSend: (e: object) => object };
    const react = { version: "19", componentStack: "at Chat" };
    const out = beforeSend({
      exception: { values: [{ type: "Object", value: "Object captured as exception with keys: text" }] },
      extra: { __serialized__: { text: "secret" }, more: "secret" },
      contexts: { react, trace: { trace_id: "t" }, MyError: { text: "secret" } },
    });
    expect(JSON.stringify(out)).not.toContain("secret");
    expect(out).toMatchObject({ contexts: { react, trace: { trace_id: "t" } } });
    expect(out).not.toHaveProperty("extra");
  });

  it("keep the rest of the text", async () => {
    const { scrubText } = await build({});
    expect(scrubText("C:\\Users\\Ana Pop\\x.db: locked (os error 5)")).toBe("<path>: locked (os error 5)");
    expect(scrubText("file:///home/ana/x.txt")).toBe("file://<path>");
    expect(scrubText("GET https://chat.example/home/feed failed")).toBe("GET https://chat.example/home/feed failed");
    expect(scrubText("undefined is not a function")).toBe("undefined is not a function");
  });
});

describe("what the SDK would send besides errors", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is turned off: breadcrumbs, sessions and client reports", async () => {
    const { DROPPED_INTEGRATIONS } = await build({});
    const options = sdk.init.mock.calls[0][0];
    const kept = options.integrations([{ name: "Breadcrumbs" }, { name: "BrowserSession" }, { name: "GlobalHandlers" }]);
    expect(kept).toEqual([{ name: "GlobalHandlers" }]);
    expect(options.sendClientReports).toBe(false);

    // The names are the SDK's own: if it renames one, the filter would let it through.
    const real = await vi.importActual<typeof import("@sentry/react")>("@sentry/react");
    const names = real.getDefaultIntegrations({}).map((i) => i.name);
    for (const name of DROPPED_INTEGRATIONS) expect(names).toContain(name);
  });
});
