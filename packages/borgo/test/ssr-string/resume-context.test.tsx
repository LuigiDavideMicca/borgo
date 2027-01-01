// Whose request a part of a page is drawn in, when it had to wait. What it
// waits for may be nobody's promise: a thenable of a package - a lazy query, a
// batch - calls back whoever waits from inside the request that settled it.
// The app's code then runs for the page it is in, and not for that other one.
import { AsyncLocalStorage } from "node:async_hooks";
import { afterAll, describe, expect, test } from "bun:test";
import * as React from "react";
import { collect, engine } from "./engine";

const visitor = new AsyncLocalStorage<string>();
const who = () => visitor.getStore() ?? "nobody";

// settled by somebody else: every waiter is called where `settle` is
function foreign() {
  const waiting: { ok: (v: unknown) => void; no: (e: unknown) => void }[] = [];
  let done: { value?: unknown; error?: unknown } | null = null;
  return {
    then(ok: (v: unknown) => void, no: (e: unknown) => void) {
      if (!done) waiting.push({ ok, no });
      else if ("error" in done) no(done.error);
      else ok(done.value);
    },
    settle(value: unknown) {
      done = { value };
      for (const one of waiting.splice(0)) one.ok(value);
    },
    fail(error: unknown) {
      done = { error };
      for (const one of waiting.splice(0)) one.no(error);
    },
  };
}
type Foreign = ReturnType<typeof foreign>;
type Case = (wait: Foreign) => React.ReactNode;

const Now = () => <b>{who()}</b>;
const Late = async () => {
  const first = who();
  await Bun.sleep(1);
  return <i>{first} {who()}</i>;
};
const Both = () => <><Now /><Late /></>;
const Uses = ({ row, children }: { row: Foreign; children?: React.ReactNode }) => <p>{React.use(row as never)}{children}</p>;
const Client = ({ row, children }: { row: Foreign; children?: React.ReactNode }) => { const [n] = React.useState(1); return <p>{n}{React.use(row as never)}{who()}{children}</p>; };
function Throws({ row, state }: { row: Foreign; state: { over: boolean } }) {
  if (!state.over) throw row;
  return <Both />;
}

const CASES: Record<string, Case> = {
  "use() in a server component": (row) => <Uses row={row}><Both /></Uses>,
  "a thenable thrown": (row) => {
    const state = { over: false };
    row.then(() => (state.over = true), () => {});
    return <Throws row={row} state={state} />;
  },
  "a thenable as a child": (row) => <p>{{ then: (ok: (v: unknown) => void, no: (e: unknown) => void) => row.then(() => ok(<Both />), no) } as never}</p>,
  "a late part, under a Suspense": (row) => <React.Suspense fallback="wait"><Uses row={row}><Both /></Uses></React.Suspense>,
  "one that waits a second time": (row) => <Uses row={row}><Uses row={row}><Late /></Uses><Both /></Uses>,
  "React.lazy over a thenable": (row) => {
    const Lazy = React.lazy(() => ({ then: (ok: (m: unknown) => void, no: (e: unknown) => void) => row.then(() => ok({ default: Both }), no) }) as never);
    return <Lazy />;
  },
  "use() in a client component, and its server children": (row) => <engine.ClientBound t={Client} p={{ row, children: <engine.ServerRegion c={<Both />} /> }} />,
  "an island, drawn apart from the page's ids": (row) => <engine.ClientBound t={Client} p={{ row }} u="_R_1" />,
};

const visit = (name: string, tree: React.ReactNode, options: object = {}) => visitor.run(name, () => collect(engine.renderToHtml(<main>{tree}</main>, { layers: { plain: true }, ...options })));

const context = () => {
  for (const [what, make] of Object.entries(CASES)) {
    test(what, async () => {
      const row = foreign();
      const bob = visit("bob", make(row));
      await Bun.sleep(3);
      // from a component of ada's page, as a batch that she filled would
      const Settles = async () => { await Bun.sleep(1); row.settle("row"); await Bun.sleep(1); return <Now />; };
      const ada = await visit("ada", <Settles />);
      const { html } = await bob;
      expect(html).toContain("bob");
      expect(html).not.toContain("ada");
      // and she keeps hers
      expect(ada.html).toBe("<main><b>ada</b></main>");
    });
  }
  test("a page that is nobody's stays nobody's", async () => {
    const row = foreign();
    const page = collect(engine.renderToHtml(<Uses row={row}><Both /></Uses>, {}));
    await Bun.sleep(3);
    visitor.run("ada", () => row.settle("row"));
    expect((await page).html).not.toContain("ada");
  });
  test("what is told of an error is told in the page's own request", async () => {
    const row = foreign();
    const told: string[] = [];
    const page = visit("bob", <React.Suspense fallback="wait"><Uses row={row} /></React.Suspense>, { onError: () => void told.push(who()) });
    await Bun.sleep(3);
    visitor.run("ada", () => row.fail(new Error("no row")));
    await page;
    expect(told).toEqual(["bob"]);
  });
  test("a page left before its row comes runs nothing for whoever brings it", async () => {
    const row = foreign();
    let ran = 0;
    const Counts = () => (ran++, <Now />);
    const { rest } = await visitor.run("bob", () => engine.renderToHtml(<main><React.Suspense fallback="wait"><Uses row={row}><Counts /></Uses></React.Suspense></main>, { layers: { plain: true } }));
    await rest.return();
    visitor.run("ada", () => row.settle("row"));
    await Bun.sleep(3);
    expect(ran).toBe(0);
  });
};
describe("a part that waited is drawn in the request of its page", context);
describe("and so it is once something of the app's uses cache()", () => {
  // (the renderer follows a request of its own from here on)
  engine.cache(() => {});
  context();
  test("which answers for that page too", async () => {
    const mine = engine.cache(() => who());
    const Mine = () => <b>{mine()}</b>;
    const row = foreign();
    const bob = visit("bob", <Uses row={row}><Mine /></Uses>);
    await Bun.sleep(3);
    await visit("ada", <Mine />);
    visitor.run("ada", () => row.settle("row"));
    expect((await bob).html).toBe("<main><p>row<b>bob</b></p></main>");
  });
});
afterAll(() => visitor.disable());
