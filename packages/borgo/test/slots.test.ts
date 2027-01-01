import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Component, Suspense, createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { generateManifest, planSlots, slotLookalikes } from "../src/build";
import { checkSlots, isFailure, type DoctorEnv } from "../src/doctor";
import { erroredRender, planExport } from "../src/export";
import { LAYOUT_DATA, SLOT_DATA, SLOT_ERROR, SLOT_FOLDER, filePathToPattern, isSlotFolder, slotFolder, slotFolderName, slotFailureOf, loadRoute, makeRouteBoundary, resolveHead, slotProps, splitLayoutData, type LoaderContext, type Route, type SlotModule } from "../src/router";
import { formatRoutes, routeTable } from "../src/routes";
import { routeLoaders } from "../src/util";

// 2.0: a folder (@name)/ beside a _layout.tsx is a slot of that layout: a prop
// of it, beside children, holding the slot page chosen for the route at build

describe("which slot page a route shows: chosen at build, by one rule", () => {
  const files = [
    "_layout.tsx",
    "index.tsx",
    "(@notice)/default.tsx",
    "dashboard/_layout.tsx",
    "dashboard/index.tsx",
    "dashboard/reports.tsx",
    "dashboard/(wide)/board/[id].tsx",
    "dashboard/(@activity)/index.tsx",
    "dashboard/(@activity)/default.tsx",
    "dashboard/(@activity)/board/[id].tsx",
    "dashboard/(@team)/default.tsx",
    "dashboard/(@team)/(any)/reports.tsx",
    "_404.tsx",
  ];
  const plan = planSlots(files);

  test("the file at the page's own place under the layout, route groups left out of both sides", () => {
    expect(plan.of("dashboard/index.tsx")).toEqual([{ notice: "(@notice)/default.tsx" }, { activity: "dashboard/(@activity)/index.tsx", team: "dashboard/(@team)/default.tsx" }]);
    expect(plan.of("dashboard/(wide)/board/[id].tsx")[1]).toEqual({ activity: "dashboard/(@activity)/board/[id].tsx", team: "dashboard/(@team)/default.tsx" });
    expect(plan.of("dashboard/reports.tsx")[1]).toEqual({ activity: "dashboard/(@activity)/default.tsx", team: "dashboard/(@team)/(any)/reports.tsx" });
  });

  test("else default.tsx; a route of a layout without slots has none; the 404 page shows the defaults", () => {
    expect(plan.of("index.tsx")).toEqual([{ notice: "(@notice)/default.tsx" }]);
    expect(plan.of("_404.tsx")).toEqual([{ notice: "(@notice)/default.tsx" }]);
    expect(planSlots(["_layout.tsx", "index.tsx"]).of("index.tsx")).toEqual([{}]);
    expect(planSlots(["index.tsx"]).of("index.tsx")).toEqual([]);
  });

  test("the files of a slot are no pages", () => {
    expect(plan.isSlotFile("dashboard/(@activity)/index.tsx")).toBe(true);
    expect(plan.isSlotFile("dashboard/index.tsx")).toBe(false);
    // a file is a page, whatever its name: only a folder is a slot
    expect(plan.isSlotFile("@me.tsx")).toBe(false);
  });

  const refused: Array<[string, string[], string]> = [
    ["no page for the route and no default.tsx", ["_layout.tsx", "index.tsx", "about.tsx", "(@side)/index.tsx"], "pages/(@side)/ has no page for pages/about.tsx and no default.tsx - add one of the two"],
    ["a slot beside no layout", ["index.tsx", "x/(@side)/default.tsx"], "pages/x/(@side)/ is a slot of pages/x/_layout.tsx, and there is no such file"],
    ["a slot named children", ["_layout.tsx", "index.tsx", "(@children)/default.tsx"], "pages/(@children)/: a slot is a prop of its layout, and children is the page"],
    ["a name that is no prop", ["_layout.tsx", "index.tsx", "(@my-slot)/default.tsx"], "pages/(@my-slot)/: a slot is a prop of its layout, named by the folder - letters, digits and _"],
    ["a name of nothing", ["_layout.tsx", "index.tsx", "(@)/default.tsx"], "pages/(@)/: a slot is a prop of its layout, named by the folder - letters, digits and _"],
    ["a name with a space", ["_layout.tsx", "index.tsx", "(@ side)/default.tsx"], "pages/(@ side)/: a slot is a prop of its layout, named by the folder - letters, digits and _"],
    ["a slot in a group beside no layout", ["_layout.tsx", "index.tsx", "(app)/(@side)/default.tsx"], "pages/(app)/(@side)/ is a slot of pages/(app)/_layout.tsx, and there is no such file"],
    ["a layout inside a slot", ["_layout.tsx", "index.tsx", "(@side)/default.tsx", "(@side)/_layout.tsx"], "pages/(@side)/_layout.tsx: a slot holds no layout"],
    ["a slot inside a slot", ["_layout.tsx", "index.tsx", "(@side)/default.tsx", "(@side)/(@deep)/default.tsx"], "pages/(@side)/(@deep)/default.tsx: a slot holds no slot of its own"],
    ["two files of one place", ["_layout.tsx", "index.tsx", "(@side)/default.tsx", "(@side)/(a)/index.tsx", "(@side)/(b)/index.tsx"], "pages/(@side)/(a)/index.tsx and pages/(@side)/(b)/index.tsx are both the (@side) of one page"],
  ];
  for (const [name, given, message] of refused) {
    test(`refused: ${name}`, () => expect(() => planSlots(given).check(given.filter((f) => !f.includes("@") && !f.split("/").pop()!.startsWith("_layout")))).toThrow(message));
  }

  // /@luigi is an address of a profile: a folder that starts with @ is a folder like any other, as in 1.x
  test("a folder that starts with @ is no slot: its pages are pages, beside a layout or not", () => {
    const files = ["_layout.tsx", "index.tsx", "@luigi/index.tsx", "@luigi/posts/[id].tsx", "(app)/@team/index.tsx", "[lang]/@me/index.tsx"];
    const plan = planSlots(files);
    for (const file of files) expect([file, plan.isSlotFile(file)]).toEqual([file, false]);
    expect(() => plan.check(files.filter((f) => f !== "_layout.tsx"))).not.toThrow();
    expect(plan.of("@luigi/index.tsx")).toEqual([{}]);
    expect(filePathToPattern("@luigi/index.tsx")).toBe("/@luigi");
    expect(filePathToPattern("@luigi/posts/[id].tsx")).toBe("/@luigi/posts/:id");
    expect(filePathToPattern("(app)/@team/index.tsx")).toBe("/@team");
  });

  // a slot written as Next.js writes it, @modal/, is a folder of an address
  // here, and no name can be refused: /@luigi is a page. What only a slot holds
  // gives it away - an interceptor stops the build, a default.tsx is said
  test("a slot spelled without its parentheses: an interceptor in it stops the build, and names the folder to rename", () => {
    const refused: Array<[string[], string]> = [
      [
        ["photos/_layout.tsx", "photos/index.tsx", "photos/[id].tsx", "photos/@modal/default.tsx", "photos/@modal/(.)[id].tsx"],
        "pages/photos/@modal/(.)[id].tsx: (.) and (..) are read in a slot, and pages/photos/@modal/ is a folder of the address /photos/@modal - a slot's folder is in parentheses: rename it to pages/photos/(@modal)/ [BORGO_E4006]",
      ],
      [
        ["(app)/photos/index.tsx", "account/index.tsx", "(app)/photos/@modal/(..)account/index.tsx"],
        "pages/(app)/photos/@modal/(..)account/index.tsx: (.) and (..) are read in a slot, and pages/(app)/photos/@modal/ is a folder of the address /photos/@modal - a slot's folder is in parentheses: rename it to pages/(app)/photos/(@modal)/ [BORGO_E4006]",
      ],
    ];
    for (const [given, message] of refused) expect(() => planSlots(given).check(given.filter((f) => !f.includes("@") && !f.endsWith("_layout.tsx")))).toThrow(message);
    // a group inside it is a group, and a name that is no prop's is nobody's slot
    for (const given of [["index.tsx", "@luigi/(wide)/index.tsx"], ["index.tsx", "@my-handle/(.)x.tsx"], ["index.tsx", "@/(.)x.tsx"]]) expect(() => planSlots(given).check(["index.tsx"])).not.toThrow();
  });

  test("a slot spelled without its parentheses: a default.tsx in it, beside a layout, is said - and is a page still", () => {
    const files = ["dashboard/_layout.tsx", "dashboard/index.tsx", "dashboard/@team/default.tsx", "dashboard/(wide)/@feed/default.tsx", "@luigi/index.tsx", "@luigi/default.tsx", "dashboard/@me/index.tsx", "dashboard/(@side)/default.tsx"];
    expect(slotLookalikes(files)).toEqual([
      "pages/dashboard/@team/default.tsx is the page of /dashboard/@team/default: a folder that starts with @ is a segment of the address. If a slot of pages/dashboard/_layout.tsx is meant, name the folder pages/dashboard/(@team)/",
    ]);
    expect(planSlots(files).isSlotFile("dashboard/@team/default.tsx")).toBe(false);
    expect(slotLookalikes(["_layout.tsx", "index.tsx", "@luigi/index.tsx", "@me.tsx", "(@side)/default.tsx"])).toEqual([]);
  });

  test("a slot beside no layout is told what the folder is, and how to spell a folder of an address", () => {
    let message = "";
    try {
      planSlots(["x/(@side)/index.tsx", "index.tsx"]).check(["index.tsx"]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("a folder of pages/ named (@name) is a slot of the layout beside it, and no part of an address");
    expect(message).toContain("For pages at /x/@side/..., name the folder @side, without the parentheses");
    expect(message).toContain("[BORGO_E4005]");
  });

  test("a slot in a group is the slot of the group's layout, and a group in a slot is no part of a place", () => {
    const files = ["(app)/_layout.tsx", "(app)/board/index.tsx", "(app)/board/list.tsx", "(app)/(@side)/default.tsx", "(app)/(@side)/(wide)/board/index.tsx", "index.tsx"];
    const plan = planSlots(files);
    expect(() => plan.check(["(app)/board/index.tsx", "(app)/board/list.tsx", "index.tsx"])).not.toThrow();
    expect(plan.of("(app)/board/index.tsx")).toEqual([{ side: "(app)/(@side)/(wide)/board/index.tsx" }]);
    expect(plan.of("(app)/board/list.tsx")).toEqual([{ side: "(app)/(@side)/default.tsx" }]);
    expect(plan.of("index.tsx")).toEqual([]);
  });

  test("under pages/[lang]/ a slot is the slot of that layout, for every language", () => {
    const files = ["[lang]/_layout.tsx", "[lang]/index.tsx", "[lang]/about.tsx", "[lang]/(@modal)/default.tsx", "[lang]/(@modal)/(.)about.tsx"];
    const plan = planSlots(files);
    expect(() => plan.check(["[lang]/index.tsx", "[lang]/about.tsx"])).not.toThrow();
    expect(plan.of("[lang]/index.tsx")).toEqual([{ modal: "[lang]/(@modal)/default.tsx" }]);
    expect(plan.intercepts("[lang]/index.tsx")).toEqual([{ layout: 0, slot: "modal", file: "[lang]/(@modal)/(.)about.tsx", target: "[lang]/about.tsx" }]);
  });
});

const Page = () => null;
const ctx = () => ({ params: {}, request: new Request("http://app.test/dashboard") }) as unknown as LoaderContext;
const slotted = (page: Route["module"], layouts: Route["layouts"], slots: Route["slots"]): Route => ({ pattern: "/dashboard", file: "dashboard/index.tsx", module: page, layouts, slots });

describe("a slot's data", () => {
  test("its loader runs with the route's, and what it returns rides beside the page's props, per layout", async () => {
    const route = slotted(
      { default: Page, loader: async () => ({ title: "t" }) },
      [{ default: Page }, { default: Page, loader: async () => ({ frame: 1 }) }],
      [{ notice: { default: Page } }, { activity: { default: Page, loader: async (c) => ({ items: [c.guarded.user ?? "nobody"] }) }, team: { default: Page } }],
    );
    const loaded = (await loadRoute(route, ctx())) as Record<string, unknown>;
    expect(loaded).toEqual({ title: "t", [LAYOUT_DATA]: [null, { frame: 1 }], [SLOT_DATA]: [{}, { activity: { items: ["nobody"] } }] });
    const split = splitLayoutData(loaded);
    expect(split.page).toEqual({ title: "t" });
    expect(split.slots).toEqual([{}, { activity: { items: ["nobody"] } }]);
    // the page's head is told the page's props, not the slots'
    let seen: unknown;
    resolveHead({ default: Page, head: (props: unknown) => ((seen = props), {}) }, loaded);
    expect(seen).toEqual({ title: "t" });
  });

  test("a route whose slots have no loader carries nothing more than it did", async () => {
    const route = slotted({ default: Page, loader: async () => ({ title: "t" }) }, [{ default: Page }], [{ notice: { default: Page } }]);
    expect(await loadRoute(route, ctx())).toEqual({ title: "t" });
  });

  test("after the guards, like every loader: a guard that answers leaves the slot unasked", async () => {
    let asked = 0;
    const route = slotted({ default: Page }, [{ default: Page, guard: () => new Response(null, { status: 403 }) }], [{ side: { default: Page, loader: async () => (asked++, {}) } }]);
    expect(await loadRoute(route, ctx())).toBeInstanceOf(Response);
    expect(asked).toBe(0);
    const open = slotted({ default: Page }, [{ default: Page, guard: () => ({ user: "ada" }) }], [{ side: { default: Page, loader: async (c) => ({ who: c.guarded.user }) } }]);
    expect(await loadRoute(open, ctx())).toEqual({ [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ side: { who: "ada" } }] });
  });

  test("a slot that fails is the slot's failure: the page and the other slots are loaded, and the error is told", async () => {
    const told: Array<[string, string]> = [];
    const route = slotted(
      { default: Page, loader: async () => ({ title: "t" }) },
      [{ default: Page }],
      [{ feed: { default: Page, loader: async () => { throw new Error("feed down"); } }, team: { default: Page, loader: async () => ({ n: 3 }) } }],
    );
    const loaded = await loadRoute(route, ctx(), { onSlotError: (error, slot) => told.push([(error as Error).message, slot]) });
    expect(loaded).toEqual({ title: "t", [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ feed: { [SLOT_ERROR]: true }, team: { n: 3 } }] });
    expect(told).toEqual([["feed down", "(@feed)"]]);
  });

  test("a slot does not answer for the page: a Response from its loader is its failure, said", async () => {
    const told: string[] = [];
    const route = slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: (async () => Response.redirect("http://x/away", 302)) as never } }]);
    const loaded = await loadRoute(route, ctx(), { onSlotError: (error) => told.push((error as Error).message) });
    expect(loaded).toEqual({ [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ side: { [SLOT_ERROR]: true } }] });
    expect(told[0]).toContain("the loader of the slot (@side) of pages/dashboard/index.tsx returned a Response: a slot's loader returns props");
  });

  test("a layout's loader that returns a key named as one of its slots is refused", async () => {
    const route = slotted({ default: Page }, [{ default: Page, loader: async () => ({ side: "mine" }) }], [{ side: { default: Page } }]);
    await expect(loadRoute(route, ctx())).rejects.toThrow('a layout\'s loader of pages/dashboard/index.tsx returned "side", which is the name of its slot (@side)');
  });

  test("the error page drawn bare has no slots", async () => {
    const route = slotted({ default: Page }, [{ default: Page, loader: async () => { throw new Error("frame down"); } }], [{ side: { default: Page, loader: async () => ({ a: 1 }) } }]);
    expect(await loadRoute(route, ctx(), { bare: true })).toEqual({ [LAYOUT_DATA]: false });
  });

  test("the wiring runs loadRoute for a route whose only loader is a slot's, and reports its failure", async () => {
    const warned: string[] = [];
    const wired = routeLoaders({ apiUrl: "", serverError: null, apiFor: () => ({}) as never, sessionFor: () => null, localsFor: () => ({}), warn: (line) => warned.push(line) });
    const route = slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: async () => ({ n: 1 }) } }]);
    expect(await wired.runLoader(new Request("http://app.test/dashboard"), route, {})).toEqual({ [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ side: { n: 1 } }] });
    const failing = slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: async () => { throw new Error("boom"); } } }]);
    await wired.runLoader(new Request("http://app.test/dashboard"), failing, {});
    expect(warned.join("\n")).toContain("the slot (@side) of pages/dashboard/index.tsx failed to load: boom");
  });

  // a document with a slot that failed is a 200: whoever keeps documents for
  // everybody - the front's page cache, borgo export - has to be told
  test("a slot that failed marks the request: the render is not one to keep", async () => {
    const wired = routeLoaders({ apiUrl: "", serverError: null, apiFor: () => ({}) as never, sessionFor: () => null, localsFor: () => ({}), warn: () => {} });
    const failing = slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: async () => { throw new Error("boom"); } } }]);
    const req = new Request("http://app.test/dashboard");
    expect(slotFailureOf(req)).toBeNull();
    await wired.runLoader(req, failing, {});
    expect(slotFailureOf(req)).toBe("the slot (@side) failed to load");
    const fine = new Request("http://app.test/dashboard");
    await wired.runLoader(fine, slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: async () => ({}) } }]), {});
    expect(slotFailureOf(fine)).toBeNull();
  });

  test("the render service says so on a shared render and on an export's, and the export refuses the page", async () => {
    const server = await Bun.file(new URL("../src/server.ts", import.meta.url)).text();
    expect(server).toContain("const keeps = shared || req.headers.get(STRICT_RENDER_HEADER) === \"1\";");
    expect(server).toContain("const slot = slotFailureOf(req);");
    expect(erroredRender(new Headers())).toBeNull();
    expect(erroredRender(new Headers({ "X-Borgo-Render-Errored": "the slot (@side) failed to load" }))).toBe("rendered with a failure (the slot (@side) failed to load): a page is not exported as it failed");
    const exporter = await Bun.file(new URL("../src/export.ts", import.meta.url)).text();
    expect(exporter.match(/erroredRender\(res\.headers\)/g)?.length).toBe(2);
    expect(exporter).toContain("[STRICT_RENDER_HEADER]: \"1\",");
  });

  test("borgo export freezes a page with a slot loader only when the page says prerender", () => {
    const route = slotted({ default: Page }, [{ default: Page }], [{ side: { default: Page, loader: async () => ({}) } }]);
    expect(planExport([route]).skipped[0]!.reason).toContain("a slot with a loader");
    expect(planExport([{ ...route, module: { default: Page, prerender: true } }]).plans).toHaveLength(1);
  });
});

describe("what the layout is given", () => {
  const Boundary = makeRouteBoundary(Component as never, createElement as never);
  const deps = { createElement: createElement as never, Boundary: Boundary as never, Suspense };
  const Layout = ({ children, side, top }: { children: ReactNode; side: ReactNode; top?: ReactNode }) =>
    createElement("div", null, createElement("header", null, top), createElement("main", null, children), createElement("aside", null, side));
  const Side: SlotModule = { default: ({ n }: { n: number }) => createElement("p", null, `side ${n}`) };
  const html = (route: Route, props: Record<string, unknown>) => {
    const { page, layouts, slots } = splitLayoutData(props);
    let element: ReactNode = createElement(route.module.default, page);
    for (let i = route.layouts.length - 1; i >= 0; i--) {
      element = createElement(route.layouts[i]!.default, { ...(layouts[i] ?? {}), ...slotProps(deps, route, i, slots, 0) }, element);
    }
    return renderToString(element);
  };
  const page = { default: () => createElement("h1", null, "page") };

  test("each slot is a prop of its layout, named as its folder, rendered with its data", () => {
    const route = slotted(page, [{ default: Layout as never }], [{ side: Side, top: { default: () => createElement("b", null, "top") } }]);
    const out = html(route, { [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ side: { n: 7 } }] });
    expect(out).toContain("<b>top</b>");
    expect(out).toContain("<main><h1>page</h1></main>");
    expect(out).toContain("<p>side 7</p>");
  });

  test("a slot that failed to load shows its ErrorBoundary export, or a plain notice, and the page stands", () => {
    const withOwn = slotted(page, [{ default: Layout as never }], [{ side: { ...Side, ErrorBoundary: () => createElement("p", null, "the feed is resting") } }]);
    const failed = { [LAYOUT_DATA]: [null], [SLOT_DATA]: [{ side: { [SLOT_ERROR]: true } }] };
    expect(html(withOwn, failed)).toContain("<p>the feed is resting</p>");
    expect(html(withOwn, failed)).toContain("<h1>page</h1>");
    const plain = html(slotted(page, [{ default: Layout as never }], [{ side: Side }]), failed);
    expect(plain).toContain("data-borgo-slot-error");
    expect(plain).toContain("<h1>page</h1>");
  });

  test("a layout without slots is given nothing more", () => {
    expect(slotProps(deps, slotted(page, [{ default: Layout as never }], undefined), 0, [], 0)).toEqual({});
  });
});

describe("borgo build with slots", () => {
  const cwd = process.cwd();
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const page = "export default function P() { return null; }";
  const layout = "export default function L({ children }) { return children; }";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-slots-"));
    await write("pages/index.tsx", page);
    await write("pages/dashboard/_layout.tsx", layout);
    await write("pages/dashboard/index.tsx", page);
    await write("pages/dashboard/reports.tsx", page);
    await write("pages/dashboard/static.tsx", `export const hydrate = false;\n${page}`);
    await write("pages/dashboard/(@activity)/index.tsx", `export const loader = async () => ({});\n${page}`);
    await write("pages/dashboard/(@activity)/default.tsx", page);
    process.chdir(dir);
    await generateManifest();
  }, 30_000);

  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const text = (path: string) => Bun.file(join(dir, path)).text();

  test("no address is added, and each route names the slot page it shows", async () => {
    const manifest = await text(".borgo/routes.gen.tsx");
    expect(manifest).toContain('import * as slot0 from "../pages/dashboard/(@activity)/default";');
    expect(manifest).toContain('import * as slot1 from "../pages/dashboard/(@activity)/index";');
    expect(manifest).toMatch(/\{ pattern: "\/dashboard", file: "dashboard\/index\.tsx", module: page\d+, layouts: \[layout0\], slots: \[\{ "activity": slot1 \}\] \}/);
    expect(manifest).toMatch(/\{ pattern: "\/dashboard\/reports", file: "dashboard\/reports\.tsx", module: page\d+, layouts: \[layout0\], slots: \[\{ "activity": slot0 \}\] \}/);
    // a route with no slot is written as it always was
    expect(manifest).toMatch(/\{ pattern: "\/", file: "index\.tsx", module: page\d+, layouts: \[\] \},/);
    expect(manifest).not.toContain("(@activity)\"");
    expect(manifest).not.toContain('pattern: "/dashboard/(@');
    expect(manifest).not.toContain('pattern: "/dashboard/@');
    expect(manifest).toContain('export const slotFiles: Record<string, Array<Record<string, string>>> = {"dashboard/index.tsx":[{"activity":"dashboard/(@activity)/index.tsx"}],"dashboard/reports.tsx":[{"activity":"dashboard/(@activity)/default.tsx"}],"dashboard/static.tsx":[{"activity":"dashboard/(@activity)/default.tsx"}]};');
    const types = await text(".borgo/page-routes.d.ts");
    expect(types).not.toContain("@");
  });

  test("the browser's table has them for the pages it hydrates", async () => {
    const client = await text(".borgo/client-routes.gen.ts");
    expect(client).toContain('import * as slot1 from "../pages/dashboard/(@activity)/index";');
    expect(client).toMatch(/pattern: "\/dashboard", file: "dashboard\/index\.tsx", hydrate: true, load: \(\) => import\("\.\.\/pages\/dashboard\/index"\), layouts: \[layout0\], slots: \[\{ "activity": slot1 \}\] \}/);
    expect(client).not.toContain("dashboard/static");
  });

  test("an export that belongs to a page is refused in a slot page, by name", async () => {
    await write("pages/dashboard/(@activity)/default.tsx", `export const revalidate = 60;\n${page}`);
    await expect(generateManifest()).rejects.toThrow("pages/dashboard/(@activity)/default.tsx exports revalidate: a slot is part of the page it is shown with");
    await write("pages/dashboard/(@activity)/default.tsx", page);
  }, 30_000);

  test("a route the slot has no page for, with no default.tsx, stops the build", async () => {
    rmSync(join(dir, "pages/dashboard/(@activity)/default.tsx"));
    await expect(generateManifest()).rejects.toThrow("pages/dashboard/(@activity)/ has no page for pages/dashboard/reports.tsx and no default.tsx");
    await write("pages/dashboard/(@activity)/default.tsx", page);
    await generateManifest();
  }, 30_000);
});

describe("borgo routes", () => {
  test("names the slots of each layout beside it", () => {
    const report = routeTable({
      routes: [slotted({ default: Page }, [{ default: Page }], [{ activity: { default: Page } }])],
      notFound: null,
      pageMiddleware: null,
      layoutFiles: { "dashboard/index.tsx": ["dashboard/_layout.tsx"] },
      slotFiles: { "dashboard/index.tsx": [{ activity: "dashboard/(@activity)/index.tsx" }] },
      localePrefixNever: false,
      apiRoutes: null,
      goCover: null,
      preloads: { entry: [], pages: {} },
      assetNames: {},
      clientEntries: {},
      buildMode: null,
      size: () => null,
    });
    expect(report.pages[0]!.slots).toEqual([{ layout: "pages/dashboard/_layout.tsx", name: "activity", file: "pages/dashboard/(@activity)/index.tsx" }]);
    expect(formatRoutes(report, (s) => s).find((l) => l.includes("pages/dashboard/index.tsx"))).toContain("pages/dashboard/_layout.tsx [(@activity)/index.tsx]");
  });
});

describe("borgo doctor", () => {
  const env = (files: string[]) => ({ exists: (path: string) => path === "pages", listTree: () => files }) as unknown as DoctorEnv;

  test("names the folders that are slots since 2.0, as a note", () => {
    const check = checkSlots(env(["_layout.tsx", "index.tsx", "@luigi/index.tsx", "dashboard/(@activity)/default.tsx", "(app)/(@side)/default.tsx"]))!;
    expect(check.name).toBe("slots");
    expect(isFailure(check)).toBe(false);
    expect(check.detail).toBe(
      "pages/(app)/(@side)/ and pages/dashboard/(@activity)/ are slots: since 2.0 a folder of pages/ named (@name) is a prop of the layout beside it and no part of an address - /(@side) is no page",
    );
  });

  test("says nothing in an app without one", () => {
    expect(checkSlots(env(["index.tsx", "@me.tsx", "@luigi/index.tsx", "(@me).tsx"]))).toBeNull();
  });
});

// How a slot's folder is spelled is one decision, taken twice: "@name" is also
// how an address of a handle is written (/@ada), so the folder is "(@name)" -
// in parentheses, as every folder that is no part of an address. Everything
// that reads or writes the spelling asks router.ts
describe("the spelling of a slot's folder", () => {
  test("is said in one place, and read and written through it", () => {
    expect(SLOT_FOLDER).toEqual({ before: "(@", after: ")" });
    expect([isSlotFolder("(@modal)"), isSlotFolder("modal"), isSlotFolder("(modal)"), isSlotFolder("[id]")]).toEqual([true, false, false, false]);
    // a handle, a name with parentheses inside or after it, an interceptor's marker: none is a slot
    for (const folder of ["@modal", "@", "(@a)(b)", "(@a(b))", "(@a)x", "x(@a)", "(.)@a", "(..)", "((@a))"]) expect([folder, isSlotFolder(folder)]).toEqual([folder, false]);
    // one that is spelled as a slot and named badly is a slot still: the build refuses the name, and nothing routes it
    for (const folder of ["(@)", "(@ side)", "(@my-slot)", "(@@a)"]) expect([folder, isSlotFolder(folder)]).toEqual([folder, true]);
    expect(slotFolderName("(@modal)")).toBe("modal");
    expect(slotFolder("modal")).toBe("(@modal)");
    expect(slotFolderName(slotFolder("team"))).toBe("team");
  });

  test("no other source file spells it", async () => {
    const spelled = /startsWith\("\(?@"\)|\(@\$\{|\/\(@\[|"\(@" ?\+|\.slice\([12]\)/;
    const found: string[] = [];
    for (const file of ["build.ts", "doctor.ts", "dev-client.ts", "routes.ts", "router.ts", "mount.ts", "export.ts", "server.ts", "util.ts"]) {
      const text = await Bun.file(new URL(`../src/${file}`, import.meta.url)).text();
      text.split("\n").forEach((line, i) => {
        // the one place, and what is no slot's: a package@version, an address of an email
        if (/SLOT_FOLDER\b/.test(line) || !/slot|Slot/.test(line)) return;
        if (spelled.test(line)) found.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });
});
