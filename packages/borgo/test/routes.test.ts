import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROUTES_VERSION, formatRoutes, parseRoutesArgv, routeTable, type RoutesInput } from "../src/routes";
import type { Route } from "../src/router";

const Page = () => null;
const layout = { default: Page };
const loadingLayout = { default: Page, loader: async () => ({}) };

function route(pattern: string, file: string, module: Record<string, unknown> = {}, layouts: unknown[] = [layout]): Route {
  return { pattern, file, module: { default: Page, ...module }, layouts } as unknown as Route;
}

function input(over: Partial<RoutesInput> = {}): RoutesInput {
  return {
    routes: [],
    notFound: null,
    pageMiddleware: null,
    layoutFiles: {},
    localePrefixNever: false,
    apiRoutes: null,
    goCover: null,
    preloads: { entry: [], pages: {} },
    assetNames: {},
    clientEntries: {},
    buildMode: null,
    size: () => null,
    ...over,
  };
}

describe("borgo routes: the table", () => {
  test("a page with no opt-in is rendered for each request, and says its file and layouts", () => {
    const report = routeTable(
      input({
        routes: [route("/tasks/:id", "tasks/[id].tsx", { loader: async () => ({}) })],
        layoutFiles: { "tasks/[id].tsx": ["_layout.tsx", "tasks/_layout.tsx"] },
      }),
    );
    expect(report.version).toBe(ROUTES_VERSION);
    expect(report.pages).toHaveLength(1);
    const page = report.pages[0]!;
    expect(page.path).toBe("/tasks/:id");
    expect(page.file).toBe("pages/tasks/[id].tsx");
    expect(page.mode).toBe("ssr");
    expect(page.revalidate).toBeUndefined();
    expect(page.hydrate).toBe(true);
    expect(page.layouts).toEqual(["pages/_layout.tsx", "pages/tasks/_layout.tsx"]);
    expect(page.guards).toEqual([]);
    // dynamic, with a loader and no prerender: `borgo export` leaves it out, and says why
    expect(page.static.exportable).toBe(false);
    expect(page.static.reason).toContain("prerender");
  });

  test("revalidate makes it isr, with its seconds or manual, and its tags", () => {
    const report = routeTable(
      input({
        routes: [
          route("/", "index.tsx", { revalidate: 60, tags: ["tasks"] }),
          route("/about", "about.tsx", { revalidate: "manual" }),
          route("/bad", "bad.tsx", { revalidate: -1 }),
        ],
      }),
    );
    expect(report.pages.map((p) => [p.path, p.mode, p.revalidate])).toEqual([
      ["/", "isr", 60],
      ["/about", "isr", "manual"],
      ["/bad", "ssr", undefined],
    ]);
    expect(report.pages[0]!.tags).toEqual(["tasks"]);
    // an opt-in that is no policy is said, not hidden
    expect(report.pages[2]!.notes.join(" ")).toContain("revalidate");
  });

  test("a page middleware.ts guards names the matcher entry, and is never isr", () => {
    const report = routeTable(
      input({
        routes: [route("/account", "account.tsx", { revalidate: 30 }), route("/open", "open.tsx")],
        pageMiddleware: { middleware: () => undefined, matcher: ["/account"] },
      }),
    );
    const [account, open] = report.pages;
    expect(account!.guards).toEqual([{ file: "middleware.ts", matcher: "/account" }]);
    expect(account!.mode).toBe("ssr");
    expect(account!.notes.join(" ")).toContain("middleware.ts guards it");
    expect(open!.guards).toEqual([]);
    expect(report.middleware.pages).toEqual({ file: "middleware.ts", matcher: ["/account"] });
  });

  test("middleware.ts without a matcher guards every page: matcher null", () => {
    const report = routeTable(input({ routes: [route("/", "index.tsx")], pageMiddleware: { middleware: () => undefined } }));
    expect(report.pages[0]!.guards).toEqual([{ file: "middleware.ts", matcher: null }]);
    expect(report.middleware.pages).toEqual({ file: "middleware.ts", matcher: null });
  });

  test("api/middleware.go's Matcher, as borgogen read it, guards pages and api routes", () => {
    const report = routeTable(
      input({
        routes: [route("/admin/users", "admin/users.tsx"), route("/", "index.tsx")],
        goCover: JSON.stringify({ covers: ["/admin/*", "/api/admin/*"] }),
        apiRoutes: {
          version: 1,
          routes: [
            { method: "GET", path: "/api/admin/stats", pattern: "GET /api/admin/stats", handler: "api.Stats", response: "Stats", query: [], status: [200], session: "required", auth: ["session"] },
            { method: "GET", path: "/api/tasks", pattern: "GET /api/tasks", handler: "api.ListTasks", doc: "ListTasks lists.", response: "Task[]", query: ["before"], status: [200], session: "none", auth: [] },
          ],
        },
      }),
    );
    expect(report.pages[0]!.guards).toEqual([{ file: "api/middleware.go", matcher: "/admin/*" }]);
    expect(report.pages[1]!.guards).toEqual([]);
    expect(report.api).toHaveLength(2);
    expect(report.api![0]).toMatchObject({ method: "GET", path: "/api/admin/stats", handler: "api.Stats", session: "required", guards: [{ file: "api/middleware.go", matcher: "/api/admin/*" }] });
    expect(report.api![1]).toMatchObject({ path: "/api/tasks", session: "none", guards: [], query: ["before"] });
    expect(report.middleware.api).toEqual({ file: "api/middleware.go", matcher: ["/admin/*", "/api/admin/*"] });
  });

  test("api/middleware.go with no Matcher covers every path", () => {
    const report = routeTable(input({ routes: [route("/", "index.tsx")], goCover: JSON.stringify({ covers: "all" }) }));
    expect(report.pages[0]!.guards).toEqual([{ file: "api/middleware.go", matcher: null }]);
    expect(report.middleware.api).toEqual({ file: "api/middleware.go", matcher: null });
  });

  test("no api-routes.json: api is null, which is not an empty api", () => {
    expect(routeTable(input()).api).toBeNull();
    expect(routeTable(input({ apiRoutes: { version: 1, routes: [] } })).api).toEqual([]);
    // a shape this borgo does not know is not read as if it knew it
    expect(routeTable(input({ apiRoutes: { version: 99, routes: [{}] } })).api).toBeNull();
  });

  test("hydrate=false ships no page js; a hydrated page ships the entry, what it imports and its own chunks", () => {
    const sizes: Record<string, { bytes: number; gzip: number }> = {
      "client-aaaa1111.js": { bytes: 1000, gzip: 400 },
      "chunk-react.js": { bytes: 5000, gzip: 2000 },
      "index-bbbb2222.js": { bytes: 300, gzip: 150 },
    };
    const report = routeTable(
      input({
        routes: [route("/", "index.tsx"), route("/legal", "legal.tsx", { hydrate: false }), route("/lazy", "lazy.tsx", { hydrate: "visible" })],
        buildMode: "production",
        assetNames: { "client.js": "client-aaaa1111.js" },
        preloads: { entry: ["chunk-react.js"], pages: { "index.tsx": ["index-bbbb2222.js"] } },
        size: (name) => sizes[name] ?? null,
      }),
    );
    const [home, legal, lazy] = report.pages;
    expect(home!.ships.js).toEqual({
      bytes: 6300,
      gzip: 2550,
      files: [
        { file: "client-aaaa1111.js", bytes: 1000, gzip: 400 },
        { file: "chunk-react.js", bytes: 5000, gzip: 2000 },
        { file: "index-bbbb2222.js", bytes: 300, gzip: 150 },
      ],
    });
    expect(legal!.hydrate).toBe(false);
    expect(legal!.ships.js).toEqual({ bytes: 0, gzip: 0, files: [] });
    expect(lazy!.hydrate).toBe("visible");
    expect(lazy!.ships.js!.bytes).toBe(6000);
  });

  test("a server page with client components ships their script, one without ships none", () => {
    const report = routeTable(
      input({
        routes: [route("/", "index.tsx", { hydrate: false }), route("/still", "still.tsx", { hydrate: false })],
        buildMode: "production",
        boundaries: { "index.tsx": { entry: "b-index-aaaa1111.js", preload: ["chunk-react.js"] } },
        size: (name) => ({ "b-index-aaaa1111.js": { bytes: 900, gzip: 300 }, "chunk-react.js": { bytes: 5000, gzip: 2000 } })[name] ?? null,
      }),
    );
    expect(report.pages.map((page) => [page.ships.js!.gzip, page.ships.js!.files.length])).toEqual([[2300, 2], [0, 0]]);
    const lines = formatRoutes(report);
    expect([lines.find((line) => line.includes("index.tsx")), lines.find((line) => line.includes("still.tsx"))]).toEqual([expect.stringMatching(/2\.2 kB gzip, 2 files$/), expect.stringMatching(/none$/)]);
  });

  test("without a production build on record the bytes are not known: null, never a guess", () => {
    const dev = routeTable(input({ routes: [route("/", "index.tsx")], buildMode: "dev", assetNames: { "client.js": "client.js" } }));
    expect(dev.pages[0]!.ships.js).toBeNull();
    const none = routeTable(input({ routes: [route("/", "index.tsx")] }));
    expect(none.pages[0]!.ships.js).toBeNull();
    expect(none.build.mode).toBeNull();
  });

  test("a page without data is static under borgo export; a layout's loader takes that away", () => {
    const report = routeTable(
      input({
        routes: [route("/", "index.tsx"), route("/framed", "framed.tsx", {}, [loadingLayout]), route("/frozen", "frozen.tsx", { loader: async () => ({}), prerender: true })],
      }),
    );
    expect(report.pages.map((p) => p.static.exportable)).toEqual([true, false, true]);
    expect(report.pages[1]!.static.reason).toContain("layout with a loader");
  });

  test("a localized route carries its language", () => {
    const r = route("/it/chi-siamo", "[lang]/about.tsx");
    (r as unknown as { i18n: unknown }).i18n = { lang: "it", key: "/about" };
    expect(routeTable(input({ routes: [r] })).pages[0]!.lang).toBe("it");
  });

  test("client entries are listed with what each one loads", () => {
    const report = routeTable(
      input({
        buildMode: "production",
        clientEntries: { widget: { js: "widget-cccc3333.js", preload: ["chunk-vue.js"], css: ["widget-dddd4444.css"] } },
        size: (name) => (name === "widget-cccc3333.js" ? { bytes: 10, gzip: 5 } : name === "chunk-vue.js" ? { bytes: 90, gzip: 45 } : null),
      }),
    );
    expect(report.clientEntries).toEqual([
      {
        name: "widget",
        js: "widget-cccc3333.js",
        preload: ["chunk-vue.js"],
        css: ["widget-dddd4444.css"],
        ships: { js: { bytes: 100, gzip: 50, files: [{ file: "widget-cccc3333.js", bytes: 10, gzip: 5 }, { file: "chunk-vue.js", bytes: 90, gzip: 45 }] } },
      },
    ]);
  });

  test("the 404 page is reported beside the pages", () => {
    const report = routeTable(input({ notFound: route("*", "_404.tsx", { hydrate: false }), layoutFiles: { "_404.tsx": ["_layout.tsx"] } }));
    expect(report.notFound).toMatchObject({ file: "pages/_404.tsx", hydrate: false, layouts: ["pages/_layout.tsx"] });
  });
});

describe("borgo routes: what is printed", () => {
  const report = routeTable(
    input({
      routes: [route("/", "index.tsx", { revalidate: 60 }), route("/account", "account.tsx", { hydrate: false, loader: async () => ({}) }), route("/about", "about.tsx")],
      layoutFiles: { "index.tsx": ["_layout.tsx"], "account.tsx": ["_layout.tsx"] },
      pageMiddleware: { middleware: () => undefined, matcher: ["/account"] },
      apiRoutes: { version: 1, routes: [{ method: "POST", path: "/api/tasks", pattern: "POST /api/tasks", handler: "api.CreateTask", file: "api/tasks.go", line: 60, limit: { most: 5, per: "1h0m0s", by: "byAccount" }, response: "Task", query: [], status: [201], session: "required", auth: ["session"] }] },
    }),
  );
  const text = formatRoutes(report, (s) => s).join("\n");

  test("one line per page: address, file, mode, layouts, guard", () => {
    const home = text.split("\n").find((line) => line.includes("pages/index.tsx"))!;
    expect(home).toContain("/ ");
    expect(home).toContain("ISR 60s");
    // a page that asks to be revalidated asks for a server
    expect(home).not.toContain("static");
    expect(text.split("\n").find((line) => line.includes("pages/about.tsx"))!).toContain("SSR, static");
    expect(home).toContain("pages/_layout.tsx");
    const account = text.split("\n").find((line) => line.includes("pages/account.tsx"))!;
    expect(account).toContain("SSR");
    expect(account).toContain("hydrate=false");
    expect(account).toContain("middleware.ts [/account]");
  });

  test("one line per api route: method, address, handler, session", () => {
    const line = text.split("\n").find((l) => l.includes("/api/tasks"))!;
    expect(line).toContain("POST");
    expect(line).toContain("api.CreateTask");
    expect(line).toContain("session required");
  });

  test("an api route says where its handler is written and the limit its directive declares", () => {
    expect(report.api![0]).toMatchObject({ source: { file: "api/tasks.go", line: 60 }, limit: { most: 5, per: "1h0m0s", by: "byAccount" } });
    const line = text.split("\n").find((l) => l.includes("/api/tasks"))!;
    expect(line).toContain("api/tasks.go:60");
    // the window as the directive writes it, and what the count is kept by
    expect(line).toContain("5/1h by byAccount");
  });

  test("the json is the report, and nothing else is on stdout with it", () => {
    const again = JSON.parse(JSON.stringify(report));
    expect(again.version).toBe(1);
    expect(Object.keys(again).sort()).toEqual(["api", "build", "clientEntries", "middleware", "notFound", "packages", "pages", "version"]);
    expect(Object.keys(again.pages[0]).sort()).toEqual(["file", "guards", "hydrate", "layouts", "mode", "notes", "path", "revalidate", "ships", "static", "tags"]);
  });
});

describe("borgo routes: the command line", () => {
  test("--json and nothing unknown", () => {
    expect(parseRoutesArgv([])).toEqual({ ok: true, json: false });
    expect(parseRoutesArgv(["--json"])).toEqual({ ok: true, json: true });
    expect(parseRoutesArgv(["--jsno"])).toEqual({ ok: false, reason: 'unknown option "--jsno"' });
    expect(parseRoutesArgv(["pages"])).toEqual({ ok: false, reason: 'unexpected argument "pages"' });
  });

  test("outside a built app it says what to run, and exits 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-routes-"));
    try {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), "routes", "--json"], { cwd: dir, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect(code).toBe(1);
      // stdout stays parseable for whoever asked for json: the refusal is on stderr
      expect(out).toBe("");
      expect(err).toContain("borgo build");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
