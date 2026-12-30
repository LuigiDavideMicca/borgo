// Program of second-drawing.test.ts, run with NODE_ENV=development: the second drawing of borgo dev, on pages drawn
// here by the renderer and by React's development build
import * as React from "react";
import { AsyncLocalStorage } from "node:async_hooks";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { cache } from "../../../src/cache";
import { parseStack } from "../../../src/dev-errors";
import { compareDrawings } from "../../../src/drawing-compare";
import { reactContexts } from "../../../src/react-contexts";
import { devDrawings, elementStack, secondDrawings, type SecondOptions } from "../../../src/second-drawing";
import { createStringSsr } from "../../../src/ssr-string/index";
import { cases, resetCache } from "../corpus";
import { collect, renderToHtml, Unsupported } from "../engine";
(globalThis as any).__DELAY_SCALE = 0.05;

const printed: string[] = [];
const { log } = console;
for (const name of ["log", "error", "warn", "info"] as const) console[name] = (...args: unknown[]) => void printed.push(`${name}: ${args.map(String).join(" | ")}`);
const calls: string[] = [];
let answers = 0;
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${input}`);
  if (input === "/down") throw new Error("down");
  return new Response(`answer ${++answers}`);
}) as never;

const silent = { onError: () => {} };
const contexts = reactContexts(React, { renderToReadableStream, renderToString: (await import("react-dom/server")).renderToString });
contexts.follow();
await contexts.ready();
const ssr = createStringSsr(React, ReactDOM, contexts.render as never, { log: () => {}, waits: () => true });
await ssr.state();
const ready = async (el: unknown, signal?: AbortSignal) => {
  const stream = await contexts.render(el as never, { ...silent, signal, progressiveChunkSize: Infinity });
  await stream.allReady;
  return new Response(stream).text();
};
const whole = async (el: unknown) => (await collect(renderToHtml(el, silent))).html;
const out: Record<string, unknown> = {};

// one page, and what came of it
type El = () => React.ReactNode;
const visit = async (el: El, more: { react?: El; options?: Partial<SecondOptions>; address?: string; twice?: boolean; route?: string } = {}) => {
  printed.length = calls.length = 0;
  const differs: unknown[] = [];
  const reacts: string[] = [];
  const second = secondDrawings({ differs: (_, difference) => (differs.push(difference), difference), owners: () => elementStack(React), place: (stack) => parseStack(stack).filter((one) => one.file.endsWith("second.tsx")).map((one) => `${one.fn}:${one.line}`)[0], quiet: 5, ...more.options });
  const address = more.address ?? "/x";
  try {
    const view = async () => {
      const element = el();
      const other = more.react?.() ?? element;
      const began = performance.now();
      const stream = await second.page({ file: "pages/x.tsx", address, hydrated: true, ours: () => whole(element), react: async (signal) => (reacts.push(""), (reacts[reacts.length - 1] = await ready(other, signal))) }, () => ssr(element, silent, more.route ?? "x") as never);
      const html = await new Response(stream as never).text();
      const sent = performance.now() - began;
      const [atOnce, seen] = [printed.length, calls.length];
      const found = await second.found(address);
      return { html, found, sent, atOnce, seen, over: performance.now() - began };
    };
    const first = await view();
    if (more.twice) await view();
    return { ...first, differs, reacts, printed: [...printed], calls: [...calls] };
  } finally {
    second.close();
  }
};

const Rows = () => <ul>{["a", "b"].map((x) => <li>{x}</li>)}</ul>;
const Odd = (attributes: Record<string, unknown>) => React.createElement("input", attributes);
const Everything = () => {
  const page = (
  <main>
    <Rows />
    <Odd class="x" />
    <Odd onclick="x()" />
    <Odd hidden="" inert="" data-x={"1"} checked />
    <Odd value="v" />
    <Odd value="v" defaultValue="d" onChange={() => {}} />
    <Odd aria-lable="x" />
    <p style={{ width: NaN }}>nan</p>
    <p style={{ "margin-top": 1 } as never}>dashed</p>
    <p>{(() => 1) as never}</p>
    {React.createElement("Div")}
  </main>
  );
  return page;
};
const all = await visit(() => <Everything />);
out.warnings = { atOnce: all.atOnce, printed: all.printed, differs: all.differs };

const Talks = () => (console.log("mine"), console.error("mine too"), <p>talks</p>);
out.words = (await visit(() => <Talks />)).printed;

const Asks = async () => {
  const [a, b] = [await fetch("/a").then((r) => r.text()), await fetch("/a").then((r) => r.text())];
  const wrote = await fetch("/write", { method: "POST", body: "x" }).then((r) => r.text());
  const down = await fetch("/down").catch((error) => error.message);
  return <p>{a} {b} {wrote} {down}</p>;
};
const asked = await visit(() => <React.Suspense fallback="..."><Asks /></React.Suspense>);
out.calls = { calls: asked.calls, differs: asked.differs, html: asked.html };
// the same address for another visitor is another call
let who = 0;
const Mine = async () => <p>{await fetch("/me", { headers: { cookie: `v=${who++}` } }).then((r) => r.text())}</p>;
out.mine = (await visit(() => <React.Suspense fallback="..."><Mine /></React.Suspense>)).reacts;
let turn = 0;
const Other = async () => <p>{await fetch(`/other/${turn++}`).then((r) => r.text())}</p>;
const other = await visit(() => <React.Suspense fallback="..."><Other /></React.Suspense>);
out.unknown = { calls: other.calls, differs: other.differs, printed: other.printed };

// not pure: right both times, and never the same
let n = 0;
const impure: Record<string, El> = {
  counter: () => <Counter />,
  parity: () => <Parity />,
  first: () => <First />,
  random: () => <Random />,
  coin: () => <Coin />,
  now: () => <Now />,
};
const Counter = () => <p>{n++}</p>;
const Parity = () => <p>{n++ % 2}</p>;
let seen = false;
const First = () => { const was = seen; seen = true; return <p>{String(was)}</p>; };
const Random = () => <p>{Math.random()}</p>;
const Coin = () => <p>{Math.random() < 0.5 ? "heads" : "tails"}</p>;
const Now = () => <p>{performance.now()}</p>;
out.impure = {};
for (const [name, el] of Object.entries(impure)) (out.impure as Record<string, unknown>)[name] = (await visit(el, { twice: true })).differs;

const double = cache((n: number) => ({ n: n * 2 }));
const Same = () => <p>{String(double(21) === double(21))}</p>;
const same = await visit(() => <Same />);
out.cached = { html: same.html, reacts: same.reacts, differs: same.differs };

// react's own warnings, again for another request and in the drawings that make sure
out.again = (await visit(() => <Rows />, { twice: true })).printed.filter((line) => line.includes("unique")).length;
let w = 0;
const Warns = () => <Odd {...{ [`aria-w${w++}`]: "x" }} />;
out.rounds = (await visit(() => <p>x</p>, { react: () => <Warns /> })).printed.filter((line) => line.includes("aria-w")).length;
// react-dom alone draws it one way and then another
out.reactAlone = (await visit(() => <p>x</p>, { react: () => <Counter /> })).differs;

// a page react-dom drew already, from the start or in a part that came later
const Titled = async () => (await new Promise((r) => setTimeout(r, 5)), <title>x</title>);
out.refusedLater = (await visit(() => <main><React.Suspense fallback="..."><Titled /></React.Suspense></main>, { route: "titled" })).reacts.length;
{
  const second = secondDrawings({ differs: () => 1, quiet: 1 });
  const one = { file: "pages/x.tsx", address: "/x", host: "a.test", hydrated: true, ours: async () => "<p>x</p>", react: async () => "<p>y</p>" };
  await new Response((await second.page(one, () => ssr(<p>x</p>, silent, "x") as never)) as never).text();
  out.hosts = [await second.found("/x", "b.test"), await second.found("/x", "a.test")];
  let reacts = 0;
  const page = { file: "pages/x.tsx", address: "/x", hydrated: true, ours: async () => "", react: async () => (reacts++, "") };
  await new Response((await second.page(page, async () => new Response("x").body as never)) as never).text();
  await new Promise((r) => setTimeout(r, 40));
  second.close();
  out.byReact = reacts;
}

// pages that are asked for one after the other are not held up by the second drawing of the first
{
  const second = secondDrawings({ differs: () => {}, quiet: 40 });
  let reacts = 0;
  let during = 0;
  for (let i = 0; i < 12; i++) {
    const page = { file: "pages/x.tsx", address: `/${i}`, hydrated: true, ours: async () => "", react: async () => (reacts++, `<p>${i}</p>`) };
    await new Response((await second.page(page, () => ssr(<p>{i}</p>, silent, "x") as never)) as never).text();
    during = reacts;
    await new Promise((r) => setTimeout(r, 10));
  }
  await second.found("/11");
  out.quiet = { during, after: reacts };
  second.close();
}

// what a page asks of the api about its visitor
{
  const before = globalThis.fetch;
  const second = secondDrawings({ differs: () => {}, quiet: 1 });
  const questions: string[] = [];
  const scope = second.asks({ ask: async (action: string, resources: string[]) => (questions.push(`${action} ${resources}`), { ok: true }) } as never) as any;
  const May = async ({ what }: { what: string }) => <p>{JSON.stringify(await scope.ask("read", [what]))}</p>;
  const theirs = second.asks({ ask: async () => (questions.push(`another's: ${await fetch("/permit", { method: "POST", body: String(questions.length) }).then((r) => r.status)}`), { ok: true }) } as never) as any;
  const drawn: string[] = [];
  const see = async (first: string, then: string) => {
    const page = { file: "pages/x.tsx", address: "/x", hydrated: true, scope: () => scope, ours: async () => "", react: async (signal: AbortSignal) => {
      // (as in a batch of somebody else's that is flushed here)
      await theirs.ask("read", [then]);
      const html = await ready(<React.Suspense><May what={then} /></React.Suspense>, signal);
      return drawn.push(html), html;
    } };
    await new Response((await second.page(page, () => ssr(<React.Suspense><May what={first} /></React.Suspense>, silent, "x") as never)) as never).text();
    await second.found("/x");
  };
  await see("1", "1");
  await see("2", "3");
  out.permissions = { questions, drawn: drawn.filter((html) => html.includes("&quot;ok&quot;")).length };
  second.close();
  out.closed = [globalThis.fetch === before, (globalThis as any)[Symbol.for("borgo.ssr.cache")].again === undefined];
}

// a drawing that was given up runs on, and a request that is answered meanwhile waits for what this one flushes
{
  calls.length = printed.length = 0;
  const second = secondDrawings({ differs: () => {}, quiet: 1, limit: 30 });
  const said: string[] = [];
  let ask!: () => Promise<unknown>;
  const page = {
    file: "pages/x.tsx", address: "/x", hydrated: true, ours: async () => "",
    react: () => new Promise<string>(() => {
      ask = AsyncLocalStorage.bind(async () => {
        console.log("late");
        for (const [url, init] of [["/new", undefined], ["/new", { method: "POST" }]] as const)
          said.push(await Promise.race([fetch(url, init).then((r) => r.text().then(() => "sent"), (error) => error.message), new Promise<string>((r) => setTimeout(() => r("nothing"), 20))]));
      });
    }),
  };
  await new Response((await second.page(page, () => ssr(<p>x</p>, silent, "x") as never)) as never).text();
  await second.found("/x");
  await ask();
  const request = new Promise<void>((done) => setTimeout(done, 100));
  second.serving(request);
  await ask();
  await request;
  await ask();
  out.shares = { said, calls: [...calls], printed: [...printed] };
  second.close();
}

// what a difference shows is a visitor's as well: the terminal is given no control character
{
  printed.length = 0;
  const second = devDrawings(React);
  const page = (word: string) => <i title={word}>x</i>;
  const given = { file: "pages/x.tsx", address: "/x", hydrated: true, ours: () => whole(page("\u001b[2Ja")), react: () => ready(page("\u001b[2Jb")) };
  await new Response((await second.page(given, () => ssr(page("\u001b[2Ja"), silent, "x") as never)) as never).text();
  const found = await second.found<{ hydration: string[] }>("/x");
  second.close();
  out.shown = { printed: [...printed], diff: found!.hydration };
}

// a difference: the renderer's fault, stood for by a page react-dom is given with one word changed
const Page = ({ word }: { word: string }) => <main><ul><li>one</li><li className="x">{word}</li></ul></main>;
const different = await visit(() => <Page word="two" />, { react: () => <Page word="tow" />, twice: true });
out.difference = { differs: different.differs, found: different.found };

// react-dom's drawing throws, or never ends: nobody hears of it
const Throws = ({ times = 0 }) => { if (n < 0) throw new Error("mine"); n = -1; return <p>{times}</p>; };
n = 0;
const threw = await visit(() => <Throws />);
out.threw = { printed: threw.printed, differs: threw.differs };
let hangs = false;
const Hangs = async () => { if (hangs) await new Promise(() => {}); hangs = true; return <p>in time</p>; };
const hung = await visit(() => <React.Suspense fallback="..."><Hangs /></React.Suspense>, { options: { limit: 200 } });
out.hung = { over: hung.over, sent: hung.sent, differs: hung.differs };

// a page that is slow to draw does not hold the one that was asked for
const Slow = () => { const until = performance.now() + 60; while (performance.now() < until); return <p>slow</p>; };
const slow = await visit(() => <Slow />);
out.slow = { sent: slow.sent, over: slow.over };

// no case of the corpus is said to be drawn otherwise: streamed by one, whole from the other
{
  const wrong: string[] = [];
  let late = 0;
  for (const c of cases) {
    if (c.expect === "fallback") continue;
    try {
      resetCache();
      const ours = await whole(c.el());
      if (/\$R[CX]\(/.test(ours)) late++;
      resetCache();
      const react = await ready(c.el());
      for (const hydrated of [true, false]) {
        const found = compareDrawings(ours, react, { hydrated });
        if (found) wrong.push(`${c.name}: ${JSON.stringify(found)}`);
      }
    } catch (error) {
      if (error instanceof Unsupported) wrong.push(`${c.name}: handed back`);
    }
  }
  out.corpus = { cases: cases.length, late, wrong };
}

log("RESULT " + JSON.stringify(out));
process.exit(0);
