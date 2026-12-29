// Every way react-dom has to draw something, called by an app inside a page
// or a loader: whose request is asked about in there. The page's own where
// that is known, and otherwise nobody's, with the reason; another visitor's
// never. The ways are read from the package that is installed: one that is
// not decided here fails the test.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import * as React from "react";
import * as server from "react-dom/server";
import { reactContexts } from "../src/react-contexts";
import { RequestStore, lost } from "../src/request-store";
import { collect, engine, GEN } from "./ssr-string/engine";

type Any = any;
const DOM = dirname(createRequire(import.meta.url).resolve("react-dom/package.json"));
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
const visitor = new RequestStore<string>();
const contexts = reactContexts(React, server);
contexts.follow(true);
const who = () => visitor.here() ?? (lost() ? "refused" : "nobody");

let waiting: (() => void)[] = [];
const foreign = () => ({ then: (ok: (v: string) => void) => void waiting.push(() => ok("row")) });
const settle = () => { for (const one of waiting.splice(0)) one(); };

// (of either kind of stream)
const text = async (stream: Any) => { const from = new TextDecoder(); let all = ""; for await (const part of stream) all += typeof part === "string" ? part : from.decode(part, { stream: true }); return all; };
const piped = ({ pipe }: Any) => { const to = new PassThrough(); const done = text(to); pipe(to); return done; };
const quiet = { onError() {} };
// what a prerender that was given up leaves for resume()
const postponed = async (tree: (hole: boolean) => React.ReactNode) => {
  const { prerender } = (await import("react-dom/static.edge" as string)) as Any;
  const gives = new AbortController();
  const done = prerender(tree(true), { ...quiet, signal: gives.signal });
  await Bun.sleep(1);
  gives.abort();
  return JSON.parse(JSON.stringify((await done).postponed));
};
type Tree = (hole: boolean) => React.ReactNode;
// how each is called: its text, once it is over
const CALLS: Record<string, (draw: Any, tree: Tree) => Promise<string> | string> = {
  renderToString: (draw, tree) => draw(tree(false)),
  renderToStaticMarkup: (draw, tree) => draw(tree(false)),
  renderToReadableStream: async (draw, tree) => text(await draw(tree(false), quiet)),
  renderToPipeableStream: (draw, tree) => new Promise((done, no) => { const page = draw(tree(false), { ...quiet, onShellReady: () => done(piped(page)), onShellError: no }); }),
  prerender: async (draw, tree) => text((await draw(tree(false), quiet)).prelude),
  prerenderToNodeStream: async (draw, tree) => text((await draw(tree(false), quiet)).prelude),
  resume: async (draw, tree) => text(await draw(tree(false), await postponed(tree), quiet)),
  resumeToPipeableStream: async (draw, tree) => piped(await draw(tree(false), await postponed(tree), quiet)),
  resumeAndPrerender: async (draw, tree) => text((await draw(tree(false), await postponed(tree), quiet)).prelude),
  resumeAndPrerenderToNodeStream: async (draw, tree) => text((await draw(tree(false), await postponed(tree), quiet)).prelude),
};
const { exports: subpaths } = JSON.parse(readFileSync(join(DOM, "package.json"), "utf8")) as { exports: Record<string, unknown> };
// (those draw in a browser, or not at all)
const NO_RENDER = [".", "./client", "./profiling", "./test-utils", "./package.json"];
const builds = Object.keys(subpaths).filter((path) => !NO_RENDER.includes(path));
const WAYS: [string, string, Any][] = [];
for (const path of builds) {
  const all = (await import(path.replace(".", "react-dom"))) as Any;
  for (const [name, draw] of Object.entries(all.default ?? all)) if (typeof draw === "function") WAYS.push([path.slice(2), name, draw]);
}
test("each way react-dom has to draw is decided here", () => {
  expect(builds.filter((path) => !/^\.\/(server|static)(\.\w+)?$/.test(path))).toEqual([]);
  expect(WAYS.filter(([, name]) => !(name in CALLS)).map(([build, name]) => `${build} ${name}`)).toEqual([]);
  expect(WAYS.length).toBeGreaterThan(20);
});

let said: string[] = [];
const Now = () => (said.push(who()), <b>x</b>);
const Late = async () => { await Bun.sleep(1); said.push(who()); return <i>x</i>; };
const Uses = ({ row, children }: { row: unknown; children: React.ReactNode }) => <p>{(React.use(row as never), children)}</p>;
const never = new Promise<never>(() => {});
const Hole = () => React.use(never) as null;
const WHEN: Record<string, () => React.ReactNode> = {
  "while it is drawn": () => <Now />,
  "after an await": () => <Late />,
  "after a wait another settles": () => <Uses row={foreign()}><Now /><Late /></Uses>,
  "in a late part": () => <React.Suspense fallback="wait"><Uses row={foreign()}><Now /><Late /></Uses></React.Suspense>,
};
const byReact = (name: string, tree: React.ReactNode) => visitor.run(name, async () => text(await contexts.render(tree, quiet)));
const byBorgo = (name: string, tree: React.ReactNode) => visitor.run(name, async () => (await collect(engine.renderToHtml(tree, { layers: { plain: true } }))).html as string);
const SETTLES: Record<string, () => Promise<unknown>> = {
  "a request of hers": () => visitor.run("ada", async () => settle()),
  "a page react-dom draws": () => byReact("ada", <Flushes />),
  "a page of borgo's renderer": () => byBorgo("ada", <Flushes />),
};
const Flushes = async () => { await Bun.sleep(1); settle(); return <i>ada</i>; };
const strings = (name: string) => name === "renderToString" || name === "renderToStaticMarkup";
// a text of the build borgo draws with is over before it returns: it is its caller's
const isKnown = (draw: Any) => draw === server.renderToString || draw === server.renderToStaticMarkup;

for (const [build, name, draw] of WAYS) describe(`${name} of react-dom/${build}`, () => {
  const call = CALLS[name]!;
  const own = isKnown(draw) ? "bob" : "refused";
  for (const [when, make] of Object.entries(WHEN)) test(when, async () => {
    // (a hole that only the first half of a resume has)
    const tree: Tree = (hole) => <main><React.Suspense fallback="">{hole ? <Hole /> : make()}</React.Suspense></main>;
    for (const page of [byReact, byBorgo]) for (const [by, settles] of Object.entries(SETTLES)) {
      [said, waiting] = [[], []];
      const Mail = async () => {
        const before = who();
        const html = await call(draw, tree);
        await Bun.sleep(2);
        return <pre>{[before, who(), html.includes(">x<")].join()}</pre>;
      };
      const bob = page("bob", <Mail />);
      const turns = setInterval(() => void settles(), 4);
      const html = await bob.finally(() => clearInterval(turns));
      // the page itself is bob's before and after it
      expect([by, html.replaceAll("<!-- -->", "")]).toEqual([by, `<pre>bob,bob,${!strings(name) || when === "while it is drawn"}</pre>`]);
      // (a text waits for nothing, so what stands behind a wait is never drawn)
      // (in development React calls a component once more for the stack of an error, as code of whoever gave the text
      // up: here its caller. What it answers is thrown away)
      const heard = new Set(strings(name) && process.env.NODE_ENV !== "production" ? said.filter((one, i) => i === 0 || one !== "bob") : said);
      expect([by, heard]).toEqual([by, new Set(strings(name) && !["while it is drawn", "after an await"].includes(when) ? [] : [own])]);
    }
  });
  test("an e-mail in a loader or an action, which asks nothing, is as it was", async () => {
    const Given = ({ may }: { may: string }) => <b>x {may}</b>;
    const html = await visitor.run("bob", async () => {
      const may = who();
      const mail = await call(draw, (hole) => <main><React.Suspense fallback="">{hole ? <Hole /> : <Given may={may} />}</React.Suspense></main>);
      return `${who()} ${mail}`;
    });
    expect(html.replaceAll("<!-- -->", "")).toMatch(/^bob .*<b>x bob<\/b>/);
  });
});

test("a renderer of a package's own, inside a page and by itself", async () => {
  const shared = (React as Any)[INTERNALS];
  const own = { getCacheForType() {}, getOwner: () => null };
  const draws = <T,>(ask: () => T): T => {
    const was = shared.A;
    shared.A = own;
    try { return ask(); } finally { shared.A = was; }
  };
  const Asks = async () => { const now = who(); await Bun.sleep(1); return `${now} ${who()}`; };
  // (one that is over at once, a text too: what goes on beside it is the page's again)
  const Beside = () => <i>{draws(who)} {who()} {server.renderToString(<>{who()}</>)} {draws(() => server.renderToString(<Now />)) && said.at(-1)} {who()}</i>;
  const Page = async () => <b>{await draws(Asks)} {who()}</b>;
  for (const page of [byReact, byBorgo]) expect((await page("bob", <Page />)).replaceAll("<!-- -->", "")).toBe("<b>refused refused bob</b>");
  for (const page of [byReact, byBorgo]) {
    waiting = [];
    const bob = page("bob", <Uses row={foreign()}><Beside /></Uses>);
    await Bun.sleep(5);
    await visitor.run("ada", async () => settle());
    expect((await bob).replaceAll("<!-- -->", "")).toBe("<p><i>refused bob bob refused bob</i></p>");
  }
  expect(await visitor.run("bob", async () => [await draws(Asks), who()])).toEqual(["refused refused", "bob"]);
});

describe("another copy of react", () => {
  const dir = join(GEN, `react-${process.pid}`);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("that is loaded when borgo starts draws for nobody", async () => {
    const at = createRequire(join(DOM, "package.json"));
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    for (const name of ["react", "react-dom", "scheduler"]) cpSync(dirname(at.resolve(`${name}/package.json`)), join(dir, "node_modules", name), { recursive: true, dereference: true });
    // in a process of its own: what is followed is, once, what was loaded by then
    const file = join(dir, "run.ts");
    const from = (path: string) => JSON.stringify(join(import.meta.dir, "../src", path));
    writeFileSync(file, `
      import { createRequire } from "node:module";
      const [ours, other] = [createRequire(${JSON.stringify(import.meta.path)}), createRequire(import.meta.url)];
      const [React, Other] = [ours("react"), other("react")];
      if (React === Other) throw new Error("one copy");
      const { reactContexts } = await import(${from("react-contexts.ts")});
      const { RequestStore, lost } = await import(${from("request-store.ts")});
      const visitor = new RequestStore();
      reactContexts(React, ours("react-dom/server")).follow(true);
      const who = () => visitor.here() ?? (lost() ? "refused" : "nobody");
      const oks = []; const said = [];
      const Asks = async () => { said.push(who()); await Bun.sleep(1); said.push(who()); return null; };
      const Waits = () => (Other.use(row), Other.createElement(Asks));
      const row = { then: (done) => oks.push(done) };
      const bob = visitor.run("bob", async () => new Response(await other("react-dom/server").renderToReadableStream(Other.createElement(Waits))).text());
      await Bun.sleep(5);
      visitor.run("ada", () => oks.forEach((ok) => ok("row")));
      await bob;
      console.log(said.join());`);
    const done = Bun.spawnSync([process.execPath, file], { env: { ...process.env, BORGO_HOST: "127.0.0.1" }, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 30_000 });
    expect([done.stdout.toString().trim(), done.stderr.toString()]).toEqual(["refused,refused", ""]);
  });
});

test.skipIf(process.env.NODE_ENV === "production")("and the same of react's production builds", () => {
  const done = Bun.spawnSync([process.execPath, "test", "--timeout", "60000", import.meta.path], { cwd: join(import.meta.dir, ".."), env: { ...process.env, NODE_ENV: "production", BORGO_HOST: "127.0.0.1" }, stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 110_000 });
  expect(`${done.stdout}${done.stderr}`).toMatch(/\n 0 fail/);
  expect(done.exitCode).toBe(0);
}, 120_000);
