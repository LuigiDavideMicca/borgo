import { describe, expect, test } from "bun:test";
import { SERVER_EXPORTS, serverLeftovers } from "../src/build";
import { checkGuardExports, isFailure, type DoctorEnv } from "../src/doctor";
import { planExport } from "../src/export";
import { isrPolicyTable, notFoundPolicy } from "../src/isr";
import { LAYOUT_DATA, guardRoute, loadRoute, routeGuards, type GuardContext, type LayoutModule, type LoaderContext, type PageModule, type Route } from "../src/router";
import { formatRoutes, routeTable } from "../src/routes";
import { routeLoaders, runAction, runPropsRequest, type ActionOptions } from "../src/util";

// 2.0: `export const guard` on a _layout.tsx or on a page. The guards of a
// route run outermost first, one after the other, before any loader of the
// route is started - on a document, on a client navigation's props, on a
// prefetch and on a form action. A guard answers (a redirect, a status), or
// lets the request through, with or without something for whoever is under it.

const Page = () => null;
const baseCtx = () => ({ params: { slug: "acme" }, request: new Request("http://app.test/w/acme") }) as unknown as LoaderContext;

type Layer = Partial<Pick<LayoutModule, "guard" | "loader">>;
const route = (page: Partial<Pick<PageModule, "guard" | "loader" | "action" | "revalidate" | "prerender">>, ...layouts: Layer[]): Route => ({
  pattern: "/w/:slug",
  file: "w/[slug]/index.tsx",
  module: { default: Page, ...page } as PageModule,
  layouts: layouts.map((layer) => ({ default: Page, ...layer })),
});

const login = () => Response.redirect("http://app.test/login", 302);

describe("the guards of a route", () => {
  test("outermost first, the page's last, each before any loader starts", async () => {
    const order: string[] = [];
    const step = (name: string, ms = 0) => async () => {
      await new Promise((r) => setTimeout(r, ms));
      order.push(name);
    };
    const loading = (name: string) => async () => {
      order.push(name);
      return {};
    };
    // the outer guard is the slowest: nothing overtakes it
    await loadRoute(
      route({ guard: step("guard:page"), loader: loading("loader:page") }, { guard: step("guard:outer", 30), loader: loading("loader:outer") }, { guard: step("guard:inner", 5) }),
      baseCtx(),
    );
    expect(order.slice(0, 3)).toEqual(["guard:outer", "guard:inner", "guard:page"]);
    expect(order.slice(3).sort()).toEqual(["loader:outer", "loader:page"]);
    expect(routeGuards(route({ guard: step("p") }, { guard: step("a") }, {}, { guard: step("b") }))).toHaveLength(3);
  });

  test("a guard that answers decides, and no loader of the route has run - not the page's, not a layout's", async () => {
    let asked = 0;
    const count = async () => (asked++, {});
    const answered = await loadRoute(route({ loader: count }, { guard: login, loader: count }, { guard: async () => void asked++, loader: count }), baseCtx());
    expect(answered).toBeInstanceOf(Response);
    expect((answered as Response).headers.get("location")).toBe("http://app.test/login");
    expect(asked).toBe(0);
  });

  test("a status is an answer too, and so is a guard on the page alone", async () => {
    let loaded = false;
    const answered = await loadRoute(route({ guard: () => new Response("no", { status: 403 }), loader: async () => ((loaded = true), {}) }), baseCtx());
    expect((answered as Response).status).toBe(403);
    expect(loaded).toBe(false);
  });

  test("a guard that throws is the route's error, before any loader", async () => {
    let loaded = false;
    const failing = route({ loader: async () => ((loaded = true), {}) }, { guard: () => { throw new Error("session store down"); } });
    await expect(loadRoute(failing, baseCtx())).rejects.toThrow("session store down");
    expect(loaded).toBe(false);
  });

  test("what a guard returns is handed down: to the guards under it, the loaders and nobody's props", async () => {
    const seen: Record<string, unknown> = {};
    const loaded = await loadRoute(
      route(
        { guard: (c: GuardContext) => ((seen.page = { ...c.guarded }), { role: "admin" }), loader: async (c) => ({ title: `${c.guarded.user}/${c.guarded.role}` }) },
        { guard: () => ({ user: "ada" }), loader: async (c) => ({ frame: c.guarded.user, role: c.guarded.role }) },
        { guard: (c: GuardContext) => ((seen.inner = { ...c.guarded }), undefined) },
      ),
      baseCtx(),
    );
    expect(seen.inner).toEqual({ user: "ada" });
    expect(seen.page).toEqual({ user: "ada" });
    // every loader of the route reads all of it: the guards are done before the first starts
    expect(loaded).toEqual({ title: "ada/admin", [LAYOUT_DATA]: [{ frame: "ada", role: "admin" }, null] });
  });

  test("a guard cannot change what another was handed, nor what the loaders read", async () => {
    const loaded = await loadRoute(
      route(
        { loader: async (c) => ({ user: c.guarded.user }) },
        { guard: () => ({ user: "ada" }) },
        {
          guard: (c: GuardContext) => {
            try {
              (c.guarded as Record<string, unknown>).user = "eve";
            } catch {}
          },
        },
      ),
      baseCtx(),
    );
    expect(loaded).toEqual({ user: "ada" });
  });

  test("anything else returned is a mistake, said with the page it guards", async () => {
    await expect(loadRoute(route({}, { guard: (() => "ok") as never }), baseCtx())).rejects.toThrow(
      "a guard of pages/w/[slug]/index.tsx returned a string: a guard returns a Response to answer, nothing to let the request through, or an object to hand down",
    );
    await expect(loadRoute(route({}, { guard: (() => [1]) as never }), baseCtx())).rejects.toThrow("returned an array");
    await expect(loadRoute(route({ guard: "yes" as never }), baseCtx())).rejects.toThrow("the guard export of pages/w/[slug]/index.tsx, or of a layout above it, must be a function");
  });

  test("a route with no guard loads as it always did", async () => {
    expect(await loadRoute(route({ loader: async (c) => ({ g: c.guarded }) }), baseCtx())).toEqual({ g: {} });
  });

  // a guard that did not let the request through is in front of every loader
  // of the route, and _500.tsx's own is one: the error page is drawn alone,
  // from no data
  test("the error page under a guard that answers or fails is drawn without its layouts, and its loader is not run", async () => {
    let ran = 0;
    const page = { loader: async () => (ran++, { message: "broken" }) };
    const refusing: Array<[string, Route]> = [
      ["a layout's guard answers", route(page, { guard: login })],
      ["a layout's guard throws", route(page, { guard: () => { throw new Error("down"); } })],
      ["the page's own guard answers", route({ ...page, guard: login })],
      ["the page's own guard throws", route({ ...page, guard: () => { throw new Error("down"); } })],
    ];
    for (const [what, one] of refusing) {
      expect([what, await loadRoute(one, baseCtx(), { bare: true })]).toEqual([what, { [LAYOUT_DATA]: false }]);
    }
    expect(ran).toBe(0);
    // guards that let the request through leave the error page its loader
    expect(await loadRoute(route(page, { guard: () => ({ user: { id: "u1" } }) }), baseCtx(), { bare: true })).toEqual({ message: "broken" });
    expect(ran).toBe(1);
  });
});

describe("a form action", () => {
  test("guardRoute: the guards first, then the layouts' loaders, as before an action", async () => {
    const order: string[] = [];
    const guarded = route(
      { guard: async () => void order.push("guard:page"), loader: async () => (order.push("loader:page"), {}) },
      { guard: async () => void order.push("guard:outer"), loader: async () => (order.push("loader:outer"), {}) },
    );
    expect(await guardRoute(guarded, baseCtx())).toBeNull();
    // the page's loader is not asked before an action; its guard is
    expect(order).toEqual(["guard:outer", "guard:page", "loader:outer"]);
    const refused = await guardRoute(route({}, { guard: login, loader: async () => (order.push("never"), {}) }), baseCtx());
    expect(refused!.headers.get("location")).toBe("http://app.test/login");
    expect(order).not.toContain("never");
  });

  const wiring = () =>
    routeLoaders({
      apiUrl: "http://api.test/api",
      serverError: null,
      apiFor: () => ({}) as never,
      sessionFor: (req) => (req.headers.get("cookie") ? { user: "ada" } : null),
      localsFor: () => ({}),
    });
  const options = (wired: ReturnType<typeof wiring>): ActionOptions => ({
    dev: false,
    apiUrl: "http://api.test/api",
    serverError: null,
    csrfRejects: async () => false,
    maxBody: 1 << 20,
    apiFor: () => ({}) as never,
    runLoader: wired.runLoader,
    runGuards: wired.runGuards,
    renderPage: async (_req, _route, _params, status, extra) => new Response(JSON.stringify(extra ?? {}), { status, headers: { "Content-Type": "text/html" } }),
    sendJson: (_req, value, init) => Response.json(value, init),
    renderOverlay: () => "overlay",
    onError: () => {},
  });
  const post = (headers: Record<string, string> = {}) =>
    new Request("http://app.test/w/acme", { method: "POST", body: "title=x", headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
  const signedIn = (c: GuardContext) => (c.session ? { user: c.session.user } : login());

  test("an action never runs past a guard that answers: a layout's, with no loader anywhere", async () => {
    let ran = 0;
    const target = { route: route({ action: async () => (ran++, { ok: true }) }, { guard: signedIn }), params: { slug: "acme" } };
    const wired = wiring();
    const refused = await runAction(post(), target, options(wired));
    expect(refused!.status).toBe(302);
    expect(refused!.headers.get("location")).toBe("http://app.test/login");
    expect(ran).toBe(0);
    // an enhanced post is told where to go, as for a layout loader's redirect
    const enhanced = await runAction(post({ "x-borgo-action": "1" }), target, options(wired));
    expect(await enhanced!.json()).toEqual({ redirect: "http://app.test/login" });
    expect(ran).toBe(0);
  });

  test("nor past the page's own guard", async () => {
    let ran = 0;
    const target = { route: route({ guard: signedIn, action: async () => (ran++, { ok: true }) }), params: {} };
    expect((await runAction(post(), target, options(wiring())))!.status).toBe(302);
    expect(ran).toBe(0);
  });

  test("let through, the action is handed what the guards handed down, and reads the body they did not", async () => {
    let seen: unknown;
    const target = {
      route: route(
        {
          guard: () => ({ role: "admin" }),
          action: async (c) => {
            seen = { guarded: c.guarded, title: (await c.request.formData()).get("title") };
            return { ok: true };
          },
        },
        { guard: signedIn },
      ),
      params: {},
    };
    const answered = await runAction(post({ cookie: "s=1" }), target, options(wiring()));
    expect(answered!.status).toBe(200);
    expect(seen).toEqual({ guarded: { user: "ada", role: "admin" }, title: "x" });
  });
});

describe("a client navigation's props, and a prefetch", () => {
  const wired = routeLoaders({
    apiUrl: "http://api.test/api",
    serverError: null,
    apiFor: () => ({}) as never,
    sessionFor: (req) => (req.headers.get("cookie") ? { user: "ada" } : null),
    localsFor: () => ({}),
  });
  const send = (_req: Request, value: unknown, init?: ResponseInit) => Response.json(value, init);
  let loaded = 0;
  const secret = route({ loader: async (c) => (loaded++, { secret: 42, user: c.guarded.user }) }, { guard: (c: GuardContext) => (c.session ? { user: c.session.user } : login()) });
  const props = (headers: Record<string, string>) =>
    runPropsRequest(new Request("http://app.test/w/acme?__borgo=props", { headers: { accept: "application/json", ...headers } }), secret, { slug: "acme" }, { runLoader: wired.runLoader, sendJson: send });

  test("the guard answers the props request, as a redirect the runtime follows, and the loader has not run", async () => {
    loaded = 0;
    const answered = await props({});
    expect(await answered.json()).toEqual({ redirect: "http://app.test/login" });
    expect(loaded).toBe(0);
  });

  test("a prefetch is no way round: the same answer, and nothing loaded", async () => {
    loaded = 0;
    const answered = await props({ "x-borgo-prefetch": "1" });
    expect(await answered.json()).toEqual({ redirect: "http://app.test/login" });
    expect(loaded).toBe(0);
  });

  test("let through, the props are the loader's, with what the guard handed down", async () => {
    const answered = await props({ cookie: "s=1" });
    expect((await answered.json()).props).toEqual({ secret: 42, user: "ada" });
  });

  test("a guarded page with no loader at all is still guarded on both doors", async () => {
    const bare = route({}, { guard: login });
    expect(await wired.runLoader(new Request("http://app.test/w/acme"), bare, {})).toBeInstanceOf(Response);
    const answered = await runPropsRequest(new Request("http://app.test/w/acme?__borgo=props"), bare, {}, { runLoader: wired.runLoader, sendJson: send });
    expect(await answered.json()).toEqual({ redirect: "http://app.test/login" });
  });
});

describe("what a guard rules out", () => {
  const guard = () => undefined;

  test("a guarded page is never kept and shared: the front would serve the copy without asking", () => {
    const said: string[] = [];
    const table = isrPolicyTable(
      [route({ revalidate: 60 }, { guard }), route({ revalidate: 60, guard }), route({ revalidate: 60 })].map((r, i) => ({ ...r, pattern: `/p${i}` })) as never,
      (line) => said.push(line),
    );
    expect(table.map((e) => e.seconds)).toEqual([null, null, 60]);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("/p0: exports revalidate but a guard export guards it");
    expect(said[0]).toContain("served fresh, never cached");
  });

  test("nor is the 404 page under a guarded layout", () => {
    const said: string[] = [];
    expect(notFoundPolicy({ revalidate: 60 }, null, (line) => said.push(line), false, true)).toBeNull();
    expect(said[0]).toContain("guard");
    expect(notFoundPolicy({ revalidate: 60 }, null, () => {}, false, false)).not.toBeNull();
  });

  test("borgo export leaves a guarded page out, and says why", () => {
    const plan = planExport([{ ...route({}, { guard }), pattern: "/in" }, { ...route({ guard }), pattern: "/own" }, { ...route({}), pattern: "/open" }]);
    expect(plan.plans.map((p) => p.route.pattern)).toEqual(["/open"]);
    expect(plan.skipped.map((s) => s.pattern)).toEqual(["/in", "/own"]);
    expect(plan.skipped[0]!.reason).toContain("guard");
    expect(plan.skipped[0]!.reason).toContain("a static host would serve the file without running it");
  });
});

describe("borgo routes", () => {
  test("the guards column names each file with a guard, outermost first", () => {
    const guard = () => undefined;
    const r = { ...route({ guard }, {}, { guard }), pattern: "/tasks", file: "(app)/tasks/index.tsx" };
    const report = routeTable({
      routes: [r, { ...route({}), pattern: "/open", file: "open.tsx" }],
      notFound: null,
      pageMiddleware: { matcher: ["/tasks"], middleware: () => undefined },
      layoutFiles: { "(app)/tasks/index.tsx": ["_layout.tsx", "(app)/_layout.tsx"], "open.tsx": [] },
      localePrefixNever: false,
      apiRoutes: null,
      goCover: null,
      preloads: { entry: [], pages: {} },
      assetNames: {},
      clientEntries: {},
      buildMode: null,
      size: () => null,
    });
    expect(report.pages[0]!.guards).toEqual([
      { file: "middleware.ts", matcher: "/tasks" },
      { file: "pages/(app)/_layout.tsx", matcher: null, export: "guard" },
      { file: "pages/(app)/tasks/index.tsx", matcher: null, export: "guard" },
    ]);
    expect(report.pages[1]!.guards).toEqual([]);
    const lines = formatRoutes(report, (s) => s);
    expect(lines.find((l) => l.includes("pages/(app)/tasks/index.tsx"))).toContain("middleware.ts [/tasks], pages/(app)/_layout.tsx guard, pages/(app)/tasks/index.tsx guard");
    expect(report.pages[0]!.static.exportable).toBe(false);
  });
});

describe("a guard is the server's", () => {
  test("the export is taken out of the browser's bundle, as a loader is", () => {
    expect(SERVER_EXPORTS).toContain("guard");
    const source = 'import { make } from "../lib/db";\nexport const { guard } = make();\nexport default () => null;\n';
    expect(serverLeftovers(source, source).refused).toEqual(["guard"]);
  });

  test("borgo doctor names every file of pages/ that exports one", () => {
    const files: Record<string, string> = {
      "_layout.tsx": "export const guard = () => {};\nexport default () => null;",
      "(app)/tasks.tsx": "export async function guard() {}\nexport default () => null;",
      "open.tsx": "// export const guard\nconst guard = 1;\nexport default () => null;",
    };
    const env = { exists: () => true, listTree: () => Object.keys(files), readFile: (path: string) => files[path.slice("pages/".length)] ?? null } as unknown as DoctorEnv;
    const check = checkGuardExports(env)!;
    expect(isFailure(check)).toBe(false);
    expect(check.detail).toContain("pages/(app)/tasks.tsx, pages/_layout.tsx export guard: since 2.0 it runs before the loaders");
    expect(checkGuardExports({ ...env, listTree: () => ["open.tsx"] } as DoctorEnv)).toBeNull();
  });
});
