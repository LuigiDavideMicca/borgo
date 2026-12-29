// A kept component in a page, or a fill, that waited for something another
// visitor's request settled: docs/design/component-cache.md, "Whose render it
// is". Twice: with borgo's renderer as it is, which goes back to the context
// of the page, and with one that does not. keep does not lean on the first
// alone: it asks the render that is drawing whose it is.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { registerCsrf, withCsrf } from "../src/internal";
import { keep, type KeepSlot } from "../src/keep";
import { keepServer, type KeepWiring } from "../src/keep-server";
import { permissionSlot } from "../src/permission-scope";
import { reactContexts } from "../src/react-contexts";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";
import { renderToReadableStream } from "react-dom/server";
import { collect, engine, GEN } from "./ssr-string/engine";

const slot = (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.keep")] as KeepSlot;
slot.host = null;
registerCsrf(React as never);

// borgo's renderer without its own way back
const source = readFileSync(join(import.meta.dir, "../src/ssr-string/engine.js"), "utf8");
const back = "r.home(performWork, r)";
const LOST = join(GEN, `engine-lost-${process.pid}.js`);
mkdirSync(GEN, { recursive: true });
writeFileSync(LOST, source.replace(back, "performWork(r)").replaceAll('from "./', 'from "../../../src/ssr-string/'));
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

let lines: string[] = [];
beforeEach(() => ([lines, waiting, flushed] = [[], [], false]));
const contexts = reactContexts(React, renderToReadableStream as never);
contexts.follow();
type With = "borgo's renderer" | "one that loses the context" | "react-dom/server";
function open(by: With) {
  const chosen = by === "one that loses the context" ? lost : by === "react-dom/server" ? null : engine;
  const wiring: KeepWiring = {
    asked: true, React, renderToReadableStream: contexts.render as never, contexts, dev: false, renderer: { engine: () => chosen }, layers: () => undefined, tenantOf: null, siteId: null, siteFor: () => null, languages: null, look: null, render: true, api: base, apiDefaults: {}, retries: 0,
    apiFor: (req) => (async (route: string) => (await fetch(base + route.split(" ")[1], { headers: { cookie: req.headers.get("cookie") ?? "" } })).json()) as never,
    log: (line) => void lines.push(line),
  };
  const server = keepServer(slot, wiring);
  permissionSlot().current = () => server.permissions();
  return async (tree: React.ReactNode, who = "", shared = false) => {
    const req = new Request("http://localhost/page", { headers: { "X-Borgo-Purged": "e.0", ...(shared ? { "X-Borgo-Shared": "1" } : {}), ...(who ? { cookie: `user=${who}`, "X-Borgo-Session": Buffer.from(JSON.stringify({ name: who })).toString("base64url") } : {}) } });
    const said = new Headers();
    const run = () => server.around(async () => {
      const owner = server.page({ module: {}, layouts: [], pattern: "/page", file: "page.tsx" } as never, { has: () => false });
      const page = withCsrf(<main>{tree}</main>, "t");
      const html = chosen ? (await collect(chosen.renderToHtml(page, { layers: { plain: true }, owner }))).html : await new Response(await contexts.render(page, {})).text();
      server.seal(said);
      return new Response(html);
    })(req);
    const html = await (await (who ? user.run(who, run) : run())).text();
    return { html: html.replaceAll("<!-- -->", "").replace(/^<main>|<\/main>$/g, ""), unkept: said.get("X-Borgo-Unkept") };
  };
}
const Flushes = async () => { await Bun.sleep(5); flushed = true; flush(); return null; };

test("the renderer that loses the context is the other one but for that", () => expect(source.split(back)).toHaveLength(2));

for (const by of ["borgo's renderer", "one that loses the context", "react-dom/server"] as const) {
  describe(by, () => {
    test("a visitor's part is that visitor's, whoever settles what the page waits for", async () => {
      const visit = open(by);
      const bob = visit(<Waits><Own /></Waits>, "bob");
      await Bun.sleep(5);
      await visit(<><Own /><Flushes /></>, "ada");
      expect((await bob).html).toBe("<b>bob bob</b>");
      expect((await visit(<Own />, "bob")).html).toBe("<b>bob bob</b>");
      expect((await visit(<Own />, "ada")).html).toBe("<b>ada ada</b>");
      // said, where it had to be told apart
      expect(lines.some((line) => line.includes("another request"))).toBe(by !== "borgo's renderer");
    });
    test("and when a fill of another's settles it", async () => {
      const visit = open(by);
      const bob = visit(<Waits><Own /></Waits>, "bob");
      await Bun.sleep(5);
      expect((await visit(<Settles />, "ada")).html).toBe("<i>ada</i>");
      expect((await bob).html).toBe("<b>bob bob</b>");
    });
    test("the shared render of a page has nobody's, and is not kept", async () => {
      const visit = open(by);
      const page = visit(<Waits><Own /></Waits>, "", true);
      await Bun.sleep(5);
      await visit(<Flushes />, "ada");
      expect(await page).toEqual({ html: "<b>nobody nobody</b>", unkept: expect.stringContaining("r.own") });
    });
    // (there is no fill in a page of react-dom's, and what an app keeps in an AsyncLocalStorage of its own is what react-dom makes of it)
    if (by !== "react-dom/server") for (const [what, Fill] of [["reads at once", FillWaits], ["reads after an await", FillWaitsLate]] as const) {
      test(`a fill that another's request goes on with keeps nothing of it: ${what}`, async () => {
        const visit = open(by);
        const first = visit(<Fill />);
        await Bun.sleep(5);
        await visit(<Flushes />, "ada");
        expect((await first).html).not.toContain("ada");
        for (const who of ["", "bob"]) expect((await visit(<Fill />, who)).html).not.toContain("ada");
      });
    }
    test("one inside a fill is of that fill", async () => {
      const visit = open(by);
      const first = visit(<Holds />);
      await Bun.sleep(5);
      await visit(<Flushes />, "ada");
      expect((await first).html).toBe("<b>plain</b>");
      expect((await visit(<Holds />)).html).toBe("<b>plain</b>");
    });
  });
}
test("a render that does not say whose it is draws none", async () => {
  const server = keepServer(slot, { asked: true, React, renderToReadableStream: renderToReadableStream as never, dev: false, renderer: { engine: () => engine }, layers: () => undefined, tenantOf: null, siteId: null, siteFor: () => null, languages: null, look: null, render: true, api: base, apiDefaults: {}, retries: 0, apiFor: () => null as never });
  await expect(server.around(async () => new Response((await collect(engine.renderToHtml(<Plain />, {}))).html))(new Request("http://localhost/"))).rejects.toThrow("BORGO_E4211");
});
