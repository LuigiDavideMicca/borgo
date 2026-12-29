// What borgo keeps for a request, read on a page react-dom draws: the page's,
// whoever settles what a part of it waited for (react-contexts.ts). The same
// of borgo's renderer is ssr-string/resume-context.test.tsx.
import { describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import * as React from "react";
import * as ReactDOM from "react-dom";
// @ts-ignore javascript
import { createEngine } from "../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { DEV_CALLER_HEADER } from "../src/dev-errors";
import { DEV_INSPECT_PATH } from "../src/dev-inspect";
import { reactContexts } from "../src/react-contexts";
import { RequestStore, drawnByReact, lost } from "../src/request-store";
import { permissionSlot } from "../src/permission-scope";
import { can } from "../src/permissions";
import { collect, engine } from "./ssr-string/engine";

const visitor = new RequestStore<string>();
const { follow, render } = reactContexts(React, { renderToReadableStream, renderToString });
const who = () => visitor.here() ?? "nobody";
let waiting: (() => void)[] = [];
const foreign = (value: unknown = "row") => ({ then: (ok: (v: unknown) => void) => void waiting.push(() => ok(value)) });
const settle = () => { for (const one of waiting.splice(0)) one(); };
const Now = () => <b>{who()}</b>;
const Late = async () => { const first = who(); await Bun.sleep(1); const then = who(); await Bun.sleep(1); return <i>{first} {then} {who()}</i>; };
const Both = () => <><Now /><Late /></>;
const Uses = ({ row, children }: { row: unknown; children?: React.ReactNode }) => <p>{React.use(row as never)}{children}</p>;
const Mail = async () => { const text = renderToString(<Now />); await Bun.sleep(1); return <i>{text} {who()}</i>; };

const CASES: Record<string, () => React.ReactNode> = {
  "use()": () => <Uses row={foreign()}><Both /></Uses>,
  "a thenable as a child": () => <p>{foreign(<Both />) as never}</p>,
  "a late part": () => <React.Suspense fallback="wait"><Uses row={foreign()}><Both /></Uses></React.Suspense>,
  "React.lazy": () => { const Lazy = React.lazy(() => foreign({ default: Both }) as never); return <Lazy />; },
  "a thenable thrown": () => { let over = false; const Throws = () => { if (over) return <Both />; over = true; throw foreign(); }; return <Throws />; },
  "renderToString inside a part": () => <Uses row={foreign()}><Mail /></Uses>,
};
const visit = (name: string, tree: React.ReactNode, init: object = {}) => visitor.run(name, async () => new Response(await render(<main>{tree}</main>, init)).text());

const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
// (the state of the module is one for a process, and a React of a test's own is not what the others run on)
async function withReact<T>(internals: unknown, run: (own: ReturnType<typeof reactContexts>, said: string[]) => Promise<T>): Promise<T> {
  const was = { ...drawnByReact };
  Object.assign(drawnByReact, { home: null, broken: null, follow: null });
  const said: string[] = [];
  try {
    return await run(reactContexts({ ...React, [INTERNALS]: internals } as never, { renderToReadableStream, renderToString }, (line) => void said.push(line)), said);
  } finally {
    Object.assign(drawnByReact, was);
  }
}
test("nothing is followed in an app that keeps nothing for a request", async () => {
  const internals = { A: null };
  await withReact(internals, async (own) => {
    expect(await visitor.run("ada", async () => new Response(await own.render(<Now />, {})).text())).toBe("<b>ada</b>");
    expect(Object.getOwnPropertyDescriptor(internals, "A")).toEqual({ value: null, writable: true, enumerable: true, configurable: true });
    expect(drawnByReact.home).toBeNull();
  });
});
follow();
const settledBy = async (name: string) => { await Bun.sleep(5); visitor.run(name, settle); };
test("a render the app starts itself inside a page is nobody's, and a question there is refused", async () => {
  const [slot, was] = [permissionSlot(), { ...permissionSlot() }];
  const asks = new RequestStore<string>();
  Object.assign(slot, { current: () => { const name = asks.here(); return name && { ask: async () => ({ allowed: [name === "ada"], session: true }) }; }, lost });
  try {
    const Asks = async () => <u>{await (can as (action: string) => Promise<boolean>)("t.do").then(String, (error: Error) => error.message)}</u>;
    const Mail = async ({ row }: { row: unknown }) => <pre>{await new Response(await renderToReadableStream(<Uses row={row}><Both /><Asks /></Uses>)).text()}</pre>;
    for (const row of [foreign(), Promise.resolve("row")]) {
      const bob = asks.run("bob", () => visit("bob", <><Both /><Asks /><Mail row={row} /></>));
      await Bun.sleep(5);
      asks.run("ada", () => visitor.run("ada", settle));
      const [own, mail] = (await bob).split("<pre>");
      expect(own).toContain("bob");
      expect(own).toContain("<u>false</u>");
      expect(mail).not.toMatch(/ada|bob|true/);
      expect(mail).toContain("can(&amp;quot;t.do&amp;quot;): it cannot be told whose page this is");
      expect(mail).toContain("BORGO_E4213");
    }
  } finally {
    Object.assign(slot, { lost: undefined }, was);
  }
});
describe("a React that cannot be followed", () => {
  const cases: Record<string, unknown> = { "its internals are missing": undefined, "are frozen": Object.freeze({ A: null, H: null }), "never have the dispatcher set": { A: null, H: null } };
  for (const [what, internals] of Object.entries(cases)) {
    test(what, async () => {
      await withReact(internals, async (own, said) => {
        own.follow(true);
        own.follow(true);
        // a server page is refused, whether or not it asks yet
        for (const _ of ["the first", "and the next"]) {
          const page = visitor.run("bob", () => own.render(<Uses row={foreign()}><Now /></Uses>, { noClient: true }));
          page.catch(() => {});
          await settledBy("ada");
          await expect(page).rejects.toThrow(`React ${React.version} does not say whose page react-dom draws`);
        }
        expect(said).toHaveLength(1);
        expect(said[0]).toContain("BORGO_E4213");
        // a page that hydrates cannot ask, and is drawn
        expect(await visitor.run("bob", async () => new Response(await own.render(<p>x</p>, {})).text())).toBe("<p>x</p>");
        // nobody is told apart any more, wherever it is asked: in a stream of the app's own, which none refuses, least of all
        expect(await own.ready()).toBe(drawnByReact.broken);
        const Mail = async () => <pre>{await new Response(await renderToReadableStream(<Uses row={foreign()}><Both /></Uses>)).text()}</pre>;
        const page = visitor.run("bob", () => collect(engine.renderToHtml(<><Both /><Mail /></>, { layers: { plain: true } })));
        await settledBy("ada");
        expect((await page).html).toContain("nobody");
        expect((await page).html).not.toMatch(/ada|bob/);
        expect(visitor.run("bob", who)).toBe("nobody");
        expect(visitor.run("bob", lost)).toContain("does not say whose page react-dom draws");
      });
    });
  }
  test("in an app that asks nothing, every page is drawn", async () => {
    await withReact(undefined, async (own) => {
      own.follow();
      expect(await new Response(await own.render(<p>x</p>, { noClient: true })).text()).toBe("<p>x</p>");
    });
  });
});
test("a request begun inside a part of a page is that request, whoever draws it, and the rest is the page's", async () => {
  const [other, was] = [new RequestStore<string>(), who];
  const both = () => `${was()}-${other.here() ?? "nobody"}`;
  const Runs = async () => {
    const now = visitor.run("carl", both);
    const later = await visitor.run("carl", async () => { await Bun.sleep(1); return both(); });
    return <b>{now} {later} {await visitor.run("carl", () => (settle(), Bun.sleep(1).then(both)))} {both()}</b>;
  };
  // (what stands in the other store is the page's, and not of whoever goes on with it)
  for (const page of [(tree: React.ReactNode) => visit("bob", tree), (tree: React.ReactNode) => visitor.run("bob", async () => (await collect(engine.renderToHtml(tree, { layers: { plain: true } }))).html as string)]) {
    const bob = other.run("b", () => page(<Uses row={foreign()}><Runs /></Uses>));
    await Bun.sleep(5);
    other.run("a", () => visitor.run("ada", settle));
    expect((await bob).replaceAll("<!-- -->", "")).toContain("<b>carl-b carl-b carl-b bob-b</b>");
    // in a render of the app's own nothing but what was begun there
    const Mail = async () => <pre>{await new Response(await renderToReadableStream(<Uses row={foreign()}><Runs /></Uses>)).text()}</pre>;
    const mail = other.run("b", () => page(<Mail />));
    await Bun.sleep(5);
    other.run("a", () => visitor.run("ada", settle));
    expect((await mail).replace(/<!-- -->|&lt;!-- --&gt;/g, "")).toContain("carl-nobody carl-nobody carl-nobody nobody-nobody");
  }
});
test("what cache() keeps for a page of borgo's renderer is not given to one of react-dom's it goes on with", async () => {
  const mine = engine.cache(async (name: string) => `${name} of ${who()}`);
  const Mine = async () => { const first = await mine("row"); await Bun.sleep(1); return <b>{first}, {await mine("row")}</b>; };
  const bob = visit("bob", <Uses row={foreign()}><Mine /></Uses>);
  await Bun.sleep(5);
  const Settles = async () => { await mine("row"); await Bun.sleep(1); settle(); return <Mine />; };
  const ada = await visitor.run("ada", () => collect(engine.renderToHtml(<Settles />, { layers: { plain: true } })));
  expect(ada.html.replaceAll("<!-- -->", "")).toBe("<b>row of ada, row of ada</b>");
  expect((await bob).replaceAll("<!-- -->", "")).toBe("<main><p>row<b>row of bob, row of bob</b></p></main>");
});
test("the first function cache() is given has its pages followed", async () => {
  const was = drawnByReact.follow;
  let asked = 0;
  drawnByReact.follow = () => void asked++;
  try {
    const own = createEngine(React, ReactDOM, RC_FN, RX_FN);
    expect(asked).toBe(0);
    own.cache(() => {});
    own.cache(() => {});
    expect(asked).toBe(1);
  } finally {
    drawnByReact.follow = was;
  }
});
test("a part of the page that borgo draws apart is of that page; and a callback bound elsewhere asks about the page that calls it", async () => {
  const bound = visitor.run("ada", () => AsyncLocalStorage.bind(who));
  const Apart = () => <>{bound()}<Drawn /></>;
  const Drawn = async () => <pre>{await new Response(await render(<Both />, {})).text()}</pre>;
  const bob = visit("bob", <Uses row={foreign()}><Apart /></Uses>);
  await settledBy("ada");
  expect((await bob).match(/bob/g)).toHaveLength(5);
  expect(await bob).not.toMatch(/ada|nobody/);
});
test("a page of borgo's that is taken up inside a part of react-dom's is its own", async () => {
  const bob = visitor.run("bob", () => collect(engine.renderToHtml(<Uses row={foreign()}><Both /></Uses>, { layers: { plain: true } })));
  await Bun.sleep(5);
  const Now2 = () => { settle(); return <Both />; };
  expect((await visit("ada", <Now2 />)).replaceAll("<!-- -->", "")).toBe("<main><b>ada</b><i>ada ada ada</i></main>");
  expect((await bob).html.replaceAll("<!-- -->", "")).toBe("<p>row<b>bob</b><i>bob bob bob</i></p>");
});
for (const [what, make] of Object.entries(CASES)) {
  test(what, async () => {
    // the pages before the first that waits teach it whose dispatcher react-dom's is
    const bob = visit("bob", make());
    await Bun.sleep(5);
    const Settles = async () => { await Bun.sleep(1); settle(); await Bun.sleep(1); return <Both />; };
    const [ada, cat] = await Promise.all([visit("ada", <Settles />), visit("cat", <><Both /><Late /></>)]);
    const html = await bob;
    expect(html).toContain("bob");
    expect(html).not.toMatch(/ada|cat|nobody/);
    expect(ada.replaceAll("<!-- -->", "")).toBe("<main><b>ada</b><i>ada ada ada</i></main>");
    expect(cat).not.toMatch(/ada|bob|nobody/);
    expect(cat).toContain("cat");
  });
}
test("who settles it is not changed by what is drawn there", async () => {
  const page = visit("bob", <Uses row={foreign()}><Both /></Uses>);
  await Bun.sleep(5);
  await visitor.run("ada", async () => { settle(); await Bun.sleep(10); expect(who()).toBe("ada"); });
  expect(await page).not.toContain("ada");
  expect(who()).toBe("nobody");
});
test("a page of a visitor's among many, each waiting for the next", async () => {
  const names = Array.from({ length: 20 }, (_, i) => `v${i}`);
  const pages = names.map((name) => visit(name, <Uses row={foreign()}><Uses row={foreign()}><Both /></Uses><React.Suspense fallback=""><Uses row={foreign()}><Both /></Uses></React.Suspense></Uses>));
  for (let i = 0; i < 12; i++) { await Bun.sleep(2); visitor.run(`v${(i * 7) % 20}`, settle); }
  for (const [i, html] of (await Promise.all(pages)).entries()) expect(new Set(html.match(/\bv\d+\b/g))).toEqual(new Set([names[i]!]));
});
test("a page nobody waits for any more", async () => {
  const stream = await visitor.run("bob", () => render(<main><React.Suspense fallback="wait"><Uses row={foreign()}><Both /></Uses></React.Suspense></main>, { onError: () => {} }));
  await stream.cancel();
  visitor.run("ada", settle);
  await Bun.sleep(3);
  expect(await visit("cat", <Both />)).toContain("<b>cat</b>");
  expect(who()).toBe("nobody");
});
test("borgo dev's inspector says the call of a part that waited of its own page", async () => {
  const { createInspector } = await import("../src/dev-inspect");
  const api = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const inspector = createInspector({ api: api.url.origin, routes: () => ["GET /api/bob", "GET /api/ada"], policyFor: () => null });
  try {
    const Asks = async ({ path }: { path: string }) => <i>{await (await fetch(new URL(path, api.url))).text()}</i>;
    const watched = (name: string, tree: React.ReactNode) => inspector.watch(new URL(`http://localhost/${name}`), async () => {
      inspector.rendering({ pattern: `/${name}`, file: `${name}.tsx`, layouts: [], module: {} } as never);
      return new Response(await new Response(await render(tree, {})).text());
    });
    const bob = watched("bob", <Uses row={foreign()}><Asks path="/api/bob" /></Uses>);
    await Bun.sleep(5);
    const Settles = async () => { await Bun.sleep(1); settle(); return <Asks path="/api/ada" />; };
    await Promise.all([bob, watched("ada", <Settles />)]);
    const said = async (name: string) => {
      const url = new URL(`http://127.0.0.1${DEV_INSPECT_PATH}?path=/${name}`);
      const seen = await inspector.answer(new Request(url, { headers: { host: "127.0.0.1", "x-borgo-dev": "word", [DEV_CALLER_HEADER]: "1" } }), url, { behindFront: true, token: "word" })!.json();
      return seen.api.map((call: { path: string }) => call.path);
    };
    expect([await said("bob"), await said("ada")]).toEqual([["/api/bob"], ["/api/ada"]]);
  } finally {
    inspector.restore();
    api.stop(true);
  }
});
