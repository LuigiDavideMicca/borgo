import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Component, Suspense, createElement } from "react";
import { renderToString } from "react-dom/server";
import { generateManifest, planSlots } from "../src/build";
import { interceptFor, interceptedRoute, loadRoute, makeRouteBoundary, slotProps, type Intercept, type LoaderContext, type Route } from "../src/router";
import { formatRoutes, routeTable } from "../src/routes";
import { runPropsRequest } from "../src/util";

// 2.0: a file of a slot whose name starts with (.) or (..) is shown in the
// slot, over the page one is on, when a client navigation from under the
// layout asks for the page it names. A full load of that address is the page

describe("which page an interceptor names: resolved at build", () => {
  const files = [
    "_layout.tsx",
    "index.tsx",
    "@modal/default.tsx",
    "@modal/(.)login.tsx",
    "login.tsx",
    "(app)/photos/_layout.tsx",
    "(app)/photos/index.tsx",
    "(app)/photos/[id].tsx",
    "(app)/photos/@modal/default.tsx",
    "(app)/photos/@modal/(.)[id].tsx",
    "(app)/photos/@modal/(..)cart/(deep)/index.tsx",
    "(shop)/cart/index.tsx",
  ];
  const plan = planSlots(files);
  const pages = files.filter((f) => !f.includes("@") && !f.endsWith("_layout.tsx"));

  test("(.) is the layout's own level, (..) one segment of the address up; route groups are no level", () => {
    plan.check(pages);
    expect(plan.intercepts("(app)/photos/index.tsx")).toEqual([
      { layout: 0, slot: "modal", file: "@modal/(.)login.tsx", target: "login.tsx" },
      { layout: 1, slot: "modal", file: "(app)/photos/@modal/(.)[id].tsx", target: "(app)/photos/[id].tsx" },
      { layout: 1, slot: "modal", file: "(app)/photos/@modal/(..)cart/(deep)/index.tsx", target: "(shop)/cart/index.tsx" },
    ]);
    expect(plan.intercepts("index.tsx")).toEqual([{ layout: 0, slot: "modal", file: "@modal/(.)login.tsx", target: "login.tsx" }]);
  });

  test("an interceptor is no slot page of a place: the slot still shows its default there", () => {
    expect(plan.of("(app)/photos/[id].tsx")[1]).toEqual({ modal: "(app)/photos/@modal/default.tsx" });
  });

  const refused: Array<[string, string[], string]> = [
    ["a target that is no page", ["_layout.tsx", "index.tsx", "@modal/default.tsx", "@modal/(.)nowhere.tsx"], "pages/@modal/(.)nowhere.tsx intercepts /nowhere, and no page of the app has that address"],
    ["above the root", ["_layout.tsx", "index.tsx", "@modal/default.tsx", "@modal/(..)x.tsx"], "pages/@modal/(..)x.tsx: (..) goes above pages/"],
    ["from the root", ["_layout.tsx", "index.tsx", "@modal/default.tsx", "@modal/(...)x.tsx"], "pages/@modal/(...)x.tsx: (...) is not supported - write (..) once per segment of the address to go up"],
    ["a marker that is not first", ["_layout.tsx", "index.tsx", "x.tsx", "@modal/default.tsx", "@modal/a/(.)x.tsx"], "pages/@modal/a/(.)x.tsx: (.) and (..) are the first thing in a slot"],
    ["two interceptors of one page in one slot", ["_layout.tsx", "index.tsx", "x.tsx", "@modal/default.tsx", "@modal/(.)x.tsx", "@modal/(.)(g)/x.tsx"], "are both shown in @modal for pages/x.tsx"],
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

  test("runs the target's guards, then one loader: the page's, and no layout's or slot's", async () => {
    const ran: string[] = [];
    const photo: Route = {
      pattern: "/photos/:id",
      file: "photos/[id].tsx",
      module: { default: Page, guard: () => void ran.push("page guard"), loader: async (c) => (ran.push("page loader"), { title: `photo ${c.params.id} of ${c.guarded.user}` }) },
      layouts: [{ default: Page, guard: () => (ran.push("layout guard"), { user: "ada" }), loader: async () => (ran.push("layout loader"), {}) }],
      slots: [{ modal: { default: Page, loader: async () => (ran.push("slot loader"), {}) } }],
    };
    expect(await loadRoute(interceptedRoute(photo, hit), ctx())).toEqual({ title: "photo 7 of ada" });
    expect(ran).toEqual(["layout guard", "page guard", "page loader"]);
  });

  test("the guards of the layouts the interceptor is under run too, each once, outermost first", async () => {
    const ran: string[] = [];
    const root = { default: Page, guard: () => void ran.push("root") };
    const photos = { default: Page, guard: () => (ran.push("photos"), { member: true }), loader: async () => (ran.push("photos loader"), {}) };
    const inner = { default: Page, guard: () => void ran.push("deeper than the slot") };
    const account = { default: Page, guard: () => void ran.push("account") };
    const own: Intercept = { layout: 1, slot: "modal", target: "account/index.tsx", module: { ...Modal, loader: async (c) => ({ title: String((c.guarded as { member?: boolean }).member) }) } };
    const from: Route = { pattern: "/photos/x", file: "photos/x/index.tsx", module: { default: Page, guard: () => void ran.push("the page being left") }, layouts: [root, photos, inner], intercepts: [own] };
    const target: Route = { pattern: "/account", file: "account/index.tsx", module: { default: Page }, layouts: [root, account] };
    expect(await loadRoute(interceptedRoute(target, own, from), ctx())).toEqual({ title: "true" });
    expect(ran).toEqual(["root", "photos", "account"]);
  });

  test("an interceptor with a loader of its own is asked in the page's place", async () => {
    const own: Intercept = { ...hit, module: { ...Modal, loader: async (c) => ({ title: `small ${c.params.id}` }) } };
    let asked = 0;
    const photo: Route = { pattern: "/photos/:id", file: "photos/[id].tsx", module: { default: Page, loader: async () => (asked++, {}) }, layouts: [] };
    expect(await loadRoute(interceptedRoute(photo, own), ctx())).toEqual({ title: "small 7" });
    expect(asked).toBe(0);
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
    await write("pages/photos/@modal/default.tsx", page);
    await write("pages/photos/@modal/(.)[id].tsx", page);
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
    expect(manifest).toMatch(/import \* as slot0 from "\.\.\/pages\/photos\/@modal\/\(\.\)\[id\]";/);
    expect(manifest).toMatch(/pattern: "\/photos", file: "photos\/index\.tsx", module: page\d+, layouts: \[layout0\], slots: \[\{ "modal": slot1 \}\], intercepts: \[\{ layout: 0, slot: "modal", target: "photos\/\[id\]\.tsx", module: slot0 \}\] \}/);
    expect(manifest).toMatch(/pattern: "\/", file: "index\.tsx", module: page\d+, layouts: \[\] \},/);
    expect(manifest).not.toContain('pattern: "/photos/(');
    const client = await text(".borgo/client-routes.gen.ts");
    expect(client).toMatch(/pattern: "\/photos", .*intercepts: \[\{ layout: 0, slot: "modal", target: "photos\/\[id\]\.tsx", module: slot0 \}\]/);
    expect(await text(".borgo/page-routes.d.ts")).not.toContain("(.)");
    expect(manifest).toContain('export const interceptFiles: Record<string, Array<{ layout: number; slot: string; file: string; target: string }>> = {"photos/[id].tsx":[{"layout":0,"slot":"modal","file":"photos/@modal/(.)[id].tsx","target":"photos/[id].tsx"}],"photos/index.tsx":[{"layout":0,"slot":"modal","file":"photos/@modal/(.)[id].tsx","target":"photos/[id].tsx"}]};');
  });

  test("a page that ships no JavaScript is never reached by a client navigation: its interceptor is refused", async () => {
    await write("pages/photos/[id].tsx", `export const hydrate = false;\n${page}`);
    await expect(generateManifest()).rejects.toThrow("pages/photos/@modal/(.)[id].tsx intercepts pages/photos/[id].tsx, which says hydrate = false");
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
      slotFiles: { "photos/index.tsx": [{ modal: "photos/@modal/default.tsx" }] },
      interceptFiles: { "photos/index.tsx": [{ layout: 0, slot: "modal", file: "photos/@modal/(.)[id].tsx", target: "photos/[id].tsx" }] },
      localePrefixNever: false,
      apiRoutes: null,
      goCover: null,
      preloads: { entry: [], pages: {} },
      assetNames: {},
      clientEntries: {},
      buildMode: null,
      size: () => null,
    });
    expect(report.pages[0]!.intercepts).toEqual([{ layout: "pages/photos/_layout.tsx", slot: "modal", file: "pages/photos/@modal/(.)[id].tsx", target: "pages/photos/[id].tsx" }]);
    expect(formatRoutes(report, (s) => s).find((l) => l.includes("pages/photos/index.tsx"))).toContain("pages/photos/_layout.tsx (@modal: default.tsx, over it: [id].tsx)");
  });
});
