import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Component, Suspense, createElement } from "react";
import { renderToString } from "react-dom/server";
import { generateManifest, planSlots } from "../src/build";
import { interceptFor, interceptedRoute, loadRoute, makeRouteBoundary, slotProps, type Intercept, type LoaderContext, type Route } from "../src/router";
import { goGuard } from "../src/export";
import { leftOpen, next, resolvePageMiddleware, rewrite } from "../src/page-middleware";
import { formatRoutes, routeTable } from "../src/routes";
import { runPropsRequest } from "../src/util";

const redirect = (to: string) => new Response(null, { status: 303, headers: { Location: to } });

// 2.0: a file of a slot whose name starts with (.) or (..) is shown in the
// slot, over the page one is on, when a client navigation from under the
// layout asks for the page it names. A full load of that address is the page

describe("which page an interceptor names: resolved at build", () => {
  const files = [
    "_layout.tsx",
    "index.tsx",
    "(@modal)/default.tsx",
    "(@modal)/(.)login.tsx",
    "login.tsx",
    "(app)/photos/_layout.tsx",
    "(app)/photos/index.tsx",
    "(app)/photos/[id].tsx",
    "(app)/photos/(@modal)/default.tsx",
    "(app)/photos/(@modal)/(.)[id].tsx",
    "(app)/photos/(@modal)/(..)cart/(deep)/index.tsx",
    "(shop)/cart/index.tsx",
  ];
  const plan = planSlots(files);
  const pages = files.filter((f) => !f.includes("@") && !f.endsWith("_layout.tsx"));

  test("(.) is the layout's own level, (..) one segment of the address up; route groups are no level", () => {
    plan.check(pages);
    expect(plan.intercepts("(app)/photos/index.tsx")).toEqual([
      { layout: 0, slot: "modal", file: "(@modal)/(.)login.tsx", target: "login.tsx" },
      { layout: 1, slot: "modal", file: "(app)/photos/(@modal)/(.)[id].tsx", target: "(app)/photos/[id].tsx" },
      { layout: 1, slot: "modal", file: "(app)/photos/(@modal)/(..)cart/(deep)/index.tsx", target: "(shop)/cart/index.tsx" },
    ]);
    expect(plan.intercepts("index.tsx")).toEqual([{ layout: 0, slot: "modal", file: "(@modal)/(.)login.tsx", target: "login.tsx" }]);
  });

  test("an interceptor is no slot page of a place: the slot still shows its default there", () => {
    expect(plan.of("(app)/photos/[id].tsx")[1]).toEqual({ modal: "(app)/photos/(@modal)/default.tsx" });
  });

  const refused: Array<[string, string[], string]> = [
    ["a target that is no page", ["_layout.tsx", "index.tsx", "(@modal)/default.tsx", "(@modal)/(.)nowhere.tsx"], "pages/(@modal)/(.)nowhere.tsx intercepts /nowhere, and no page of the app has that address"],
    ["above the root", ["_layout.tsx", "index.tsx", "(@modal)/default.tsx", "(@modal)/(..)x.tsx"], "pages/(@modal)/(..)x.tsx: (..) goes above pages/"],
    ["from the root", ["_layout.tsx", "index.tsx", "(@modal)/default.tsx", "(@modal)/(...)x.tsx"], "pages/(@modal)/(...)x.tsx: (...) is not supported - write (..) once per segment of the address to go up"],
    ["a marker that is not first", ["_layout.tsx", "index.tsx", "x.tsx", "(@modal)/default.tsx", "(@modal)/a/(.)x.tsx"], "pages/(@modal)/a/(.)x.tsx: (.) and (..) are the first thing in a slot"],
    ["two interceptors of one page in one slot", ["_layout.tsx", "index.tsx", "x.tsx", "(@modal)/default.tsx", "(@modal)/(.)x.tsx", "(@modal)/(.)(g)/x.tsx"], "are both shown in (@modal) for pages/x.tsx"],
  ];
  for (const [name, given, message] of refused) {
    test(`refused: ${name}`, () => expect(() => planSlots(given).check(given.filter((f) => !f.includes("@") && !f.endsWith("_layout.tsx")))).toThrow(message));
  }
});

const Page = () => null;
const Modal = { default: ({ title }: { title: string }) => createElement("dialog", { open: true }, title) };
const hit: Intercept = { layout: 0, slot: "modal", target: "photos/[id].tsx", module: Modal };
const grid: Route = { pattern: "/photos", file: "photos/index.tsx", module: { default: Page }, layouts: [{ default: Page }], intercepts: [hit] };
const ctx = (url = "http://app.test/photos/7") => ({ params: { id: "7" }, request: new Request(url) }) as unknown as LoaderContext;

describe("an intercepted request", () => {
  test("is one the page being left has an interceptor for, in its own language", () => {
    const photo: Route = { pattern: "/photos/:id", file: "photos/[id].tsx", module: { default: Page }, layouts: [] };
    expect(interceptFor(grid, photo)).toBe(hit);
    expect(interceptFor(grid, { ...photo, file: "about.tsx" })).toBeNull();
    expect(interceptFor(photo, photo)).toBeNull();
    expect(interceptFor(null, photo)).toBeNull();
    expect(interceptFor({ ...grid, fixed: { lang: "it" } }, { ...photo, fixed: { lang: "en" } })).toBeNull();
    expect(interceptFor({ ...grid, fixed: { lang: "it" } }, { ...photo, fixed: { lang: "it" } })).toBe(hit);
  });

  // docs/pages-and-routing.md, "A layout with data": a layout's loader that
  // answers with a Response answers for every page under it. An intercepted
  // request is a request for such a page
  test("a layout's loader of the target is a gate: it runs after that layout's guard, answers when it answers, and its data goes nowhere", async () => {
    const ran: string[] = [];
    const photo: Route = {
      pattern: "/photos/:id",
      file: "photos/[id].tsx",
      module: { default: Page, guard: () => void ran.push("page guard"), loader: async (c) => (ran.push("page loader"), { title: `photo ${c.params.id} of ${c.guarded.user}` }) },
      layouts: [{ default: Page, guard: () => (ran.push("layout guard"), { user: "ada" }), loader: async (c) => (ran.push(`layout loader for ${c.guarded.user}`), { frame: 1 }) }],
      slots: [{ modal: { default: Page, loader: async () => (ran.push("slot loader"), {}) } }],
    };
    expect(await loadRoute(interceptedRoute(photo, hit), ctx())).toEqual({ title: "photo 7 of ada" });
    expect(ran).toEqual(["layout guard", "layout loader for ada", "page guard", "page loader"]);
  });

  test("a layout's loader that turns the visitor away turns the intercepted request away: no loader under it runs", async () => {
    for (const where of ["target", "origin"] as const) {
      const ran: string[] = [];
      const gate = { default: Page, loader: async () => (ran.push("gate"), Response.redirect("http://app.test/login", 302)) };
      const own: Intercept = { layout: 0, slot: "modal", target: "photos/[id].tsx", module: { ...Modal, loader: async () => (ran.push("interceptor loader"), { title: "secret" }) } };
      const from: Route = { pattern: "/grid", file: "grid/index.tsx", module: { default: Page }, layouts: where === "origin" ? [gate] : [{ default: Page }], intercepts: [own] };
      const photo: Route = {
        pattern: "/photos/:id",
        file: "photos/[id].tsx",
        module: { default: Page, loader: async () => (ran.push("page loader"), { title: "secret" }) },
        layouts: where === "target" ? [gate] : [],
      };
      for (const one of [hit, own]) {
        ran.length = 0;
        const answer = await loadRoute(interceptedRoute(photo, one, from), ctx());
        expect(answer).toBeInstanceOf(Response);
        expect((answer as Response).headers.get("Location")).toBe("http://app.test/login");
        expect(ran).toEqual(["gate"]);
      }
    }
  });

  test("a layout's loader that throws fails the intercepted request", async () => {
    const photo: Route = { pattern: "/photos/:id", file: "photos/[id].tsx", module: { default: Page, loader: async () => ({ title: "secret" }) }, layouts: [{ default: Page, loader: async () => { throw new Error("no session store"); } }] };
    await expect(loadRoute(interceptedRoute(photo, hit), ctx())).rejects.toThrow("no session store");
  });

  test("the guards and the loaders of the layouts the interceptor is under run too, each once, outermost first, with the params of the address being left", async () => {
    const ran: string[] = [];
    const root = { default: Page, guard: () => void ran.push("root") };
    const org = {
      default: Page,
      guard: (c: LoaderContext) => (ran.push(`org guard ${(c.params as { org?: string }).org} ${(c.params as { id?: string }).id}`), { member: true }),
      loader: async (c: LoaderContext) => (ran.push(`org loader ${(c.params as { org?: string }).org} ${String((c.guarded as { member?: boolean }).member)}`), {}),
    };
    const plain = { default: Page, loader: async (c: LoaderContext) => (ran.push(`loader without a guard ${(c.params as { org?: string }).org}`), {}) };
    const inner = { default: Page, guard: () => void ran.push("deeper than the slot") };
    const account = { default: Page, guard: (c: LoaderContext) => void ran.push(`account ${(c.params as { id?: string }).id} ${(c.params as { org?: string }).org}`) };
    const own: Intercept = { layout: 2, slot: "modal", target: "account/[id].tsx", module: { ...Modal, loader: async (c) => ({ title: `${String((c.guarded as { member?: boolean }).member)} ${c.params.id} ${(c.params as { org?: string }).org}` }) } };
    const from: Route = { pattern: "/orgs/:org", file: "orgs/[org]/index.tsx", module: { default: Page, guard: () => void ran.push("the page being left") }, layouts: [root, org, plain, inner], intercepts: [own] };
    const target: Route = { pattern: "/account/:id", file: "account/[id].tsx", module: { default: Page }, layouts: [root, account] };
    expect(await loadRoute(interceptedRoute(target, own, from, { org: "acme" }), ctx())).toEqual({ title: "true 7 undefined" });
    expect(ran).toEqual(["root", "org guard acme undefined", "org loader acme true", "loader without a guard acme", "account 7 undefined"]);
  });

  test("an interceptor with a loader of its own gives the props, and the page's loader is still a gate before it", async () => {
    const own: Intercept = { ...hit, module: { ...Modal, loader: async (c) => ({ title: `small ${c.params.id}` }) } };
    let asked = 0;
    const photo: Route = { pattern: "/photos/:id", file: "photos/[id].tsx", module: { default: Page, loader: async () => (asked++, { title: "the page's", more: 1 }) }, layouts: [] };
    expect(await loadRoute(interceptedRoute(photo, own), ctx())).toEqual({ title: "small 7" });
    expect(asked).toBe(1);
    let reached = 0;
    const closed: Route = { ...photo, module: { default: Page, loader: async () => Response.redirect("http://app.test/login", 302) } };
    const answer = await loadRoute(interceptedRoute(closed, { ...hit, module: { ...Modal, loader: async () => (reached++, { title: "secret" }) } }), ctx());
    expect(answer).toBeInstanceOf(Response);
    expect(reached).toBe(0);
  });

  test("a guard of the target that answers leaves the loader unasked", async () => {
    let asked = 0;
    const photo: Route = {
      pattern: "/photos/:id",
      file: "photos/[id].tsx",
      module: { default: Page, loader: async () => (asked++, {}) },
      layouts: [{ default: Page, guard: () => Response.redirect("http://app.test/login", 302) }],
    };
    expect(await loadRoute(interceptedRoute(photo, hit), ctx())).toBeInstanceOf(Response);
    expect(asked).toBe(0);
  });

  test("the answer says which slot of which layout it is for", async () => {
    const photo: Route = { pattern: "/photos/:id", file: "photos/[id].tsx", module: { default: Page }, layouts: [] };
    const sendJson = (_: Request, value: unknown, init?: ResponseInit) => Response.json(value, init);
    const answer = await runPropsRequest(new Request("http://app.test/photos/7?__borgo=props&__borgo_from=%2Fphotos"), photo, { id: "7" }, { runLoader: async () => ({ title: "t" }), sendJson }, { layout: 0, slot: "modal" });
    expect(await answer.json()).toEqual({ props: { title: "t" }, route: "photos/[id].tsx", intercept: { layout: 0, slot: "modal" } });
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
    const plain = await runPropsRequest(new Request("http://app.test/photos/7?__borgo=props"), photo, { id: "7" }, { runLoader: async () => ({ title: "t" }), sendJson });
    expect(await plain.json()).toEqual({ props: { title: "t" }, route: "photos/[id].tsx" });
  });

  test("it is drawn in the slot, in place of the slot's page, with the props it was sent", () => {
    const Boundary = makeRouteBoundary(Component as never, createElement as never);
    const deps = { createElement: createElement as never, Boundary: Boundary as never, Suspense };
    const route = { slots: [{ modal: { default: () => createElement("i", null, "nothing") } }] };
    const plain = slotProps(deps, route, 0, [], 0);
    expect(renderToString(createElement("div", null, plain.modal as never))).toContain("<i>nothing</i>");
    const shown = slotProps(deps, route, 0, [], 0, undefined, { layout: 0, slot: "modal", module: Modal, props: { title: "photo 7" } });
    expect(renderToString(createElement("div", null, shown.modal as never))).toContain("<dialog open=\"\">photo 7</dialog>");
  });
});

describe("borgo build with an interceptor", () => {
  const cwd = process.cwd();
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const page = "export default function P() { return null; }";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-intercept-"));
    await write("pages/index.tsx", page);
    await write("pages/photos/_layout.tsx", "export default function L({ children, modal }) { return [children, modal]; }");
    await write("pages/photos/index.tsx", page);
    await write("pages/photos/[id].tsx", page);
    await write("pages/photos/(@modal)/default.tsx", page);
    await write("pages/photos/(@modal)/(.)[id].tsx", page);
    process.chdir(dir);
    await generateManifest();
  }, 30_000);

  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const text = (path: string) => Bun.file(join(dir, path)).text();

  test("both tables name it on the routes under the layout; no address is added", async () => {
    const manifest = await text(".borgo/routes.gen.tsx");
    expect(manifest).toMatch(/import \* as slot0 from "\.\.\/pages\/photos\/\(@modal\)\/\(\.\)\[id\]";/);
    expect(manifest).toMatch(/pattern: "\/photos", file: "photos\/index\.tsx", module: page\d+, layouts: \[layout0\], slots: \[\{ "modal": slot1 \}\], intercepts: \[\{ layout: 0, slot: "modal", target: "photos\/\[id\]\.tsx", module: slot0 \}\] \}/);
    expect(manifest).toMatch(/pattern: "\/", file: "index\.tsx", module: page\d+, layouts: \[\] \},/);
    expect(manifest).not.toContain('pattern: "/photos/(');
    const client = await text(".borgo/client-routes.gen.ts");
    expect(client).toMatch(/pattern: "\/photos", .*intercepts: \[\{ layout: 0, slot: "modal", target: "photos\/\[id\]\.tsx", module: slot0 \}\]/);
    expect(await text(".borgo/page-routes.d.ts")).not.toContain("(.)");
    expect(manifest).toContain('export const interceptFiles: Record<string, Array<{ layout: number; slot: string; file: string; target: string }>> = {"photos/[id].tsx":[{"layout":0,"slot":"modal","file":"photos/(@modal)/(.)[id].tsx","target":"photos/[id].tsx"}],"photos/index.tsx":[{"layout":0,"slot":"modal","file":"photos/(@modal)/(.)[id].tsx","target":"photos/[id].tsx"}]};');
  });

  test("a page that ships no JavaScript is never reached by a client navigation: its interceptor is refused", async () => {
    await write("pages/photos/[id].tsx", `export const hydrate = false;\n${page}`);
    await expect(generateManifest()).rejects.toThrow("pages/photos/(@modal)/(.)[id].tsx intercepts pages/photos/[id].tsx, which says hydrate = false");
    await write("pages/photos/[id].tsx", page);
    await generateManifest();
  }, 30_000);
});

describe("borgo routes", () => {
  test("says which pages are shown over a page, by slot", () => {
    const report = routeTable({
      routes: [grid],
      notFound: null,
      pageMiddleware: null,
      layoutFiles: { "photos/index.tsx": ["photos/_layout.tsx"] },
      slotFiles: { "photos/index.tsx": [{ modal: "photos/(@modal)/default.tsx" }] },
      interceptFiles: { "photos/index.tsx": [{ layout: 0, slot: "modal", file: "photos/(@modal)/(.)[id].tsx", target: "photos/[id].tsx" }] },
      localePrefixNever: false,
      apiRoutes: null,
      goCover: null,
      preloads: { entry: [], pages: {} },
      assetNames: {},
      clientEntries: {},
      buildMode: null,
      size: () => null,
    });
    expect(report.pages[0]!.intercepts).toEqual([{ layout: "pages/photos/_layout.tsx", slot: "modal", file: "pages/photos/(@modal)/(.)[id].tsx", target: "pages/photos/[id].tsx" }]);
    expect(formatRoutes(report, (s) => s).find((l) => l.includes("pages/photos/index.tsx"))).toContain("pages/photos/_layout.tsx [(@modal)/default.tsx, over it: [id].tsx]");
  });
});

// The interceptor's loader is code of the folder of the page being left.
// What middleware.ts and api/middleware.go put in front of that folder is in
// front of it: a request that only names the folder in __borgo_from has not
// been through either
describe("the page being left is behind middleware.ts and api/middleware.go too", () => {
  const facts = { session: null, locals: {}, country: "" };
  const request = new Request("http://app.test/photos/1?__borgo=props&__borgo_from=%2Fdashboard");
  const url = new URL(request.url);
  const open = (left: string, module: unknown, go: string | null = null) =>
    leftOpen(left, { mw: resolvePageMiddleware(module), goCovers: goGuard(go), request, url, facts });

  test("a matcher that covers it and turns the visitor away: no interception", async () => {
    let asked: string[] = [];
    const mw = { matcher: ["/dashboard/:path*"], middleware: (_: Request, { url, session }: { url: URL; session: unknown }) => (asked.push(url.pathname), session ? next() : redirect("/login")) };
    expect(await open("/dashboard", mw)).toBe(false);
    expect(await open("/dashboard/reports", mw)).toBe(false);
    expect(asked).toEqual(["/dashboard", "/dashboard/reports"]);
    // an address it does not cover is not its business
    asked = [];
    expect(await open("/photos", mw)).toBe(true);
    expect(asked).toEqual([]);
  });

  test("one that lets the request through leaves it open; a rewrite of the address being left does not", async () => {
    expect(await open("/dashboard", { middleware: () => next() })).toBe(true);
    expect(await open("/dashboard", { middleware: () => rewrite("/other") })).toBe(false);
    expect(await open("/dashboard", { middleware: () => new Response("no", { status: 403 }) })).toBe(false);
    expect(await open("/dashboard", null)).toBe(true);
  });

  test("the request it is asked with is that page's visit: its address, a GET, the headers of this one, no query and no body", async () => {
    const seen: unknown[] = [];
    const middleware = (asked: Request, { url }: { url: URL }) => (seen.push([asked.url, url.href, asked.method, asked.headers.get("cookie"), asked.body]), next());
    const posted = new Request("http://app.test/photos/1?__borgo=props", { method: "HEAD", headers: { Cookie: "who=ada" } });
    expect(await leftOpen("/dashboard/a%20b", { mw: resolvePageMiddleware({ middleware }), goCovers: null, request: posted, url: new URL(posted.url), facts })).toBe(true);
    expect(seen).toEqual([["http://app.test/dashboard/a%20b", "http://app.test/dashboard/a%20b", "GET", "who=ada", null]]);
  });

  test("a layout above it is told that address in its request, and one both pages have is asked of both where it reads the request or the params", async () => {
    const ran: string[] = [];
    const path = (c: LoaderContext) => new URL(c.request.url).pathname;
    const root = { default: Page, guard: (c: LoaderContext) => (ran.push(`root ${path(c)}`), path(c).startsWith("/vault") ? redirect("/login") : { root: true }) };
    const blind = { default: Page, guard: () => (ran.push("blind"), { blind: true }) };
    const org = { default: Page, loader: async (c: LoaderContext) => (ran.push(`org ${path(c)} ${c.request.method} ${c.request.headers.get("cookie")}`), {}) };
    const own: Intercept = { layout: 2, slot: "modal", target: "doc.tsx", module: { ...Modal, loader: async (c) => (ran.push("interceptor"), { ...(c.guarded as object) }) } };
    const from: Route = { pattern: "/orgs/:org", file: "orgs/[org].tsx", module: { default: Page }, layouts: [root, blind, org], intercepts: [own] };
    const target: Route = { pattern: "/doc", file: "doc.tsx", module: { default: Page }, layouts: [root, blind] };
    const asked = () => ({ params: {}, request: new Request("http://app.test/doc?__borgo=props", { headers: { Cookie: "a=1" } }) }) as unknown as LoaderContext;
    expect(await loadRoute(interceptedRoute(target, own, from, { org: "acme" }, "/orgs/acme"), asked())).toEqual({ root: true, blind: true });
    expect(ran).toEqual(["root /doc", "root /orgs/acme", "blind", "org /orgs/acme GET a=1", "interceptor"]);
    ran.length = 0;
    expect(await loadRoute(interceptedRoute(target, own, from, { org: "acme" }, "/vault/acme"), asked())).toBeInstanceOf(Response);
    expect(ran).toEqual(["root /doc", "root /vault/acme"]);
  });

  test("so is one with a loader, which is run once where it reads neither, and may put params of its own in place", async () => {
    const ran: string[] = [];
    const layouts = [
      { default: Page, loader: () => (ran.push("blind"), { blind: true }) },
      { default: Page, loader: ({ api: _ }: LoaderContext) => (ran.push("api"), {}) },
      { default: Page, loader: ({ params }: LoaderContext) => (ran.push(`params ${JSON.stringify(params)}`), {}) },
      { default: Page, loader: (c: LoaderContext) => (ran.push(`request ${new URL(c.request.url).pathname}`), new URL(c.request.url).pathname.startsWith("/vault") ? redirect("/login") : {}) },
      { default: Page, loader: (c: LoaderContext) => ((c.params as Record<string, string>).mine = "x", (c as { params: unknown }).params = { put: "own" }, ran.push(`own ${JSON.stringify(c.params)}`), {}) },
      { default: Page, guard: (c: LoaderContext) => ((c as { params: unknown }).params = { put: "own" }, ran.push(`guard ${JSON.stringify(c.params)}`), {}) },
    ] as Route["layouts"];
    const own: Intercept = { layout: 5, slot: "modal", target: "doc/[id].tsx", module: { ...Modal, loader: async () => (ran.push("interceptor"), { small: true }) } };
    const from: Route = { pattern: "/orgs/:org", file: "orgs/[org].tsx", module: { default: Page }, layouts, intercepts: [own] };
    const target: Route = { pattern: "/doc/:id", file: "doc/[id].tsx", module: { default: Page }, layouts };
    const asked = () => ({ params: { id: "7" }, request: new Request("http://app.test/doc/7") }) as unknown as LoaderContext;
    expect(await loadRoute(interceptedRoute(target, own, from, { org: "acme" }, "/orgs/acme"), asked())).toEqual({ small: true });
    expect(ran).toEqual([
      "blind", "api", 'params {"id":"7"}', 'params {"org":"acme"}', "request /doc/7", "request /orgs/acme",
      'own {"put":"own"}', 'own {"put":"own"}', 'guard {"put":"own"}', "interceptor",
    ]);
    ran.length = 0;
    expect(await loadRoute(interceptedRoute(target, own, from, { org: "acme" }, "/vault/acme"), asked())).toBeInstanceOf(Response);
    expect(ran.at(-1)).toBe("request /vault/acme");
  });

  test("an address api/middleware.go covers: no interception, whatever it would have said", async () => {
    expect(await open("/dashboard", null, JSON.stringify({ covers: ["/dashboard/*"] }))).toBe(false);
    expect(await open("/dashboard/x", null, JSON.stringify({ covers: ["/dashboard/*"] }))).toBe(false);
    expect(await open("/photos", null, JSON.stringify({ covers: ["/dashboard/*"] }))).toBe(true);
    // in any spelling of the address: the matcher is written against the decoded one
    for (const spelled of ["/%64ashboard", "/dashboard/", "/dashboard/%78", "/d%61shboard/x/"]) {
      expect([spelled, await open(spelled, null, JSON.stringify({ covers: ["/dashboard/*"] }))]).toEqual([spelled, false]);
    }
    // a middleware borgo cannot read the matcher of may cover every page
    expect(await open("/photos", null, "{}")).toBe(false);
  });

  test("no address, no interception", async () => {
    expect(await open("", null)).toBe(false);
  });
});
