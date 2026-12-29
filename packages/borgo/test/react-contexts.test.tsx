// What borgo keeps for a request, read on a page react-dom draws: the page's,
// whoever settles what a part of it waited for (react-contexts.ts). The same
// of borgo's renderer is ssr-string/resume-context.test.tsx.
import { AsyncLocalStorage } from "node:async_hooks";
import { expect, test } from "bun:test";
import * as React from "react";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { DEV_CALLER_HEADER } from "../src/dev-errors";
import { DEV_INSPECT_PATH } from "../src/dev-inspect";
import { reactContexts } from "../src/react-contexts";

const visitor = new AsyncLocalStorage<string>();
const { here, follow, render } = reactContexts(React, renderToReadableStream as never);
const who = () => here(visitor) ?? "nobody";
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

test("nothing is followed in an app that keeps nothing for a request", async () => {
  const setter = () => Object.getOwnPropertyDescriptor((React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, "A")!.set;
  const was = setter();
  expect(await visit("ada", <Now />)).toBe("<main><b>ada</b></main>");
  expect(setter()).toBe(was as never);
  follow();
  const followed = setter();
  expect(followed).not.toBe(was as never);
  follow();
  expect(setter()).toBe(followed as never);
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
  const inspector = createInspector({ api: api.url.origin, here, routes: () => ["GET /api/bob", "GET /api/ada"], policyFor: () => null });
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
