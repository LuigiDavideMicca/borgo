// A kept component in a page, or a fill, that waited for something another
// visitor's request settled: docs/design/component-cache.md, "Whose render it
// is". By borgo's renderer as it is, which goes back to the context of the
// page, and by one that does not: keep does not lean on the first alone, it
// asks the render that is drawing whose it is. And by react-dom, which draws
// some pages of a server of either: each kind settled from each.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { registerCsrf, withCsrf } from "../src/internal";
import { keep, type KeepSlot } from "../src/keep";
import { keepServer, type KeepWiring } from "../src/keep-server";
import { permissionSlot, type PermissionScope } from "../src/permission-scope";
import { reactContexts } from "../src/react-contexts";
import { RequestStore } from "../src/request-store";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { collect, engine, GEN } from "./ssr-string/engine";

const slot = (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.keep")] as KeepSlot;
slot.host = null;
registerCsrf(React as never);

// borgo's renderer without its own way back
const source = readFileSync(join(import.meta.dir, "../src/ssr-string/engine.js"), "utf8");
const back = "r.home(performWork, r)";
const LOST = join(GEN, `engine-lost-${process.pid}.js`);
mkdirSync(GEN, { recursive: true });
writeFileSync(LOST, source.replace(back, "performWork(r)").replaceAll(/from "(\.\.?\/)/g, 'from "../../../src/ssr-string/$1'));
const lost = (await import(LOST)).createEngine(React, ReactDOM, RC_FN, RX_FN);

type Any = (...args: unknown[]) => Promise<any>;
const api = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => Response.json(/user=(\w+)/.exec(req.headers.get("cookie") ?? "")?.[1] ?? "nobody", { headers: { "X-Borgo-Read": "-" } }) });
const base = `http://127.0.0.1:${api.port}`;
const scopeBefore = permissionSlot().current;
afterAll(() => {
  api.stop(true);
  permissionSlot().current = scopeBefore;
  rmSync(LOST, { force: true });
});

// a batch of a package: whoever flushes it calls back all who wait
let waiting: (() => void)[] = [];
const flush = () => { for (const one of waiting.splice(0)) one(); };
let flushed = false;
const batch = () => ({ then: (ok: (v: string) => void) => void (flushed ? ok("row") : waiting.push(() => ok("row"))) });
const user = new AsyncLocalStorage<string>();
const Waits = ({ children }: { children?: React.ReactNode }) => <>{React.use(batch() as never) && children}</>;
const name = (session: unknown) => (session as { name?: string } | null)?.name ?? "nobody";
const Own = keep("r.own", { revalidate: 60, per: ["visitor"] }, async (_: object, { session, api }) => <b>{name(session)} {await (api as Any)("GET /api/me")}</b>);
const Settles = keep("r.settles", { revalidate: 60, per: ["visitor"] }, async (_: object, { session }) => { await Bun.sleep(10); flushed = true; flush(); return <i>{name(session)}</i>; });
const Reads = async () => { const first = user.getStore() ?? "nobody"; await Bun.sleep(1); return <b>{first} {user.getStore() ?? "nobody"}</b>; };
const LateRead = async () => { await Bun.sleep(1); return <b>{user.getStore() ?? "nobody"}</b>; };
const FillWaits = keep("r.fill", { revalidate: 60 }, () => <Waits><Reads /></Waits>);
const FillWaitsLate = keep("r.fill-late", { revalidate: 60 }, () => <Waits><LateRead /></Waits>);
const Holds = keep("r.holds", { revalidate: 60 }, () => <Waits><Plain /></Waits>);
const Plain = keep("r.plain", { revalidate: 60 }, () => <b>plain</b>);

const mayDo = async () => { const scope = permissionSlot().current!(); return scope ? String((await scope.ask("t.do", [undefined])).allowed[0]) : "nobody to ask"; };
const Allowed = async () => { const first = await mayDo(); await Bun.sleep(1); return <u>{first} {await mayDo()}</u>; };
const SettlesCan = keep("r.settles-can", { revalidate: 60, can: ["t.do" as never] }, async () => { await Bun.sleep(10); flushed = true; flush(); return <i>{await mayDo()}</i>; });

let lines: string[] = [];
beforeEach(() => ([lines, waiting, flushed] = [[], [], false]));
const contexts = reactContexts(React, { renderToReadableStream, renderToString });
contexts.follow(true);
const asks = new RequestStore<PermissionScope>();
type By = "borgo" | "react-dom";
// one server, whose pages either may draw
function open(world: World) {
  const drawing = world === "borgo's renderer" ? engine : world === "one that loses the context" ? lost : null;
  const wiring: KeepWiring = {
    asked: true, React, renderToReadableStream: contexts.render as never, dev: drawing === null, renderer: { engine: () => drawing }, layers: () => undefined, tenantOf: null, siteId: null, siteFor: () => null, languages: null, look: null, render: true, api: base, apiDefaults: {}, retries: 0,
    apiFor: (req) => (async (route: string) => (await fetch(base + route.split(" ")[1], { headers: { cookie: req.headers.get("cookie") ?? "" } })).json()) as never,
    log: (line) => void lines.push(line),
  };
  const server = keepServer(slot, wiring);
  permissionSlot().current = () => server.permissions() ?? asks.here();
  return async (by: By, tree: React.ReactNode, who = "", shared = false) => {
    const req = new Request("http://localhost/page", { headers: { "X-Borgo-Purged": "e.0", ...(shared ? { "X-Borgo-Shared": "1" } : {}), ...(who ? { cookie: `user=${who}`, "X-Borgo-Session": Buffer.from(JSON.stringify({ name: who })).toString("base64url") } : {}) } });
    const said = new Headers();
    const run = () => server.around(async () => {
      const owner = server.page({ module: {}, layouts: [], pattern: "/page", file: "page.tsx" } as never, { has: () => false });
      const page = withCsrf(<main>{tree}</main>, "t");
      const html = by === "borgo" ? (await collect(drawing.renderToHtml(page, { layers: { plain: true }, owner }))).html : await new Response(await contexts.render(page, { noClient: true, onError() {} })).text();
      server.seal(said);
      return new Response(html);
    })(req);
    const scope = { ask: async (_: string, of: unknown[]) => ({ allowed: of.map(() => who === "ada"), session: who !== "" }) } as unknown as PermissionScope;
    const html = await (await asks.run(scope, () => (who ? user.run(who, run) : run()))).text();
    return { html: html.replaceAll("<!-- -->", "").replace(/^<main>|<\/main>$/g, ""), unkept: said.get("X-Borgo-Unkept") };
  };
}
const Flushes = async () => { await Bun.sleep(5); flushed = true; flush(); return null; };

test("the renderer that loses the context is the other one but for that", () => expect(source.split(back)).toHaveLength(2));

const WORLDS = { "borgo's renderer": ["borgo", "react-dom"], "one that loses the context": ["borgo", "react-dom"], "borgo dev, where react-dom draws all": ["react-dom"] } as const;
type World = keyof typeof WORLDS;
for (const world of Object.keys(WORLDS) as World[]) {
  const dev = world.startsWith("borgo dev");
  for (const by of WORLDS[world]) for (const other of WORLDS[world]) describe(`${world}: a page of ${by}'s, settled from one of ${other}'s`, () => {
    // (what is asked with can() has the renderer's way back alone, and no second check)
    const alone = by === "borgo" && world === "one that loses the context";
    const Asks = alone ? () => null : Allowed;
    const no = alone ? "" : "<u>false false</u>";
    test("a visitor's part is that visitor's, whoever settles what the page waits for", async () => {
      const visit = open(world);
      const bob = visit(by, <Waits><Own /><Asks /></Waits>, "bob");
      await Bun.sleep(5);
      await visit(other, <><Own /><Flushes /></>, "ada");
      expect((await bob).html).toBe(`<b>bob bob</b>${no}`);
      for (const who of ["bob", "ada"]) expect((await visit(by, <Own />, who)).html).toBe(`<b>${who} ${who}</b>`);
      // said, where it had to be told apart
      if (!dev) expect(lines.some((line) => line.includes("another request"))).toBe(by === "react-dom" || world !== "borgo's renderer");
    });
    for (const [what, Settler, says] of [["one of hers", Settles, "ada"], ["one that asks what she may", SettlesCan, "true"]] as const) {
      test(`and when a fill of another's settles it: ${what}`, async () => {
        const visit = open(world);
        const bob = visit(by, <Waits><Own /><Asks /></Waits>, "bob");
        await Bun.sleep(5);
        expect((await visit(other, <Settler />, "ada")).html).toBe(`<i>${says}</i>`);
        expect((await bob).html).toBe(`<b>bob bob</b>${no}`);
        for (const who of ["bob", "ada"]) expect((await visit(by, <Own />, who)).html).toBe(`<b>${who} ${who}</b>`);
      });
      test(`the shared render of a page has nobody's, and is not kept: ${what}`, async () => {
        const visit = open(world);
        const page = visit(by, <Waits><Own /><Asks /></Waits>, "", true);
        await Bun.sleep(5);
        await visit(other, <Settler />, "ada");
        expect(await page).toEqual({ html: `<b>nobody nobody</b>${no}`, unkept: expect.stringContaining("r.own") });
      });
    }
    test("the shared render, settled by a page", async () => {
      const visit = open(world);
      const page = visit(by, <Waits><Own /></Waits>, "", true);
      await Bun.sleep(5);
      await visit(other, <Flushes />, "ada");
      expect(await page).toEqual({ html: "<b>nobody nobody</b>", unkept: expect.stringContaining("r.own") });
    });
    if (!alone) test("a call the page makes with its visitor's cookie is not held to the fill's rules", async () => {
      const visit = open(world);
      const Calls = async () => <u>{await (await fetch(`${base}/api/me`, { headers: { cookie: "user=bob" } })).json()}</u>;
      const bob = visit(by, <Waits><Calls /></Waits>, "bob");
      await Bun.sleep(5);
      const ada = await visit(other, <Settles />, "ada");
      expect([ada.html, (await bob).html]).toEqual(["<i>ada</i>", "<u>bob</u>"]);
    });
    // (a page react-dom draws has no fill but in borgo dev; and what an app keeps there in an AsyncLocalStorage of its own is what react-dom makes of it)
    if (by === "borgo" || dev) for (const [what, Fill] of [["reads at once", FillWaits], ["reads after an await", FillWaitsLate]] as const) for (const [whose, Settler] of [["a page", Flushes], ["a fill", Settles]] as const) {
      test(`a fill that ${whose} of another's goes on with keeps nothing of it: ${what}`, async () => {
        const visit = open(world);
        const text = (page: Promise<{ html: string }>) => page.then(({ html }) => html, String);
        const first = text(visit(by, <Fill />));
        await Bun.sleep(5);
        await visit(other, <Settler />, "ada");
        expect(await first).not.toContain("ada");
        for (const who of ["", "bob"]) expect(await text(visit(by, <Fill />, who))).not.toContain("ada");
      });
    }
    test("one inside a fill is of that fill", async () => {
      const visit = open(world);
      const first = visit(by, <Holds />);
      await Bun.sleep(5);
      await visit(other, <Flushes />, "ada");
      expect((await first).html).toBe("<b>plain</b>");
      expect((await visit(by, <Holds />)).html).toBe("<b>plain</b>");
    });
  });
}
const edge = ((await import("react-dom/server.edge" as string)) as { renderToReadableStream: typeof renderToReadableStream }).renderToReadableStream;
describe("a render a component starts itself, for a fragment", () => {
  for (const [build, render] of [["the build borgo draws with", renderToReadableStream], ["another build", edge]] as const) {
    const id = build === "another build" ? "edge" : "own";
    const Mail = async ({ children }: { children?: React.ReactNode }) => <pre>{(await new Response(await render(<p>{children}</p>, { onError() {} })).text()).replaceAll("<!-- -->", "")}</pre>;
    let calls = 0;
    const InFill = keep(`r.mail-${id}`, { revalidate: 60 }, () => <Mail><Waits><LateRead /></Waits></Mail>);
    const Fetches = async () => <b>{await (await fetch(`${base}/api/me`)).json()}</b>;
    const Calls = keep(`r.mail-fetch-${id}`, { revalidate: 60 }, () => <Mail><Fetches /></Mail>);
    const Quiet = keep(`r.mail-quiet-${id}`, { revalidate: 60 }, () => (calls++, <Mail><b>{calls}</b></Mail>));
    const Slow = keep(`r.slow-${id}`, { revalidate: 60 }, async () => { calls++; await Bun.sleep(30); return <b>{calls}</b>; });
    const Whose = async () => <u>{await mayDo().catch(String)}</u>;
    test(`in a fill, gone on with by another visitor: ${build}`, async () => {
      const visit = open("borgo's renderer");
      const first = visit("borgo", <InFill />, "ada");
      await Bun.sleep(5);
      await visit("borgo", <Flushes />, "bob");
      await first;
      for (const who of ["carl", ""]) expect((await visit("borgo", <InFill />, who)).html).not.toMatch(/bob|ada/);
    });
    test(`in a fill, where it reads or calls something: ${build}`, async () => {
      const visit = open("borgo's renderer");
      flushed = true;
      expect((await visit("borgo", <><InFill /></>, "ada")).unkept).toContain("in a render it started itself");
      expect((await visit("borgo", <Calls />, "ada")).unkept).toContain("in a render it started itself");
      expect(lines.join()).toContain("do it before that render, and pass it the answer [BORGO_E4210]");
    });
    test(`in a fill, where it reads nothing, it is kept: ${build}`, async () => {
      const visit = open("borgo's renderer");
      calls = 0;
      for (const who of ["ada", "bob"]) expect(await visit("borgo", <Quiet />, who)).toEqual({ html: "<pre>&lt;p&gt;&lt;b&gt;1&lt;/b&gt;&lt;/p&gt;</pre>", unkept: null });
    });
    test(`in a page: it asks nobody, and what is being drawn meanwhile is kept: ${build}`, async () => {
      const visit = open("borgo's renderer");
      calls = 0;
      const slow = visit("borgo", <Slow />, "ada");
      await Bun.sleep(5);
      const mail = await visit("borgo", <Mail><Reads /><Whose /></Mail>, "bob");
      expect(mail.html).toContain("nobody to ask");
      expect([await slow, (await visit("borgo", <Slow />, "carl")).html, calls]).toEqual([{ html: "<b>1</b>", unkept: null }, "<b>1</b>", 1]);
    });
    // what a fill waits for, begun by it or by another, and read where bob goes on with it
    let shared: Promise<string> | null = null;
    const letter = () => render(<p><Waits><LateRead /></Waits></p>, { onError() {} }).then((mail) => new Response(mail).text());
    const Shares = keep(`r.shares-${id}`, { revalidate: 60 }, async ({ n }: { n: number }) => { const text = await (shared ??= letter()); return <pre>{n} {text}</pre>; });
    const Timer = keep(`r.timer-${id}`, { revalidate: 60 }, async () => <pre>{await new Promise<string>((done) => setTimeout(() => void letter().then(done), 2))}</pre>);
    test(`of one that waits for the render of another, and of one begun in a timer, nothing is kept: ${build}`, async () => {
      const visit = open("borgo's renderer");
      const first = [visit("borgo", <Shares n={1} />, "ada"), visit("borgo", <Timer />, "ada")];
      await Bun.sleep(3);
      first.push(visit("borgo", <Shares n={2} />, "ada"));
      await Bun.sleep(25);
      await visit("borgo", <Flushes />, "bob");
      for (const { unkept } of await Promise.all(first)) expect(unkept).toContain("a render that the app started itself read an async context");
      shared = null;
      for (const tree of [<Shares n={1} />, <Shares n={2} />, <Timer />]) { expect((await visit("borgo", tree, "carl")).html).not.toMatch(/bob|ada/); shared = null; }
    });
    let drawn = 0;
    const Again = keep(`r.again-${id}`, { revalidate: 60 }, async () => { drawn++; return <pre>{await letter()}</pre>; });
    test(`one that was spoiled so is drawn in place for a while, once for each who asks: ${build}`, async () => {
      const visit = open("borgo's renderer");
      const all = [1, 2, 3, 4].map(() => visit("borgo", <Again />, "ada"));
      await Bun.sleep(10);
      await visit("borgo", <Flushes />, "bob");
      for (const { unkept } of await Promise.all(all)) expect(unkept).toContain("a render that the app started itself read an async context");
      expect(drawn).toBe(5);
      expect((await visit("borgo", <Again />, "carl")).unkept).toContain("a moment ago");
      expect(drawn).toBe(6);
    });
  }
  let draws = 0;
  const List = keep("r.list", { revalidate: 60 }, async () => { draws++; await Bun.sleep(40); return <b>list</b>; });
  test("one page with an e-mail, asked for over and over, keeps nobody's copy from being made", async () => {
    const visit = open("borgo's renderer");
    let [on, asked] = [true, 0];
    const Invoice = async () => <pre>{(await new Response(await renderToReadableStream(<Reads />)).text()).length}</pre>;
    const over = (async () => { while (on) { asked++; await visit("borgo", <Invoice />, "mallory"); await Bun.sleep(3); } })();
    const seen = [];
    for (let i = 0; i < 10; i++) seen.push(await visit("borgo", <List />, "carl"));
    on = false;
    await over;
    expect([draws, seen.filter((one) => one.unkept !== null)]).toEqual([1, []]);
    expect(asked).toBeGreaterThan(1);
  });
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const [none, own] = [() => {}, { getCacheForType() {}, getOwner: () => null }];
  let queue: (() => void)[] = [];
  const document = (read: () => string) => new Promise<string>((done) => void queue.push(() => {
    const was = [internals.H, internals.A];
    [internals.H, internals.A] = [{ useState: none, useReducer: none }, own];
    try { done(read()); } finally { [internals.H, internals.A] = was; }
  }));
  const drain = () => { for (const one of queue.splice(0)) one(); };
  const read = () => user.getStore() ?? "nobody";
  const Drains = async () => { const mine = document(read); drain(); return mine; };
  const Pdf = keep("r.pdf", { revalidate: 60 }, async () => <b>{await document(read)}</b>);
  test("a renderer whose documents share one queue may draw a fill's in the turn of another visitor's: every fill then is", async () => {
    const visit = open("borgo's renderer");
    const first = visit("borgo", <Pdf />, "ada");
    await Bun.sleep(5);
    await visit("borgo", <Drains />, "bob");
    // (drawn in place it waits once more, for a turn that is nobody's in particular)
    const turns = setInterval(drain, 5);
    const all = [await first, await visit("borgo", <Pdf />, "carl")].map(({ html, unkept }) => [html, unkept?.slice(0, 80)]);
    clearInterval(turns);
    expect(all).toEqual([["<b>nobody</b>", expect.stringContaining("while it was drawn, a render")], ["<b>nobody</b>", undefined]]);
  });
});
test("a render that does not say whose it is draws none", async () => {
  const server = keepServer(slot, { asked: true, React, renderToReadableStream: renderToReadableStream as never, dev: false, renderer: { engine: () => engine }, layers: () => undefined, tenantOf: null, siteId: null, siteFor: () => null, languages: null, look: null, render: true, api: base, apiDefaults: {}, retries: 0, apiFor: () => null as never });
  await expect(server.around(async () => new Response((await collect(engine.renderToHtml(<Plain />, {}))).html))(new Request("http://localhost/"))).rejects.toThrow("BORGO_E4211");
});
