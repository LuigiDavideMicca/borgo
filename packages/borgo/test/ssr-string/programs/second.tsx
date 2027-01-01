// Program of second-drawing.test.ts, run with NODE_ENV=development: the two halves of the second drawing of borgo
// dev, on pages drawn here by the renderer and by React's development build. With "child" as its argument this file
// is the process that draws, as drawing-process.ts is of an app
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { cache } from "../../../src/cache";
import { parseStack } from "../../../src/dev-errors";
import { compareDrawings } from "../../../src/drawing-compare";
import { unpack, type Said } from "../../../src/drawing-handover";
import { drawingsHere, elementStack } from "../../../src/drawing-process";
import { sealed } from "../../../src/drawing-seal";
import { reactContexts } from "../../../src/react-contexts";
import { secondDrawings, type SecondOptions } from "../../../src/second-drawing";
import { createStringSsr } from "../../../src/ssr-string/index";
import { cases, resetCache } from "../corpus";
import { collect, renderToHtml, Unsupported } from "../engine";
(globalThis as any).__DELAY_SCALE = 0.05;

const child = process.argv[2] === "child";

const Rows = () => <ul>{["a", "b"].map((x) => <li>{x}</li>)}</ul>;
const Others = () => <ol>{[1, 2].map((x) => <li>{x}</li>)}</ol>;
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
const byReact = () => Boolean(new Error().stack?.includes("react-dom"));
const text = (url: string, init?: RequestInit) => fetch(url, init).then((r) => r.text());
const Asks = async () => {
  const [a, b] = [await text("/a"), await text("/a")];
  const wrote = await text("/write", { method: "POST", body: "x" });
  const down = await fetch("/down").catch((error) => error.message);
  const res = await fetch("/a?json");
  return <p>{a} {b} {wrote} {down} {res.status} {res.url} {res.headers.get("x-one")} {JSON.stringify(await res.clone().json())} {(await res.arrayBuffer()).byteLength}</p>;
};
let n = 0;
let seen = false;
const double = cache((n: number) => ({ n: n * 2 }));
let w = 0;
const Titled = async () => (await new Promise((r) => setTimeout(r, 5)), <title>x</title>);
let scope: any;
const May = async ({ what }: { what: string }) => <p>{JSON.stringify(await scope.ask("read", [what]))}</p>;
const wait = (element: React.ReactNode) => <React.Suspense fallback="...">{element}</React.Suspense>;
const later = (load: () => Promise<React.ReactNode>) => {
  const Later = async () => <p>{await load()}</p>;
  return () => wait(<Later />);
};
const now = (draw: () => React.ReactNode) => {
  const Now = () => <p>{draw()}</p>;
  return () => <Now />;
};
const pages: Record<string, () => React.ReactNode> = {
  plain: now(() => "x"),
  everything: () => <Everything />,
  rows: () => <Others />,
  talks: now(() => (console.log("mine"), console.error("mine too"), "talks")),
  asks: () => wait(<Asks />),
  who: later(() => text("/who", { headers: { "accept-language": child ? "it" : "en" } })),
  // not pure: right both times, and never the same
  counter: now(() => n++),
  parity: now(() => n++ % 2),
  first: now(() => ([seen, n] = [true, seen ? 1 : 0], n)),
  random: now(() => Math.random()),
  coin: now(() => (Math.random() < 0.5 ? "heads" : "tails")),
  time: now(() => performance.now()),
  pid: now(() => process.pid),
  reactAlone: now(() => (byReact() ? n++ : "x")),
  cached: now(() => String(double(21) === double(21))),
  warns: now(() => (byReact() ? <Odd {...{ [`aria-w${w++}`]: "x" }} /> : <input />)),
  titled: () => <main>{wait(<Titled />)}</main>,
  may: () => wait(<May what="1" />),
  mayNot: () => wait(<May what={child ? "3" : "2"} />),
  different: () => <main><ul><li>one</li><li className="x">{React.createElement(() => (byReact() ? "tow" : "two"))}</li></ul></main>,
  throws: now(() => { if (child) throw new Error("mine"); return "x"; }),
  hangs: later(async () => (child ? new Promise<string>(() => {}) : "in time")),
  blocks: now(() => { while (child); return "x"; }),
  ends: now(() => (child && process.exit(3), "x")),
  floats: now(() => (void Promise.reject(new Error("floating")), "x")),
  unread: later(async () => { const res = await fetch("/a"); return child ? res.text() : res.status; }),
};

const silent = { onError: () => {} };
const contexts = reactContexts(React, { renderToReadableStream, renderToString });
contexts.follow();
const ready = async (el: unknown) => {
  const stream = await contexts.render(el as never, { ...silent, progressiveChunkSize: Infinity });
  await stream.allReady;
  return new Response(stream).text();
};
const whole = async (el: unknown) => (await collect(renderToHtml(el, silent))).html;

if (child) {
  await contexts.ready();
  const say = process.send!.bind(process) as (word: Said) => void;
  process.on("unhandledRejection", () => {});
  globalThis.fetch = ((...asked: [string, RequestInit?]) => sealed.fetch!(...asked)) as never;
  const here = drawingsHere((why) => say({ ended: why }), { owners: () => elementStack(React), place: (stack) => parseStack(stack).filter((one) => one.file.endsWith("second.tsx")).map((one) => `${one.fn}:${one.line}`)[0] });
  scope = here.drawings.asks({ ask: async () => ({ asked: "again" }) } as never);
  process.on("message", async (bytes: Uint8Array) => {
    const page = unpack(bytes);
    const el = () => pages[page.file]!();
    const drawn = await here.draw(page, async () => here.drawings.page({ hydrated: true, ours: () => whole(el()), react: () => ready(el()) } as never, null as never));
    say({ drawn });
  });
  say({ ready: true });
} else {
  const printed: string[] = [];
  const { log } = console;
  for (const name of ["log", "error", "warn", "info"] as const) console[name] = (...args: unknown[]) => void printed.push(`${name}: ${args.map(String).join(" | ")}`);
  const calls: string[] = [];
  let answers = 0;
  const sends = (globalThis.fetch = (async (input: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${input}`);
    if (input === "/down") throw new Error("down");
    return Object.defineProperty(new Response(input.endsWith("json") ? '{"a":1}' : `answer ${++answers}`, { status: 201, headers: { "x-one": "1" } }), "url", { value: `http://api${input}` });
  }) as never);
  await contexts.ready();
  const ssr = createStringSsr(React, ReactDOM, contexts.render as never, { log: () => {}, waits: () => true });
  await ssr.state();
  const out: Record<string, unknown> = {};

  let began = 0;
  const begin: SecondOptions["begin"] = (heard) => {
    began++;
    const env = { ...process.env };
    const proc = Bun.spawn([process.execPath, import.meta.path, "child"], { windowsHide: true, env, stdin: "ignore", stdout: "ignore", stderr: "inherit", serialization: "advanced", ipc: (word) => heard(word as Said), onExit: () => heard(null) });
    return { draw: (page) => void proc.send(page), stop: () => proc.kill("SIGKILL") };
  };
  const differs: unknown[] = [];
  const reasons: string[] = [];
  const second = secondDrawings({ begin, limit: 1_500, differs: (_, difference) => (differs.push(difference), difference), warns: ({ name, text, place }) => void console[name](place ? `${text}\n    at ${place}` : text), without: (why, file) => void reasons.push(`${file}: ${why}`) });
  // one page, asked for `times` times, and what came of it
  const visit = async (name: string, { times = 1, host = "a.test", req = new Request(`http://x/${name}`, { headers: { host } }), ...more }: { times?: number; host?: string; req?: Request; scope?: () => any } = {}) => {
    printed.length = calls.length = differs.length = reasons.length = 0;
    const before = began;
    let [html, sent, atOnce, found]: [string, number, number, unknown] = ["", 0, 0, null];
    for (let i = 0; i < times; i++) {
      const from = performance.now();
      const page = { file: name, at: 0, params: {}, status: 200, req, hydrated: true, ours: null as never, react: null as never, ...more };
      const stream = await second.page(page, () => ssr(pages[name]!(), silent, name) as never);
      html = await new Response(stream as never).text();
      sent = performance.now() - from;
      atOnce = printed.length;
      found = await second.found(`/${name}`, host);
    }
    return { html, sent, atOnce, found, printed: [...printed], calls: [...calls], differs: [...differs], reasons: [...reasons], began: began - before };
  };

  const all = await visit("everything");
  out.warnings = { atOnce: all.atOnce, printed: all.printed, differs: all.differs };
  out.words = (await visit("talks")).printed;
  out.calls = await visit("asks");
  out.unknown = await visit("who", { times: 3 });
  out.impure = {};
  for (const name of ["counter", "parity", "first", "random", "coin", "time", "pid", "reactAlone"]) {
    const { differs, reasons } = await visit(name, { times: 2 });
    (out.impure as Record<string, unknown>)[name] = [...differs, ...reasons];
  }
  out.cached = await visit("cached");
  out.again = (await visit("rows", { times: 2 })).printed.filter((line) => line.includes("unique")).length;
  out.rounds = (await visit("warns")).printed.filter((line) => line.includes("aria-w")).length;
  out.refusedLater = await visit("titled");
  process.on("unhandledRejection", () => void printed.push("rejected"));
  out.floats = await visit("floats");
  out.difference = await visit("different", { times: 2 });
  await visit("different", { host: "c.test" });
  out.hosts = [await second.found("/different", "b.test")];
  out.unread = await visit("unread", { times: 2 });

  // what the page asks of the api about its visitor, wherever in its request it asked
  const questions: string[] = [];
  scope = second.asks({ ask: async (action: string, resources: string[]) => (questions.push(`${action} ${resources}`), await text("/permit"), { ok: true }) } as never);
  const mine = scope;
  await mine.ask("read", ["1"]);
  const may = await visit("may", { scope: () => mine });
  const mayNot = await visit("mayNot", { scope: () => mine, times: 2 });
  out.permissions = { questions, may: may.reasons, differs: [...may.differs, ...mayNot.differs], mayNot: mayNot.reasons };

  for (const name of ["throws", "hangs", "blocks", "ends"]) out[name] = await visit(name, { times: 3 });
  // and after all of them, another page has its own
  out.after = (await visit("everything")).reasons;

  // what a page is drawn from, which another process may not have
  out.stays = {};
  class Point { constructor(readonly x = 1) {} }
  for (const [name, given] of Object.entries({ plain: { a: [1, "x", null, { b: new Date(0) }], m: new Map([["k", new Set([1n])]]), u: undefined }, fn: { api: () => 1 }, instance: { at: { p: new Point() } }, promise: { p: Promise.resolve(1) }, element: { el: <p>x</p> }, big: { s: "x".repeat(3 << 20) } })) {
    const req = new Request(`http://x/${name}`, { headers: { host: "a.test" } });
    await second.loads(async (_: Request) => given)(req);
    // (a page is told of once: so each is a page of its own)
    pages[name] = pages.plain!;
    out.stays = { ...(out.stays as object), [name]: (await visit(name, { req })).reasons[0] ?? "handed over" };
  }
  second.close();
  out.closed = globalThis.fetch === sends;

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
}

