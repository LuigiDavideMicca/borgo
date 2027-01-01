// What borgo-framework/keep holds, for how long, and what a purge does to it.
// What a component may read is keep.test.tsx; the same with Go's front, a
// reload and more than one process is keep-live.test.ts.
import { reactContexts } from "../src/react-contexts";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import * as React from "react";
import { i18nRuntime } from "../src/i18n-server";
import { defineI18n } from "../src/index";
import { registerCsrf, withCsrf } from "../src/internal";
import type { KeepSlot } from "../src/keep";
import { keep } from "../src/keep";
import { keepServer, type KeepServer, type KeepWiring } from "../src/keep-server";
import { type Copy, KeepStore, PurgeCount, purgedBy, type Purge } from "../src/keep-store";
import { type PermissionScope, permissionSlot } from "../src/permission-scope";
import { can } from "../src/permissions";
import { collect, engine } from "./ssr-string/engine";
import { until } from "./patience";

const slot = (globalThis as unknown as Record<symbol, KeepSlot>)[Symbol.for("borgo.keep")]!;
slot.host = null;
registerCsrf(React as never);

// --- the front, its purges and its api ----------------------------------------
let epoch = "e1";
let log: Purge[] = [];
let down = false;
let pulls = 0;
const stated = () => `${epoch}.${log.length}`;
// what the api answers with, and what holds it back
let data = "one";
let gate: Promise<void> | null = null;
let fails: string | null = null;
let asked: { path: string; cookie: string | null }[] = [];
let onAsk: (() => void) | null = null;
const api = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/__borgo/purged") {
      pulls++;
      if (down) return new Response("no", { status: 500 });
      const [of, n] = (url.searchParams.get("since") ?? "").split(".");
      const known = of === epoch && Number(n) <= log.length;
      return Response.json({ now: stated(), known, purges: known ? log.slice(Number(n)) : null });
    }
    const cookie = req.headers.get("cookie");
    asked.push({ path: url.pathname, cookie });
    const was = data;
    onAsk?.();
    if (gate) await gate;
    // a tenant is called by the name of an open request, as in tenants.go
    if (gone.has(req.headers.get("X-Borgo-Tenant") ?? "none")) return Response.json({ error: "the call names no tenant" }, { status: 421 });
    const who = /user=(\w+)/.exec(cookie ?? "")?.[1] ?? "nobody";
    return fails ? Response.json({ error: fails }, { status: 500, headers: { "X-Borgo-Read": "-" } }) : Response.json(url.pathname === "/api/me" ? who : was, { headers: { "X-Borgo-Read": url.pathname === "/api/me" ? "session" : "-", "X-Borgo-Purged": stated() } });
  },
});
const base = `http://127.0.0.1:${api.port}`;
const before = permissionSlot().current;
afterAll(() => {
  api.stop(true);
  permissionSlot().current = before;
});
const gone = new Set<string>();
const held = () => {
  let open = () => {};
  gate = new Promise((done) => (open = done));
  return () => (open(), (gate = null));
};

// until the api was asked so many times more than before
const asks = (more: number, before = asked.length) => until("what a fill asks the api", () => asked.length >= before + more);

// --- the components ------------------------------------------------------------
type Any = (...args: unknown[]) => Promise<any>;
const mayDo = (): Promise<boolean> => (can as any)("t.do");
let drawn: string[] = [];
const value = async (name: string, api: unknown) => (drawn.push(name), await (api as Any)("GET /api/value"));
const One = keep("s.one", { revalidate: 60, tags: ["one"] }, async (_: object, { api }) => <p>{await value("one", api)}</p>);
const Row = keep("s.row", { revalidate: 60, tags: ({ id }: { id: number }) => [`row:${id}`] }, async ({ id }: { id: number }, { api }) => <p>{id} {await value("row", api)}</p>);
// (many at once ask nothing of the api: hundreds of connections in one turn are refused by a busy machine)
const Tagged = keep("s.tagged", { revalidate: 60, tags: ({ id }: { id: number }) => [`row:${id}`] }, ({ id }: { id: number }) => <p>{id}</p>);
const Brief = keep("s.brief", { revalidate: 0.05, tags: ["brief"] }, async (_: object, { api }) => <p>{await value("brief", api)}</p>);
const Manual = keep("s.manual", { revalidate: "manual", tags: [" caf\u0065\u0301 "] }, async (_: object, { api }) => <p>{await value("manual", api)}</p>);
const Mine = keep("s.mine", { revalidate: 0.05, per: ["visitor"] }, async (_: object, { api }) => (drawn.push("mine"), <p>{await (api as Any)("GET /api/me")}</p>));
const May = keep("s.may", { revalidate: 60, can: ["t.do" as never] }, async (): Promise<React.ReactNode> => (drawn.push("may"), <p>{String(await mayDo())}</p>));
const Outer = keep("s.outer", { revalidate: "manual", tags: ["outer"] }, () => <div><One /><Row id={7} /></div>);
const Friends = React.createContext("nobody's");
const Default = keep("s.default", { revalidate: 60 }, () => <p>{React.useContext(Friends)}</p>);
const user = new AsyncLocalStorage<string>();
const Store = keep("s.store", { revalidate: 60 }, () => <p>{user.getStore() ?? "empty"}</p>);
const Ids = keep("s.ids", { revalidate: 60 }, () => { const id = React.useId(); return <label htmlFor={id}><input id={id} /></label>; });
const Throws = keep("s.throws", { revalidate: 60 }, async (_: object, { api }): Promise<React.ReactNode> => { await value("throws", api); throw new Error("the row of ada"); });
const Refuses = keep("s.refuses", { revalidate: 60 }, async (_: object, { api }): Promise<React.ReactNode> => { await value("refuses", api); throw Object.assign(new Error("the row of ada"), { status: 404, row: "ada's" }); });
const Fetches = keep("s.fetches", { revalidate: 60 }, async () => <p>{(await fetch(`${base}/api/value`)).status}</p>);
const Wide = keep("s.wide", { revalidate: 60 }, ({ n }: { n: number }) => (drawn.push("wide"), <p>{n} {"x".repeat(1000)}</p>));
const Other = keep("s.other", { revalidate: 60 }, () => (drawn.push("other"), <p>other</p>));
const Whole = keep("s.whole", { revalidate: 60, per: ["visitor"] }, async (_: object, { api, session, locals }): Promise<React.ReactNode> => <p>{await (api as Any)("GET /api/me")} {(session as { is: string } | null)?.is} {(locals as { is?: string } | null)?.is}</p>);
const Broken = keep("s.broken", { revalidate: 60 }, () => <React.Suspense fallback="wait"><Part /></React.Suspense>);
const Part = (): React.ReactNode => { if (fails) throw new Error(fails); return "whole"; };
const Asks = keep("s.asks", { revalidate: 60 }, async (_: object, { api }) => (drawn.push("asks"), <p>{await (api as Any)("GET /api/me")}</p>));
const Pictured = keep("s.pictured", { revalidate: 60 }, () => <tr><td><img src="/a.png" /></td></tr>);
const Fraction = keep("s.fraction", { revalidate: 60.00051 }, () => <p>x</p>);
const Second = keep("s.second", { revalidate: 1 }, () => <p>x</p>);
const anonymous = new (AsyncLocalStorage as unknown as new (options: object) => AsyncLocalStorage<string>)({ defaultValue: "anonymous" });
const WithDefault = keep("s.with-default", { revalidate: 60 }, () => (drawn.push("default"), anonymous.getStore()) && <p>{anonymous.getStore()} {anonymous.run("inside", () => anonymous.getStore())}</p>);
let bound: (() => unknown) | null = null;
const CallsBound = keep("s.bound", { revalidate: 60 }, () => <p>{String(bound?.())}</p>);
const Everything = keep("s.everything", { revalidate: 0.01, tags: ["who"], per: ["visitor", "language"], can: ["t.do" as never] }, async (_: object, { api, t, site, ...rest }): Promise<React.ReactNode> => {
  drawn.push("everything");
  const { tenant, session } = rest as unknown as { tenant: { id: string }; session: { name: string } };
  return <p>{await (api as Any)("GET /api/me")} {session.name} {String(await mayDo())} {t("hi")} {(tenant ?? site).id}</p>;
});
const Tongue = keep("s.tongue", { revalidate: 0.01, tags: ["who"], per: ["language"] }, async (_: object, { lang, t }) => (await Bun.sleep(1), drawn.push("tongue"), <p>{lang} {t("hi")}</p>));
const Place = keep("s.place", { revalidate: 60, tags: ["who"] }, async (_: object, { site, ...rest }) => (await Bun.sleep(1), drawn.push("place"), <p>{((rest as unknown as { tenant?: { id: string } }).tenant ?? site!).id}</p>));
const BadTags = keep("s.bad-tags", { revalidate: 60, tags: (() => [1]) as never }, () => <p>x</p>);

// --- a server that lives through many requests ------------------------------------
let lines: string[] = [];
const wiring: KeepWiring = {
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
  apiFor: (req) => (async (route: string) => { const res = await fetch(base + route.split(" ")[1], { headers: { cookie: req.headers.get("cookie") ?? "" } }); if (!res.ok) throw new Error("the api failed"); return res.json(); }) as never,
  log: (line) => void lines.push(line),
};
type Visit = { user?: string; shared?: boolean; said?: string | null; around?: (tree: React.ReactNode) => React.ReactNode; may?: boolean; tenant?: string; more?: Record<string, string>; before?: (api: Any) => unknown };
let sealed = new Headers();
const scopes = new AsyncLocalStorage<PermissionScope>();
function open(more: Partial<KeepWiring> = {}) {
  const all = { ...wiring, ...more };
  const server: KeepServer = keepServer(slot, all);
  return async (tree: React.ReactNode, { user: name, shared, said = stated(), around = (one) => one, may = false, tenant, more: others, before }: Visit = {}): Promise<string> => {
    permissionSlot().current = () => server.permissions() ?? scopes.getStore();
    const scope = { ask: async (_: string, of: unknown[]) => ({ allowed: of.map(() => may), session: true }) } as unknown as PermissionScope;
    const headers: Record<string, string> = { ...(said === null ? {} : { "X-Borgo-Purged": said }), ...others, ...(name ? { cookie: `user=${name}`, "X-Borgo-Session": Buffer.from(JSON.stringify({ name })).toString("base64url") } : {}), ...(shared ? { "X-Borgo-Shared": "1" } : {}), ...(tenant ? { tenant } : {}) };
    const req = new Request("http://localhost/page", { headers });
    const Page = async () => (before ? (await before(all.apiFor(req) as never), tree) : tree);
    const run = () =>
      server.around(async () => {
        const owner = server.page({ module: {}, layouts: [], pattern: "/page", file: "page.tsx" } as never, { has: () => false });
        const { html } = await collect(engine.renderToHtml(withCsrf(around(<main><Page /></main>), "t"), { layers: { plain: true }, owner }));
        sealed = new Headers();
        if (shared) server.seal(sealed);
        return new Response(html);
      })(req);
    const res = await scopes.run(scope, () => (name ? user.run(name, run) : run()));
    return (await res.text()).replaceAll("<!-- -->", "").replace(/^<main>|<\/main>$/g, "");
  };
}
const tenants = { tenantOf: (req: Request) => { const id = req.headers.get("tenant")!; return { tenant: { id, origin: `https://${id}.example` }, stamp: "1" }; } };
beforeEach(() => {
  [epoch, log, down, pulls, data, gate, fails, asked, onAsk, drawn, lines] = ["e1", [], false, 0, "one", null, null, [], null, [], []];
});

test("an image in a copy is not preloaded from the middle of a table", async () => {
  expect(await open()(<table><tbody><Pictured /></tbody></table>)).toBe('<table><tbody><tr><td><img src="/a.png"/></td></tr></tbody></table>');
});
describe("whoever began a fill", () => {
  const named = (name: string) => ({ user: name, tenant: "t", more: { "X-Borgo-Tenant": `${name}.stated` } });
  test("and left takes the fill along, and not the others who wait nor the copy", async () => {
    const visit = open(tenants);
    const release = held();
    const all = ["ada", "bob", "cat", "dan"].map((name) => visit(<One />, named(name)));
    await Bun.sleep(20);
    // she leaves, and so does the first who takes over
    gone.add("ada").add("bob");
    release();
    const [ada, bob, ...others] = await Promise.allSettled(all);
    expect([ada!.status, bob!.status]).toEqual(["rejected", "rejected"].map(() => expect.any(String)));
    expect(others.map((one) => (one as PromiseFulfilledResult<string>).value)).toEqual(["<p>one</p>", "<p>one</p>"]);
    drawn = [];
    expect(await visit(<One />, named("eve"))).toBe("<p>one</p>");
    expect([drawn, lines]).toEqual([[], []]);
    gone.clear();
  });
  test("again and again: whoever comes next is drawn it once, and it is kept", async () => {
    const visit = open(tenants);
    for (let i = 0; i < 5; i++) {
      gone.add(`left${i}`);
      await visit(<One />, named(`left${i}`)).catch(() => {});
    }
    drawn = [];
    await visit(<One />, named("eve"));
    await visit(<One />, named("fay"));
    expect([drawn, lines]).toEqual([["one"], []]);
    gone.clear();
  });
  test("is not said to have left by a call that names no tenant: that is the component's to put right", async () => {
    gone.add("none");
    await open(tenants)(<Fetches />, named("ada")).catch(() => {});
    gone.clear();
    expect(lines.join()).toContain("nobody can say what that read");
  });
  test("and saw it fail tells the others its status, and nothing it said", async () => {
    const visit = open();
    const release = held();
    const begun = asks(1), [ada, bob] = [visit(<Refuses />, { user: "ada" }), visit(<Refuses />, { user: "bob" })].map((one) => one.catch((error) => error));
    await begun;
    await Bun.sleep(20);
    release();
    expect(await ada).toMatchObject({ message: "the row of ada", status: 404, row: "ada's" });
    const told = await bob;
    expect(told.status).toBe(404);
    expect(JSON.stringify([told.message, { ...told }])).not.toMatch(/ada/);
  });
});

describe("a value of the request's that a fill comes by", () => {
  test("through the default of an async context, is refused where the visitor has another", async () => {
    const visit = open();
    expect(await visit(<WithDefault />)).toBe("<p>anonymous inside</p>");
    // the default is nothing, and the copy is found with it
    expect(await visit(<WithDefault />)).toBe("<p>anonymous inside</p>");
    expect([drawn, lines]).toEqual([["default"], []]);
    const ada = await anonymous.run("ada", () => visit(<WithDefault />));
    expect(ada).toBe("<p>ada inside</p>");
    expect(lines.join()).toContain("async context");
    lines = [];
    expect(await anonymous.run("bob", () => open()(<WithDefault />))).toBe("<p>bob inside</p>");
    expect(lines.join()).toContain("async context");
  });
  test("through a callback bound to another request, is refused", async () => {
    const visit = open();
    bound = user.run("ada", () => AsyncLocalStorage.bind(() => user.getStore()));
    await visit(<CallsBound />, { user: "ada" });
    expect(lines.join()).toMatch(/<s\.bound> \([^)]*test\/keep-store\.test\.tsx\): read an async context/);
    bound = () => "nobody's";
    expect(await open()(<CallsBound />, { user: "bob" })).toBe("<p>nobody&#x27;s</p>");
  });
});

describe("a copy", () => {
  test("is drawn once and is the same output, with ids of its own in each place", async () => {
    const visit = open();
    expect(await visit(<One />)).toBe("<p>one</p>");
    data = "two";
    expect(await visit(<One />, { user: "ada" })).toBe("<p>one</p>");
    expect(drawn).toEqual(["one"]);
    const twice = await visit(<><Ids /><Ids /></>);
    const ids = [...twice.matchAll(/for="([^"]+)"><input id="([^"]+)"/g)].map(([, a, b]) => [a, b]);
    expect(ids).toHaveLength(2);
    expect(ids[0]![0]).toBe(ids[0]![1]!);
    expect(ids[1]![0]).toBe(ids[1]![1]!);
    expect(ids[0]![0]).not.toBe(ids[1]![0]!);
    expect(lines).toEqual([]);
  });
  test("is found without waiting for anything", async () => {
    const visit = open();
    await visit(<One />);
    const html = engine.renderToHtml;
    let sync: unknown;
    // a page whose components are all kept is written in one go, as a string and not a promise
    const server = slot.host!;
    slot.host = { ...server, draw: (kept, props) => (sync = server.draw(kept, props)) as never };
    await visit(<One />);
    slot.host = server;
    expect(sync).not.toBeInstanceOf(Promise);
    expect(html).toBe(engine.renderToHtml);
  });
  test("is of its props", async () => {
    const visit = open();
    expect(await visit(<><Row id={1} /><Row id={2} /><Row id={1} /></>)).toBe("<p>1 one</p><p>2 one</p><p>1 one</p>");
    expect(drawn).toEqual(["row", "row"]);
  });
  test("under a page that provides what it did not find is refused, and stays for the others", async () => {
    const visit = open();
    const around = (tree: React.ReactNode) => <Friends.Provider value="ada's">{tree}</Friends.Provider>;
    expect(await visit(<Default />)).toBe("<p>nobody&#x27;s</p>");
    expect(await visit(<Default />, { around })).toBe("<p>ada&#x27;s</p>");
    expect(lines.join()).toContain("BORGO_E4210");
    expect(await visit(<Default />)).toBe("<p>nobody&#x27;s</p>");
    lines = [];
    expect(await visit(<Store />)).toBe("<p>empty</p>");
    expect(await visit(<Store />, { user: "ada" })).toBe("<p>ada</p>");
    expect(lines.join()).toContain("async context");
    expect(await visit(<Store />)).toBe("<p>empty</p>");
  });
  test("so is one that is still being drawn, for whoever waits", async () => {
    const visit = open();
    const Slow = slowDefault;
    const release = held();
    const begun = asks(1), first = visit(<Slow />);
    const second = visit(<Slow />, { around: (tree) => <Friends.Provider value="ada's">{tree}</Friends.Provider> });
    await begun;
    await Bun.sleep(20);
    release();
    expect(await first).toBe("<p>one nobody&#x27;s</p>");
    expect(await second).toBe("<p>one ada&#x27;s</p>");
  });
  test("of one visitor is no other's, nor of one answer to a permission another's", async () => {
    const visit = open();
    for (const name of ["ada", "bob", "ada"]) expect(await visit(<Mine />, { user: name })).toBe(`<p>${name}</p>`);
    for (const may of [true, false, true, false]) expect(await visit(<May />, { may })).toBe(`<p>${may}</p>`);
    expect(drawn.filter((one) => one === "may")).toHaveLength(2);
  });
  test("of one visitor holds all that the fill is given of them", async () => {
    const visit = open();
    const word = (value: string) => Buffer.from(JSON.stringify({ is: value })).toString("base64url");
    const as = (cookie: string, session: string, locals: string) => ({ more: { cookie, "X-Borgo-Session": word(session), "X-Borgo-Locals": word(locals) } });
    for (const [cookie, session, locals] of [["user=ada", "s1", "l1"], ["user=bob", "s1", "l1"], ["user=ada", "s2", "l1"], ["user=ada", "s1", "l2"], ["user=ada", "s1", "l1"]] as const) {
      expect(await visit(<Whole />, as(cookie, session, locals))).toBe(`<p>${cookie.slice(5)} ${session} ${locals}</p>`);
    }
  });
  test("with a part that failed is not kept, though the page is whole", async () => {
    const visit = open();
    fails = "no";
    expect(await visit(<Broken />, { shared: true })).toContain("wait");
    expect(sealed.get("X-Borgo-Unkept")).toContain("s.broken was not kept");
    fails = null;
    expect(await visit(<Broken />)).toContain("whole");
    expect(lines.join()).toContain("a part of it failed");
  });
  test("of a component that was refused a moment ago is not tried for each visitor", async () => {
    const visit = open();
    await visit(<Asks />);
    drawn = [];
    for (let i = 0; i < 3; i++) await visit(<Asks />);
    expect(drawn).toEqual(["asks", "asks", "asks"]);
  });
  test("of one tenant is no other's", async () => {
    const visit = open(tenants);
    await visit(<One />, { tenant: "a" });
    data = "two";
    expect(await visit(<One />, { tenant: "b" })).toBe("<p>two</p>");
    expect(await visit(<One />, { tenant: "a" })).toBe("<p>one</p>");
  });
  test("is not made with tags that are none", async () => {
    expect(await open()(<BadTags />)).toBe("<p>x</p>");
    expect(lines.join()).toContain("tags that are not a list of names");
  });
  test("is not made for a request whose front numbers no purges", async () => {
    const visit = open();
    for (const said of [null, "", "e1", "e1.x", ".1", "e1.-1"]) await visit(<One />, { said });
    expect(drawn).toHaveLength(6);
  });
});
const slowDefault = (() => {
  const was = slot.host;
  slot.host = null;
  const made = keep("s.slow-default", { revalidate: 60 }, async (_: object, { api }) => { const said = await value("slow", api); return <p>{said} <Reads /></p>; });
  slot.host = was;
  return made;
})();
function Reads() {
  return <>{React.useContext(Friends)}</>;
}

describe("time", () => {
  test("an old copy is given while the next is drawn, once", async () => {
    const visit = open();
    await visit(<Brief />);
    await Bun.sleep(60);
    data = "two";
    const release = held(), renewal = asks(1);
    expect(await Promise.all([visit(<Brief />), visit(<Brief />)])).toEqual(["<p>one</p>", "<p>one</p>"]);
    await renewal;
    expect(drawn).toHaveLength(2);
    release();
    await until("the new copy", async () => (await visit(<Brief />)) === "<p>two</p>");
  });
  test("it goes on after a fill that failed, which is not tried again at once", async () => {
    const visit = open();
    await visit(<Brief />);
    await Bun.sleep(60);
    fails = "the row of ada";
    for (let i = 0; i < 4; i++) {
      expect(await visit(<Brief />)).toBe("<p>one</p>");
      if (!i) await until("the word of the fill that failed", () => lines.length > 0);
      await Bun.sleep(10);
    }
    expect(drawn).toHaveLength(2);
    expect(lines).toHaveLength(1);
  });
  test("never of what is one visitor's, of a tenant, or for a page that is kept", async () => {
    const visit = open();
    await visit(<Mine />, { user: "ada" });
    await Bun.sleep(60);
    const before = asked.length;
    await visit(<Mine />, { user: "ada" });
    expect(asked.length).toBe(before + 1);
    await visit(<Brief />);
    await Bun.sleep(60);
    data = "two";
    expect(await visit(<Brief />, { shared: true })).toBe("<p>two</p>");
    const withTenants = open(tenants);
    await withTenants(<Brief />, { tenant: "a" });
    await Bun.sleep(60);
    data = "three";
    expect(await withTenants(<Brief />, { tenant: "a" })).toBe("<p>three</p>");
  });
  test("a fill that hangs ends, and holds its key no longer", async () => {
    const visit = open({ fillMs: 1_000 });
    const release = held();
    const both = await Promise.allSettled([visit(<One />), visit(<One />)]);
    expect(both.map((one) => one.status)).toEqual(["rejected", "rejected"]);
    expect(String((both[0] as PromiseRejectedResult).reason)).toContain("was not drawn within 1 seconds");
    release();
    data = "two";
    // nor is it stored when it comes to its end all the same
    await Bun.sleep(20);
    expect(await visit(<One />)).toBe("<p>two</p>");
  });
});

// how many run is BORGO_MAX_RENDERS's; who waits, and in whose share, is keep-places.test.ts
describe("with as many fills as may be under way", () => {
  const from = (client: string) => ({ user: client, more: { "X-Borgo-Client": client } });
  test("one more waits a moment, and is then drawn in its place, for its visitor alone and with nothing remembered against it", async () => {
    const visit = open({ renders: 1 });
    const release = held();
    const begun = asks(1), first = visit(<Row id={1} />, from("ada"));
    await begun;
    const began = Date.now();
    const second = visit(<><Tagged id={2} /></>, from("bob"));
    expect(await second).toBe("<p>2</p>");
    expect(Date.now() - began).toBeGreaterThan(900);
    release();
    expect(await first).toBe("<p>1 one</p>");
    // and is kept the next time
    await visit(<Row id={2} />, from("bob"));
    drawn = [];
    expect(await visit(<Row id={2} />, from("cat"))).toBe("<p>2 one</p>");
    expect([drawn, lines]).toEqual([[], []]);
  });
  test("one that waits is drawn when its turn comes, once for all who wait for it", async () => {
    const visit = open({ renders: 1 });
    const release = held();
    const begun = asks(1), first = visit(<Row id={1} />, from("ada"));
    await begun;
    const others = ["bob", "cat", "dan"].map((name) => visit(<Row id={2} />, from(name)));
    await Bun.sleep(20);
    release();
    expect([await first, ...(await Promise.all(others))]).toEqual(["<p>1 one</p>", "<p>2 one</p>", "<p>2 one</p>", "<p>2 one</p>"]);
    expect(drawn).toEqual(["row", "row"]);
  });
  test("past the line it is drawn in its place at once", async () => {
    const visit = open({ renders: 1 });
    const release = held();
    const begun = asks(1), all = [visit(<Row id={1} />, from("ada"))];
    await begun;
    // (one runs and four wait, three of them one client's)
    for (let id = 2; id < 6; id++) all.push(visit(<Row id={id} />, from(id < 5 ? "ada" : "cat")));
    await Bun.sleep(20);
    const began = Date.now();
    expect(await visit(<Tagged id={9} />, from("bob"))).toBe("<p>9</p>");
    // (one that waits does for a second: see the first of these)
    expect(Date.now() - began).toBeLessThan(900);
    release();
    await Promise.all(all);
    expect(lines).toEqual([]);
  });
  test("an old copy goes on being given, and the next visitor with a place draws the new one", async () => {
    const visit = open({ renders: 1 });
    expect(await visit(<Brief />, from("ada"))).toBe("<p>one</p>");
    const release = held();
    const began = asks(1), other = visit(<Row id={1} />, from("ada"));
    await began;
    await Bun.sleep(80);
    data = "two";
    drawn = [];
    expect(await visit(<Brief />, from("bob"))).toBe("<p>one</p>");
    expect([drawn, lines]).toEqual([[], []]);
    release();
    await other;
    expect(await visit(<Brief />, from("bob"))).toBe("<p>one</p>");
    await until("the fill of the new one", () => drawn.length > 0);
    expect(drawn).toEqual(["brief"]);
    await until("the new copy", async () => (await visit(<Brief />, from("bob"))) === "<p>two</p>");
  });
  test("a page kept for everybody waits for none: its render is counted by the front, and it would not be kept without them", async () => {
    const visit = open({ renders: 1 });
    const release = held();
    const begun = asks(1), first = visit(<Row id={1} />, from("ada"));
    await begun;
    const shared = visit(<><Tagged id={3} /><Tagged id={4} /></>, { shared: true });
    expect(await Promise.race([shared, Bun.sleep(900).then(() => "it waited")])).toBe("<p>3</p><p>4</p>");
    expect([sealed.get("X-Borgo-Unkept"), sealed.get("X-Borgo-Kept")]).toEqual([null, expect.any(String)]);
    release();
    await first;
  });
});

describe("one fill for all who ask", () => {
  test("ten visitors, one call of the api", async () => {
    const visit = open();
    const release = held();
    const begun = asks(1), all = Promise.all(Array.from({ length: 10 }, (_, i) => visit(<One />, { user: `u${i}` })));
    await begun;
    await Bun.sleep(20);
    release();
    expect(new Set(await all)).toEqual(new Set(["<p>one</p>"]));
    expect(asked).toEqual([{ path: "/api/value", cookie: null }]);
  });
  test("one that fails keeps nothing, and its words are of whoever began it", async () => {
    const visit = open();
    const release = held();
    const begun = asks(1), all = Promise.allSettled(["ada", "bob"].map((name) => visit(<Throws />, { user: name })));
    await begun;
    await Bun.sleep(20);
    release();
    const [first, second] = (await all).map((one) => String((one as PromiseRejectedResult).reason));
    expect(first).toContain("the row of ada");
    expect(second).toContain("<s.throws>");
    expect(second).not.toContain("ada");
    await visit(<Throws />).catch(() => {});
    expect(drawn.filter((one) => one === "throws")).toHaveLength(2);
  });
});

describe("a purge", () => {
  const purge = (one: Purge) => void log.push(one);
  test("of a tag drops what has it, before the next lookup", async () => {
    const visit = open();
    const all = <><One /><Row id={1} /><Row id={2} /></>;
    await visit(all);
    data = "two";
    purge({ tag: "row:1" });
    expect(await visit(all)).toBe("<p>one</p><p>1 two</p><p>2 one</p>");
    purge({ tag: "nobody has it" });
    expect(await visit(all)).toBe("<p>one</p><p>1 two</p><p>2 one</p>");
    purge({});
    expect(await visit(all)).toBe("<p>two</p><p>1 two</p><p>2 two</p>");
    // one pull for each, however many asked
    expect(pulls).toBe(3);
  });
  test("compares tags as they read", async () => {
    const visit = open();
    await visit(<Manual />);
    data = "two";
    purge({ tag: "caf\u00e9" });
    expect(await visit(<Manual />)).toBe("<p>two</p>");
  });
  test("of a tenant is no other's", async () => {
    const visit = open(tenants);
    const both = async () => [await visit(<One />, { tenant: "a" }), await visit(<One />, { tenant: "b" })];
    await both();
    data = "two";
    purge({ tenant: "a", tag: "one" });
    expect(await both()).toEqual(["<p>two</p>", "<p>one</p>"]);
    data = "three";
    purge({ tenant: "b" });
    expect(await both()).toEqual(["<p>two</p>", "<p>three</p>"]);
    purge({ tag: "one" });
    expect(await both()).toEqual(["<p>three</p>", "<p>three</p>"]);
  });
  test("reaches an outer component through the tags of what is in it", async () => {
    const visit = open();
    await visit(<Outer />);
    for (const tag of ["row:7", "one", "outer"]) {
      data = `after ${tag}`;
      purge({ tag });
      expect(await visit(<Outer />)).toBe(`<div><p>after ${tag}</p><p>7 after ${tag}</p></div>`);
    }
  });
  test("during a fill: those who asked before are given it, nobody after, and it is not stored", async () => {
    const visit = open();
    for (const tag of ["row:7", "one", "outer"]) {
      data = "old";
      const release = held();
      const before = asked.length, first = visit(<Outer />);
      await asks(2, before);
      data = "new";
      purge({ tag });
      const second = visit(<Outer />);
      await asks(3, before);
      await Bun.sleep(20);
      release();
      expect([tag, await first]).toEqual([tag, "<div><p>old</p><p>7 old</p></div>"]);
      expect(await second).toBe("<div><p>new</p><p>7 new</p></div>");
      expect(await visit(<Outer />)).toBe("<div><p>new</p><p>7 new</p></div>");
      purge({});
    }
  });
  test("during a fill, heard of through another component: it is not stored either", async () => {
    const visit = open();
    const release = held();
    const before = asked.length, first = visit(<Outer />);
    await asks(2, before);
    data = "new";
    purge({ tag: "row:7" });
    await visit(<Other />);
    release();
    expect(await first).toBe("<div><p>one</p><p>7 one</p></div>");
    expect(await visit(<Outer />)).toBe("<div><p>new</p><p>7 new</p></div>");
  });
  test("during a fill that is not of it: the newer of the two is what stays", async () => {
    const visit = open();
    const release = held();
    const before = asked.length, first = visit(<One />);
    await asks(1, before);
    gate = null;
    data = "new";
    purge({ tag: "another" });
    expect(await visit(<One />)).toBe("<p>new</p>");
    release();
    expect(await first).toBe("<p>one</p>");
    expect(await visit(<One />)).toBe("<p>new</p>");
  });
  test("of a site's tag is of every component of the site", async () => {
    const visit = open({ siteId: (req) => req.headers.get("site")!, siteFor: (req) => ({ id: req.headers.get("site")!, origin: "https://x.example" }) as never });
    const both = async () => [await visit(<One />, { more: { site: "s1" } }), await visit(<One />, { more: { site: "s2" } })];
    await both();
    data = "two";
    purge({ tag: "site:s1" });
    expect(await both()).toEqual(["<p>two</p>", "<p>one</p>"]);
  });
  test("that another server speaks of is not heard", async () => {
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { headers: { "X-Borgo-Purged": "e1.99" } }) });
    const visit = open();
    await visit(<One />);
    await fetch(other.url);
    await visit(<One />);
    expect([pulls, drawn]).toEqual([0, ["one"]]);
    other.stop(true);
  });
  test("that this process hears of only after the fill ended", async () => {
    const visit = open();
    onAsk = () => {
      onAsk = null;
      purge({ tag: "one" });
      data = "two";
    };
    expect(await visit(<One />)).toBe("<p>one</p>");
    expect(await visit(<One />)).toBe("<p>two</p>");
  });
  test("by a handler the page itself called is seen by that page", async () => {
    const visit = open();
    await visit(<One />);
    data = "two";
    const said = stated();
    // the page's request was stated the number from before
    expect(await visit(<One />, { said, before: async (api) => (purge({ tag: "one" }), await api("GET /api/value")) })).toBe("<p>two</p>");
  });
  test("nobody can tell of drops everything, and keeps nothing for that request", async () => {
    const visit = open();
    await visit(<Row id={1} />);
    data = "two";
    purge({ tag: "another" });
    down = true;
    expect(await visit(<Row id={1} />)).toBe("<p>1 two</p>");
    down = false;
    data = "three";
    expect(await visit(<Row id={1} />)).toBe("<p>1 three</p>");
    data = "four";
    expect(await visit(<Row id={1} />)).toBe("<p>1 three</p>");
    // another front, with a count of its own
    epoch = "e2";
    log = [];
    expect(await visit(<Row id={1} />)).toBe("<p>1 four</p>");
  });
  test("a number the front never said is believed by nobody", async () => {
    const visit = open();
    await visit(<One />);
    await visit(<One />, { said: "e1.99" });
    expect(pulls).toBe(2);
    data = "two";
    expect(await visit(<One />)).toBe("<p>one</p>");
  });
});

describe("a page that is kept", () => {
  const seal = () => /^(\d+|-);(.*)$/.exec(sealed.get("X-Borgo-Kept") ?? "")?.slice(1);
  test("says the tags of its components and the shortest of their times", async () => {
    const visit = open();
    for (const _ of ["drawn", "from its copy"]) {
      await visit(<><Outer /><Row id={1} /></>, { shared: true });
      const [seconds, tags] = seal()!;
      expect(Number(seconds)).toBeWithin(55_000, 60_001);
      expect(JSON.parse(decodeURIComponent(tags!)).sort()).toEqual(["one", "outer", "row:1", "row:7"]);
      expect(sealed.has("X-Borgo-Unkept")).toBe(false);
    }
    await visit(<Manual />, { shared: true });
    expect(seal()).toEqual(["-", encodeURIComponent('["caf\u00e9","cafe\u0301"]')]);
    // a component that is good for a second leaves its page more than none
    await visit(<Second />, { shared: true });
    expect(Number(seal()![0])).toBeWithin(500, 1_001);
    // go reads a whole number, and takes anything else for none
    await visit(<Fraction />, { shared: true });
    expect(seal()![0]).toMatch(/^\d+$/);
    await visit(<p />, { shared: true });
    expect([...sealed]).toEqual([]);
  });
  test("is not, with what is one visitor's in it, or more tags than a header holds", async () => {
    const visit = open();
    // the copy of whoever has no cookie is there, and is that visitor's all the same
    await visit(<Whole />);
    await visit(<Whole />, { shared: true });
    expect(sealed.get("X-Borgo-Unkept")).toContain("s.whole is one visitor's");
    await visit(<May />, { shared: true });
    expect(sealed.get("X-Borgo-Unkept")).toContain("s.may is one visitor's (can)");
    await visit(<><One /><Mine /></>, { shared: true });
    expect(sealed.get("X-Borgo-Unkept")).toContain("s.mine is one visitor's");
    expect(sealed.has("X-Borgo-Kept")).toBe(false);
    await visit(<>{Array.from({ length: 900 }, (_, i) => <Tagged key={i} id={i} />)}</>, { shared: true });
    expect(sealed.get("X-Borgo-Unkept")).toContain("bytes of tags");
  });
});

test.each(["tenants", "sites"])("whoever asks, in whatever order and at once, is given nobody else's: an app with %s", async (which) => {
  const tenanted = which === "tenants";
  globalThis.__BORGO_TENANTS__ = tenanted;
  const languages = { ...i18nRuntime(defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: "never" })), messages: { en: { hi: "hi" }, it: { hi: "ciao" } } };
  const site = (req: Request) => req.headers.get("site")!;
  const visit = open({
    ...(tenanted ? { ...tenants, siteFor: (req) => tenants.tenantOf(req).tenant as never } : { siteId: site, siteFor: (req) => ({ id: site(req), origin: `https://${site(req)}.example` }) as never }),
    languages,
    bytes: 60_000, entries: 40,
  });
  // what each request may be shown: its own four words, and never another's
  const people = ["ada", "bob"].flatMap((name) => ["p1", "p2", "p3"].flatMap((of) => ["en", "it"].map((lang) => ({ name, of, lang }))));
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 12; round++) {
    const order = [...people, ...people].sort(() => random(3) - 1);
    await Promise.all(
      order.map(async ({ name, of, lang }, i) => {
        if (i % 7 === 3) log.push([{ tag: "who" }, { tenant: of }, {}, { tag: "nobody" }][random(4)]!);
        const more = { "X-Borgo-Language": lang, site: of };
        const html = await visit(<><Everything /><Tongue /><Place /></>, { user: name, tenant: of, more, may: name === "ada" });
        const { hi } = languages.messages[lang as "en"] as { hi: string };
        expect(html).toBe(`<p>${name} ${name} ${name === "ada"} ${hi} ${of}</p><p>${lang} ${hi}</p><p>${of}</p>`);
      }),
    );
  }
  expect(lines).toEqual([]);
  // and there were copies to mistake
  expect(drawn.length).toBeLessThan(12 * 2 * people.length * 3);
  globalThis.__BORGO_TENANTS__ = undefined;
});

describe("the limits", () => {
  const copy = (name: string, tenant = "", size = 100): Copy => ({ html: [["x".repeat(size)]], holes: [], islands: 0, token: "", tenant, name, tags: [], until: Infinity, contexts: new Set(), stores: new Set() });
  test("a flood of one component's props empties nobody else's", async () => {
    const visit = open({ bytes: 40_000 });
    await visit(<Other />);
    for (let n = 0; n < 60; n++) await visit(<Wide n={n} />);
    drawn = [];
    await visit(<Other />);
    await visit(<Wide n={59} />);
    expect(drawn).toEqual([]);
    await visit(<Wide n={0} />);
    expect(drawn).toEqual(["wide"]);
  });
  test("who holds the most is known by what is held now, and not by what was", () => {
    for (const [store, size] of [[new KeepStore(0, 4), 1], [new KeepStore(6_000), 900]] as const) {
      for (const key of ["a3", "a1", "a2", "a1", "a2", "a1", "a2"]) {
        store.set(key, copy("a", "gone", size));
        if (key !== "a3") store.delete(key);
      }
      for (const key of ["b1", "b2", "b3", "b4"]) store.set(key, copy("b", "here", size));
      expect(store.get("a3")).toBeDefined();
      for (const key of ["a3", "b1", "b2", "b3", "b4"]) store.delete(key);
      expect((store as unknown as { tenants: Map<string, unknown> }).tenants.size).toBe(0);
    }
  });
  test("bytes, entries, and one that is too large", () => {
    const store = new KeepStore(10_000, 5, 2_000);
    for (let i = 0; i < 100; i++) store.set(`k${i}`, copy("a"));
    expect(store.size).toBe(5);
    expect(store.get("k99")).toBeDefined();
    store.set("k99", copy("a", "", 3_000));
    expect(store.get("k99")).toBeUndefined();
    const tight = new KeepStore(3_000);
    for (let i = 0; i < 100; i++) tight.set(`k${i}`, copy("a", "", 700));
    expect(tight.bytes).toBeLessThanOrEqual(3_000);
    expect(tight.size).toBe(2);
    for (let i = 0; i < 100; i++) tight.delete(`k${i}`);
    expect([tight.bytes, tight.size]).toEqual([0, 0]);
    // letters outside latin weigh twice
    tight.set("w", copy("a", "", 1));
    const thin = tight.bytes;
    tight.set("w", { ...copy("a"), html: [["\u4e00"]] });
    expect(tight.bytes).toBe(2 * (thin - 576) + 576);
  });
  test("the longest unread goes first", () => {
    const store = new KeepStore(0, 3);
    for (const key of ["a", "b", "c"]) store.set(key, copy("n"));
    store.get("a");
    store.set("d", copy("n"));
    expect(["a", "b", "c", "d"].map((key) => store.get(key) !== undefined)).toEqual([true, false, true, true]);
  });
  test("a tenant that floods pushes out its own, whatever the names", () => {
    const store = new KeepStore(0, 50);
    for (let i = 0; i < 10; i++) store.set(`b${i}`, copy("list", "b"));
    for (let i = 0; i < 500; i++) store.set(`a${i}`, copy(`n${i % 40}`, "a"));
    expect(Array.from({ length: 10 }, (_, i) => store.get(`b${i}`) !== undefined)).not.toContain(false);
    expect(store.size).toBe(50);
  });
  test("what a purge is of", () => {
    const of = (tenant: string, ...tags: string[]) => ({ tenant, tags });
    for (const [purge, its, not] of [
      [{}, [of(""), of("a", "x")], []],
      [{ tag: "x" }, [of("", "x"), of("a", "y", "x")], [of("", "y"), of("a")]],
      [{ tenant: "a" }, [of("a"), of("a", "x")], [of("b"), of("", "x")]],
      [{ tenant: "a", tag: "x" }, [of("a", "x")], [of("a", "y"), of("b", "x"), of("", "x")]],
    ] as [Purge, ReturnType<typeof of>[], ReturnType<typeof of>[]][]) {
      expect(its.map(purgedBy([purge]))).not.toContain(false);
      expect(not.map(purgedBy([purge]))).not.toContain(true);
    }
  });
  test("a request that is ahead of an answer on its way asks once more", async () => {
    let now = 1;
    const applied: number[] = [];
    const count = new PurgeCount(async (since) => { const at = now; await Bun.sleep(10); return { now: `e.${at}`, known: true, purges: Array.from({ length: at - Number(since.slice(2)) }, () => ({ tag: "x" })) }; }, (all) => void applied.push(all.length));
    expect(count.settled("e.0")).toBe(true);
    const first = count.settled("e.1");
    now = 2;
    const second = count.settled("e.2");
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(applied).toEqual([1, 1]);
  });
});
