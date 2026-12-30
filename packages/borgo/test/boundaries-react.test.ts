// "use client" boundaries when react-dom/server renders the page (src/boundaries-react.ts): borgo dev, BORGO_SSR=react,
// a route borgo's renderer handed back. What must hold is that the page is the same page: the same records as the
// renderer writes, and - once the browser's runtime has run - the same document, answering the same clicks.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { boundaryLayers, referenceTable, type BoundaryRecord } from "../src/boundaries";
import { reactBoundaries, swapMarkers } from "../src/boundaries-react";
import { OnlyIfDrawn } from "../src/only-if-drawn";
import { Kept } from "../src/kept";
import type { IslandWatch } from "../src/adapter-islands";
import { islandServerElement, PageIslands } from "../src/island-server";
import { registerCsrf, withIslandWatch } from "../src/internal";
import { scriptJson } from "../src/util";
// @ts-ignore javascript
import { createEngine } from "../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, ReadableStream: globalThis.ReadableStream, TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder };
const h = React.createElement;
const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);

// (console.error, for the length of a test)
const hearing = async (run: () => unknown): Promise<string[]> => {
  const said: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    await run();
  } finally {
    console.error = was;
  }
  return said;
};
describe("the markers on their way out", () => {
  const T = "ab12cd34";
  const m = (says: string, more = "") => `<borgo-${T} m="${says}"${more}></borgo-${T}>`;
  const doc = `<main>${m("c1")}<p>x</p>${m("s0")}y${m("/s0")}${m("/c1")}${m("r12")}<template>kept</template><ul><borgo-${T} m="+s4"><li><borgo-${T} m="+c5">z</borgo-${T}></li></borgo-${T}></ul></main>`;
  const want = "<main><!--~c1.ab12cd34--><p>x</p><!--~s0.ab12cd34-->y<!--~/s0.ab12cd34--><!--~/c1.ab12cd34--><!--~r12.ab12cd34--><template>kept</template><ul><!--~s4.ab12cd34--><li><!--~c5.ab12cd34-->z<!--~/c5.ab12cd34--></li><!--~/s4.ab12cd34--></ul></main>";
  // what React writes on whatever stands directly in a <ViewTransition>, with the name the app gave it
  const VT = ` vt-name="a &gt; > b=/> <!-- <borgo- &quot;" vt-update="auto" vt-anything-new="x>" lone`;
  const cutAnywhere = (whole: string, wanted: string) => {
    for (let cut = 0; cut <= whole.length; cut++) {
      const swap = swapMarkers(T);
      expect(swap.push(whole.slice(0, cut)) + swap.push(whole.slice(cut)) + swap.end()).toBe(wanted);
    }
    const swap = swapMarkers(T);
    let out = "";
    for (const ch of whole) out += swap.push(ch);
    expect(out + swap.end()).toBe(wanted);
  };
  test("each is the comment the browser's runtime reads, and every one that opens is heard", () => {
    const met: string[] = [];
    const swap = swapMarkers(T, (kind, n) => void met.push(`${kind}${n}`));
    expect(swap.push(doc) + swap.end()).toBe(want);
    expect(met).toEqual(["c1", "s0", "r12", "s4", "c5"]);
  });
  test("wherever the bytes are cut in two, or into single characters", () => cutAnywhere(doc, want));
  test("whatever attributes React adds, and whatever their values hold, wherever the bytes are cut", () => cutAnywhere(doc.replaceAll('"></borgo', `"${VT}></borgo`).replaceAll('"><li>', `"${VT}><li>`), want));
  test("a value of any length: none is too long for a marker, and it costs its own length", async () => {
    const long = "n>".repeat(1_000_000);
    const said = await hearing(() => {
      const from = performance.now();
      const swap = swapMarkers(T);
      const whole = `<p>${m("c1", ` vt-name="${long}" vt-update="auto"`)}x${m("/c1")}</p>`;
      let out = "";
      for (let i = 0; i < whole.length; i += 2048) out += swap.push(whole.slice(i, i + 2048));
      expect(out + swap.end()).toBe("<p><!--~c1.ab12cd34-->x<!--~/c1.ab12cd34--></p>");
      expect(performance.now() - from).toBeLessThan(1_000);
    });
    expect(said).toEqual([]);
  });
  test("nothing is held back but a tag that is not whole: what comes goes on", () => {
    const swap = swapMarkers(T);
    expect(swap.push(`<p>one</p>${m("c1", VT)}<b>`)).toBe("<p>one</p><!--~c1.ab12cd34--><b>");
    expect(swap.push(`text with a " and > and`)).toBe(`text with a " and > and`);
    expect(swap.push(`x<borgo-${T} m="/c1" vt-name="a`)).toBe("x");
    expect(swap.push("b".repeat(5_000))).toBe("");
    expect(swap.push(`"></borgo-${T}><p>two</p>`)).toBe("<!--~/c1.ab12cd34--><p>two</p>");
    expect(swap.end()).toBe("");
  });
  // (it cannot be exchanged, so its component is dead: that is never silent, and no browser is sent the element)
  test("a marker in a form nobody knows is taken out, and said", async () => {
    for (const odd of [`<borgo-${T} m="x1"></borgo-${T}>`, `<borgo-${T} data-new m="c1"></borgo-${T}>`, `<borgo-${T}></borgo-${T}>`, `<borgo-${T} m="c1" vt-name="never ends`]) {
      const said = await hearing(() => {
        const met: string[] = [];
        const swap = swapMarkers(T, (kind) => void met.push(kind));
        expect(swap.push("<i>a</i>" + odd) + swap.end()).toBe("<i>a</i>");
        expect(met).toEqual([]);
      });
      expect(said.length).toBe(1);
      expect(said[0]).toContain("a marker of this page in a form this version of borgo does not read");
    }
  });
  // Raw HTML an app writes (user content through a sanitiser that keeps comments) may hold the text of a marker.
  // Exchanged for a comment INSIDE a comment, it would end that comment early and leave what follows it as markup
  // the sanitiser never saw as markup. The name of a marker holds this render's token, which did not exist when the
  // app's HTML was written
  test("an element without this render's token in its name is no marker, opening or closing: what an app's own comment holds stays in the comment", () => {
    for (const forged of ['<borgo-zzzzzzzz m="c1"></borgo-zzzzzzzz>', '<borgo- m="/c1"></borgo->', '<borgo-AB12CD34 m="c1"></borgo-AB12CD34>', '<borgo-ab12cd3 m="s0"></borgo-ab12cd3>', '<template data-borgo-m="c1.ab12cd34"></template>', "<borgo", "</borgo-"]) {
      const raw = `<div><!-- ${forged}<img src=x onerror=alert(1)> --></div>`;
      const met: string[] = [];
      const swap = swapMarkers(T, (kind, n) => void met.push(`${kind}${n}`));
      expect(swap.push(raw) + swap.end()).toBe(raw);
      expect(met).toEqual([]);
      cutAnywhere(raw, raw);
    }
  });
  test("many beginnings of a marker and no end cost what their bytes cost, not their square", () => {
    for (const raw of ['<borgo-ab12cd3 m="'.repeat(60_000) + '"></template>', "<".repeat(1_000_000), "<borgo-".repeat(150_000)]) {
      const from = performance.now();
      const swap = swapMarkers(T);
      // (in one piece, as React hands on a long string of raw HTML, and in its usual pieces)
      expect(swap.push(raw) + swap.end()).toBe(raw);
      const cut = swapMarkers(T);
      let out = "";
      for (let i = 0; i < raw.length; i += 2048) out += cut.push(raw.slice(i, i + 2048));
      expect(out + cut.end()).toBe(raw);
      expect(performance.now() - from).toBeLessThan(1_000);
    }
  });
});

// ---- the client modules of a page
function Counter({ start = 0, label = "count" }: { start?: number; label?: string }) {
  const id = React.useId();
  const [n, setN] = React.useState(start);
  return h("p", { className: "counter" }, h("label", { htmlFor: id }, label), h("output", { id }, n), h("button", { onClick: () => setN(n + 1) }, "+1"));
}
function Disclosure({ title, children }: { title: string; children?: React.ReactNode }) {
  const id = React.useId();
  const [open, setOpen] = React.useState(true);
  return h("section", null, h("button", { className: "disclose", "aria-controls": id, "aria-expanded": open, onClick: () => setOpen(!open) }, title), open ? h("div", { id, role: "region" }, children) : null);
}
const Theme = React.createContext("light");
function Provider({ children }: { children?: React.ReactNode }) {
  const [theme, setTheme] = React.useState("dark");
  return h(Theme, { value: theme }, h("button", { className: "flip", onClick: () => setTheme("sepia") }, "flip"), children);
}
function Themed() {
  return h("i", { className: "theme" }, React.use(Theme));
}
function Gate({ allowed, children }: { allowed: boolean; children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(allowed);
  return h("div", { className: "gate" }, h("button", { className: "unlock", onClick: () => setOpen(true) }, "unlock"), open ? children : h("p", { className: "teaser" }, "sign in"));
}
const Tabs = Object.assign(function Tabs({ children }: { children?: React.ReactNode }) { return h("nav", null, children); }, { Tab: function Tab({ name }: { name: string }) { const [on, set] = React.useState(false); return h("a", { className: on ? "on" : "off", onClick: () => set(true) }, name); } });
const Memoed = React.memo(function Memoed({ text }: { text: string }) { const [n, setN] = React.useState(0); return h("button", { className: "memoed", onClick: () => setN(n + 1) }, text, " ", n); });
// looks inside its one child: counts what that holds
let looked = "";
function Looks({ children }: { children?: React.ReactNode }) {
  const child = React.Children.only(children) as React.ReactElement<{ children?: React.ReactNode }>;
  looked = React.Children.toArray(child.props.children).map((c) => (React.isValidElement(c) ? String(c.type) : String(c))).join(",");
  return h("div", { className: "looks", "data-n": React.Children.count(child.props.children) }, children);
}
const table = [Counter, Disclosure, Provider, Themed, Gate, Tabs, Memoed, Looks];
const refs = referenceTable(table);

// ---- the server components of a page, in the shapes a tree can take
const team = [{ id: 1, name: "Ada" }, { id: 2, name: "Lin" }];
let secretsRan = 0;
const Secrets = () => (secretsRan++, h("pre", { className: "secret" }, "API_KEY=sk_live_123"));
const Members = () => h("ul", null, team.map((p) => h("li", { key: p.id }, p.name)));
const Layout = ({ children }: { children?: React.ReactNode }) => h("main", null, h("h1", null, "team"), children);
class Frame extends React.Component<{ children?: React.ReactNode }> {
  render() { return h("div", { className: "frame" }, this.props.children); }
}
const MemoServer = React.memo(function MemoServer({ children }: { children?: React.ReactNode }) { return h("aside", null, children); });
const Forwarded = React.forwardRef<HTMLElement, { children?: React.ReactNode }>(function Forwarded({ children }, ref) { return h("footer", { ref }, children); });
const Lazy = React.lazy(async () => ({ default: ({ children }: { children?: React.ReactNode }) => h("blockquote", null, children) }));
const ServerTheme = React.createContext("plain");
const ReadsServerTheme = () => h("em", { className: "read" }, React.use(ServerTheme));
const Async = async ({ children }: { children?: React.ReactNode }) => (await Promise.resolve(), h("article", null, children));
function Throws(): never {
  throw new Error("no access");
}
// a server component that reads what its children are, as a list filter does: the types it is shown are the app's
const OnlyCounters = ({ children }: { children?: React.ReactNode }) => h("div", { className: "only" }, React.Children.toArray(children).filter((c) => React.isValidElement(c) && c.type === Counter));

const pages: Record<string, () => unknown> = {
  // the fixture's index: an app's client component, a kit's, and server children with a boundary among them
  index: () => h(Layout, null, h("p", null, "2 people"), h(Counter, { start: 2, label: "members" }), h(Disclosure, { title: "who" }, h(Members), h(Counter, { label: "inside" }))),
  shapes: () =>
    h(Layout, null,
      h(Frame, null, h(Counter, { label: "in a class" })),
      h(MemoServer, null, h(Counter, { label: "in a memo" })),
      h(Forwarded, null, h(Counter, { label: "in a forwardRef" })),
      h(ServerTheme, { value: "fancy" }, h(ServerTheme.Consumer, null, ((v: string) => h("div", { className: v }, h(Counter, { label: "in a consumer" }))) as unknown as React.ReactNode)),
      [h(Counter, { key: "a", label: "in a list" }), h(React.Fragment, { key: "b" }, h(Counter, { label: "in a fragment" }))],
      h(OnlyCounters, null, h(Counter, { label: "kept by its type" }), h("s", null, "dropped")),
      h(Memoed, { text: "memo" }),
      h(Tabs, null, h(Tabs.Tab, { name: "a" }), h(Tabs.Tab, { name: "b" })),
    ),
  provider: () => h(Layout, null, h(Provider, null, h("p", null, h(Themed)), h(Themed), h(Disclosure, { title: "d" }, h("q", null, h(Themed)))), h(Themed)),
  gate: () => h(Layout, null, h(Gate, { allowed: false }, h(Secrets), h(Counter, { label: "hidden" })), h(Gate, { allowed: true }, h("p", { className: "open" }, "open")), h(Gate, { allowed: false }, h(OnlyIfDrawn, null, h(Secrets)))),
  // what a server component provides reaches the server children a client component did not draw, too
  provided: () => h(Layout, null, h(ServerTheme, { value: "fancy" }, h(Gate, { allowed: false }, h(ReadsServerTheme)), h(ServerTheme, { value: "inner" }, h(Gate, { allowed: false }, h(ReadsServerTheme))))),
  failed: () => h(Layout, null, h(Counter, { start: 1 }), h(React.Suspense, { fallback: h("i", null, "unavailable") }, h(Counter, { start: 41, label: "IT60X0542811101000000123456" }), h(Throws)), h(Counter, { start: 3 })),
};

// as server.ts hands it: server children cross as elements
const elements = { React };
type Served = { html: string; records: (string | BoundaryRecord | 0)[]; undrawn: string[]; errors: unknown[] };
async function byEngine(page: () => unknown): Promise<Served> {
  const records: (string | BoundaryRecord | 0)[] = [];
  const undrawn: string[] = [];
  const errors: unknown[] = [];
  const r = engine.renderToHtml(page(), { onError: (e: unknown) => void errors.push(e), noClient: true, layers: { plain: true, ...boundaryLayers(refs, records, { undrawn: (c) => void undrawn.push(c) }, elements) } });
  let html: string;
  if (typeof r === "string") html = r;
  else {
    const { shell, rest } = await r;
    html = shell;
    for await (const chunk of rest) html += chunk;
  }
  return { html, records, undrawn, errors };
}
// prefix "b": as server.ts renders it, under the prefix the browser hydrates with - the records then say where each
// boundary stands in React's tree, and the browser hydrates it. Without, React's ids are not the ones computed:
// no record says a place, and the browser renders the boundaries anew
async function byReact(page: () => unknown, prefix = ""): Promise<Served> {
  const records: (string | BoundaryRecord | 0)[] = [];
  const undrawn: string[] = [];
  const errors: unknown[] = [];
  const onError = (e: unknown) => void errors.push(e);
  const apart = async (element: unknown, identifierPrefix: string) => {
    const stream = await renderToReadableStream(element as React.ReactNode, { identifierPrefix, onError });
    await stream.allReady;
    return new native.Response(stream).text();
  };
  const made = reactBoundaries(React, page(), boundaryLayers(refs, records, { undrawn: (c) => void undrawn.push(c) }, elements), records, apart);
  const stream = await renderToReadableStream(made.element as React.ReactNode, { onError, identifierPrefix: prefix });
  await stream.allReady;
  const html = await new native.Response(made.body(stream)).text();
  return { html, records, undrawn, errors };
}

let boot: (components: unknown[]) => void;
let forget: () => void;
const said: string[] = [];
const reported: string[] = [];
const realError = console.error;
beforeAll(async () => {
  GlobalRegistrator.register({ url: "https://app.test/" });
  Object.assign(globalThis, native, { IS_REACT_ACT_ENVIRONMENT: true });
  // (one line of React's development build is this file's own doing: react-dom/server and react-dom/client in one
  // process, each of which takes itself for the only renderer of a context)
  console.error = (...args: unknown[]) => void (String(args[0]).includes("multiple renderers concurrently rendering the same context provider") || said.push(args.map(String).join(" ")));
  (globalThis as { reportError?: unknown }).reportError = (error: unknown) => void reported.push(String(error));
  // @ts-ignore javascript
  ({ boot, forget } = await import("../src/boundary-runtime.js"));
});
afterAll(async () => {
  console.error = realError;
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await React.act(async () => void (await Bun.sleep(1)));
};
async function open(served: Served) {
  document.body.innerHTML = served.html;
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(served.records)})`);
  forget();
  await React.act(async () => boot(table));
  await settle();
}
// The document a visitor has, without what differs by design between the two renderers: the comments, the
// templates that hold what is not shown, and the values of the ids (each boundary's own under borgo's renderer,
// React's client ids when the browser rendered the boundary)
function shown(): string {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const t of [...copy.querySelectorAll("template")]) t.remove();
  const walker = document.createTreeWalker(copy, 128);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode!.removeChild(c);
  copy.normalize();
  const ids = new Map<string, string>();
  const name = (id: string) => ids.get(id) ?? (ids.set(id, `id${ids.size}`), ids.get(id)!);
  for (const el of [...copy.querySelectorAll("*")]) for (const attr of ["id", "for", "aria-controls", "aria-labelledby"]) if (el.hasAttribute(attr)) el.setAttribute(attr, name(el.getAttribute(attr)!));
  return copy.innerHTML;
}
const press = async (selector: string) => {
  for (const el of [...document.querySelectorAll(selector)]) await React.act(async () => (el as HTMLElement).click());
  await settle();
};
// every id of the document names one element, and what points at an id finds it
function idsHold() {
  const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const el of [...document.querySelectorAll("[for],[aria-controls]")]) expect(document.getElementById(el.getAttribute("for") ?? el.getAttribute("aria-controls")!)).not.toBeNull();
}

for (const name of Object.keys(pages)) {
  test(`${name}: rendered by react-dom/server it has the records borgo's renderer writes, and in the browser it is the same page, before and after the same clicks`, async () => {
    secretsRan = 0;
    const ours = await byEngine(pages[name]!);
    const oursSecrets = secretsRan;
    secretsRan = 0;
    const theirs = await byReact(pages[name]!);
    expect(secretsRan).toBe(oursSecrets);
    // the same boundaries with the same props and the same server children: the token apart, which is each render's
    const sorted = (r: Served) => r.records.slice(1).map((x) => JSON.stringify(x)).sort();
    expect(sorted(theirs)).toEqual(sorted(ours));
    // ...in the same order, where nothing waited (React takes up what waited in an order of its own) and no server
    // children were left undrawn (those are rendered at the end of the page)
    if (name === "index" || name === "provider") expect(theirs.records.slice(1)).toEqual(ours.records.slice(1));
    expect([...theirs.undrawn].sort()).toEqual([...ours.undrawn].sort());
    expect(theirs.errors.length).toBe(ours.errors.length);
    // every marker React wrote is a comment by now, a boundary's says "render anew", and each carries the token
    expect(theirs.html).not.toMatch(/<\/?borgo-/);
    expect(ours.html).not.toMatch(/<!--~c/);
    expect(theirs.html).not.toMatch(/<!--~b/);
    // (borgo's renderer writes a slot that is all its element holds as e, and no closing comment: a slot all the same)
    const count = (html: string, kind: string) => [...html.matchAll(new RegExp(`<!--~${kind === "s" ? "[se]" : kind}\\d*\\.([0-9a-z]{8})-->`, "g"))].length;
    expect(count(theirs.html, "c")).toBe(count(ours.html, "b"));
    // (the fallback a failed Suspense shows is what it holds: this renderer writes so before it knows whether a client
    // component stands there, and borgo's only where one does)
    expect(count(theirs.html, "s")).toBe(count(ours.html, "s") + (name === "failed" ? 1 : 0));
    expect(count(theirs.html, "l")).toBe(count(ours.html, "l"));

    // ...and under the browser's prefix every record says a place, which is all that differs
    const placed = await byReact(pages[name]!, "b");
    const places = placed.records.slice(1).filter(Array.isArray).map((r) => (r as unknown[])[4]);
    expect(places.length).toBeGreaterThan(0);
    // ("i": one that stands among server children the browser builds is drawn where its nodes are)
    for (const place of places) expect(place).toMatch(/^(i|\d+(\.\d+)+)$/);
    for (const r of theirs.records.slice(1)) if (Array.isArray(r)) expect(r.length).toBeLessThan(5);
    const bare = (r: Served) => r.records.slice(1).filter(Array.isArray).map((x) => JSON.stringify((x as unknown[]).slice(0, 4).filter((v, i, all) => all.slice(i).some(Boolean)))).sort();
    expect(bare(placed)).toEqual(bare(theirs));

    const states: string[][] = [[], [], []];
    for (const [i, served] of [ours, theirs, placed].entries()) {
      said.length = reported.length = 0;
      await open(served);
      expect(said).toEqual([]);
      expect(reported).toEqual([]);
      idsHold();
      states[i]!.push(shown());
      for (const selector of [".counter button", ".flip", ".unlock", ".disclose", "nav a", ".memoed", ".disclose"]) {
        await press(selector);
        states[i]!.push(shown());
      }
      idsHold();
      expect(said).toEqual([]);
      expect(reported).toEqual([]);
    }
    expect(states[1]).toEqual(states[0]!);
    expect(states[2]).toEqual(states[0]!);
    // and the clicks did something
    expect(new Set(states[0]).size).toBeGreaterThan(1);
  });
}

test("a page with a part that arrives later is react-dom/server's (borgo's renderer hands it back), and its boundaries live all the same", async () => {
  const page = () => h(Layout, null, h(React.Suspense, { fallback: h("i", null, "…") }, h(Lazy, null, h(Counter, { label: "in a lazy" })), h(Async, null, h(Counter, { label: "in an async" }), h(Disclosure, { title: "late" }, h(Counter, { label: "deeper" })))));
  let refused: unknown;
  await byEngine(page).catch((error) => (refused = error));
  expect(refused).toBeInstanceOf(engine.Unsupported);
  const served = await byReact(page);
  expect(served.errors).toEqual([]);
  // (a record that is no list is the place of a Suspense of the server's: it has a number and nothing else)
  expect(served.records.slice(1).filter(Array.isArray).map((r) => (r as BoundaryRecord)[1])).toEqual([{ label: "in a lazy" }, { label: "in an async" }, { title: "late" }]);
  // (the counter among the disclosure's children is an element of the disclosure, written in its record)
  expect(JSON.stringify(served.records)).toContain('[[[3,0,0,{"label":"deeper"}],"children"]]');
  said.length = reported.length = 0;
  await open(served);
  idsHold();
  await press(".counter button");
  expect([...document.querySelectorAll(".counter output")].map((el) => el.textContent)).toEqual(["1", "1", "1"]);
  expect(said).toEqual([]);
  expect(reported).toEqual([]);
});

test("a client component of the page drawn inside an island is the island's, not a boundary: as under borgo's renderer", async () => {
  const IslandLike = ({ label }: { label: string }) => h("div", { "data-borgo-island": "Counter" }, h(Counter, { label }));
  const page = () => h(Layout, null, h(IslandLike, { label: "island" }), h(Counter, { label: "boundary" }));
  const records: (string | BoundaryRecord | 0)[] = [];
  const made = reactBoundaries(React, page(), boundaryLayers(refs, records, {}), records, async () => "", (type) => type === IslandLike);
  const stream = await renderToReadableStream(made.element as React.ReactNode);
  const html = await new native.Response(made.body(stream)).text();
  expect(records.slice(1)).toEqual([[0, { label: "boundary" }]]);
  expect(html.match(/<!--~c/g)!.length).toBe(1);
  expect(html).toMatch(/<div data-borgo-island="Counter"><p class="counter">/);
});

test("what the pages above hold: the secrets a gate does not draw are sent unless they stand in <OnlyIfDrawn>, by either renderer", async () => {
  for (const by of [byEngine, byReact]) {
    secretsRan = 0;
    const served = await by(pages.gate!);
    expect(secretsRan).toBe(1);
    // (a tag that holds only text crosses whole, in the page's script: sent, once, and not as markup)
    expect((served.html + scriptJson(served.records)).match(/sk_live_123/g)!.length).toBe(1);
    expect(JSON.stringify(served.records)).toContain('["pre",0,{"className":"secret"},"API_KEY=sk_live_123"]');
    expect(served.undrawn).toEqual(["Gate"]);
  }
});

test("<OnlyIfDrawn> under a server component that waits, among children a gate does not draw, is not sent by react-dom/server either", async () => {
  const Waits = (async ({ children }: { children?: React.ReactNode }) => (await Bun.sleep(5), h("section", null, h("em", null, "came"), children))) as never;
  secretsRan = 0;
  const served = await byReact(() => h(Layout, null, h(Gate, { allowed: false }, h(Waits, null, h(OnlyIfDrawn, null, h(Secrets))))));
  expect(served.html).toContain("<em>came</em>");
  expect(served.html + scriptJson(served.records)).not.toContain("sk_live");
  expect(secretsRan).toBe(0);
});

test("the props of a boundary inside a Suspense that failed are not in the document react-dom/server wrote either", async () => {
  const served = await byReact(pages.failed!);
  expect(served.html).toContain("unavailable");
  expect(scriptJson(served.records)).not.toContain("IT60X0542811101000000123456");
  // (the first blank is the Suspense's own place, the second the boundary that went with it)
  expect(served.records.slice(1).filter(Array.isArray)).toEqual([[0, { start: 1 }], [0, { start: 3 }]]);
  expect(served.records.length).toBe(5);
});

test("a provider's new value reaches the boundaries among its server children on a page react-dom/server rendered", async () => {
  await open(await byReact(pages.provider!));
  const themes = () => [...document.querySelectorAll(".theme")].map((el) => el.textContent);
  expect(themes()).toEqual(["dark", "dark", "dark", "light"]);
  await press(".flip");
  expect(themes()).toEqual(["sepia", "sepia", "sepia", "light"]);
});

test("<OnlyIfDrawn> drawn by a server component is the same error under react-dom/server", async () => {
  const served = await byReact(() => h(Layout, null, h("div", null, h(OnlyIfDrawn, null, h(Secrets))))).catch((error) => ({ errors: [error] }) as Served);
  expect((served.errors[0] as { code?: string }).code).toBe("BORGO_E4152");
});

test("through the renderer in front of react-dom/server: while it loads, when it refuses the page and while the route is denied, the page has its boundaries and is counted", async () => {
  const { program } = await import("./ssr-string/run");
  const r = await program("handback", [], {}, 50_000);
  expect(r.off).toBeNull();
  const two = [{ label: "a" }, { label: "b" }];
  expect(r.loading).toEqual({ markers: "cc", props: two, why: ["loading"] });
  expect(r.own).toEqual({ markers: "bb", props: two, why: [] });
  // the records of the render that is sent and of no other: what the renderer had recorded before it refused is gone
  const late = [{ label: "before" }, { label: "in a lazy" }];
  expect(r.refused).toEqual({ markers: "cc", props: late, why: ["refused"] });
  expect(r.denied).toEqual({ markers: "cc", props: late, why: ["denied"] });
  expect(r.routes).toEqual({ "plain.tsx": { string: 1, react: 0, handedBack: 1 }, "waits.tsx": { string: 0, react: 2, handedBack: 2 } });
  expect(r.lines.length).toBe(1);
  expect(r.lines[0]).toContain("[BORGO_E4202]");
});

test("both renderers mark the same things for the browser's one tree: boundaries, server children, and the Suspense and the StrictMode a server component wrote, with the fallback of a Suspense only where a boundary stands in it", async () => {
  const more: Record<string, () => unknown> = {
    // server children with no boundary among them, drawn and not drawn; and boundaries side by side
    flat: () => h(Layout, null, h(Disclosure, { title: "d" }, h(Members)), h(Gate, { allowed: false }, h(Members)), h(Counter, { start: 1 }), h(Frame, null, h(Counter, { start: 2 }))),
    // a boundary reached through a server component among server children
    through: () => h(Layout, null, h(Disclosure, { title: "d" }, h(Frame, null, h(MemoServer, null, h(Counter, { start: 1 }))))),
    // ...and one among server children nothing drew
    hidden: () => h(Layout, null, h(Gate, { allowed: false }, h(Frame, null, h(Counter, { start: 1 })))),
    // a Suspense of the server's around a boundary, one around none, one inside server children; and a StrictMode
    waits: () =>
      h(Layout, null,
        h(React.Suspense, { fallback: h("i", null, "one") }, h("p", null, "text"), h(Counter, { start: 1 })),
        h(React.Suspense, { fallback: h("i", null, "two") }, h("p", null, "no boundary")),
        h(Disclosure, { title: "d" }, h(React.Suspense, { fallback: h("i", null, "three") }, h(Frame, null, h(Counter, { start: 2 })))),
        h(React.StrictMode, null, h(Counter, { start: 3 }), h("p", null, "strict"))),
  };
  // how many of each (react-dom/server's path writes what is not drawn at the end of the page, and numbers what
  // stands in it last). A Suspense apart: borgo's renderer marks one only where the browser's tree needs it - a
  // boundary stands in it, or it stands among nodes React is told of - and react-dom/server's path every one
  const marks = (html: string) => {
    const count: Record<string, number> = {};
    // (c is b by the other renderer, and e a slot that is all its element holds)
    for (const m of html.matchAll(/<!--~([bcselrfm])\d*\.\w+-->/g)) {
      const kind = m[1] === "c" ? "b" : m[1] === "e" ? "s" : m[1]!;
      count[kind] = (count[kind] ?? 0) + 1;
    }
    return count;
  };
  for (const [name, page] of Object.entries({ ...pages, ...more })) {
    const ours = await byEngine(page);
    const theirs = await byReact(page);
    const [o, t] = [marks(ours.html), marks(theirs.html)];
    expect([name, t.b, t.l, t.m, t.f]).toEqual([name, o.b, o.l, o.m, o.f]);
    // (what a Suspense that failed held is in neither document)
    if (name !== "failed") expect([name, (t.r ?? 0) >= (o.r ?? 0), (t.s ?? 0) - (t.r ?? 0)]).toEqual([name, true, (o.s ?? 0) - (o.r ?? 0)]);
    expect([name, theirs.records.filter(Array.isArray).length]).toEqual([name, ours.records.filter(Array.isArray).length]);
    if (name !== "waits") continue;
    // the one that holds no boundary and stands among no nodes React is told of is as it always was
    // (and the one among a client component's children is that component's to draw: an element in its record, its
    // fallback with it, and of the server's own only what cannot be written as data - the class component - a slot)
    expect([o.r, t.r, o.m, o.f]).toEqual([1, 2, 1, 1]);
    expect(JSON.stringify(ours.records)).toContain('[4,0,["i",0,0,"three"],[2,');
    expect(ours.html).toContain("<!--$--><p>no boundary</p><!--/$-->");
    for (const served of [ours, theirs]) {
      expect(served.html).toMatch(/<!--~f\d+\.\w+--><template data-b=~f\d+\.\w+><i>one<\/i><\/template>/);
      expect(served.html).not.toMatch(/<template[^>]*><i>two<\/i>/);
      said.length = 0;
      reported.length = 0;
      await open(served);
      expect([name, said, reported]).toEqual([name, [], []]);
      const counts = () => [...document.querySelectorAll(".counter output")].map((output) => output.textContent);
      expect(counts()).toEqual(["1", "2", "3"]);
      await press(".counter button");
      expect(counts()).toEqual(["2", "3", "4"]);
    }
  }
});

test("a component that looks inside a child is handed what the child holds by either renderer, with the same record, and one that only draws its children is handed a slot by either: react-dom/server too says who is reading", async () => {
  const page = () => h(Layout, null, h(Looks, null, h("ul", null, h("li", null, h("b", null, "x")), "t", h("li", null, h(Counter, { label: "deep" })))), h(Disclosure, { title: "plain" }, h("ul", null, h("li", null, h("b", null, "y")))));
  const shape = (records: unknown[]) => JSON.stringify(records.slice(1).filter(Array.isArray).map((r) => (r as unknown[])[3] ?? 0)).replace(/\[2,\d+\]/g, "[2,k]");
  const served: Served[] = [];
  for (const by of [byEngine, byReact]) {
    looked = "";
    said.length = 0;
    const one = await by(page);
    served.push(one);
    expect(one.errors).toEqual([]);
    expect(said).toEqual([]);
    expect(looked).toBe("li,t,li");
    // the list was looked into, one level; the rows were not, and neither was what the disclosure only draws
    // (the records in between and after: the counter in a row that was not looked into, a boundary of its own)
    expect(shape(one.records)).toContain('[[["ul",0,0,[0,[["li",0,0,[2,k]],"t",["li",0,0,[2,k]]]]],"children"]]');
    expect(shape(one.records)).toContain('[[["ul",0,0,[2,k]],"children"]]');
    expect(one.undrawn).toEqual([]);
    reported.length = 0;
    await open(one);
    expect([said, reported]).toEqual([[], []]);
    expect(document.querySelector(".looks")!.getAttribute("data-n")).toBe("3");
    await press(".counter button");
    expect(document.querySelector(".looks .counter output")!.textContent).toBe("1");
  }
});

test("react-dom/server's development build has nothing to say of a client component given several server children: each stands in a list under a key", async () => {
  said.length = 0;
  const served = await byReact(() => h(Layout, null, h(Disclosure, { title: "who" }, h(Members), h(Counter, { label: "inside" }), "text", h("b", null, "bold"))));
  expect(served.errors).toEqual([]);
  expect(said).toEqual([]);
  expect(served.html).toContain("<b>bold</b>");
});

// ---- an island and a boundary on one page: two runtimes, one React
describe("a page with an island and a boundary", () => {
  // what server.ts gives <Island> for createElement, and the component the renderer starts an island's id scope at
  const IslandScope = ({ children }: { prefix: string; children?: unknown }) => children as never;
  const scopedH = islandServerElement(React as never, () => engine.scoping(), IslandScope);
  const plainH = islandServerElement(React as never, () => false, IslandScope);
  const watched = (page: () => unknown) => {
    const told = new PageIslands(() => "k3y");
    const watch: IslandWatch = Object.assign(() => {}, { react: told });
    const end = (html: string) => {
      told.see(new TextEncoder().encode(html));
      const { table, tag } = told.tail((text) => text);
      return `${html}${table}<script type="text/plain"${tag}></script>`;
    };
    return { element: withIslandWatch(page() as never, watch), end };
  };
  // as in the fixture app: islands/Counter.tsx exports the client component of components/Counter.tsx
  const islands = { Counter };
  let Island: typeof import("../src/index").Island;
  let registerIslands: typeof import("../src/internal").registerIslands;
  let mountIslands: typeof import("../src/runtime").mountIslands;
  let hydrateRoot: typeof import("react-dom/client").hydrateRoot;
  // what the islands' entry of such an app ends with, as the build writes it (islandsShownLater)
  let entryEnd: (scope: Record<string, unknown>) => void;
  beforeAll(async () => {
    ({ Island } = await import("../src/index"));
    ({ registerIslands } = await import("../src/internal"));
    registerCsrf({ createElement: h, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore });
    ({ mountIslands } = await import("../src/runtime"));
    ({ hydrateRoot } = await import("react-dom/client"));
    const { islandsShownLater } = await import("../src/boundaries");
    const js = new Bun.Transpiler({ loader: "ts" }).transformSync(islandsShownLater("scoped").join("\n"));
    entryEnd = (scope) => void new Function(...Object.keys(scope), js)(...Object.values(scope));
  });
  async function islandsByEngine(page: () => unknown): Promise<Served> {
    registerIslands(islands, scopedH);
    const { element, end } = watched(page);
    const records: (string | BoundaryRecord | 0)[] = [];
    const errors: unknown[] = [];
    const html = engine.renderToHtml(element, { onError: (e: unknown) => void errors.push(e), noClient: true, layers: { plain: true, ref: (type: unknown) => (type === IslandScope ? "island" : undefined), ...boundaryLayers(refs, records, {}) } });
    expect(typeof html).toBe("string");
    return { html: end(html as string), records, undrawn: [], errors };
  }
  async function islandsByReact(page: () => unknown): Promise<Served> {
    registerIslands(islands, plainH);
    const { element: watchedPage, end } = watched(page);
    const records: (string | BoundaryRecord | 0)[] = [];
    const errors: unknown[] = [];
    const onError = (e: unknown) => void errors.push(e);
    const apart = async (element: unknown, identifierPrefix: string) => {
      const stream = await renderToReadableStream(element as React.ReactNode, { identifierPrefix, onError });
      await stream.allReady;
      return new native.Response(stream).text();
    };
    const made = reactBoundaries(React, watchedPage, boundaryLayers(refs, records, {}), records, apart, (type) => type === Island);
    const stream = await renderToReadableStream(made.element as React.ReactNode, { onError });
    await stream.allReady;
    return { html: end(await new native.Response(made.body(stream)).text()), records, undrawn: [], errors };
  }
  // the two entries of such a page, in the order the document names them: the page's boundaries, then the islands.
  // Answers the islands hydrated so far, each a root
  async function openBoth(served: Served) {
    registerIslands(islands, h);
    document.body.innerHTML = served.html;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(served.records)})`);
    forget();
    const roots: Element[] = [];
    const scoped = ((el: Element, tree: React.ReactNode) => (roots.push(el), hydrateRoot(el, tree, { identifierPrefix: el.getAttribute("data-borgo-iid") ?? "" }))) as typeof hydrateRoot;
    await React.act(async () => {
      boot(table);
      entryEnd({ createElement: h, hydrateRoot, mountIslands, islands, scoped, self: globalThis });
    });
    await settle();
    return roots;
  }
  afterAll(() => void delete (globalThis as { __bi?: unknown }).__bi);
  afterAll(() => registerCsrf(null));
  const counts = () => Object.fromEntries([...document.querySelectorAll(".counter")].map((el) => [el.querySelector("label")!.textContent, el.querySelector("output")!.textContent]));
  const withoutScopes = (html: string) => html.replace(/ data-borgo-iid="[^"]*"/g, "").replace(/<script type="application\/json" data-borgo-islands.*?<\/script>/g, "");

  test("the island is the islands' and the boundary the page's under either renderer, each answers its own clicks once, and an island among server children keeps its state when they are hidden and shown", async () => {
    const page = () =>
      h(Layout, null,
        h(Island, { name: "Counter", props: { label: "island" } }),
        h(Counter, { label: "boundary" }),
        h(Disclosure, { title: "who" }, h(Members), h(Island, { name: "Counter", props: { label: "island inside" } }), h(Counter, { label: "boundary inside" })),
      );
    const states: string[][] = [[], []];
    for (const [i, by] of [islandsByEngine, islandsByReact].entries()) {
      const served = await by(page);
      expect(served.errors).toEqual([]);
      // the boundaries and nothing else are recorded: an island's component, though the page's table holds it, is the island's
      expect(served.records.slice(1)).toEqual([[0, { label: "boundary" }], [1, { title: "who", children: [0, 0, 0] }, [[0, "children", 0], [1, "children", 1], [2, "children", 2]]], [0, { label: "boundary inside" }]]);
      expect(served.html.match(/data-borgo-island="Counter"/g)!.length).toBe(2);
      expect(served.html.match(new RegExp(`<!--~${i ? "c" : "b"}\\d`, "g"))!.length).toBe(3);
      if (!i) expect(new Set(served.html.match(/data-borgo-iid="[^"]+"/g)).size).toBe(2);
      said.length = reported.length = 0;
      const roots = await openBoth(served);
      expect(roots.length).toBe(2);
      // (under react-dom/server an island's ids are the whole page's, and React's development build says so: as in 1.x)
      if (!i) expect(said).toEqual([]);
      expect(reported).toEqual([]);
      idsHold();
      states[i]!.push(withoutScopes(shown()));
      await press(".counter button");
      expect(counts()).toEqual({ island: "1", boundary: "1", "island inside": "1", "boundary inside": "1" });
      states[i]!.push(withoutScopes(shown()));
      await press(".disclose");
      expect(Object.keys(counts())).toEqual(["island", "boundary"]);
      await press(".disclose");
      // (the boundary among the server children was unmounted with them, as a child is in React, and is mounted
      // anew; the island among them is a root of its own, and the same nodes)
      expect(counts()).toEqual({ island: "1", boundary: "1", "island inside": "1", "boundary inside": "0" });
      await press(".counter button");
      expect(counts()).toEqual({ island: "2", boundary: "2", "island inside": "2", "boundary inside": "1" });
      states[i]!.push(withoutScopes(shown()));
      idsHold();
      // shown again, nothing was hydrated a second time
      expect(roots.length).toBe(2);
      if (!i) expect(said).toEqual([]);
      expect(reported).toEqual([]);
    }
    expect(states[1]).toEqual(states[0]!);
  });

  test("an island among server children a client component did not draw is hydrated when it shows them, once: the page's boundaries ask the islands' entry to look again", async () => {
    const page = () => h(Layout, null, h(Island, { name: "Counter", props: { label: "seen" } }), h(Gate, { allowed: false }, h(Island, { name: "Counter", props: { label: "hidden" } }), h(Counter, { label: "boundary" })));
    for (const [i, by] of [islandsByEngine, islandsByReact].entries()) {
      const served = await by(page);
      expect(served.errors).toEqual([]);
      expect(served.html).toMatch(/<template data-b=[^>]+><div data-borgo-island="Counter"/);
      said.length = reported.length = 0;
      const roots = await openBoth(served);
      expect(roots.map((el) => el.querySelector("label")!.textContent)).toEqual(["seen"]);
      await press(".unlock");
      expect(roots.map((el) => el.querySelector("label")!.textContent)).toEqual(["seen", "hidden"]);
      await press(".counter button");
      expect(counts()).toEqual({ seen: "1", hidden: "1", boundary: "1" });
      // asked again by anything, no island is hydrated a second time
      await React.act(async () => (globalThis as unknown as { __bi: () => void }).__bi());
      await press(".counter button");
      expect(counts()).toEqual({ seen: "2", hidden: "2", boundary: "2" });
      expect(roots.length).toBe(2);
      idsHold();
      if (!i) expect(said).toEqual([]);
      expect(reported).toEqual([]);
    }
  });

  test("islands among children two client components show later are each its own, though their places have one name", async () => {
    const isle = (label: string) => h(Island, { name: "Counter", props: { label } });
    const page = () => h(Layout, null, h(Gate, { allowed: false }, isle("alpha"), isle("beta")), h(Gate, { allowed: false }, isle("gamma")));
    for (const by of [islandsByEngine, islandsByReact]) {
      const served = await by(page);
      expect(new Set(served.html.match(/data-borgo-iid\W+\w+/g)).size).toBe(3);
      said.length = reported.length = 0;
      const roots = await openBoth(served);
      await press(".unlock");
      await press(".counter button");
      expect(counts()).toEqual({ alpha: "1", beta: "1", gamma: "1" });
      expect(roots.length).toBe(3);
      expect(reported).toEqual([]);
    }
  });

  test("a page whose islands' entry has not run when server children are shown loses nothing: the entry finds them in the document", async () => {
    const served = await islandsByEngine(() => h(Layout, null, h(Gate, { allowed: false }, h(Island, { name: "Counter", props: { label: "hidden" } }))));
    registerIslands(islands, h);
    document.body.innerHTML = served.html;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(served.records)})`);
    forget();
    delete (globalThis as { __bi?: unknown }).__bi;
    said.length = reported.length = 0;
    await React.act(async () => boot(table));
    await press(".unlock");
    const roots: Element[] = [];
    const scoped = ((el: Element, tree: React.ReactNode) => (roots.push(el), hydrateRoot(el, tree, { identifierPrefix: el.getAttribute("data-borgo-iid") ?? "" }))) as typeof hydrateRoot;
    await React.act(async () => entryEnd({ createElement: h, hydrateRoot, mountIslands, islands, scoped, self: globalThis }));
    await press(".counter button");
    expect(counts()).toEqual({ hidden: "1" });
    expect(roots.length).toBe(1);
    expect(said).toEqual([]);
    expect(reported).toEqual([]);
  });
  test("an element of the app's own HTML that the browser names __bi (id=\"__bi\") is not the islands' entry: the server children are shown all the same", async () => {
    const served = await islandsByEngine(() => h(Layout, null, h(Gate, { allowed: false }, h("p", { className: "open" }, "secret"), h(Counter, { label: "boundary" }))));
    document.body.innerHTML = served.html;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(served.records)})`);
    forget();
    // (what a browser does for an element with that id; happy-dom is told)
    (globalThis as { __bi?: unknown }).__bi = document.createElement("a");
    said.length = reported.length = 0;
    try {
      await React.act(async () => boot(table));
      await press(".unlock");
      await press(".counter button");
      expect(document.querySelector(".open")!.textContent).toBe("secret");
      expect(counts()).toEqual({ boundary: "1" });
      expect(said).toEqual([]);
      expect(reported).toEqual([]);
    } finally {
      delete (globalThis as { __bi?: unknown }).__bi;
    }
  });
});

test("a marker that stands around what it marks is the same two comments, only under this render's token, and cut anywhere", () => {
  const whole = '<ul><borgo-ab12cd34 m="+s0"><li title="</borgo-zz99zz99><borgo-zz99zz99 m=&quot;c9&quot;>">a</li><borgo-ab12cd34 m="+c3"><b>x</b></borgo-ab12cd34></borgo-ab12cd34></ul>';
  const wanted = '<ul><!--~s0.ab12cd34--><li title="</borgo-zz99zz99><borgo-zz99zz99 m=&quot;c9&quot;>">a</li><!--~c3.ab12cd34--><b>x</b><!--~/c3.ab12cd34--><!--~/s0.ab12cd34--></ul>';
  const met: string[] = [];
  const one = swapMarkers("ab12cd34", (kind, n) => void met.push(`${kind}${n}`));
  expect(one.push(whole) + one.end()).toBe(wanted);
  expect(met).toEqual(["s0", "c3"]);
  for (let cut = 1; cut < whole.length; cut++) {
    const swap = swapMarkers("ab12cd34");
    expect(swap.push(whole.slice(0, cut)) + swap.push(whole.slice(cut)) + swap.end()).toBe(wanted);
  }
});

// The element around a slot or a boundary must never reach a browser as an element (a parser moves an unknown
// element out of a table): whatever the pieces of the stream are, and wherever the stream stops
test("no piece of a stream leaves a marker's element unexchanged: three pieces cut anywhere, and a stream that stops midway", () => {
  const whole = '<table><tbody><borgo-ab12cd34 m="+s12"><tr><borgo-ab12cd34 m="+c3"><td a="<">x</td></borgo-ab12cd34></tr></borgo-ab12cd34></tbody></table>';
  const wanted = '<table><tbody><!--~s12.ab12cd34--><tr><!--~c3.ab12cd34--><td a="<">x</td><!--~/c3.ab12cd34--></tr><!--~/s12.ab12cd34--></tbody></table>';
  for (let a = 1; a < whole.length - 1; a++) {
    for (let b = a + 1; b < whole.length; b++) {
      const swap = swapMarkers("ab12cd34");
      expect(swap.push(whole.slice(0, a)) + swap.push(whole.slice(a, b)) + swap.push(whole.slice(b)) + swap.end()).toBe(wanted);
    }
  }
  // stopped after any number of bytes: what was written is what the whole would have begun with, exchanged, and
  // never a whole tag of the element - at most the beginning of one, at the very end, which no parser makes an
  // element of
  for (let cut = 0; cut <= whole.length; cut++) {
    const swap = swapMarkers("ab12cd34");
    const sent = swap.push(whole.slice(0, cut));
    expect(wanted.startsWith(sent)).toBe(true);
    expect(sent).not.toMatch(/<\/?borgo-/);
    const all = sent + swap.end();
    expect(all).not.toMatch(/<borgo-ab12cd34 m="[^"]*">|<\/borgo-ab12cd34>/);
  }
});

// The number of a slot is left out only where the browser's runtime counts the same: right after the slot numbered
// one less, with end tags and start tags between and nothing else. A text, another marker, a number that is not
// the next, or an element react-dom/server sends late and moves (hidden): the number is written
test("a slot's number is on both its comments wherever it stands - after the slot one less and tags alone too - and wherever the stream is cut", () => {
  const T = "ab12cd34";
  const slot = (n: number, text: string) => `<borgo-${T} m="+s${n}">${text}</borgo-${T}>`;
  const whole = `<ul><li>${slot(4, "a")}</li><li class="x"><p>${slot(5, "b")}</p></li>text<li>${slot(6, "c")}</li><li>${slot(8, "d")}</li><!--~r1.${T}--><li>${slot(9, "e")}</li><li>${slot(10, "f")}</li></ul><div hidden id="S:0">${slot(11, "g")}</div><table hidden><tbody id="S:1"><tr><td>${slot(12, "h")}</td></tr></tbody></table>`;
  const c = (n: number, text: string) => `<!--~s${n}.${T}-->${text}<!--~/s${n}.${T}-->`;
  const wanted = `<ul><li>${c(4, "a")}</li><li class="x"><p>${c(5, "b")}</p></li>text<li>${c(6, "c")}</li><li>${c(8, "d")}</li><!--~r1.${T}--><li>${c(9, "e")}</li><li>${c(10, "f")}</li></ul><div hidden id="S:0">${c(11, "g")}</div><table hidden><tbody id="S:1"><tr><td>${c(12, "h")}</td></tr></tbody></table>`;
  const met: number[] = [];
  const one = swapMarkers(T, (_kind, n) => void met.push(n));
  expect(one.push(whole) + one.end()).toBe(wanted);
  // (and every marker is told of, in the order of the document)
  expect(met).toEqual([4, 5, 6, 8, 1, 9, 10, 11, 12]);
  for (let a = 1; a < whole.length - 1; a += 3) {
    for (let b = a + 1; b < whole.length; b += 7) {
      const swap = swapMarkers(T);
      expect(swap.push(whole.slice(0, a)) + swap.push(whole.slice(a, b)) + swap.push(whole.slice(b)) + swap.end()).toBe(wanted);
    }
  }
});

// What stands in no client boundary costs nothing: it is react-dom/server's bytes, by either renderer. On a page
// with no boundary the whole document; on a page whose boundary holds nothing a server component wrote, all of it
// but the two comments around the boundary
describe("what stands in no client boundary is react-dom/server's bytes", () => {
  function Plain({ start = 0 }: { start?: number }) {
    return h("button", { "data-plain": "" }, "likes ", start);
  }
  const refs = referenceTable([Plain]);
  const page = (boundary: boolean) =>
    h(
      "main",
      null,
      h("h1", null, "a", "b", 3, null, "&<", false, "c"),
      h("p", { className: "x", style: { color: "red" }, title: 'q"' }, h("b", null, "x"), " and ", h("i", null, "y")),
      h("ul", null, [1, 2].map((n) => h("li", { key: n }, "row ", n))),
      h("input", { defaultValue: "v", disabled: true }),
      h("textarea", { defaultValue: "t" }),
      h("pre", null, "\nx"),
      boundary ? h(Plain, { start: 4 }) : h("button", { "data-plain": "" }, "likes ", 4),
      h("footer", null, "end ", "of ", "page"),
    );
  const written = async (boundary: boolean) => {
    const { renderToString } = await import("react-dom/server");
    const react = renderToString(page(boundary));
    const records: (string | BoundaryRecord | 0)[] = [];
    const layers = boundaryLayers(refs, records, {}, { React });
    const ours = engine.renderToHtml(page(boundary), { onError(e: unknown) { throw e; }, noClient: true, layers: { plain: true, ...layers } }) as string;
    const records2: (string | BoundaryRecord | 0)[] = [];
    const layers2 = boundaryLayers(refs, records2, {}, { React });
    const apart = async (element: unknown, identifierPrefix: string) => {
      const stream = await renderToReadableStream(element as React.ReactNode, { identifierPrefix });
      await stream.allReady;
      return new native.Response(stream).text();
    };
    const made = reactBoundaries(React, page(boundary), layers2 as never, records2, apart);
    const stream = await renderToReadableStream(made.element as React.ReactNode, { identifierPrefix: "b" });
    await stream.allReady;
    const handed = await new native.Response(made.body(stream)).text();
    const bare = (html: string, token: string) => html.replaceAll(`<!--~b1.${token}-->`, "").replaceAll(`<!--~c1.${token}-->`, "").replaceAll(`<!--~/b1.${token}-->`, "").replaceAll(`<!--~/c1.${token}-->`, "");
    return { react, ours, handed, oursBare: bare(ours, layers.token), handedBare: bare(handed, layers2.token), records, records2 };
  };
  // borgo's renderer leaves out what React writes between two texts for a hydration that never comes; a client component's stay
  const unseparated = (html: string) => html.split(/(<button.*?<\/button>)/).map((part, i) => (i % 2 ? part : part.replaceAll("<!-- -->", ""))).join("");
  test("a page with no boundary: the document is react-dom/server's, byte for byte, and no record is written", async () => {
    const w = await written(false);
    expect(w.react).toContain("<!-- -->");
    expect(w.ours).toBe(w.react.replaceAll("<!-- -->", ""));
    expect(w.handed).toBe(w.react);
    expect(w.records.filter((r) => typeof r !== "string")).toEqual([]);
    expect(w.records2.filter((r) => typeof r !== "string")).toEqual([]);
  });
  test("a page whose boundary holds nothing a server component wrote: react-dom/server's bytes and two comments", async () => {
    const w = await written(true);
    expect(w.oursBare).toBe(unseparated(w.react));
    expect(w.oursBare).toContain("likes <!-- -->4");
    expect(w.handedBare).toBe(w.react);
    expect(w.ours.length - unseparated(w.react).length).toBe(w.handed.length - w.react.length);
    expect(w.handed.length - w.react.length).toBeLessThan(40);
  });
});

// AN ASYNC SERVER COMPONENT THAT NEVER SETTLES, with no Suspense around it. React holds the page: react-dom/server
// does not write the first byte of a document while a component of its shell waits, and waits as long as the
// promise does (a server gives up by its own deadline). borgo waits for a server child before it renders the
// client component it is handed to, so that the component reads what the child drew - and holds the same page
// the same way: nothing is written. With a Suspense of the page around it, both write the page with the
// fallback at once. Pinned as EQUAL
describe("an async server component that never settles", () => {
  const Never = async () => {
    await new Promise(() => {});
    return h("p", null, "never");
  };
  const started = async (make: () => Promise<unknown>): Promise<"held" | "written"> => {
    let state: "held" | "written" = "held";
    void make().then(() => (state = "written"), () => (state = "written"));
    await Bun.sleep(250);
    return state;
  };
  const quiet = { onError() {} };
  const react = (tree: unknown) => () => renderToReadableStream(tree as React.ReactNode, quiet);
  const borgo = (tree: unknown) => () => {
    const records: (string | BoundaryRecord | 0)[] = [];
    const apart = async (element: unknown, identifierPrefix: string) => new native.Response(await renderToReadableStream(element as React.ReactNode, { identifierPrefix, ...quiet })).text();
    const made = reactBoundaries(React, tree, boundaryLayers(refs, records, {}, elements), records, apart);
    return renderToReadableStream(made.element as React.ReactNode, { ...quiet, identifierPrefix: "b" });
  };
  test("outside a Suspense: react-dom/server holds the whole page, and so does borgo, with the component among a client component's children", async () => {
    // (what plain React is given: the same tree, the client component an ordinary component of it)
    expect(await started(react(h("main", null, h(Disclosure, { title: "d" }, h(Never))))), "react-dom/server").toBe("held");
    expect(await started(borgo(h("main", null, h(Disclosure, { title: "d" }, h(Never))))), "borgo, on react-dom/server").toBe("held");
    // (and not held by anything else: the same page without the component is written at once, by both)
    expect(await started(react(h("main", null, h(Disclosure, { title: "d" }, h("p", null, "now")))))).toBe("written");
    expect(await started(borgo(h("main", null, h(Disclosure, { title: "d" }, h("p", null, "now")))))).toBe("written");
  });
  test("inside a Suspense of the page: both write the page with the fallback, and wait for nothing", async () => {
    const tree = () => h("main", null, h(Disclosure, { title: "d" }, h(React.Suspense, { fallback: h("i", null, "wait") }, h(Never))));
    expect(await started(react(tree()))).toBe("written");
    expect(await started(borgo(tree()))).toBe("written");
  });
  test("borgo's own renderer holds it too: the child is waited for before the client component is rendered", async () => {
    expect(await started(() => byEngine(() => h("main", null, h(Disclosure, { title: "d" }, h(Never)))))).toBe("held");
    expect(await started(() => byEngine(() => h("main", null, h(Disclosure, { title: "d" }, h("p", null, "now")))))).toBe("written");
  });
});

// DEEP. A thread as deep as its data, of client components made of several functions each: both renderers go on, and are
// not at the end of the stack; what is past the hundredth is a boundary whose record says so - and every one is counted,
// a client component drawn as an element of another's children too
describe("client components in one another, as deep as the data", () => {
  const One = React.createContext(0);
  const F1 = ({ children }: { children?: React.ReactNode }) => h(One, { value: React.use(One) + 1 }, children);
  const F2 = ({ children }: { children?: React.ReactNode }) => h(F1, null, children);
  const F3 = ({ children }: { children?: React.ReactNode }) => h(F2, null, h(F2, null, children));
  function Deep({ n, children }: { n: number; children?: React.ReactNode }) {
    return h(F3, null, h("div", { "data-n": n }, children));
  }
  const deepRefs = referenceTable([Deep]);
  const Plain = ({ n, of }: { n: number; of: number }): React.ReactElement => h(Deep, { n }, h("p", null, "text " + n), n < of ? h(Plain, { n: n + 1, of }) : null);
  const Hooked = ({ n, of }: { n: number; of: number }): React.ReactElement => (React.useId(), h(Deep, { n }, h("p", null, "text " + n), n < of ? h(Hooked, { n: n + 1, of }) : null));
  // what the framework makes a slot of itself, where it stands in a prop: with nothing described around it
  const more = ({ n, of }: { n: number; of: number }, C: React.ComponentType<{ n: number; of: number }>) => (n < of ? h(C, { n: n + 1, of }) : null);
  const InKept = (p: { n: number; of: number }): React.ReactElement => h(Deep, { n: p.n }, h(Kept, null, h("p", null, "text " + p.n), more(p, InKept)));
  const Guarded = (p: { n: number; of: number }): React.ReactElement => h(Deep, { n: p.n }, h(OnlyIfDrawn, null, h("p", null, "text " + p.n), more(p, Guarded)));
  // (...and in a prop of a client component that is itself described, among the children of another)
  const Mixed = (p: { n: number; of: number }): React.ReactElement => h(Deep, { n: p.n }, h("p", null, "text " + p.n), p.n % 3 ? more(p, Mixed) : h(Kept, null, more(p, Mixed)));
  const InDescribed = (p: { n: number; of: number }): React.ReactElement => h(Deep, { n: p.n }, p.n % 3 ? [h("p", { key: 1 }, "text " + p.n), h(React.Fragment, { key: 2 }, more(p, InDescribed))] : h(Kept, null, h("p", null, "text " + p.n), more(p, InDescribed)));
  type Records = (string | BoundaryRecord | 0)[];
  const quiet = { onError() {} };
  const written = async (via: "engine" | "react", page: unknown, records: Records): Promise<string> => {
    const layers = boundaryLayers(deepRefs, records, {}, { React });
    if (via === "engine") {
      const r = engine.renderToHtml(page, { ...quiet, noClient: true, layers: { plain: true, ...layers } });
      if (typeof r === "string") return r;
      const { shell, rest } = await r;
      let html = shell;
      for await (const chunk of rest) html += chunk;
      return html;
    }
    const made = reactBoundaries(React, page, layers, records, async (el) => new native.Response(await renderToReadableStream(el as React.ReactNode, quiet)).text());
    const stream = await renderToReadableStream(made.element as React.ReactNode, { ...quiet, identifierPrefix: "b" });
    await stream.allReady;
    return new native.Response(made.body(stream)).text();
  };
  for (const via of ["engine", "react"] as const)
    for (const [name, C] of [["described", Plain], ["each a slot", Hooked], ["in <Kept>", InKept], ["in <OnlyIfDrawn>", Guarded], ["one of three in <Kept>", Mixed], ["in <Kept> of a described one", InDescribed]] as const)
      test(`600, by ${via === "react" ? "react-dom/server" : "borgo's renderer"} (${name}): the whole thread is written, and what is past the hundredth is marked`, async () => {
        for (const of of [100, 600]) {
          const records: Records = [];
          const html = await written(via, h("main", null, h(C, { n: 1, of })), records);
          expect(html.match(/data-n="/g)!.length).toBe(of);
          expect(html).toContain(`text ${of}`);
          const deep = records.filter((r) => Array.isArray(r) && (((r as unknown[])[5] as number) & 2) !== 0) as BoundaryRecord[];
          expect(deep.length).toBe(of - 100);
          expect(deep.map((r) => (r[1] as { n: number }).n).sort((a, b) => a - b)[0]).toBe((of > 100 ? 101 : undefined) as number);
        }
      });
});

// (what stood in the fallback of a Suspense of the server's that came has no known place - and is not in the document:
// it must not cost the others theirs, without which the browser draws the page anew)
test("a client component in a fallback that went: the records of the ones that are there say their places", async () => {
  const Late = async () => (await Bun.sleep(10), h(Counter, { start: 1 }));
  const records: (string | BoundaryRecord | 0)[] = [];
  const page = h("main", null, h(Counter, { start: 2 }), h(React.Suspense, { fallback: h(Counter, { start: 3 }) }, h(Late as never)));
  const made = reactBoundaries(React, page, boundaryLayers(refs, records, {}, elements), records, async (el) => new native.Response(await renderToReadableStream(el as React.ReactNode)).text());
  const html = await new native.Response(made.body(await renderToReadableStream(made.element as React.ReactNode, { identifierPrefix: "b" }))).text();
  expect(html).toContain("$RC(");
  const place = (start: number) => (records.find((r) => Array.isArray(r) && (r[1] as { start?: number }).start === start) as unknown[] | undefined)?.[4];
  expect([place(2), typeof place(1)]).toEqual(["2.0.4.2", "string"]);
});
