import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/" });
const { attachDevChannel } = await import("../src/dev-client");
const { reportDevError } = await import("../src/dev-report");
const { inspectorView } = await import("../src/dev-inspect-view");
const kept = (["EventSource", "fetch"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(async () => {
  for (const [name, was] of kept) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  await GlobalRegistrator.unregister();
});

describe("an update of borgo dev is drawn in the page only where the page is the one it was made from", () => {
  let channel!: { onmessage: (event: { data: string }) => void };
  let loaded = 0;
  Object.defineProperty(globalThis, "EventSource", { configurable: true, writable: true, value: class { constructor() { channel = this as never; } close() {} } });
  Object.defineProperty(location, "reload", { configurable: true, value: () => void loaded++ });
  let stamp = Date.now() + 60_000;
  const graph = (id: string, since: string, entry: string) => ({ id, since, entry, frames: "/assets/dev-frames.js?h=1", moved: [], css: "" });
  const told = (over: object) => channel.onmessage({ data: JSON.stringify({ type: "js", files: ["pages/other.tsx"], chunks: {}, stamp: ++stamp, ...over }) });
  beforeEach(() => {
    loaded = 0;
    sessionStorage.clear();
    (window as { __BORGO_BUILD__?: unknown }).__BORGO_BUILD__ = graph("b1", "b0", "e1");
    attachDevChannel({ routes: [], entries: false, current: () => ({ file: "index.tsx" }) as never, seq: () => 0, fetchProps: null as never, show: () => {}, shown: null as never, reframe: () => true });
  });

  test("the next build, with what the page runs by itself as it was: nothing is loaded, one after the other", () => {
    told({ graph: graph("b2", "b1", "e1") });
    told({ graph: graph("b3", "b2", "e1") });
    expect(loaded).toBe(0);
  });
  test("a build the page was not told of came between: loaded", () => {
    told({ graph: graph("b3", "b2", "e1") });
    expect(loaded).toBe(1);
  });
  test("the entry, or where a library is, moved: loaded", () => {
    told({ graph: graph("b2", "b1", "e2") });
    expect(loaded).toBe(1);
  });
  test("a build that says nothing of what it moved: loaded", () => {
    told({});
    expect(loaded).toBe(1);
  });
});

describe("the notice of an error", () => {
  test("says what was thrown, also where the browser's stack does not", () => {
    const shown = (error: unknown) => {
      reportDevError("client", error, "a component threw");
      return document.getElementById("borgo-overlay")!.querySelector("pre")!.textContent;
    };
    // V8's, then Firefox's
    expect(shown({ name: "TypeError", message: "no owner", stack: "TypeError: no owner\n    at Page (a.js:1:1)" })).toBe("TypeError: no owner\n    at Page (a.js:1:1)");
    expect(shown({ name: "TypeError", message: "no owner", stack: "Page@a.js:1:1\n" })).toBe("TypeError: no owner\nPage@a.js:1:1");
    expect(shown("just words")).toBe("just words");
    document.getElementById("borgo-overlay")!.remove();
  });
});

describe("the inspector, drawn", () => {
  const markup = '<img src=x onerror="window.__ran=1"><b>bold</b>';
  const said = {
    version: 1,
    path: "/",
    route: { pattern: markup, file: markup, layouts: [markup] },
    render: { by: "document", status: 200, ms: 1, at: 0, hydrate: "full" },
    cache: { kept: true, seconds: 60, tags: [markup], languages: [markup], query: [markup] },
    api: [{ method: markup, path: markup, query: [markup], status: 200, ms: 1, origin: markup }],
    more: 1,
  };
  const draw = async (answer: () => Response) => {
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: async () => answer() });
    const root = document.createElement("div");
    const view = inspectorView(root, "t", "/__borgo/dev/inspect.json");
    await view.refresh();
    return { root, view };
  };
  test("is text, whatever the app's words are", async () => {
    const { root } = await draw(() => Response.json(said));
    expect(root.textContent).toContain(markup);
    expect(root.querySelectorAll("img, b, script").length).toBe(0);
    expect((window as { __ran?: number }).__ran).toBeUndefined();
  });
  test("refused, it says so in place of what it had drawn, and draws again once answered", async () => {
    let status = 200;
    const { root, view } = await draw(() => Response.json(said, { status }));
    status = 403;
    await view.refresh();
    expect(root.textContent).toContain("borgo dev refused this page");
    expect(root.textContent).not.toContain("bold");
    status = 200;
    await view.refresh();
    expect(root.textContent).toContain("bold");
  });
  test("an address nothing was rendered at is not repeated: its query may be anybody's", async () => {
    const { root } = await draw(() => Response.json({ version: 1, path: "/reset?code=QX7", route: null }));
    expect(root.textContent).toContain("Nothing was rendered");
    expect(root.textContent).not.toContain("QX7");
  });
});
