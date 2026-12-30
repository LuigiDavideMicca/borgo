// borgo-framework/keep: what a kept component may read, and what becomes of one
// that reads something else. docs/design/component-cache.md, "Every way to
// read"; each row of that table is a case here. The app around it - the front,
// Go's marks, the page cache - is keep-live.test.ts.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { cache } from "../src/cache";
import { CsrfField, defineI18n, useLanguage, useSite, useTheme } from "../src/index";
import { registerCsrf, withCsrf, withI18n, withSite, withTheme } from "../src/internal";
import { i18nRuntime } from "../src/i18n-server";
import type { KeepSlot } from "../src/keep";
import { ignoreContext, keep } from "../src/keep";
import { decodeProps, encodeProps, keepKey, KeepRefusal, type KeyParts } from "../src/keep-key";
import { keepServer, type KeepWiring } from "../src/keep-server";
import { permissionImportGuard } from "../src/permission-imports";
import { callExport } from "../src/go-call";
import { reactContexts } from "../src/react-contexts";
import { permissionSlot } from "../src/permission-scope";
import { permissionsOf } from "../src/given-permissions";
import { withPermissions } from "../src/permission-context";
import { can, canEach, denied, usePermissions } from "../src/permissions";
import { onceFor } from "../src/util";
import { collect, engine } from "./ssr-string/engine";

const slot = (globalThis as unknown as Record<symbol, KeepSlot>)[Symbol.for("borgo.keep")]!;
slot.host = null;
registerCsrf(React as never);

// --- the app's api -----------------------------------------------------------
type Call = { path: string; cookie: string | null; fill: string | null; headers: Headers };
let calls: Call[] = [];
const api = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const { pathname } = new URL(req.url);
    const cookie = req.headers.get("cookie");
    calls.push({ path: pathname, cookie, fill: req.headers.get("X-Borgo-Fill"), headers: req.headers });
    const who = /user=(\w+)/.exec(cookie ?? "")?.[1] ?? "nobody";
    const answers: Record<string, () => Response | Promise<Response>> = {
      "/api/tasks": () => Response.json(["wash", "iron"]),
      "/api/me": () => Response.json({ name: who }, { headers: { "X-Borgo-Read": "session" } }),
      "/api/unmarked": () => Response.json({ name: who }),
      "/api/another-mark": () => Response.json({ name: who }, { headers: { "X-Borgo-Read": "-,shoe-size" } }),
      "/api/slow-me": async () => (await Bun.sleep(30), Response.json({ name: who }, { headers: { "X-Borgo-Read": "session" } })),
      "/api/cookie": () => Response.json(1, { headers: { "Set-Cookie": "a=1" } }),
      "/api/private": () => Response.json(1, { headers: { "X-Borgo-Private": "1" } }),
      "/api/no-store": () => Response.json(1, { headers: { "Cache-Control": "no-store" } }),
      "/api/vary": () => Response.json(1, { headers: { Vary: "Accept-Encoding, Cookie" } }),
      "/api/country": () => Response.json("IT", { headers: { "X-Borgo-Read": "country" } }),
      "/api/address": () => Response.json("::1", { headers: { "X-Borgo-Read": "address" } }),
      "/api/language": () => Response.json("it", { headers: { "X-Borgo-Read": "language" } }),
      "/api/may": () => Response.json(true, { headers: { "X-Borgo-Private": "1", "X-Borgo-Read": `session,permission:${encodeURIComponent('["tasks.delete","7"]')}` } }),
      // a //borgo:export function has its arguments and no request, and marks nothing
      "/__borgo/export/Total": async () => Response.json({ result: `${(await req.json()).join("+")} ${req.headers.get("cookie")}` }),
      "/api/fails": () => Response.json({ error: "no" }, { status: 500 }),
    };
    const res = (await answers[pathname]?.()) ?? new Response("none", { status: 404 });
    // as keepmark.go marks the answer of every call of a fill
    if (pathname !== "/api/unmarked" && req.headers.has("X-Borgo-Fill") && !res.headers.has("X-Borgo-Read")) res.headers.set("X-Borgo-Read", "-");
    return res;
  },
});
const base = `http://127.0.0.1:${api.port}`;
const before = permissionSlot().current;
afterAll(() => {
  api.stop(true);
  // the other files of this process are not of an app that keeps anything
  permissionSlot().current = before;
});

// --- what the app's modules hold ---------------------------------------------
const Friends = React.createContext("no friends");
Friends.displayName = "Friends";
const Unprovided = React.createContext("the default");
const user = new AsyncLocalStorage<{ name: string }>();
const tracing = new AsyncLocalStorage<{ span: string }>();
ignoreContext(tracing);
const own = new AsyncLocalStorage<string>();

// (an app whose actions borgogen has not read yet)
const may = (id: string): Promise<boolean> => (can as any)("tasks.delete", id);
const mayNot = (id: string): Promise<Response | null> => (denied as any)("tasks.delete", id);
type AnyApi = (route: string, options?: object) => Promise<any>;
type Ctx = { api: AnyApi } & Record<string, any>;
// what each reads; the case beside it says how, besides directly
const READS: Record<string, { read: (ctx: Ctx) => unknown; says: string }> = {
  session: { read: (ctx) => ctx.session?.name, says: "the session" },
  locals: { read: (ctx) => ctx.locals.plan, says: "the locals" },
  request: { read: (ctx) => ctx.request.headers.get("cookie"), says: "request of its context" },
  params: { read: (ctx) => ctx.params.id, says: "params of its context" },
  guarded: { read: (ctx) => ctx.guarded.user, says: "guarded of its context" },
  country: { read: (ctx) => ctx.country, says: "country of its context" },
  "a-async-context": { read: () => user.getStore()?.name, says: "an async context" },
  permission: { read: () => may("7"), says: 'the permission ["tasks.delete","7"]' },
  "permission-each": { read: () => canEach("tasks.delete" as never, ["7"]), says: 'the permission ["tasks.delete","7"]' },
  "permission-denied": { read: async () => (await mayNot("7"))?.status, says: 'the permission ["tasks.delete","7"]' },
  "api-session": { read: async ({ api }) => (await api("GET /api/me")).name, says: "the session through GET /api/me" },
  "api-cookie": { read: ({ api }) => api("GET /api/cookie"), says: "a cookie by GET /api/cookie" },
  "api-private": { read: ({ api }) => api("GET /api/private"), says: "one visitor's" },
  "api-no-store": { read: ({ api }) => api("GET /api/no-store"), says: "one visitor's" },
  "api-vary": { read: ({ api }) => api("GET /api/vary"), says: "one visitor's" },
  "api-country": { read: ({ api }) => api("GET /api/country"), says: "the visitor's country" },
  "api-address": { read: ({ api }) => api("GET /api/address"), says: "the visitor's address" },
  "api-unwatched": { read: ({ api }) => api("GET /api/unmarked"), says: "nobody can say what that read" },
  "api-another-mark": { read: ({ api }) => api("GET /api/another-mark"), says: "nobody can say what that read" },
  "api-permission": { read: ({ api }) => api("GET /api/may"), says: "session" },
  "fetch-unwatched": { read: async () => (await fetch(`${base}/api/unmarked`)).text(), says: "GET /api/unmarked, and nobody can say what that read" },
  "fetch-private": { read: async () => (await fetch(`${base}/api/cookie`)).text(), says: "a cookie by GET /api/cookie" },
  "fetch-cookie": { read: async () => (await fetch(`${base}/api/unmarked`, { headers: { Cookie: "user=ada" } })).text(), says: "written by hand" },
  "fetch-authorization": { read: async () => (await fetch(new Request(`${base}/api/unmarked`, { headers: { Authorization: "Bearer ada" } }))).text(), says: "written by hand" },
};
const HOWS: Record<string, (read: (ctx: Ctx) => unknown, ctx: Ctx) => unknown> = {
  directly: (read, ctx) => read(ctx),
  "in a catch": async (read, ctx) => {
    try {
      return (await read(ctx)) ?? "nobody";
    } catch {
      return "nobody";
    }
  },
  "after an await": async (read, ctx) => (await Bun.sleep(1), read(ctx)),
  "in a timer": (read, ctx) => new Promise((resolve, reject) => setTimeout(async () => { try { resolve(await read(ctx)); } catch (error) { reject(error); } }, 1)),
};
const shown = (value: unknown) => (value === undefined ? "nothing" : typeof value === "string" ? value : JSON.stringify(value));
const Readers: Record<string, (props: object) => React.ReactNode> = {};
for (const [door, { read }] of Object.entries(READS)) {
  for (const [how, wrap] of Object.entries(HOWS)) {
    const name = `read.${door}.${how.replaceAll(" ", "-")}`;
    Readers[name] = keep(name, { revalidate: 60 }, async (_: object, ctx) => <p>{shown(await wrap(read, ctx as never))}</p>);
  }
}

let drawn = 0;
const Tasks = keep("tasks", { revalidate: 60, tags: ["tasks"] }, async ({ head }: { head: string }, { api }) => {
  drawn++;
  const tasks = (await (api as AnyApi)("GET /api/tasks")) as string[];
  return <ul title={head}>{tasks.map((one) => <li key={one}>{one} &amp; {head}</li>)}</ul>;
});
const Ids = keep("ids", { revalidate: 60 }, () => { const id = React.useId(); return <label htmlFor={id}><input id={id} /></label>; });
const ContextReader = keep("context.above", { revalidate: 60 }, () => <p>{React.useContext(Friends)}</p>);
const SwallowedContext = keep("context.swallowed", { revalidate: 60 }, () => { let who = "nobody"; try { who = React.useContext(Friends); } catch {} return <p>{who}</p>; });
const DefaultReader = keep("context.default", { revalidate: 60 }, () => <p>{React.useContext(Unprovided)}</p>);
const OwnProvider = keep("context.own", { revalidate: 60 }, () => <Friends.Provider value="ours"><Deep /></Friends.Provider>);
const Deep = () => <p>{React.useContext(Friends)}</p>;
const Token = keep("csrf", { revalidate: 60 }, () => <form><CsrfField /></form>);
const Traced = keep("store.ignored", { revalidate: 60 }, () => <p>{tracing.getStore()?.span ?? "no span"}</p>);
const Itself = keep("store.own", { revalidate: 60 }, () => own.run("inside", () => <p>{own.getStore()}</p>));
const EmptyStore = keep("store.empty", { revalidate: 60 }, () => <p>{user.getStore()?.name ?? "empty"}</p>);
const Mine = keep("visitor", { revalidate: 60, per: ["visitor"] }, async (_: object, { session, locals, api }) => (
  <p>{shown(session)} {shown(locals)} {(await (api as AnyApi)("GET /api/me")).name}</p>
));
const May = keep("can", { revalidate: 60, per: ["visitor"], can: ({ id }: { id: string }) => [["tasks.delete", id]] }, async ({ id }: { id: string }, { api }) => (
  <p>{String(await may(id))} {String(await (api as AnyApi)("GET /api/may"))}</p>
));
const MayNot = keep("can.other", { revalidate: 60, can: [["tasks.delete", "8"]] }, async () => <p>{String(await may("7"))}</p>);
// the hook in a component inside of it: the fill's own, whatever stands around the page
const Asks = async ({ id }: { id: string }) => { const { can } = usePermissions(); await Bun.sleep(1); return <p>{String(await can("tasks.delete", id))}</p>; };
const MayHook = keep("can.hook", { revalidate: 60, can: ({ id }: { id: string }) => [["tasks.delete", id]] }, ({ id }: { id: string }) => <Asks id={id} />);
const MayHookOther = keep("can.hook-other", { revalidate: 60, can: [["tasks.delete", "8"]] }, () => <Asks id="7" />);
// what somebody keeps of the can it is given
let stashed: ((action: string, id: string) => Promise<boolean>) | undefined;
let whileDrawn: unknown;
let lent = () => {};
const Stashes = Object.fromEntries(["finishes", "throws", "hangs"].map((how) => [how, keep(`over.${how}`, { revalidate: 60, can: [["tasks.delete", "7"]] }, async (_: object, ctx) => {
  stashed ??= ctx.can as never;
  whileDrawn = await stashed!("tasks.delete", "7");
  if (how === "throws") throw new Error("no");
  if (how === "hangs") await Bun.sleep(80);
  return <p>drawn</p>;
})]));
const Lends = keep("lends", { revalidate: 60, can: [["tasks.delete", "7"]] }, async (_: object, ctx) => { stashed = ctx.can as never; await new Promise<void>((over) => { lent = over; }); return <p>lent</p>; });
const Borrows = keep("borrows", { revalidate: 60 }, async () => <p>{String(await stashed!("tasks.delete", "7").catch(() => "refused"))}</p>);
// what the page provides: here, of a visitor who may do everything
const all = permissionsOf(() => ({ ask: async (_: string, ids: unknown[]) => ({ allowed: ids.map(() => true), session: true }) }) as never);
const Said = keep("language", { revalidate: 60, per: ["language"] }, (_: object, { lang, t }) => <p>{lang} {t("hello")} {useLanguage().lang}</p>);
const Unsaid = keep("language.undeclared", { revalidate: 60 }, (_: object, ctx) => <p>{(ctx as Ctx).t("hello")}</p>);
const UnsaidHook = keep("language.hook", { revalidate: 60 }, () => <p>{useLanguage().lang}</p>);
const Painted = keep("theme", { revalidate: 60, per: ["theme"] }, (_: object, { theme }) => <p>{theme} {useTheme().theme}</p>);
const Unpainted = keep("theme.undeclared", { revalidate: 60 }, () => <p>{useTheme().theme}</p>);
const askLanguage = async (_: object, { api }: { api: unknown }) => <p>{await (api as AnyApi)("GET /api/language")}</p>;
const AsksLanguage = keep("api.language", { revalidate: 60 }, askLanguage);
const AsksDeclared = keep("api.language-declared", { revalidate: 60, per: ["language"] }, askLanguage);
const VisitorAsks = keep("api.permission", { revalidate: 60, per: ["visitor"] }, async (_: object, { api }) => <p>{String(await (api as AnyApi)("GET /api/may"))}</p>);
const CallsGo = keep("go.export", { revalidate: 60 }, async () => <p>{await callExport<string>("Total", [1, 2])}</p>);
const Here = keep("site", { revalidate: 60 }, (_: object, { site }) => <p>{site?.id} {useSite()?.id}</p>);
const Outer = keep("nested.outer", { revalidate: 60 }, () => <div><Tasks head="in" /></div>);
const OuterOfReader = keep("nested.reader", { revalidate: 60 }, () => <div><Mine /></div>);

// a per-request memory, and what the page put in it before
let currentApi: unknown;
const sharedUser = cache(() => (currentApi as AnyApi)("GET /api/slow-me"));
const Remembered = keep("memory", { revalidate: 60 }, async (_: object, { api }) => {
  // (the api of whoever calls first would be the page's: this asks with its own)
  const was = currentApi;
  currentApi = api;
  try {
    return <p>kept: {(await sharedUser()).name}</p>;
  } finally {
    currentApi = was;
  }
});
const seen: string[] = [];
const OnlyCache = cache((who: string) => { seen.push(who); return who; });
const CallsCache = keep("memory.back", { revalidate: 60 }, () => <p>{OnlyCache("fill")}</p>);
const Once = keep("memory.once", { revalidate: 60 }, async (_: object, { once }) => <p>{await once("who", async () => "the fill's")}</p>);

const PromiseContext = React.createContext<Promise<string> | null>(null);
const UsesContext = keep("promise.context", { revalidate: 60 }, () => <p>{React.use(React.use(PromiseContext)!)}</p>);
const atTheTop = Promise.resolve("a module's");
const UsesModule = keep("promise.module", { revalidate: 60 }, () => <p>{React.use(atTheTop)}</p>);
const UsesProp = keep("promise.prop", { revalidate: 60 }, ({ of }: { of: Promise<string> }) => <p>{React.use(of)}</p>);
const Throws = keep("throws", { revalidate: 60 }, async (): Promise<React.ReactNode> => { throw new Error("the row of ada"); });
const Client = (_: { children?: React.ReactNode }) => <button>client</button>;
const HoldsClient = keep("holds.client", { revalidate: 60 }, () => <div><Client><b>server</b></Client></div>);
const HoldsSuspense = keep("holds.suspense", { revalidate: 60 }, () => <React.Suspense fallback="wait"><Later /></React.Suspense>);
const Later = async () => (await Bun.sleep(2), <p>later</p>);
const Row = keep("row", { revalidate: 60 }, ({ n }: { n: number }) => <tr><td>{n}</td></tr>);
const Options = keep("options", { revalidate: 60 }, () => <><option value="a">a</option><option value="b">b</option></>);
const Shape = keep("shape", { revalidate: 60 }, () => <circle r={1} />);

// --- a server around it ------------------------------------------------------
let lines: string[] = [];
const clients = new WeakSet<object>([Client]);
const languages = { ...i18nRuntime(defineI18n({ languages: ["en", "it"], defaultLanguage: "en" })), messages: { en: { hello: "hello" }, it: { hello: "ciao" } } };
const bare: KeepWiring = {
  asked: true,
  React,
  renderToReadableStream: reactContexts(React, await import("react-dom/server")).render as never,
  dev: false,
  renderer: { engine: () => engine },
  layers: () => undefined,
  tenantOf: null,
  siteId: null,
  siteFor: () => null,
  languages: null,
  look: null,
  render: true,
  api: base,
  apiDefaults: {},
  retries: 0,
  apiFor: (req) => (async (route: string) => (await fetch(base + route.split(" ")[1], { headers: { cookie: req.headers.get("cookie") ?? "" } })).json()) as never,
  log: (line) => void lines.push(line),
};
const header = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
type Visit = { name?: string; wiring?: Partial<KeepWiring>; headers?: Record<string, string>; before?: (api: unknown) => unknown; around?: (tree: React.ReactNode) => React.ReactNode; permissions?: Record<string, boolean>; client?: boolean };
let unkept: string | null = null;
async function visit(tree: React.ReactNode, { name = "ada", wiring, headers, before, around = (one) => one, permissions = {} }: Visit = {}): Promise<string> {
  const all = { ...bare, ...wiring };
  const server = keepServer(slot, all);
  const asked = { ask: async (action: string, resources: unknown[]) => (questions.push([name, action, ...resources]), { allowed: resources.map((one) => permissions[`${action}/${one}`] === true), session: true }), heard() {} };
  permissionSlot().current = () => server.permissions() ?? (asked as never);
  const req = new Request("http://localhost/page", { headers: { cookie: `user=${name}`, "X-Borgo-Session": header({ name }), "X-Borgo-Locals": header({ plan: `${name}'s plan` }), ...headers } });
  const Page = async () => (before ? (await before(all.apiFor(req)), tree) : tree);
  const res = await user.run({ name }, () =>
    tracing.run({ span: `${name}'s span` }, () =>
      server.around(async () => {
        const owner = server.page({ module: {}, layouts: [], pattern: "/page", file: "page.tsx" } as never, clients);
        try {
          return new Response((await collect(engine.renderToHtml(withCsrf(around(<main><Page /></main>), "a-token"), { layers: { plain: true }, owner }))).html);
        } finally {
          const said = new Headers();
          server.seal(said);
          unkept = said.get("X-Borgo-Unkept");
        }
      })(req),
    ),
  );
  // (texts side by side are written apart)
  return (await res.text()).replaceAll("<!-- -->", "");
}
let questions: unknown[][] = [];
beforeEach(() => {
  calls = [];
  lines = [];
  questions = [];
  seen.length = 0;
  drawn = 0;
});
// kept: drawn as a fill and written as it came out. A refusal is a line with the component's name
const kept = () => expect(lines).toEqual([]);
const refused = (name: string, says: string) => {
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`<${name}>`);
  expect(lines[0]).toContain("BORGO_E4210");
  expect(lines[0]).toContain(says);
  expect(lines[0]).toContain("Fix: ");
  expect(unkept).toContain(name);
};

describe("what a kept component reads without declaring it is refused, and its visitor is drawn it all the same", () => {
  for (const [door, { says }] of Object.entries(READS)) {
    for (const how of Object.keys(HOWS)) {
      test(`${door}, ${how}`, async () => {
        const name = `read.${door}.${how.replaceAll(" ", "-")}`;
        const Reader = Readers[name]!;
        const html = await visit(<Reader />, { permissions: { "tasks.delete/7": true } }).catch((error: Error) => error.message);
        refused(name, says);
        // drawn in its place, it has what any component of the page has
        if (door === "session" || door === "a-async-context") expect(html).toContain("<p>ada</p>");
        // and nobody else is given it
        if (!door.startsWith("fetch-")) expect(await visit(<Reader />, { name: "bob" }).catch(() => "")).not.toContain("ada");
      });
    }
  }

  test("a React context the page provides around it, and one read in a catch", async () => {
    const around = (tree: React.ReactNode) => <Friends.Provider value="ada's friends">{tree}</Friends.Provider>;
    expect(await visit(<ContextReader />, { around })).toContain("<p>ada&#x27;s friends</p>");
    refused("context.above", "the React context Friends");
    lines = [];
    await visit(<SwallowedContext />, { around });
    refused("context.swallowed", "the React context Friends");
  });
  test("not one nobody provided, nor one it provides itself", async () => {
    expect(await visit(<DefaultReader />)).toContain("<p>the default</p>");
    expect(await visit(<OwnProvider />, { around: (tree) => <Friends.Provider value="ada's">{tree}</Friends.Provider> })).toContain("<p>ours</p>");
    kept();
  });
  test("a form token", async () => {
    await visit(<Token />);
    refused("csrf", "a form token");
  });
  test("an async context of its own, or one the author vouched for, is no visitor's", async () => {
    expect(await visit(<Itself />)).toContain("<p>inside</p>");
    expect(await visit(<Traced />)).toContain("<p>no span</p>");
    kept();
  });
  test("an async context that holds nothing for this visitor is read as empty", async () => {
    const server = keepServer(slot, bare);
    const html = await server.around(async () => {
      const owner = server.page({ module: {}, layouts: [] } as never);
      return new Response((await collect(engine.renderToHtml(<main><EmptyStore /></main>, { layers: { plain: true }, owner }))).html);
    })(new Request("http://localhost/"));
    expect(await html.text()).toContain("<p>empty</p>");
    kept();
  });
  test("the language and the theme, by the context and by the hook", async () => {
    const i18n = { wiring: { languages }, around: (tree: React.ReactNode) => withI18n(tree, { lang: "it", messages: {} }) };
    await visit(<Unsaid />, i18n);
    refused("language.undeclared", "the language");
    lines = [];
    await visit(<UnsaidHook />, i18n);
    refused("language.hook", "the language");
    lines = [];
    await visit(<Unpainted />, { wiring: { look: () => ({ theme: "dark", axes: {} }) }, around: (tree) => withTheme(tree, "dark") });
    refused("theme.undeclared", "the theme");
  });
  test("a permission that is not the one it declared", async () => {
    await visit(<MayNot />, { permissions: { "tasks.delete/7": true, "tasks.delete/8": true } });
    refused("can.other", '["tasks.delete","7"]');
  });
  test("nor the one a component inside it asks with the hook", async () => {
    await visit(<MayHookOther />, { around: (tree) => withPermissions(tree, all) as React.ReactElement });
    refused("can.hook-other", '["tasks.delete","7"]');
  });
  test("what another kept component inside it declares, and it does not", async () => {
    await visit(<OuterOfReader />);
    refused("nested.reader", "the session");
  });
});

describe("what it is given", () => {
  test("its props, the api as nobody, and nothing of the visitor", async () => {
    expect(await visit(<Tasks head={'a "b" <c>'} />, { headers: { "X-Forwarded-For": "1.2.3.4", Authorization: "Bearer ada" } })).toBe(
      '<main><ul title="a &quot;b&quot; &lt;c&gt;"><li>wash &amp; a &quot;b&quot; &lt;c&gt;</li><li>iron &amp; a &quot;b&quot; &lt;c&gt;</li></ul></main>',
    );
    kept();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: "/api/tasks", cookie: null, fill: "-" });
    for (const name of ["authorization", "x-forwarded-for", "x-borgo-session", "x-borgo-locals", "x-request-id"]) expect(calls[0]!.headers.get(name)).toBeNull();
  });
  test("the visitor's, where it declares the visitor", async () => {
    expect(await visit(<Mine />)).toBe('<main><p>{&quot;name&quot;:&quot;ada&quot;} {&quot;plan&quot;:&quot;ada&#x27;s plan&quot;} ada</p></main>');
    expect(await visit(<Mine />, { name: "bob" })).toContain("bob");
    kept();
    expect(calls.map((one) => [one.cookie, one.fill])).toEqual([["user=ada", "visitor"], ["user=bob", "visitor"]]);
  });
  test("somebody known by an Authorization header alone is nobody to it", async () => {
    const html = await visit(<Mine />, { headers: { cookie: "", "X-Borgo-Session": "", "X-Borgo-Locals": "", Authorization: "Bearer ada" } });
    expect(html).toContain("null {} nobody");
    kept();
  });
  test("the answers to what `can` declares, asked for each visitor", async () => {
    expect(await visit(<May id="7" />, { permissions: { "tasks.delete/7": true } })).toContain("<p>true true</p>");
    expect(await visit(<May id="7" />, { name: "bob" })).toContain("<p>false true</p>");
    expect(questions).toEqual([["ada", "tasks.delete", "7"], ["bob", "tasks.delete", "7"]]);
    kept();
  });
  test("and of a component inside it that takes them with the hook", async () => {
    const may = { permissions: { "tasks.delete/7": true } };
    for (const [who, says] of [[may, "true"], [{ name: "bob" }, "false"], [may, "true"]] as const) {
      expect(await visit(<MayHook id="7" />, { ...who, around: (tree) => withPermissions(tree, all) as React.ReactElement })).toContain(`<p>${says}</p>`);
    }
    kept();
  });
  test("and its can is over with its drawing: finished, failed or given up on", async () => {
    for (const [how, wiring] of [["finishes", {}], ["throws", {}], ["hangs", { fillMs: 30 }]] as const) {
      const Stash = Stashes[how]!;
      stashed = undefined;
      await visit(<Stash />, { permissions: { "tasks.delete/7": true }, wiring }).catch(() => {});
      const before = questions.length;
      expect([how, whileDrawn, await stashed!("tasks.delete", "7"), await stashed!("tasks.list", "1"), questions.length - before]).toEqual([how, true, false, false, 0]);
    }
  });
  test("nor does it answer in another's, while it is drawn", async () => {
    stashed = undefined;
    const lends = visit(<Lends />, { permissions: { "tasks.delete/7": true } });
    await Bun.sleep(20);
    await visit(<Borrows />, { name: "bob" });
    refused("borrows", 'asked can("tasks.delete") with a can it was not given');
    lent();
    expect(await lends).toContain("<p>lent</p>");
  });
  test("the language, the theme and the site", async () => {
    const it = { wiring: { languages }, headers: {} };
    const route = await visit(<Said />, { ...it, wiring: { languages: { ...languages, config: { ...languages.config, defaultLanguage: "it" } } as never }, around: (tree) => withI18n(tree, { lang: "it", messages: {} }) });
    expect(route).toContain("<p>it ciao it</p>");
    expect(await visit(<Painted />, { wiring: { look: () => ({ theme: "dark", axes: {} }) } })).toContain("<p>dark dark</p>");
    const site = { id: "red", origin: "https://red.example", data: {} };
    expect(await visit(<Here />, { wiring: { siteId: () => "red", siteFor: () => site }, around: (tree) => withSite(tree, site) })).toContain("<p>red red</p>");
    kept();
  });
  test("ids of its own in each place it stands in, that no other of the page has", async () => {
    const Own = () => <i id={React.useId()} />;
    const html = await visit(<><Own /><Ids /><Ids /></>);
    const ids = [...html.matchAll(/<(?:i|input) id="([^"]+)"/g)].map((one) => one[1]!);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids.slice(1)) expect(html.split(`"${id}"`)).toHaveLength(3);
    kept();
  });
  test("one inside another is part of its output", async () => {
    expect(await visit(<Outer />)).toContain('<div><ul title="in">');
    kept();
  });
});

describe("a memory of its own", () => {
  test("what the page remembered of its visitor is not given to it, before or while it is asked", async () => {
    for (const waits of [true, false]) {
      lines = [];
      const html = await visit(<Remembered />, {
        before: async (api) => {
          currentApi = api;
          const mine = sharedUser() as Promise<{ name: string }>;
          if (waits) expect((await mine).name).toBe("ada");
        },
      });
      // it asked again, as nobody, and the api said that the session was read
      expect(html).toContain("kept: ada");
      refused("memory", "the session through GET /api/slow-me");
      expect(calls.filter((one) => one.fill === "-").map((one) => one.cookie)).toEqual([null]);
      calls = [];
    }
  });
  test("what it remembers is given neither to the page nor to another", async () => {
    const After = async () => (await Bun.sleep(10), <p>{OnlyCache("fill")}</p>);
    await visit(<><CallsCache /><CallsCache /><After /></>);
    expect(seen).toEqual(["fill", "fill", "fill"]);
    const once = onceFor();
    void once("who", async () => "ada's");
    expect(await visit(<Once />)).toContain("the fill&#x27;s");
  });
});

test("a go export, over the port as over the socket, is given its arguments and nobody", async () => {
  const { API_PORT, BORGO_INTERNAL_KEY } = process.env;
  Object.assign(process.env, { API_PORT: String(api.port), BORGO_INTERNAL_KEY: "k".repeat(40) });
  try {
    expect(await visit(<CallsGo />)).toContain("<p>1+2 null</p>");
    kept();
  } finally {
    for (const [name, value] of Object.entries({ API_PORT, BORGO_INTERNAL_KEY })) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

describe("a promise made outside", () => {
  test("by a context it is that context, as a prop it is no key, and a module's is the module's", async () => {
    await visit(<UsesContext />, { around: (tree) => <PromiseContext.Provider value={Promise.resolve("ada's")}>{tree}</PromiseContext.Provider> });
    refused("promise.context", "a React context");
    lines = [];
    await visit(<UsesProp of={Promise.resolve("ada's")} />);
    refused("promise.prop", "props.of is a promise");
    lines = [];
    expect(await visit(<UsesModule />)).toContain("a module&#x27;s");
    kept();
  });
});

describe("what is not kept, and is no mistake", () => {
  test("a client component, a part still waiting, an option of a <select>: drawn in its place, and said once", async () => {
    expect(await visit(<HoldsClient />)).toContain("<div><button>client</button></div>");
    expect(lines.splice(0)).toEqual([expect.stringContaining("the client component Client is given server children")]);
    expect(await visit(<HoldsSuspense />)).toContain("later");
    expect(lines.splice(0)).toEqual([expect.stringContaining("the renderer does not take")]);
    expect(await visit(<select defaultValue="b"><Options /></select>)).toContain('<option value="b" selected="">');
    expect(lines.splice(0)).toEqual([expect.stringContaining("inside a client component, a <select> or the head")]);
    expect(unkept).toContain("options");
  });
  test("a row in a table and a shape in an <svg> are written as what they stand in", async () => {
    expect(await visit(<table><tbody><Row n={1} /></tbody></table>)).toBe("<main><table><tbody><tr><td>1</td></tr></tbody></table></main>");
    expect(await visit(<svg><Shape /></svg>)).toBe('<main><svg><circle r="1"></circle></svg></main>');
    kept();
  });
  test("its own error is the page's", async () => {
    await expect(visit(<Throws />)).rejects.toThrow("the row of ada");
    kept();
  });
  test("what the api says was read is refused where it is another thing that was declared", async () => {
    const it = { wiring: { languages }, headers: { "X-Borgo-Language": "it" } };
    await visit(<AsksLanguage />, it);
    refused("api.language", "the language through GET /api/language");
    lines = [];
    await visit(<AsksDeclared />, it);
    kept();
    await visit(<VisitorAsks />);
    refused("api.permission", 'the permission ["tasks.delete","7"]');
  });
  test("a page react-dom draws has it in its place, and says it was not kept", async () => {
    expect(await visit(<Tasks head="x" />, { wiring: { renderer: {} } })).toContain('<ul title="x">');
    expect(unkept).toContain("react-dom");
  });
});

describe("borgo dev", () => {
  const wiring = { dev: true, renderer: {} };
  test("the refusal is the error of the page", async () => {
    const Reader = Readers["read.session.in-a-catch"]!;
    await expect(visit(<Reader />, { wiring })).rejects.toThrow(/<read\.session\.in-a-catch>.*the session.*per: \["visitor"\].*BORGO_E4210/s);
    await expect(visit(React.createElement(Tasks, { head: new Date(0) } as never), { wiring })).rejects.toThrow("props.head is a Date, so its output is not kept. Fix: pass its ISO string");
  });
  test("so it is for an async context, which there is no copy to look at again", async () => {
    await expect(visit(React.createElement(Readers["read.a-async-context.directly"]!), { wiring })).rejects.toThrow("async context");
  });
  test("one that keeps the rule is drawn as it is", async () => {
    expect(await visit(<Tasks head="x" />, { wiring })).toContain('<ul title="x">');
    expect(drawn).toBe(2);
    kept();
  });
});

describe("the shared render of a page", () => {
  const headers = { "X-Borgo-Shared": "1", cookie: "", "X-Borgo-Session": "", "X-Borgo-Locals": "" };
  test("is not kept with a component that is one visitor's, or was refused", async () => {
    await visit(<Tasks head="x" />, { headers });
    expect(unkept).toBeNull();
    await visit(<Mine />, { headers });
    expect(unkept).toContain("visitor is one visitor's");
    const Reader = Readers["read.country.directly"]!;
    await visit(<Reader />, { headers });
    expect(unkept).toContain("read.country.directly");
  });
});

// --- the key -----------------------------------------------------------------
describe("the key", () => {
  const parts: KeyParts = { name: "x", tenants: false, tenant: undefined, sites: false, site: undefined, language: null, theme: null, visitor: null, can: null, form: "2.0", props: "{}" };
  test("cannot be made without the tenant or the site, in an app that has them", () => {
    for (const lacks of [{ tenants: true }, { tenants: true, tenant: [] }, { tenants: true, tenant: [""] }, { sites: true }, { sites: true, site: "" }]) {
      expect(() => keepKey({ ...parts, ...lacks })).toThrow(KeepRefusal);
    }
    expect(keepKey({ ...parts, tenants: true, tenant: ["a", "https://a", "1"] })).not.toBe(keepKey({ ...parts, tenants: true, tenant: ["b", "https://a", "1"] }));
  });
  test("a request whose tenant or site nobody said has no copy, and no fill", async () => {
    await visit(<Tasks head="x" />, { wiring: { siteId: () => undefined } });
    refused("tasks", "which site");
    expect(calls.every((one) => one.fill === null)).toBe(true);
    await expect(visit(<Tasks head="x" />, { wiring: { tenantOf: () => { throw new Error("a request with no tenant"); } } })).rejects.toThrow("a request with no tenant");
  });
  test("every part of it tells two copies apart, and none can be written into another", () => {
    const all = Object.keys(parts).filter((one) => !["tenants", "tenant", "sites", "site"].includes(one)) as (keyof KeyParts)[];
    const keys = new Set([keepKey(parts), ...all.map((one) => keepKey({ ...parts, [one]: '",0\n{}' }))]);
    expect(keys.size).toBe(all.length + 1);
  });

  const same = (a: unknown, b: unknown) => expect(encodeProps(a)).toBe(encodeProps(b));
  test("the props are the same whatever the order of their names, and an absent one is an undefined one", () => {
    same({ a: 1, b: [1, { c: null }] }, { b: [1, { c: null }], a: 1, d: undefined });
    for (const [a, b] of [[{ a: 1 }, { a: "1" }], [{ a: 0 }, { a: -0 }], [{ a: null }, {}], [{ a: [1, 2] }, { a: ["1,2"] }], [{ a: "\ud800" }, { a: "\ufffd" }], [{ a: ["b", "c"] }, { a: ['b","c'] }]]) {
      expect(encodeProps(a)).not.toBe(encodeProps(b));
    }
  });
  test("what the component is given is what the key says, and cannot be changed", () => {
    const given = { a: -0, b: "\ud800", c: [{ d: "\u2028" }], "<": 'x"' };
    const back = decodeProps(encodeProps(given));
    expect(back).toEqual(given);
    expect(Object.is(back.a, -0)).toBe(true);
    expect(() => ((back.c as { d: string }[])[0]!.d = "ada")).toThrow(TypeError);
  });
  test("what is no plain value is refused, by its place", () => {
    class Row { id = 1; }
    const sparse = [1, , 2];
    const cases: [unknown, string][] = [
      [{ since: new Date(0) }, "props.since is a Date"],
      [{ a: { b: [new Map()] } }, "props.a.b[0] is a Map"],
      [{ row: new Row() }, "props.row is a Row"],
      [{ f() {} }, "props.f is a function"],
      [{ e: <i /> }, "props.e is an element"],
      [{ p: Promise.resolve() }, "props.p is a promise"],
      [{ n: NaN }, "props.n is the number NaN"],
      [{ n: 1n }, "props.n is a bigint"],
      [{ s: Symbol("x") }, "props.s is a symbol"],
      [{ l: [undefined] }, "props.l[0] is undefined"],
      [{ l: sparse }, "props.l is a Array"],
      [{ l: Object.assign([1], { x: 1 }) }, "props.l is a Array"],
      [{ get now() { return 1; } }, "props.now is not a plain value"],
      [{ [Symbol("s")]: 1 }, "props is an object that is not plain"],
      [JSON.parse('{"__proto__":{"admin":true}}'), "__proto__"],
      [{ "a b": () => 1 }, 'props["a b"] is a function'],
    ];
    for (const [props, says] of cases) expect(() => encodeProps(props)).toThrow(says);
    const round: Record<string, unknown> = {};
    round.round = round;
    expect(() => encodeProps(round)).toThrow("levels deep");
  });
  test("a proxy cannot say one thing to the key and another to the component", () => {
    let n = 0;
    const props = new Proxy({} as Record<string, unknown>, { ownKeys: () => ["a"], getOwnPropertyDescriptor: () => ({ value: `v${n++}`, configurable: true, enumerable: true }) });
    const text = encodeProps(props);
    expect(JSON.stringify(decodeProps(text))).toBe(text);
  });
  test("two kilobytes of them, and not a byte more", () => {
    const room = 2048 - '{"a":""}'.length;
    expect(encodeProps({ a: "x".repeat(room) })).toHaveLength(2048);
    for (const over of ["x".repeat(room + 1), "\u20ac".repeat(room / 2), "\n".repeat(room - 1)]) expect(() => encodeProps({ a: over })).toThrow("over 2048 bytes");
    // (refused before it is counted: seconds, if it were)
    const huge = Array.from({ length: 5e6 }, () => 0);
    const began = performance.now();
    expect(() => encodeProps({ a: huge })).toThrow("over 2048 bytes");
    expect(performance.now() - began).toBeLessThan(300);
    // so with names, and none of them is read
    let read = 0;
    const wide = Object.defineProperty(Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => [`n${i}`, 0])), "a", { enumerable: true, get: () => ++read });
    expect(() => encodeProps({ a: wide })).toThrow("over 2048 bytes");
    expect(read).toBe(0);
  });
});

describe("what a browser is sent", () => {
  test("holds nothing of it: the build names the module that asks", async () => {
    const dir = mkdtempSync(join(import.meta.dir, "../../../examples/tasks/borgo-keep-"));
    try {
      writeFileSync(join(dir, "entry.ts"), 'import { keep } from "borgo-framework/keep";\nconsole.log(keep);\n');
      const built = await Bun.build({ entrypoints: [join(dir, "entry.ts")], plugins: [permissionImportGuard(dir)], throw: false });
      expect(built.success).toBe(false);
      expect(built.logs.join("\n")).toMatch(/entry\.ts imports borgo-framework\/keep.*BORGO_E4212/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("borgo export draws it in its place, without a word", async () => {
  expect(await visit(<Tasks head="x" />, { wiring: { render: false } })).toContain("wash");
  expect(calls.map((one) => one.fill)).toEqual([null]);
  expect(lines).toEqual([]);
});

test("an app that imports none of it loads none of it", () => {
  const src = join(import.meta.dir, "../src");
  const mine = /^(?:keep(-[a-z]+)?|live-server)\.ts$/;
  for (const file of new Bun.Glob("**/*.{ts,tsx,js}").scanSync(src)) {
    if (mine.test(file)) continue;
    // a type is nothing at run time; the server's import waits for the mark keep.ts leaves
    const taken = [...readFileSync(join(src, file), "utf8").matchAll(/^.*["'](?:\.\.?\/)+(?:keep(?:-[a-z]+)?|live-server)["'].*$/gm)].map((one) => one[0].trim()).filter((line) => !/^import type |import\("\.\/keep"\)\.KeepSlot|: import\("\.\/keep-server"\)\.KeepServer \| null = keepSlot$/.test(line));
    expect([file, taken]).toEqual([file, file === "server.ts" ? ['? (await import("./keep-server")).keepServer(keepSlot, {'] : []]);
  }
});

describe("keep()", () => {
  const make = (name: string, options: object = { revalidate: 1 }) => keep(name, options as never, () => null);
  test("is refused for a name that is taken or none, options that say nothing, and once requests are answered", () => {
    slot.host = null;
    make("make.one");
    expect(() => make("make.one")).toThrow(/taken by another in .*keep\.test\.tsx.*BORGO_E4211/);
    expect(() => make("")).toThrow("BORGO_E4211");
    expect(() => make("make.two", { revalidate: 0 })).toThrow("revalidate");
    expect(() => make("make.two", { revalidate: 1, per: ["tenant"] })).toThrow("in every key");
    expect(() => make("make.two", { revalidate: 1, tags: [""] })).toThrow("tags");
    keepServer(slot, bare);
    expect(() => make("make.two")).toThrow("while requests are being answered");
    expect(() => keepServer(slot, { ...bare, asked: false })).toThrow(/BORGO_ENGINE=2, which is not set.*BORGO_E4211/);
  });
});
