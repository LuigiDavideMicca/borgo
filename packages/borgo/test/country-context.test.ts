// The visitor's country reaches middleware.ts, loaders and actions as
// `country`, under the session's rule: believed in render mode, where the go
// front wrote the header after deleting a client's own, and nowhere else.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decidePage, next, resolvePageMiddleware } from "../src/page-middleware";
import type { LoaderContext, Route } from "../src/router";
import { actionContext, loaderContext } from "../src/testing";
import { COUNTRY_HEADER, PEER_HEADER, countryFrom, forwardedClient, routeLoaders, runAction, type ActionOptions } from "../src/util";

const stated = (value: string | null, url = "http://app.example/x") =>
  new Request(url, { headers: value === null ? {} : { [COUNTRY_HEADER]: value } });

describe("countryFrom", () => {
  test("reads the front's header in render mode", () => {
    expect(countryFrom(stated("IT"), true)).toBe("IT");
  });

  test("outside render mode the header is a client's claim and is ignored", () => {
    expect(countryFrom(stated("IT"), false)).toBe("");
  });

  test("anything but two upper-case letters is no country", () => {
    for (const value of [null, "", "it", "ITA", "I", "1T", "I T", "<b"]) {
      expect(countryFrom(stated(value), true)).toBe("");
    }
  });
});

describe("a loader's api calls restate it", () => {
  test("in render mode, beside the peer", () => {
    const req = new Request("http://app.example/x", { headers: { [COUNTRY_HEADER]: "IT", [PEER_HEADER]: "203.0.113.7:1" } });
    expect(forwardedClient(req, true)[COUNTRY_HEADER]).toBe("IT");
    expect(forwardedClient(req, false)).toEqual({});
  });
});

const route = (loader: Route["module"]["loader"], layout?: Route["layouts"][number]["loader"]): Route => ({
  pattern: "/where",
  file: "where.tsx",
  module: { default: () => null, loader },
  layouts: layout ? [{ default: () => null, loader: layout }] : [],
});

describe("loaders", () => {
  const wiring = {
    apiUrl: "http://api.test/api",
    serverError: null,
    apiFor: () => ({}) as never,
    sessionFor: () => null,
    localsFor: () => ({}),
    countryFor: (req: Request) => countryFrom(req, true),
  };

  test("the page's loader and its layouts' read the same country", async () => {
    const seen: string[] = [];
    const read = async (c: LoaderContext) => (seen.push(c.country), {});
    const wired = routeLoaders(wiring);
    await wired.runLoader(stated("IT"), route(read, read), {});
    await wired.runGuards(stated("FR"), route(read, read), {});
    expect(seen).toEqual(["IT", "IT", "FR"]);
  });

  test("without a source it is empty, never undefined", async () => {
    let seen: unknown = "unread";
    const { countryFor: _, ...rest } = wiring;
    await routeLoaders(rest).runLoader(stated("IT"), route(async (c) => ((seen = c.country), {})), {});
    expect(seen).toBe("");
  });

  test("a shared render reads empty and says so once per page", async () => {
    const lines: string[] = [];
    const wired = routeLoaders({ ...wiring, sharedRender: () => true, warn: (l) => lines.push(l) });
    const seen: string[] = [];
    const page = route(async (c) => (seen.push(c.country), {}));
    await wired.runLoader(stated(null), page, {});
    await wired.runLoader(stated(null), page, {});
    expect(seen).toEqual(["", ""]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("pages/where.tsx");
    // a page that never reads it is not named
    lines.length = 0;
    await wired.runLoader(stated(null), route(async () => ({})), {});
    expect(lines).toEqual([]);
  });

  // each loader's context was a spread of the request's, and a spread reads every getter
  test("a page under a layout with a loader, neither reading it, is not named", async () => {
    const lines: string[] = [];
    const wired = routeLoaders({ ...wiring, sharedRender: () => true, warn: (l) => lines.push(l) });
    const quiet = async () => ({});
    await wired.runLoader(stated(null), route(quiet, quiet), {});
    await wired.runGuards(stated(null), route(quiet, quiet), {});
    expect(lines).toEqual([]);
    const seen: string[] = [];
    await wired.runLoader(stated(null), route(quiet, async (c) => (seen.push(c.country), {})), {});
    expect(seen).toEqual([""]);
    expect(lines).toEqual([expect.stringContaining("pages/where.tsx")]);
  });
});

// What is told when it is read in the copy everybody is given is still an entry
// of an object of the loader's own: whatever it does to one goes on working.
describe("the context of a shared render is an object like any other", () => {
  const acts: Record<string, (c: any, name: string) => unknown> = {
    assign: (c, name) => ((c[name] = { own: 1 }), c[name]),
    "assign what it was, or a default": (c, name) => ((c[name] = c[name] ?? { own: 1 }), (c[name] ||= "x"), c[name]),
    define: (c, name) => (Object.defineProperty(c, name, { value: "own" }), c[name]),
    delete: (c, name) => (delete c[name], [name in c, c[name]]),
    "spread, then assign": (c, name) => { const own = { ...c }; own[name] = "own"; return [own[name], c[name]]; },
    "Object.assign into it": (c, name) => (Object.assign(c, { [name]: "own" }), c[name]),
    "assign to one that inherits": (c, name) => { const own = Object.create(c); own[name] = "own"; return [own[name], c[name], Object.keys(own)]; },
    keys: (c, name) => [Object.keys(c).includes(name), name in c, Object.hasOwn(c, name), JSON.stringify(c[name])],
    "headers of its request": (c) => ((c.request.headers.get = () => "own"), c.request.headers.get("x")),
  };
  const wiring = { apiUrl: "http://api.test/api", serverError: null, apiFor: () => ({}) as never, sessionFor: () => null, localsFor: () => ({}), warn: () => {} };
  const kinds: [string, Partial<Parameters<typeof routeLoaders>[0]>][] = [
    ["with neither keep nor live", { sharedRender: () => true, sharedSession: () => {} }],
    ["with live, behind a guard", { sharedRender: () => true, sharedSession: () => {}, sharedRead: () => () => {}, verdictFirst: () => true }],
  ];
  for (const [kind, more] of kinds)
    for (const [act, run] of Object.entries(acts))
      test(`${kind}: ${act}`, async () => {
        const seen = async (wired: Parameters<typeof routeLoaders>[0]) => {
          const out: Record<string, unknown> = {};
          for (const name of ["session", "locals", "country", "guarded"]) await routeLoaders(wired).runLoader(stated(null), route(async (c) => ((out[name] = run(c, name)), {})), {});
          return out;
        };
        expect(await seen({ ...wiring, ...more })).toEqual(await seen(wiring));
      });
});

describe("actions", () => {
  const options = (countryFor?: ActionOptions["countryFor"]): ActionOptions => ({
    dev: true,
    apiUrl: "http://127.0.0.1:1/api",
    serverError: null,
    csrfRejects: async () => false,
    maxBody: 1024,
    apiFor: () => (async () => ({})) as never,
    ...(countryFor ? { countryFor } : {}),
    runLoader: async () => ({}),
    renderPage: async () => new Response("page"),
    sendJson: (_req, value, init) => Response.json(value, init),
    renderOverlay: () => "",
    onError: () => {},
  });
  const target = (seen: unknown[]) =>
    ({
      route: {
        pattern: "/where",
        file: "where.tsx",
        layouts: [],
        module: {
          default: () => null,
          action: async (ctx: { country: unknown }) => {
            seen.push(ctx.country);
            return new Response(null, { status: 204 });
          },
        },
      },
      params: {},
    }) as never;
  const post = () =>
    new Request("http://app.example/where", {
      method: "POST",
      body: "a=1",
      headers: { "content-type": "application/x-www-form-urlencoded", [COUNTRY_HEADER]: "IT" },
    });

  test("the action reads the country the server resolved", async () => {
    const seen: unknown[] = [];
    await runAction(post(), target(seen), options((req) => countryFrom(req, true)));
    expect(seen).toEqual(["IT"]);
  });

  test("without a resolver it reads empty", async () => {
    const seen: unknown[] = [];
    await runAction(post(), target(seen), options());
    expect(seen).toEqual([""]);
  });
});

describe("middleware.ts", () => {
  test("is told the country, and empty when the facts carry none", async () => {
    const seen: unknown[] = [];
    const mw = resolvePageMiddleware({
      matcher: ["/"],
      middleware: (_req: Request, ctx: { country?: string }) => (seen.push(ctx.country), next()),
    })!;
    const url = new URL("http://app.example/");
    await decidePage(mw, new Request(url), url, { session: null, locals: {}, country: "IT" });
    await decidePage(mw, new Request(url), url, { session: null, locals: {} });
    expect(seen).toEqual(["IT", ""]);
  });
});

describe("the testing helpers", () => {
  test("take a country, and default to none", () => {
    expect(loaderContext({ country: "IT" }).country).toBe("IT");
    expect(loaderContext().country).toBe("");
    expect(actionContext({ country: "FR", form: { a: "1" } }).country).toBe("FR");
  });
});

describe("serve() wires all three to the render-mode rule", () => {
  const server = readFileSync(join(import.meta.dir, "../src/server.ts"), "utf8").replaceAll("\r\n", "\n");
  test("loaders, actions and middleware.ts read countryFrom(req, render)", () => {
    expect(server.split("countryFor: (req) => countryFrom(req, render),").length - 1).toBe(2);
    expect(server).toContain("country: countryFrom(req, render),");
  });
});
