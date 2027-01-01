import { describe, expect, test } from "bun:test";
import { planExport } from "../src/export";
import { onceFor, routeLoaders } from "../src/util";
import { LAYOUT_DATA, guardRoute, loadRoute, resolveHead, splitLayoutData, type LoaderContext, type Route } from "../src/router";

const ctx = { params: { slug: "acme" } } as unknown as LoaderContext;
const Page = () => null;
const Frame = () => null;

const route = (page: Route["module"]["loader"] | undefined, ...layouts: Array<Route["layouts"][number]["loader"] | undefined>): Route => ({
  pattern: "/w/:slug",
  file: "w/[slug]/index.tsx",
  module: { default: Page, loader: page },
  layouts: layouts.map((loader) => ({ default: Frame, loader })),
});

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe("loadRoute", () => {
  test("a route with no layout loader answers what the page's loader answers, and nothing beside it", async () => {
    const loaded = await loadRoute(route(async () => ({ title: "t" }), undefined), ctx);
    expect(loaded).toEqual({ title: "t" });
    expect(LAYOUT_DATA in (loaded as object)).toBe(false);
    expect(await loadRoute(route(undefined), ctx)).toEqual({});
  });

  test("each layout's data rides beside the page's, outermost first, null where a layout has no loader", async () => {
    const loaded = await loadRoute(
      route(
        async () => ({ title: "t" }),
        async (c) => ({ workspace: c.params.slug }),
        undefined,
        async () => ({ rooms: 3 }),
      ),
      ctx,
    );
    expect(loaded).toEqual({ title: "t", [LAYOUT_DATA]: [{ workspace: "acme" }, null, { rooms: 3 }] });
  });

  test("a page without a loader under a layout with one still gets the layout's data", async () => {
    expect(await loadRoute(route(undefined, async () => ({ me: "u" })), ctx)).toEqual({ [LAYOUT_DATA]: [{ me: "u" }] });
  });

  // the reason layouts had no loader: a level must not be a round trip more
  test("the loaders run together, not one after the other", async () => {
    const started: string[] = [], whenOver: number[] = [];
    let all = () => {};
    const everyone = new Promise<void>((done) => (all = done));
    // (none is over before all have begun; one that waits in vain for the others says how many it saw)
    const slow = (name: string) => async () => {
      if (started.push(name) === 3) all();
      await Promise.race([everyone, later(2_000, null)]);
      whenOver.push(started.length);
      return { name };
    };
    await loadRoute(route(slow("page"), slow("outer"), slow("inner")), ctx);
    expect(whenOver).toEqual([3, 3, 3]);
    expect(started.sort()).toEqual(["inner", "outer", "page"]);
  });

  test("a layout that answers with a response decides, whatever the page under it did", async () => {
    const guard = async () => Response.redirect("http://x/login", 302);
    const answered = await loadRoute(route(async () => ({ secret: 1 }), guard), ctx);
    expect(answered).toBeInstanceOf(Response);
    expect((answered as Response).headers.get("location")).toBe("http://x/login");
    // the page failed because nobody is signed in: the guard still speaks
    const failing = await loadRoute(
      route(async () => {
        throw new Error("no session");
      }, guard),
      ctx,
    );
    expect((failing as Response).headers.get("location")).toBe("http://x/login");
  });

  test("the outermost decides first, though an inner one settled sooner", async () => {
    const answered = await loadRoute(
      route(
        async () => Response.redirect("http://x/page", 302),
        async () => later(30, Response.redirect("http://x/outer", 302)),
        async () => Response.redirect("http://x/inner", 302),
      ),
      ctx,
    );
    expect((answered as Response).headers.get("location")).toBe("http://x/outer");
  });

  test("a layout loader that throws fails the route, as a page's does - also when it throws before its first await", async () => {
    const boom = (() => {
      throw new Error("frame down");
    }) as unknown as Route["module"]["loader"];
    await expect(loadRoute(route(async () => ({}), boom), ctx)).rejects.toThrow("frame down");
    // and it is one of the loaders, not a failure of running them: an outer
    // guard still decides before it
    const guarded = await loadRoute(route(async () => ({}), async () => Response.redirect("http://x/login", 302), boom), ctx);
    expect((guarded as Response).headers.get("location")).toBe("http://x/login");
    await expect(
      loadRoute(
        route(async () => ({}), async () => {
          throw new Error("later");
        }),
        ctx,
      ),
    ).rejects.toThrow("later");
  });

  test("a layout loader that returns nothing gives its layout no props, not a hole in the list", async () => {
    const nothing = (async () => undefined) as unknown as Route["module"]["loader"];
    expect(await loadRoute(route(undefined, nothing, undefined), ctx)).toEqual({ [LAYOUT_DATA]: [{}, null] });
  });
});

// found by the verifier of the step, each one
describe("what the first version got wrong", () => {
  const redirect = async () => Response.redirect("http://x/login", 302);

  test("a layout's answer does not wait for the page under it", async () => {
    let finished = false;
    let go = () => {};
    const gone = new Promise<void>((done) => (go = done));
    const answered = await loadRoute(
      route(async () => {
        // (until the answer is here, or for two seconds, in which it should have been)
        await Promise.race([gone, later(2_000, null)]);
        finished = true;
        return {};
      }, redirect),
      ctx,
    );
    expect((answered as Response).status).toBe(302);
    expect(finished).toBe(false);
    go();
  });

  test("a page's loader cannot write the layouts' props: its key of that name is dropped", async () => {
    const injected = { a: 1, [LAYOUT_DATA]: [{ admin: true }] };
    // under layouts without a loader, where nothing would have overwritten it
    expect(await loadRoute(route(async () => injected, undefined), ctx)).toEqual({ a: 1 });
    // and under one with
    expect(await loadRoute(route(async () => injected, async () => ({ me: "u" })), ctx)).toEqual({
      a: 1,
      [LAYOUT_DATA]: [{ me: "u" }],
    });
  });

  test("the page's head is told the page's props, not the layouts' data", () => {
    let told: unknown;
    resolveHead({ default: Page, head: (props) => ((told = props), { title: "t" }) }, { t: 1, [LAYOUT_DATA]: [{ me: "secret" }] });
    expect(told).toEqual({ t: 1 });
  });

  // piazza's F30: a title that names the frame, without the page's loader
  // fetching the name again
  test("the page's head reads what the layouts loaded from its second argument", async () => {
    const framed = route(async () => ({ title: "People" }), async () => ({ workspace: "Acme" }), undefined);
    const loaded = (await loadRoute(framed, ctx)) as Record<string, unknown>;
    const head = resolveHead({ default: Page, head: (props, { layouts }) => ({ title: `${props.title} · ${layouts[0]?.workspace} ${layouts[1]}` }) }, loaded);
    expect(head.title).toBe("People · Acme null");
  });

  test("each loader has its own params: what one changes the next does not read", async () => {
    const loaded = await loadRoute(
      route(
        async (c) => ({ seen: c.params.slug }),
        async (c) => {
          c.params.slug = "changed";
          return {};
        },
      ),
      ctx,
    );
    expect((loaded as Record<string, unknown>).seen).toBe("acme");
    expect(ctx.params.slug).toBe("acme");
  });

  describe("the error page, whose frame may be what failed", () => {
    const boom = async () => {
      throw new Error("api down");
    };

    test("a layout loader that throws leaves it rendered without its layouts", async () => {
      expect(await loadRoute(route(async () => ({ id: 7 }), boom), ctx, { bare: true })).toEqual({ id: 7, [LAYOUT_DATA]: false });
      expect(await loadRoute(route(undefined, async () => ({ ok: 1 }), boom), ctx, { bare: true })).toEqual({ [LAYOUT_DATA]: false });
    });

    test("one that redirects does not turn a 500 into a redirect", async () => {
      expect(await loadRoute(route(undefined, redirect), ctx, { bare: true })).toEqual({ [LAYOUT_DATA]: false });
    });

    test("layouts that load are kept, and its own loader still fails it", async () => {
      expect(await loadRoute(route(undefined, async () => ({ nav: 1 })), ctx, { bare: true })).toEqual({ [LAYOUT_DATA]: [{ nav: 1 }] });
      await expect(loadRoute(route(boom, async () => ({})), ctx, { bare: true })).rejects.toThrow("api down");
      await expect(loadRoute(route(boom, boom), ctx, { bare: true })).rejects.toThrow("api down");
    });

    test("any other page is not rendered bare: the failure is the route's", async () => {
      await expect(loadRoute(route(undefined, boom), ctx)).rejects.toThrow("api down");
    });
  });

  describe("guardRoute, heard before an action", () => {
    test("the outermost layout that answers refuses, and the page's loader is not asked", async () => {
      let asked = false;
      const refused = await guardRoute(
        route(
          async () => {
            asked = true;
            return {};
          },
          async () => ({}),
          redirect,
        ),
        ctx,
      );
      expect(refused?.headers.get("location")).toBe("http://x/login");
      expect(asked).toBe(false);
    });

    test("of two that refuse, the outermost is the one heard", async () => {
      const refused = await guardRoute(
        route(undefined, async () => later(20, Response.redirect("http://x/outer", 302)), async () => Response.redirect("http://x/inner", 302)),
        ctx,
      );
      expect(refused?.headers.get("location")).toBe("http://x/outer");
    });

    test("layouts that let the request through, or have no loader, refuse nothing", async () => {
      expect(await guardRoute(route(undefined, async () => ({ me: 1 }), undefined), ctx)).toBeNull();
      expect(await guardRoute(route(undefined), ctx)).toBeNull();
    });

    test("one that throws fails the action before it runs", async () => {
      await expect(
        guardRoute(route(undefined, async () => {
          throw new Error("frame down");
        }), ctx),
      ).rejects.toThrow("frame down");
    });
  });
});

describe("splitLayoutData", () => {
  test("the page gets its own props and not the layouts' data", () => {
    const { page, layouts } = splitLayoutData({ title: "t", [LAYOUT_DATA]: [{ me: "u" }, null] });
    expect(page).toEqual({ title: "t" });
    expect(layouts).toEqual([{ me: "u" }, null]);
  });

  test("props that carry none are the page's as they are, the same object", () => {
    const props = { title: "t" };
    const split = splitLayoutData(props);
    expect(split.page).toBe(props);
    expect(split.layouts).toEqual([]);
    expect(split.bare).toBe(false);
  });

  test("the key is never a prop of the page's, whatever is under it", () => {
    expect(splitLayoutData({ a: 1, [LAYOUT_DATA]: "mine" })).toEqual({ page: { a: 1 }, layouts: [], slots: [], bare: false });
    expect(splitLayoutData({ a: 1, [LAYOUT_DATA]: false })).toEqual({ page: { a: 1 }, layouts: [], slots: [], bare: true });
  });

  test("an entry that is not an object is no props for a layout", () => {
    expect(splitLayoutData({ [LAYOUT_DATA]: ["x", 3, [1], { ok: 1 }, null] }).layouts).toEqual([null, null, null, { ok: 1 }, null]);
  });
});

describe("export under a layout with a loader", () => {
  const framed = (module: Partial<Route["module"]>): Route => ({
    pattern: "/docs",
    file: "docs/index.tsx",
    module: { default: Page, ...module },
    layouts: [{ default: Frame, loader: async () => ({ nav: [] }) }],
  });

  test("a page with no loader of its own is not frozen with the frame's data unless it says so", () => {
    const plan = planExport([framed({})]);
    expect(plan.plans).toEqual([]);
    expect(plan.skipped).toEqual([
      { pattern: "/docs", reason: "is under a layout with a loader, without `export const prerender = true` in the page" },
    ]);
    expect(plan.needApi).toBe(false);
  });

  test("one that opts in is exported, and the api is needed for the frame alone", () => {
    const plan = planExport([framed({ prerender: true })]);
    expect(plan.plans).toHaveLength(1);
    expect(plan.skipped).toEqual([]);
    expect(plan.needApi).toBe(true);
  });

  test("a 404 under such a layout follows the same rule", () => {
    const skipped = planExport([], framed({}));
    expect(skipped.export404).toBe(false);
    expect(skipped.skipped[0].reason).toContain("under a layout with a loader");
    const opted = planExport([], framed({ prerender: true }));
    expect(opted.export404).toBe(true);
    expect(opted.needApi).toBe(true);
  });

  test("a layout without a loader changes nothing", () => {
    const plain: Route = { pattern: "/a", file: "a.tsx", module: { default: Page }, layouts: [{ default: Frame }] };
    const plan = planExport([plain], plain);
    expect(plan.plans).toHaveLength(1);
    expect(plan.needApi).toBe(false);
    expect(plan.export404).toBe(true);
  });
});

// what serve() hands the render, the props answer and the action runner
describe("routeLoaders, the wiring of a request to its loaders", () => {
  const errorPage = route(undefined, async () => {
    throw new Error("frame down");
  });
  const calls: Array<{ method: string; body: boolean; cookie: string | null; session: unknown }> = [];
  const seen = async (c: LoaderContext) => {
    calls.push({ method: c.request.method, body: c.request.body !== null, cookie: c.request.headers.get("cookie"), session: c.session });
    return {};
  };
  const wired = routeLoaders({
    apiUrl: "http://api.test/api",
    serverError: errorPage,
    apiFor: () => ({}) as never,
    sessionFor: (req) => (req.headers.get("cookie") ? { user: "u" } : null),
    localsFor: () => ({}),
  });
  const post = () => new Request("http://app.test/x", { method: "POST", body: "a=1", headers: { cookie: "s=1" } });

  test("the error page, and only it, is loaded bare", async () => {
    expect(await wired.runLoader(new Request("http://app.test/x"), errorPage, {})).toEqual({ [LAYOUT_DATA]: false });
    const other = route(undefined, async () => {
      throw new Error("frame down");
    });
    await expect(wired.runLoader(new Request("http://app.test/x"), other, {})).rejects.toThrow("frame down");
  });

  test("a guard reads a request of its own: the visitor's headers and session, not the action's body", async () => {
    calls.length = 0;
    const req = post();
    expect(await wired.runGuards(req, route(undefined, seen), {})).toBeNull();
    expect(calls).toEqual([{ method: "GET", body: false, cookie: "s=1", session: { user: "u" } }]);
    // the action can still read what was posted
    expect(await req.text()).toBe("a=1");
  });

  test("a route with no layout loader asks nothing", async () => {
    calls.length = 0;
    expect(await wired.runGuards(post(), route(seen), {})).toBeNull();
    expect(calls).toEqual([]);
    expect(await wired.runLoader(new Request("http://app.test/x"), route(undefined, undefined), {})).toEqual({});
  });
});

// piazza's F29: the frame and the page need the same thing, and the loaders
// of a route cannot hand each other anything
describe("once, what the loaders of one request share", () => {
  test("asked twice under a key, the work is done once and both get the same answer", async () => {
    let fetched = 0;
    const view = async (c: LoaderContext) =>
      c.once("workspace", async () => {
        fetched++;
        await later(10, null);
        return { name: "Acme", n: fetched };
      });
    const wired = routeLoaders({
      apiUrl: "http://api.test/api",
      serverError: null,
      apiFor: () => ({}) as never,
      sessionFor: () => null,
      localsFor: () => ({}),
    });
    const framed = route(
      async (c) => ({ title: (await view(c)).name }),
      async (c) => ({ frame: await view(c) }),
      async (c) => ({ inner: (await view(c)).n }),
    );
    const loaded = await wired.runLoader(new Request("http://app.test/x"), framed, {});
    expect(fetched).toBe(1);
    expect(loaded).toEqual({ title: "Acme", [LAYOUT_DATA]: [{ frame: { name: "Acme", n: 1 } }, { inner: 1 }] });
    // the next request asks again: nothing is kept between two of them
    await wired.runLoader(new Request("http://app.test/x"), framed, {});
    expect(fetched).toBe(2);
  });

  test("keys are separate, and a page with no layout has it too", async () => {
    const once = onceFor();
    expect(await once("a", () => 1)).toBe(1);
    expect(await once("b", () => 2)).toBe(2);
    expect(await once("a", () => 3)).toBe(1);
    const wired = routeLoaders({ apiUrl: "", serverError: null, apiFor: () => ({}) as never, sessionFor: () => null, localsFor: () => ({}) });
    const alone = route(async (c) => ({ v: await c.once("k", () => "page") }));
    expect(await wired.runLoader(new Request("http://app.test/x"), alone, {})).toEqual({ v: "page" });
  });

  test("a failure is everybody's who asked, also when it is thrown before the first await", async () => {
    const once = onceFor();
    let tried = 0;
    const boom = () => {
      tried++;
      throw new Error("api down");
    };
    await expect(once("k", boom)).rejects.toThrow("api down");
    await expect(once("k", boom)).rejects.toThrow("api down");
    expect(tried).toBe(1);
  });
});

// piazza's F30: a title that names the frame
describe("head is told what the layouts loaded", () => {
  test("beside the page's props, outermost first, null for a layout without a loader", () => {
    const seen: unknown[] = [];
    const head = resolveHead(
      { default: Page, head: (props, context) => (seen.push(props, context), { title: `People · ${(context.layouts[1] as { name: string }).name}` }) },
      { q: 1, [LAYOUT_DATA]: [null, { name: "Acme" }] },
    );
    expect(head).toEqual({ title: "People · Acme" });
    expect(seen[0]).toEqual({ q: 1 });
    expect(seen[1]).toMatchObject({ layouts: [null, { name: "Acme" }] });
  });

  test("a route with no layout data has an empty list, not undefined", () => {
    let told: unknown;
    resolveHead({ default: Page, head: (_props, context) => ((told = context), {}) }, { q: 1 });
    expect((told as { layouts: unknown }).layouts).toEqual([]);
  });
});
