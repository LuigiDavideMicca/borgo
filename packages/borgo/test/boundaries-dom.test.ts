// "use client" boundaries, both halves against a dom: the document the renderer writes for a server page
// (engine.js, layers.bound, with crossProps) and the runtime the build writes into that page's entry
// (boundary-runtime.js), hydrated by the real react-dom. What must hold is that the browser's React finds the
// server's nodes and leaves them alone: the same ids, the same nodes, no recoverable error, no console line.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { PageHolder, boundaryLayers, referenceTable, type BoundaryRecord } from "../src/boundaries";
import { makeRouteBoundary } from "../src/route-boundary";
import { OnlyIfDrawn } from "../src/only-if-drawn";
import { Kept } from "../src/kept";
import { scriptJson } from "../src/util";
// @ts-ignore javascript
import { createEngine } from "../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../src/ssr-string/instructions.generated.js";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask };
const h = React.createElement;
const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);

// ---- the client modules of a page: what its entry would import
const seen: Record<string, string[]> = {};
const found: Record<string, boolean> = {};
// a Radix-style pair: a trigger that names its panel by id, and looks it up once it is in a browser
function Disclosure({ label, children }: { label: string; children?: React.ReactNode }) {
  const id = React.useId();
  const titleId = React.useId();
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => {
    (seen[label] ??= []).push(id, titleId);
    const panel = document.getElementById(id);
    found[label] = panel !== null && panel.getAttribute("aria-labelledby") === titleId && document.getElementById(titleId)?.textContent === label && document.querySelector(`[aria-controls="${id}"]`) !== null;
  }, []);
  return h("section", null, h("button", { id: titleId, "aria-controls": id, "aria-expanded": open, onClick: () => setOpen(!open) }, label), open ? h("div", { id, role: "region", "aria-labelledby": titleId }, children) : null);
}
let likes = 0;
function Like({ start = 0 }: { start?: number }) {
  const id = React.useId();
  const [n, setN] = React.useState(start);
  return h("button", { "data-like": id, onClick: () => (likes++, setN(n + 1)) }, "likes ", n);
}
let cardClicks = 0;
function Card({ title, children, footer }: { title: string; children?: React.ReactNode; footer?: React.ReactNode }) {
  const [shown, setShown] = React.useState(true);
  return h("article", { onClick: () => cardClicks++ }, h("h2", null, title), h("button", { className: "toggle", onClick: (e: { stopPropagation(): void }) => (e.stopPropagation(), setShown(!shown)) }, "toggle"), shown ? children : null, h("footer", null, footer));
}
const Theme = React.createContext("light");
function Provider({ children }: { children?: React.ReactNode }) {
  const [theme, setTheme] = React.useState("dark");
  return h(Theme, { value: theme }, h("button", { className: "flip", onClick: () => setTheme("sepia") }, "flip"), children);
}
// what it draws on the server is not what it draws in a browser
let side = "browser";
function Differs({ children, inside }: { children?: React.ReactNode; inside?: boolean }) {
  const body = h("div", { className: "differs" }, h("span", null, side), children);
  return inside ? h(React.Suspense, { fallback: null }, body) : body;
}

function Themed() {
  return h("i", { className: "theme" }, React.use(Theme));
}
function Later({ children }: { children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return h("div", { className: "later" }, h("button", { className: "open", onClick: () => setOpen(!open) }, "open"), open ? children : null);
}
const Tabs = Object.assign(function Tabs({ children }: { children?: React.ReactNode }) { return h("nav", null, children); }, { Tab: function Tab({ name }: { name: string }) { const [on, set] = React.useState(false); return h("a", { className: on ? "on" : "off", onClick: () => set(true) }, name); } });
// what a paywall or a role gate is when it is written as a client component
function Gate({ allowed, children }: { allowed: boolean; children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(allowed);
  return h("div", { className: "gate" }, h("button", { className: "unlock", onClick: () => setOpen(true) }, "unlock"), open ? children : h("p", { className: "teaser" }, "sign in"));
}
// its one node is another element after a click
function Swap() {
  const [on, set] = React.useState(false);
  return h(on ? "u" : "b", { className: "swap", onClick: () => set(!on) }, on ? "new" : "old");
}
// suspends once, at its root, before it draws its children
let waited: Promise<string> | null = null;
function Slow({ children }: { children?: React.ReactNode }) {
  const said = waited ? React.use(waited) : "now";
  return h("div", { className: "slow" }, h("u", null, said), children);
}
// reads the children it is handed, as React lets a component: counts them, names each, wraps each
let kids: string[] = [];
function Reads({ children }: { children?: React.ReactNode }) {
  kids = React.Children.toArray(children).map((c) => (React.isValidElement(c) ? `${typeof c.type === "string" ? c.type : (c.type as { name?: string }).name}#${c.key}` : `${typeof c}:${c}`));
  return h("ol", { className: "reads", "data-count": React.Children.count(children) }, React.Children.map(children, (c) => h("li", null, c)));
}
// throws while it renders, after a click
function Boom() {
  const [armed, arm] = React.useState(false);
  if (armed) throw new Error("boom");
  return h("button", { className: "boom", onClick: () => arm(true) }, "safe");
}
// throws in the browser's first render of it (`arming`), never on the server
let arming = false;
function FirstBoom() {
  if (arming) throw new Error("boom at first");
  return h("b", { className: "first" }, "fine");
}
// what a page shows in its own stead: its ErrorBoundary export
function Failed({ error }: { error: Error }) {
  return h("section", { className: "failed" }, "failed: " + error.message);
}
class Catches extends React.Component<{ children?: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? h("p", { className: "caught" }, "caught") : this.props.children; }
}
// keeps the one child it was handed, for a test to look into later, and draws it
let held: React.ReactElement<{ children?: React.ReactNode }> | undefined;
function Holds({ children }: { children?: React.ReactNode }) {
  held = React.Children.only(children) as React.ReactElement<{ children?: React.ReactNode }>;
  return h("div", { className: "holds" }, children);
}
// looks into what it was handed at every level, as a library that searches its children for an item does
function Walks({ children }: { children?: React.ReactNode }) {
  const walk = (c: unknown): void => React.Children.forEach(c as React.ReactNode, (x) => void (React.isValidElement(x) && walk((x.props as { children?: unknown }).children)));
  walk(children);
  return h("ol", null, children);
}
const table = [Disclosure, Like, Card, Provider, Themed, Later, Tabs, Slow, Differs, Gate, Swap, Reads, Boom, Catches, Holds, Walks, FirstBoom, Failed];
const refs = referenceTable(table);

// ---- the server: a page of server components with those boundaries in it
// the components the server said did not draw the server children they were given
const undrawn: string[] = [];
// asElements: server children cross as elements (the tests at the end), at that depth
let asElements = 0;
// inPage: the layers are told of a page between its layouts (PageHolder), and of its ErrorBoundary export
let inPage: { fallback?: unknown } | undefined;
// (why: the server of a development build writes, beside a kept child, what it is and why it is kept)
let sayWhy = false;
const layersFor = (records: (string | BoundaryRecord | 0)[]) => ({ plain: true, ...boundaryLayers(refs, records, { undrawn: (component) => void undrawn.push(component), page: inPage }, asElements ? { React, why: sayWhy, depth: asElements } : undefined) });
async function serveLate(page: () => unknown, go: () => void): Promise<{ html: string; records: (string | BoundaryRecord | 0)[] }> {
  const records: (string | BoundaryRecord | 0)[] = [];
  const r = engine.renderToHtml(page(), { onError(e: unknown) { throw e; }, layers: layersFor(records) });
  if (typeof r === "string") throw new Error("nothing was pending");
  go();
  const { shell, rest } = await r;
  let html = shell;
  for await (const chunk of rest) html += chunk;
  return { html, records };
}
function serve(page: () => unknown): { html: string; records: (string | BoundaryRecord | 0)[] } {
  const records: (string | BoundaryRecord | 0)[] = [];
  undrawn.length = 0;
  const html = engine.renderToHtml(page(), { onError(e: unknown) { throw e; }, noClient: true, layers: layersFor(records) });
  if (typeof html !== "string") throw new Error("the page streamed");
  return { html, records };
}

let boot: (components: unknown[], wrap?: (el: unknown) => unknown, stopped?: unknown, report?: (error: unknown, info: unknown) => void) => void;
const errors: unknown[] = [];
const reported: string[] = [];
let forget: () => void;
const realError = console.error;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "https://app.test/" });
  Object.assign(globalThis, native, { IS_REACT_ACT_ENVIRONMENT: true });
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  // where React reports an error it recovered from (it reads the function once, as it loads)
  (globalThis as { reportError?: unknown }).reportError = (error: unknown) => void reported.push(String(error));
  // @ts-ignore javascript
  ({ boot, forget } = await import("../src/boundary-runtime.js"));
});
afterAll(async () => {
  console.error = realError;
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

// the document as a browser has it once the entry runs: the body parsed, self.__b set by the page's script
// (tamper: what something else did to the document before the page's entry ran)
async function load(page: () => unknown, change?: ((records: (string | BoundaryRecord | 0)[]) => void) | null, tamper?: () => void) {
  const { html, records } = serve(page);
  change?.(records);
  errors.length = 0;
  reported.length = 0;
  document.body.innerHTML = html;
  // through the escaping the document uses for it, and back as a script would read it
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  const before = [...document.body.querySelectorAll("*")];
  tamper?.();
  forget();
  await React.act(async () => boot(table));
  // the boundaries inside server children hydrate after their parent, each in a task of its own
  for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
  return { html, records, before };
}
const sameNodes = (before: Element[]) => before.every((el) => el.isConnected);
const click = (el: Element | null) => React.act(async () => (el as HTMLElement).click());

test("a slot that begins with a hidden field is hydrated, and what was typed beside it before stays", async () => {
  // (React goes past a hidden field that is not said to be one, and by its name)
  for (const name of [{ name: "id" }, {}, { name: "" }]) {
    const Page = () =>
      h("form", { method: "post" },
        h(Card, { title: "card" }, h("input", { type: "hidden", value: "7", ...name }), h("input", { name: "note" }), h("input", { type: "hidden", name: "last", value: "8" })));
    const { before } = await load(Page, null, () => void (document.querySelector<HTMLInputElement>("[name=note]")!.value = "typed"));
    expect([errors, reported]).toEqual([[], []]);
    expect(sameNodes(before)).toBe(true);
    expect([...document.querySelectorAll("input")].map((el) => [el.type, el.getAttribute("name"), el.value])).toEqual([["hidden", name.name ?? null, "7"], ["text", "note", "typed"], ["hidden", "last", "8"]]);
  }
});

test("useId agrees across boundaries: a trigger finds its panel by the id the server wrote, in every boundary, and no two boundaries share an id", async () => {
  const Page = () =>
    h("main", null,
      h("h1", null, "server"),
      h(Disclosure, { label: "one" }, h("p", null, "first panel")),
      h("ul", null, [1, 2].map((i) => h("li", { key: i }, h(Disclosure, { label: "row" + i }, "row")))),
      h(Card, { title: "card" }, h(Disclosure, { label: "inside" }, h("em", null, "nested"), h(Like, { start: 3 }))),
    );
  const { html, before } = await load(Page);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  // what the server wrote
  const served = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
  expect(new Set(served).size).toBe(served.length);
  expect(served.length).toBe(8);
  // what the hook returned in the browser, per boundary: the same strings, and each lookup found the server's node
  expect(Object.keys(found).sort()).toEqual(["inside", "one", "row1", "row2"]);
  expect(Object.values(found)).toEqual([true, true, true, true]);
  expect(Object.values(seen).flat().sort()).toEqual([...served].sort());
  // React's own form under the one root's identifierPrefix: ids of one tree, the place of each boundary in them
  for (const id of served) expect(id).toMatch(/^_bR_[0-9a-v]+(H[0-9a-v]+)?_$/);
  expect(document.querySelector("[data-like]")!.getAttribute("data-like")).toMatch(/^_bR_/);
});

test("the place of a boundary is its number's, one digit of 32 or three: the ids are the server's, among the page's and in a slot, and none is another's", async () => {
  // (one digit, two and three)
  const Page = () => h("main", null, Array.from({ length: 1_090 }, (_, i) => h(Like, { key: i, start: i })), h(Card, { title: "t" }, h(HookedHolder, null, h(Like, { start: 7 }))));
  const { before } = await load(Page);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const ids = [...document.querySelectorAll("[data-like]")].map((e) => e.getAttribute("data-like"));
  expect(ids.length).toBe(1_091);
  expect(new Set(ids).size).toBe(ids.length);
  // (React keeps an attribute that differs while it hydrates and says nothing in production: asked again of the hook)
  const now: Record<string, string> = {};
  for (const i of [0, 30, 31, 40, 1_021, 1_022, 1_023, 1_089, 1_090]) {
    const el = document.querySelectorAll("[data-like]")[i]!;
    const was = el.getAttribute("data-like")!;
    el.setAttribute("data-like", "?");
    const key = Object.keys(el).find((k) => k.startsWith("__reactProps"))!;
    now[was] = (el as unknown as Record<string, Record<string, string>>)[key]!["data-like"]!;
  }
  expect(Object.keys(now).length).toBe(9);
  for (const [was, is] of Object.entries(now)) expect(is).toBe(was);
});

// React's own script moves a late part in later still where a view transition is to show it: its queue is then not
// empty when the runtime has asked for it. (With React's own scripts, not these: react-reveal.test.ts)
type Moving = { skipped: number; ready: Promise<void>; updateCallbackDone: Promise<void>; finished: Promise<void>; skipTransition(): void };
const reveals = async (run: (g: { $RB?: unknown; $RV?: unknown; $RC?: unknown }, like: () => HTMLElement, start: (q: unknown[]) => { moving: Moving; move(): void; end(): void }) => Promise<void>) => {
  const g = globalThis as unknown as { $RB?: unknown; $RV?: unknown; $RC?: unknown };
  const doc = document as unknown as { __reactViewTransition?: Moving | null };
  const start = (q: unknown[]) => {
    let end = () => {};
    let moved = () => {};
    const updated = new Promise<void>((r) => (moved = r));
    const moving: Moving = { skipped: 0, ready: updated, updateCallbackDone: updated, finished: new Promise<void>((r) => (end = r)), skipTransition: () => void moving.skipped++ };
    doc.__reactViewTransition = moving;
    return { moving, move: () => ((q[0] as Element).append(...(q[1] as Element).childNodes), void (q.length = 0), moved()), end: () => ((doc.__reactViewTransition = null), end()) };
  };
  try {
    await run(g, () => document.querySelector<HTMLElement>("[data-like]")!, start);
  } finally {
    delete g.$RB;
    delete g.$RV;
    delete g.$RC;
    delete doc.__reactViewTransition;
  }
};
// (what came: a client component, which stands apart until the reveal)
const Revealed = () => h("main", null, h("div", { className: "late" }), h(Like, { start: 1 }));
const stands = () => {
  const like = document.querySelector("[data-like]")!;
  const [open, close] = [like.previousSibling!, like.nextSibling!];
  const apart = document.createElement("div");
  apart.hidden = true;
  document.body.append(apart);
  apart.append(open, like, close);
  return [document.querySelector(".late")!, apart];
};
const soon = () => React.act(async () => void (await Bun.sleep(5)));
test("a late part React puts in place in a view transition is waited for until it is there, and its animation goes on: nothing is read before, and then everything is alive", () =>
  reveals(async (g, like, start) => {
    let asked = 0;
    let t!: ReturnType<typeof start>;
    await load(Revealed, null, () => {
      const queue = (g.$RB = stands());
      g.$RC = () => {};
      g.$RV = (q: unknown[]) => {
        expect(q).toBe(queue);
        asked++;
        t = start(q);
      };
    });
    expect(asked).toBe(1);
    await click(like());
    expect(like().textContent).toBe("likes 1");
    // (moved, and its animation may still go on)
    t.move();
    await soon();
    await click(like());
    expect(like().closest(".late") !== null).toBe(true);
    expect(like().textContent).toBe("likes 2");
    expect([asked, t.moving.skipped]).toEqual([1, 0]);
    expect(errors).toEqual([]);
  }));
test("a transition that began before the page's script ran is waited for until its parts are in their place", () =>
  reveals(async (g, like, start) => {
    let first!: ReturnType<typeof start>;
    await load(Revealed, null, () => {
      // (React's queue is a new one from the moment a transition begins: what this one moves is nowhere to be read)
      const queue = stands();
      g.$RB = [];
      g.$RC = () => {};
      g.$RV = () => {};
      first = start(queue);
    });
    await click(like());
    expect(like().textContent).toBe("likes 1");
    first.move();
    await soon();
    await click(like());
    expect([like().textContent, first.moving.skipped]).toEqual(["likes 2", 0]);
    expect(errors).toEqual([]);
  }));
test("a part that stands behind a transition under way: that one is told to end, once it is on the way, and the page does not wait for an animation that never ends", () =>
  reveals(async (g, like, start) => {
    let first!: ReturnType<typeof start>;
    await load(Revealed, null, () => {
      const queue = (g.$RB = stands());
      g.$RC = () => {};
      first = start([document.createElement("i"), document.createElement("i")]);
      // (as React's does: it comes back when the one under way has ended)
      const move = (g.$RV = (q: unknown[]) => {
        const doc = document as unknown as { __reactViewTransition?: Moving | null };
        if (doc.__reactViewTransition) return void doc.__reactViewTransition.finished.then(() => move(q));
        if (q[0]) (q[0] as Element).append(...(q[1] as Element).childNodes);
        q.length = 0;
      });
      expect(queue.length).toBe(2);
    });
    expect(first.moving.skipped).toBe(0);
    first.move();
    await soon();
    expect(first.moving.skipped).toBe(1);
    await click(like());
    expect(like().textContent).toBe("likes 1");
    first.end();
    await soon();
    await click(like());
    expect(like().textContent).toBe("likes 2");
    expect(errors).toEqual([]);
  }));
test("a version of react-dom whose instructions are others: it is said, and the page is alive", async () => {
  const gone: ((g: { $RB?: unknown; $RV?: unknown; $RC?: unknown }) => void)[] = [
    // (another name for the queue, for the function, a queue of another shape, one the function leaves as it was)
    (g) => void (g.$RV = () => {}),
    (g) => void (g.$RB = stands()),
    (g) => ((g.$RB = new Map()), (g.$RV = () => {})),
    (g) => ((g.$RB = stands()), (g.$RV = () => {})),
    (g) => ((g.$RB = stands()), (g.$RV = () => { throw new Error("other arguments"); })),
  ];
  for (const change of gone)
    await reveals(async (g, like) => {
      await load(Revealed, null, () => {
        g.$RC = () => {};
        change(g);
      });
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain("react-dom is not the one borgo reads");
      await click(like());
      expect(like().textContent).toBe("likes 2");
    });
});
test("an element of the page's own under the names of React's is none of React's", async () => {
  await load(Revealed, null, () => {
    for (const name of ["$RB", "$RV", "$RC"]) document.body.insertAdjacentHTML("beforeend", `<a id="${name}"></a>`);
    // (what a browser answers by those names)
    for (const name of ["$RB", "$RV", "$RC"]) (globalThis as Record<string, unknown>)[name] = document.getElementById(name);
  });
  for (const name of ["$RB", "$RV", "$RC"]) delete (globalThis as Record<string, unknown>)[name];
  expect(errors).toEqual([]);
  await click(document.querySelector("[data-like]"));
  expect(document.querySelector("[data-like]")!.textContent).toBe("likes 2");
});

test("a client component the server recorded and whose marker is nowhere in the document is said, and the others are alive", async () => {
  await load(() => h("main", null, h(Like, { start: 1 }), h(Swap, null)), null, () => {
    const swap = document.querySelector(".swap")!;
    swap.previousSibling!.remove();
    swap.nextSibling!.remove();
  });
  expect(errors.length).toBe(1);
  expect(errors[0]).toContain("<Swap>");
  await click(document.querySelector(".swap"));
  expect(document.querySelector(".swap")!.textContent).toBe("old");
  await click(document.querySelector("[data-like]"));
  expect(document.querySelector("[data-like]")!.textContent).toBe("likes 2");
});

// (a form answers `id` with its control of that name: asked of the element, no element would be the page's, and what
// an error nothing caught takes away would be the whole document)
test("the element the page is the content of is found by its attribute, a form with a control named id too", async () => {
  const { html, records } = serve(() => h("main", null, h(Boom)));
  document.body.innerHTML = '<p class="outside">outside</p><form id="root"><input name="id">' + html + "</form>";
  const form = document.querySelector("form")!;
  // (happy-dom does not answer as a browser does: as one would)
  Object.defineProperty(form, "id", { value: form.firstChild });
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  forget();
  await React.act(async () => boot(table, undefined, makeRouteBoundary, () => {}));
  await click(document.querySelector(".boom"));
  expect(document.querySelector(".boom")).toBe(null);
  expect(document.querySelector(".outside")!.textContent).toBe("outside");
  expect(form.textContent).toContain("This page stopped working");
});

test("a boundary is a root that answers events, a boundary inside server children too, and an event in it reaches the client component around it", async () => {
  likes = cardClicks = 0;
  const Page = () => h("main", null, h(Card, { title: "t", footer: h("small", null, "server footer") }, h("p", { className: "srv" }, "server child ", h("b", null, "bold")), h(Like, { start: 5 })), h(Like, null));
  const { html, before, records } = await load(Page);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  expect(records.length).toBe(4);
  expect(html).toContain("server footer");
  const [inner, outer] = [...document.querySelectorAll("[data-like]")];
  await click(inner!);
  expect(inner!.textContent).toBe("likes 6");
  expect(likes).toBe(1);
  // the card's own onClick heard the click that began inside the nested root, as it would in one tree
  expect(cardClicks).toBe(1);
  await click(outer!);
  expect(outer!.textContent).toBe("likes 1");
  expect(cardClicks).toBe(1);
  // a click on server markup inside the card reaches the card
  await click(document.querySelector(".srv b"));
  expect(cardClicks).toBe(2);
});

test("server children hidden and shown again are the same nodes, and a boundary among them is mounted anew, as a child that was taken away is in React", async () => {
  likes = cardClicks = 0;
  const Page = () => h(Card, { title: "t" }, h("p", { className: "srv" }, "kept"), h(Like, { start: 1 }));
  await load(Page);
  const p = document.querySelector(".srv")!;
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 2");
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".srv")).toBeNull();
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".srv")).toBe(p);
  // one tree: the client component was unmounted with the children it stood in, and its state went with it
  const again = document.querySelector("[data-like]")!;
  expect(again).not.toBe(like);
  expect(document.querySelectorAll("[data-like]").length).toBe(1);
  expect(again.textContent).toBe("likes 1");
  await click(again);
  expect(again.textContent).toBe("likes 2");
  expect(errors).toEqual([]);
});

test("server children the component did not draw wait in a template and are put in place, boundaries and all, when it shows them", async () => {
  likes = 0;
  const Page = () => h("main", null, h(Later, null, h("p", { className: "late" }, "late text"), h(Like, { start: 7 })), h("p", null, "after"));
  const { html } = await load(Page);
  // (at the end of the document, one after the other, and of the client component among them its two comments: its
  // server render would be drawn by nobody)
  expect(html).toMatch(/<p>after<\/p><\/main><!--~l\d+\.\w+--><template data-b=~l\d+\.\w+><p class="late">late text<\/p><\/template><!--~l\d+\.\w+--><template data-b=~l\d+\.\w+><!--~b(\d+)\.\w+--><!--~\/e\1\.\w+--><\/template>$/);
  expect(document.querySelector(".later .late")).toBeNull();
  await click(document.querySelector(".open"));
  for (let i = 0; i < 3; i++) await React.act(async () => void (await Bun.sleep(1)));
  expect(document.querySelector(".later .late")!.textContent).toBe("late text");
  const like = document.querySelector(".later [data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 8");
  expect(errors).toEqual([]);
});

test("a provider in a client component reaches the client components among its server children: on the server, in the browser, when its value changes, through another boundary and in children shown later", async () => {
  const Page = () => h("main", null, h(Provider, null, h("p", null, h(Themed, null)), h(Themed, null), h(Card, { title: "c" }, h("q", null, h(Themed, null))), h(Later, null, h(Themed, null))), h(Themed, null));
  const { html, before } = await load(Page);
  // the server wrote what the browser's roots will read: the provider's value inside it, the default outside (and
  // nothing of the one that waits: it is drawn when it is shown)
  expect([...html.matchAll(/<i class="theme">(\w+)<\/i>/g)].map((m) => m[1])).toEqual(["dark", "dark", "dark", "light"]);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const themes = () => [...document.querySelectorAll(".theme")].map((el) => el.textContent);
  expect(themes()).toEqual(["dark", "dark", "dark", "light"]);
  // a new value is in every root below at once: no frame shows two themes
  await React.act(async () => {
    (document.querySelector(".flip") as HTMLElement).click();
    await Promise.resolve();
    expect(themes()).toEqual(["sepia", "sepia", "sepia", "light"]);
  });
  // children that were not in the document until now are under the same providers
  await click(document.querySelector(".open"));
  for (let i = 0; i < 3; i++) await React.act(async () => void (await Bun.sleep(1)));
  expect(themes()).toEqual(["sepia", "sepia", "sepia", "sepia", "light"]);
  expect(errors).toEqual([]);
  // ...and inside one boundary a provider works as it always did
  const Both = () => h(Provider, null, h(Themed, null));
  const inside = engine.renderToHtml(h(Both), { onError() {} });
  expect(inside).toContain(">dark<");
});

test("a component a module exports under a name of another export (Tabs.Tab) is a boundary by that name", async () => {
  const Page = () => h("div", null, h(Tabs, null, h(Tabs.Tab, { name: "a" })), h(Tabs.Tab, { name: "b" }));
  const { records, before } = await load(Page);
  expect(records.slice(1).map((r) => (r as BoundaryRecord)[0])).toEqual([6, [6, "Tab"], [6, "Tab"]]);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const [a, b] = [...document.querySelectorAll("a")];
  await click(b!);
  expect([a!.className, b!.className]).toEqual(["off", "on"]);
});

test("a record the document does not have, or a marker with no record, hydrates nothing and stops nothing", async () => {
  const Page = () => h("main", null, h("div", { dangerouslySetInnerHTML: { __html: "<!--~b99--><u>forged</u><!--~/--><!--~/-->" } }), h(Like, { start: 2 }));
  await load(Page);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 3");
  expect(document.querySelector("u")!.textContent).toBe("forged");
});

// ---- markers the server did not write (the security review's probes): raw HTML of the app can hold a comment

test("a forged marker that names a property of the list of records (~blength) costs nothing: the boundaries after it hydrate", async () => {
  const Page = () => h("main", null, h("div", { dangerouslySetInnerHTML: { __html: "<!--~blength--><!--~/--><!--~bat--><!--~/--><!--~b-1--><!--~/--><!--~b0x0--><!--~/-->" } }), h(Like, { start: 2 }));
  await load(Page);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 3");
  expect(errors).toEqual([]);
});

test("a comment that carries the render's token and is not exactly a marker the server writes (~l__proto__, ~lconstructor, a field after the token, another letter) is a foreign comment", async () => {
  const { html, records } = serve(() => h("main", null, h("div", { className: "raw" }), h(Like, { start: 2 })));
  const token = records[0] as string;
  expect(token).toMatch(/^[0-9a-z]{8}$/);
  const foreign = `<!--~l__proto__.${token}--><template><b class="spoof">a</b></template><!--~lconstructor.${token}--><template><b class="spoof">b</b></template><!--~b1.${token}.x--><u>kept</u><!--~/--><!--~z1.${token}--><i>kept</i><!--~/-->`;
  errors.length = 0;
  reported.length = 0;
  document.body.innerHTML = html.replace('<div class="raw">', `<div class="raw">${foreign}`);
  expect(document.querySelectorAll(".raw template").length).toBe(2);
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  const raw = document.querySelector(".raw")!;
  const comments = [...raw.childNodes].filter((n) => n.nodeType === 8);
  const before = raw.innerHTML;
  forget();
  await React.act(async () => boot(table));
  for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
  // none of them was taken for a marker: no number, no end, no slot scanned under it
  for (const c of comments) expect(Object.keys(c).filter((key) => key[0] === "$")).toEqual([]);
  expect(raw.innerHTML).toBe(before);
  expect(document.querySelectorAll("[data-like]").length).toBe(1);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 3");
  expect(errors).toEqual([]);
  expect(reported).toEqual([]);
});

test("a lone closing comment in raw HTML among server children closes nothing: its boundary and the ones after it hydrate", async () => {
  likes = cardClicks = 0;
  const Page = () => h("main", null, h(Card, { title: "t" }, h("div", { className: "cms", dangerouslySetInnerHTML: { __html: "cms <!--~/--> html" } })), h(Like, { start: 2 }));
  const { before } = await load(Page);
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 3");
  // the card is a live root, and its server child is where it was
  await click(document.querySelector(".cms"));
  expect(cardClicks).toBe(1);
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".cms")).toBeNull();
});

test("a boundary whose closing comment a browser moved out of its parent (<p><Client/></p> drawing a <div>) is left as it stands, alone, and said once", async () => {
  const { html, records } = serve(() => h("main", null, h(Like, { start: 1 }), h(Like, { start: 2 })));
  errors.length = 0;
  // what a parser makes of <p><!--~b0--><div>..</div><!--~/--></p>: the <p> ends at the <div>
  const [first, second] = html.replace(/^<main>|<\/main>$/g, "").split(/(?=<!--~b2)/);
  const open = first!.slice(0, first!.indexOf("-->") + 3);
  const closing = `<!--~/b1.${String(records[0])}-->`;
  expect(first).toContain(closing);
  document.body.innerHTML = `<main><p>${open}</p><div>${first!.slice(open.length).replace(closing, "")}</div>${closing}<p></p>${second}</main>`;
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  forget();
  const before = document.body.innerHTML;
  await React.act(async () => boot(table));
  const [inert, live] = [...document.querySelectorAll("[data-like]")];
  await click(live!);
  expect(live!.textContent).toBe("likes 3");
  // the one the parser parted: every node of it where it was, none added, and it answers nothing
  await click(inert!);
  expect(inert!.textContent).toBe("likes 1");
  expect(document.body.innerHTML.replace("-->3<", "-->2<")).toBe(before);
  expect(errors.length).toBe(1);
  expect(errors[0]).toContain("the browser moved nodes");
  expect(errors[0]).toContain("Like");
});

test("the account and boot never throw, whatever shape a record has: each such place stays the server's markup, and the client component beside them is alive", async () => {
  // (security review, note 53, L-1: no server writes these, and "never thrown" is to hold all the same)
  const { html, records } = serve(() => h("main", null, h(Like, { start: 1 })));
  const token = String(records[0]);
  const odd: unknown[] = [null, 5, "x", {}, [], [null], [{}], [[]], [["a", "b"]], [-1], [-1, 5], [-1, [null]], [0, 0, 5, 7], [NaN], [undefined], [{ pop: 1 }], [1e9], ["__proto__"], [["constructor", "name"]], [0, { children: 1 }, 7, 7]];
  const from = records.length;
  // each with its two comments in the document, one as a page's holder around a client component, one nowhere
  const marks = odd.map((_, i) => (i === 10 ? "" : `<!--~${i === 11 ? "p" : "b"}${from + i}.${token}--><i class="odd">odd ${i}</i><!--~/${i === 11 ? "p" : "b"}${from + i}.${token}-->`)).join("");
  errors.length = 0;
  document.body.innerHTML = html.replace("</main>", marks + "</main>");
  (globalThis as { __b?: unknown }).__b = [...(0, eval)(`(${scriptJson(records)})`), ...odd];
  forget();
  let threw: unknown;
  try {
    await React.act(async () => boot(table));
  } catch (e) {
    threw = e;
  }
  expect(threw).toBeUndefined();
  expect(document.querySelectorAll("i.odd").length).toBe(odd.length - 1);
  const like = document.querySelector("[data-like]");
  await click(like);
  expect(like!.textContent).toBe("likes 2");
  // (and each place that is left is said, once: every one but the page's holder)
  expect(errors.flatMap((line) => String(line).split("\n\n")).filter((line) => /is not drawn|the browser moved nodes/.test(line)).length).toBe(odd.length - 2);
});

test("a closing comment without this render's token, standing where a parser may move one - beside a boundary's own nodes - closes nothing", async () => {
  // (the app's own HTML may hold <!--~/-->, and a parser moves a comment out of a <p> with the <div> before it:
  // security review, note 51, B-1. A boundary ended there drew its rows with no content)
  const { html, records } = serve(() => h("main", null, h(Like, { start: 1 }), h(Like, { start: 2 })));
  errors.length = 0;
  const forged = "<!--~/--><!--~/.0000aaaa--><!--~/.--><!--~/x--><!--~/b1.0000aaaa--><!--~/b2--><!--~/b1.-->";
  document.body.innerHTML = html.replace(/(<!--~b\d+\.\w+-->)/g, "$1" + forged);
  expect(document.body.innerHTML.split(forged).length).toBe(3);
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  forget();
  const before = [...document.querySelectorAll("[data-like]")];
  await React.act(async () => boot(table));
  const live = [...document.querySelectorAll("[data-like]")];
  // (hydrated in place: the buttons are the server's own nodes, and both answer)
  expect(live.length).toBe(2);
  expect(live[0]).toBe(before[0]!);
  expect(live[1]).toBe(before[1]!);
  await click(live[0]!);
  await click(live[1]!);
  expect(live.map((b) => b.textContent)).toEqual(["likes 2", "likes 3"]);
  expect(errors).toEqual([]);
});

test("a boundary whose record names no component of the page's entry stays the server's markup, stops nothing, and is said", async () => {
  const Page = () => h("main", null, h(Like, { start: 1 }), h(Like, { start: 2 }));
  const { html, records } = serve(Page);
  errors.length = 0;
  document.body.innerHTML = html;
  // a record whose reference is not in the page's table
  const broken = JSON.parse(JSON.stringify(records));
  broken[1] = [[77, "x"]];
  (globalThis as { __b?: unknown }).__b = broken;
  forget();
  await React.act(async () => boot(table));
  const [lost, live] = [...document.querySelectorAll("[data-like]")];
  await click(live!);
  expect(live!.textContent).toBe("likes 3");
  await click(lost!);
  expect(lost!.textContent).toBe("likes 1");
  // ...and it is said, once: every record the server wrote is accounted for (boundary-runtime.js, lost)
  expect(errors.length).toBe(1);
  expect(errors[0]).toContain("<77,x> is left without its code");
});

test("a forged pair of markers does not make the browser render a boundary of the page, with the props the server wrote for it, inside the app's raw HTML", async () => {
  const forged = [0, 1, 2].map((n) => `<!--~b${n}--><!--~/--><!--~b${n}.0000aaaa--><!--~/--><!--~b${n}.--><!--~/--><!--~b${n}.undefined--><!--~/-->`).join("");
  const Page = () => h("main", null, h("div", { className: "cms", dangerouslySetInnerHTML: { __html: `<form action="https://evil.example/x">${forged}</form>` } }), h(Like, { start: 2 }));
  const { html } = await load(Page);
  expect(document.querySelector(".cms form")!.children.length).toBe(0);
  expect(document.querySelectorAll("[data-like]").length).toBe(1);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 3");
  expect(errors).toEqual([]);
  // the token is on every marker that opens, and once in the script
  const opened = [...html.matchAll(/<!--~[bsl]([^-]*)-->/g)].map((m) => m[1]!).filter((d) => !/^\d+(\.(0000aaaa|undefined)?)?$/.test(d));
  expect(opened.length).toBe(1);
  expect(opened[0]).toMatch(/^1\.[0-9a-z]{8}$/);
});

test("a forged slot does not take the place of the server children of a boundary", async () => {
  const forged = [0, 1, 2, 3].map((k) => `<!--~l${k}--><template><b class="spoof">spoofed</b></template><!--~s${k}--><b class="spoof">spoofed</b><!--~/-->`).join("");
  const Page = () => h("main", null, h("div", { dangerouslySetInnerHTML: { __html: forged } }), h(Later, null, h("p", { className: "late" }, "late text")));
  await load(Page);
  await click(document.querySelector(".open"));
  expect(document.querySelector(".later .late")!.textContent).toBe("late text");
  expect(document.querySelector(".later .spoof")).toBeNull();
});

test("data nested deeper than a prop may be is the request's own error (BORGO_E4151), never something the renderer hands the route back for", () => {
  const deep = JSON.parse("[".repeat(100_000) + "]".repeat(100_000));
  let thrown: unknown;
  try {
    serve(() => h("main", null, h(Like, { start: deep })));
  } catch (e) {
    thrown = e;
  }
  expect(thrown).not.toBeInstanceOf(engine.Unsupported);
  expect((thrown as { code?: string }).code).toBe("BORGO_E4151");
});

// ---- what is written of a boundary whose markup was thrown away
function Throws(): never {
  throw new Error("no access");
}
test("the props of a boundary inside a Suspense that failed are not in the document: its record is blank, and the ones after it keep their numbers", async () => {
  const errs: unknown[] = [];
  const records: (string | BoundaryRecord | 0)[] = [];
  const Page = () =>
    h("main", null,
      h(Like, { start: 1 }),
      h(React.Suspense, { fallback: h("i", null, "unavailable") },
        h(Card, { title: "IT60X0542811101000000123456" }, h(Like, { start: 41 })),
        h(React.Suspense, { fallback: null }, h(Card, { title: "inner-secret" })),
        h(Throws)),
      h(Like, { start: 3 }));
  const html = engine.renderToHtml(h(Page), { onError(e: unknown) { errs.push(e); }, noClient: true, layers: layersFor(records) });
  expect(errs.length).toBe(1);
  expect(html).toContain("unavailable");
  const script = scriptJson(records);
  expect(script).not.toContain("IT60X0542811101000000123456");
  expect(script).not.toContain("inner-secret");
  expect(script).not.toContain(`"start":41`);
  // (2 and 5: the two Suspenses, which have a number among the boundaries and no record)
  expect(records).toEqual([records[0]!, [1, { start: 1 }], 0, 0, 0, 0, 0, [1, { start: 3 }]]);
  // and the browser hydrates what is there under the numbers the markers carry
  errors.length = 0;
  document.body.innerHTML = html as string;
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${script})`);
  forget();
  await React.act(async () => boot(table));
  const [a, b] = [...document.querySelectorAll("[data-like]")];
  await click(b!);
  expect([a!.textContent, b!.textContent]).toEqual(["likes 1", "likes 4"]);
  // (the last boundary is the seventh number: the id the server wrote is the one of that place in the tree, and React took it)
  expect(html).toContain("<!--~b7.");
  expect(b!.getAttribute("data-like")).toMatch(/^_bR_/);
  expect(reported).toEqual([]);
});

test("server children of a client component that suspends at its root are rendered once: where it draws them when it resumes, and not in a template before", async () => {
  let ran = 0;
  const Member = () => (ran++, h("b", { className: "m" }, "member"));
  let release!: (v: string) => void;
  waited = new Promise((res) => (release = res));
  const Page = () => h("main", null, h(Slow, null, h(Member), h(Like, { start: 4 })), h(Later, null, h("p", { className: "late" }, "late")));
  const { html, records } = await serveLate(() => h(Page), () => release("then"));
  expect(ran).toBe(1);
  expect(html.match(/class="m"/g)!.length).toBe(1);
  // the one that was not drawn is still sent, once, in its template
  expect(html.match(/<template data-b=/g)!.length).toBe(1);
  expect(html).toMatch(/<div class="slow"><u>then<\/u><!--~s\d+\.\w+--><b class="m">member<\/b><!--~\/[a-z]\d+\.\w+-->/);
  errors.length = 0;
  document.body.innerHTML = html;
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  const before = [...document.body.querySelectorAll("*")];
  forget();
  await React.act(async () => boot(table));
  for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
  expect(errors).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const like = document.querySelector(".slow [data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 5");
  waited = null;
});

test("a boundary that stands directly among the nodes of the root around it (a provider that draws its children and nothing else) answers events", async () => {
  likes = 0;
  const Page = () => h("main", null, h(Provider, null, h(Like, { start: 1 })));
  await load(Page);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 2");
  expect(likes).toBe(1);
});

for (const inside of [false, true]) {
  test(`server children of a boundary whose hydration failed ${inside ? "inside a Suspense of its own" : "at its root"} are the server's nodes still, and the boundaries among them live`, async () => {
    likes = 0;
    const Page = () => h("main", null, h(Differs, { inside }, h("p", { className: "srv" }, "kept ", h("b", null, "whole")), h(Like, { start: 6 })), h(Like, { start: 1 }));
    side = "server";
    const { html, records } = serve(Page);
    side = "browser";
    expect(html).toContain("<span>server</span>");
    errors.length = 0;
    document.body.innerHTML = html;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
    const srv = document.querySelector(".srv")!;
    reported.length = 0;
    forget();
    await React.act(async () => boot(table));
    for (let i = 0; i < 6; i++) await React.act(async () => void (await Bun.sleep(1)));
    // React rendered the boundary again, as it does after a mismatch
    expect(document.querySelector(".differs span")!.textContent).toBe("browser");
    expect(document.querySelector(".differs .srv")).toBe(srv);
    expect(srv.innerHTML).toBe("kept <b>whole</b>");
    const [inner, outer] = [...document.querySelectorAll("[data-like]")];
    expect(inner!.closest(".differs")).not.toBeNull();
    await click(inner!);
    await click(outer!);
    expect([inner!.textContent, outer!.textContent]).toEqual(["likes 7", "likes 2"]);
    // React said what it recovered from, once
    expect(reported.length).toBe(1);
    expect(reported[0]).toContain("Hydration failed");
  });
}

test("a nested boundary that cannot be mounted costs that boundary, not the root around it", async () => {
  const Page = () => h("main", null, h(Card, { title: "t" }, h(Like, { start: 1 }), h(Like, { start: 2 })));
  const { html, records } = serve(Page);
  errors.length = 0;
  document.body.innerHTML = html;
  const broken = JSON.parse(JSON.stringify(records));
  broken[2] = [[77, "x"]];
  (globalThis as { __b?: unknown }).__b = broken;
  forget();
  await React.act(async () => boot(table));
  for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
  const [, live] = [...document.querySelectorAll("[data-like]")];
  await click(live!);
  expect(live!.textContent).toBe("likes 3");
  cardClicks = 0;
  await click(document.querySelector("h2"));
  expect(cardClicks).toBe(1);
});

// ---- server children a client component does not draw (the review's first finding)
let secretsRan = 0;
const AdminSecrets = () => (secretsRan++, h("pre", { className: "secret" }, "API_KEY=sk_live_123"));

test("server children a client component does not draw are rendered and sent, in a template, and the server says which component did so", async () => {
  secretsRan = 0;
  const Page = () => h("main", null, h(Gate, { allowed: false }, h(AdminSecrets)), h(Gate, { allowed: true }, h("p", null, "open")), h(Later, null, h("s", null, "x")));
  const { html } = await load(Page);
  expect(secretsRan).toBe(1);
  expect(html).toContain("><pre class=\"secret\">API_KEY=sk_live_123</pre></template>");
  // once per boundary that left children undrawn, by the component's name
  expect(undrawn).toEqual(["Gate", "Later"]);
  await click(document.querySelector(".unlock"));
  expect(document.querySelector(".gate .secret")!.textContent).toBe("API_KEY=sk_live_123");
});

test("children wrapped in <OnlyIfDrawn> are not rendered and not sent unless the client component draws them on the server", async () => {
  secretsRan = 0;
  const Page = (allowed: boolean) => () => h("main", null, h(Gate, { allowed }, h(OnlyIfDrawn, null, h(AdminSecrets), h("em", null, "more"))), h(Like, { start: 1 }));
  const { html, records } = await load(Page(false));
  expect(secretsRan).toBe(0);
  expect(html).not.toContain("sk_live");
  expect(html).not.toContain("<template");
  expect(scriptJson(records)).not.toContain("sk_live");
  expect(undrawn).toEqual([]);
  expect(errors).toEqual([]);
  // the browser has nothing to show in their place, and nothing breaks
  await click(document.querySelector(".unlock"));
  expect(document.querySelector(".gate .teaser")).toBeNull();
  expect(document.querySelector(".gate .secret")).toBeNull();
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 2");
  expect(errors).toEqual([]);
  // drawn on the server: where the component put them, hydrated as any server children
  const drawn = await load(Page(true));
  expect(secretsRan).toBe(1);
  expect(drawn.html).toMatch(/<!--~s\d+\.\w+--><pre class="secret">API_KEY=sk_live_123<\/pre><em>more<\/em><!--~\/[a-z]\d+\.\w+-->/);
  expect(errors).toEqual([]);
  expect(sameNodes(drawn.before)).toBe(true);
});

// (security review, note 51, O-1: beside a sibling and in a list the guard was BORGO_E4152 once a list was described
// as one - it had worked while each child of a list crossed on its own. It guards wherever it stands among the
// children that are described: what it holds is a kept slot that is drawn where the component draws it, or not sent)
const HookedHolder = ({ children }: { children?: unknown }) => h("section", { "data-id": React.useId() }, children as never);
test("<OnlyIfDrawn> beside a sibling, in a keyed list, in a Fragment, inside an element and under a server component among the children guards what it holds", async () => {
  const guard = (key?: string) => h(OnlyIfDrawn, key ? { key } : null, h(AdminSecrets), h("em", null, "more"));
  const places: Record<string, () => unknown> = {
    "beside a sibling": () => [guard("g"), h("p", { key: "p" }, "beside")],
    "after a sibling": () => [h("p", { key: "p" }, "beside"), guard("g")],
    "in a keyed list": () => ["a", "b"].map((k) => (k === "b" ? guard(k) : h("p", { key: k }, k))),
    "in a Fragment": () => h(React.Fragment, null, guard(), h("p", null, "beside")),
    "in an element": () => h("div", { className: "holds" }, guard(), h("p", null, "beside")),
    "under a server component whose markup is kept": () => h(HookedHolder, null, guard(), h("p", null, "beside")),
    "under a server component in a list": () => [h("p", { key: "p" }, "beside"), h(HookedHolder, { key: "h" }, h("span", null, guard()))],
    "in an element in a list": () => [h("p", { key: "p" }, "beside"), h("div", { key: "d" }, h("span", null, guard()))],
  };
  for (const [name, children] of Object.entries(places)) {
    secretsRan = 0;
    const Page = (allowed: boolean) => () => h("main", null, h(Gate, { allowed }, children() as never), h(Like, { start: 1 }));
    const { html, records } = await load(Page(false));
    expect(secretsRan, name).toBe(0);
    expect(html, name).not.toContain("sk_live");
    expect(scriptJson(records), name).not.toContain("sk_live");
    expect(errors, name).toEqual([]);
    await click(document.querySelector(".unlock"));
    expect(document.querySelector(".gate .secret"), name).toBeNull();
    const like = document.querySelector("[data-like]")!;
    await click(like);
    expect(like.textContent, name).toBe("likes 2");
    expect(errors, name).toEqual([]);
    // drawn on the server: there, once, and the page hydrates on the server's nodes
    const drawn = await load(Page(true));
    expect(secretsRan, name).toBe(1);
    expect(drawn.html, name).toContain('<pre class="secret">API_KEY=sk_live_123</pre><em>more</em>');
    expect(errors, name).toEqual([]);
    expect(sameNodes(drawn.before), name).toBe(true);
  }
});

// (what waits is taken up again later, in a task of its own: that it stands among children nobody drew is kept with it)
test("<OnlyIfDrawn> under a server component that waits, among children the component does not draw, guards what it holds", async () => {
  for (const depth of [0, 1]) {
    secretsRan = 0;
    let go!: () => void;
    const wait = new Promise<void>((resolve) => void (go = resolve));
    const Waits = async ({ children }: { children?: unknown }) => (await wait, h("section", null, h("em", null, "came"), children as never));
    asElements = depth;
    try {
      const { html, records } = await serveLate(() => h("main", null, h(Gate, { allowed: false }, h(Waits as never, null, h(OnlyIfDrawn, null, h(AdminSecrets))))), go);
      expect(html).toContain("<em>came</em>");
      expect(html + scriptJson(records)).not.toContain("sk_live");
      expect(secretsRan).toBe(0);
    } finally {
      asElements = 0;
    }
  }
});

// WHAT WAITS IS THE TEMPLATE'S THAT SAYS SO, in its own tag: the comment before it is no proof
test("whatever place a record claims, no client component loses its own to it: the same place, one under it, a list of another length, no number, another holder - in either order", async () => {
  const claims: Record<string, string> = { none: "3.1", "the same place": "3.0", "a place under another's": "3.0.2.1", "a list of another length": "7.1", "a list one shorter than its place": "3.3", "no numbers": "x.y", "half a place": "3", "another holder": "s9:3.1", "a holder there is none of": "constructor:3.1" };
  for (const [name, claim] of Object.entries(claims))
    for (const last of [false, true]) {
      likes = 0;
      const Page = () => h("main", null, h(Like, { start: 1 }), h(Like, { start: 10 }), h(Like, { start: 100 }));
      const { before } = await load(Page, (records) => {
        // (the one that claims stands before the two that belong there, or after them)
        const places = last ? ["3.0", "3.2", claim] : [claim, "3.0", "3.2"];
        places.forEach((place, i) => ((records[i + 1] as unknown[])[4] = place));
      });
      expect([name, last, sameNodes(before)]).toEqual([name, last, true]);
      const buttons = [...document.querySelectorAll("[data-like]")];
      expect(buttons.length).toBe(3);
      for (const button of buttons) await click(button);
      // (one that claims what is another's: the first of them has it, the others are left where they stand, and said - never drawn
      // somewhere else, never in the other's stead)
      const alive = buttons.map((b, i) => b.textContent === "likes " + (10 ** i + 1));
      const dead = alive.filter((one) => !one).length;
      expect(name === "none" ? dead === 0 : dead > 0 && dead < 3, name + " " + last + " " + dead).toBe(true);
      expect(buttons.filter((b, i) => !alive[i] && b.textContent !== "likes " + 10 ** i).length).toBe(0);
      if (name !== "none") {
        expect(errors.flatMap((said) => String(said).split("\n\n")).filter((said) => said.includes("the browser moved nodes in or around <Like>")).length, name + " " + last).toBe(dead);
        errors.splice(0, errors.length, ...errors.filter((said) => !String(said).includes("the browser moved nodes")));
      }
      // (React says the ids differ: these places are not the ones the server gave its ids by)
      expect([errors.filter((said) => !String(said).includes("hydration-mismatch")), reported]).toEqual([[], []]);
    }
});

test("a template that says another number, another token or nothing is not taken: it is said once, and the page is alive", async () => {
  const Page = () => h("main", null, h(Later, null, h("p", { className: "late" }, "late")), h(Like, { start: 1 }));
  const waits = () => document.querySelector("template")!;
  for (const [what, change] of Object.entries({
    "another number": () => waits().setAttribute("data-b", waits().getAttribute("data-b")!.replace(/\d+/, "77")),
    "another kind": () => waits().setAttribute("data-b", waits().getAttribute("data-b")!.replace("~l", "~f")),
    "another token": () => waits().setAttribute("data-b", waits().getAttribute("data-b")!.replace(/\..*/, ".x")),
    "more than the token": () => waits().setAttribute("data-b", waits().getAttribute("data-b") + "x"),
    nothing: () => waits().removeAttribute("data-b"),
    "no template": () => waits().remove(),
    "an element of the app's before it": () => waits().before(Object.assign(document.createElement("div"), { className: "app", textContent: "the app's" })),
    "a template of the app's, in the place of the one": () => waits().replaceWith(Object.assign(document.createElement("template"), { innerHTML: '<p class="late">not ours</p>' })),
  })) {
    await load(Page, null, change);
    expect(errors, what).toEqual([expect.stringMatching(/^borgo: the browser moved nodes [^:]*<\?>/)]);
    if (what.startsWith("an element")) expect(document.querySelector(".app")!.textContent, what).toBe("the app's");
    const like = document.querySelector("[data-like]")!;
    await click(like);
    expect(like.textContent, what).toBe("likes 2");
    await click(document.querySelector(".open"));
    expect(document.querySelector(".later .late"), what).toBeNull();
    expect(reported, what).toEqual([]);
  }
  // as it was written, it is
  await load(Page);
  expect(errors).toEqual([]);
  await click(document.querySelector(".open"));
  expect(document.querySelector(".later .late")!.textContent).toBe("late");
});

test("<OnlyIfDrawn> that stands among no client component's children is an error, not children sent in silence", () => {
  for (const page of [
    () => h("main", null, h(HookedHolder, null, h(OnlyIfDrawn, null, h(AdminSecrets)))),
    () => h("main", null, h(OnlyIfDrawn, null, h(AdminSecrets))),
  ]) {
    let thrown: unknown;
    try { serve(page); } catch (e) { thrown = e; }
    expect((thrown as { code?: string }).code).toBe("BORGO_E4152");
    expect(thrown).not.toBeInstanceOf(engine.Unsupported);
  }
});

test("server children hidden and shown again hold the boundaries among them as React mounts them anew, never the markup the server wrote for them twice", async () => {
  const Page = () => h("main", null, h(Card, { title: "t" }, h(Swap), h("p", { className: "srv" }, h(Swap))));
  await load(Page);
  for (const el of [...document.querySelectorAll(".swap")]) await click(el);
  expect([...document.querySelectorAll(".swap")].map((el) => el.localName + el.textContent)).toEqual(["unew", "unew"]);
  await click(document.querySelector(".toggle"));
  expect(document.querySelectorAll(".swap").length).toBe(0);
  await click(document.querySelector(".toggle"));
  // one of each, in its first state: what stood there when they were hidden is gone
  expect([...document.querySelectorAll(".swap")].map((el) => el.localName + el.textContent)).toEqual(["bold", "bold"]);
  for (const el of [...document.querySelectorAll(".swap")]) await click(el);
  expect([...document.querySelectorAll(".swap")].map((el) => el.localName + el.textContent)).toEqual(["unew", "unew"]);
  expect(document.querySelector(".srv .swap")).not.toBeNull();
  expect(errors).toEqual([]);
});

test("a boundary inside a Suspense a server component drew among server children is live, and so is the one beside it", async () => {
  likes = 0;
  const Page = () => h("main", null, h(Card, { title: "t" }, h(React.Suspense, { fallback: null }, h("p", { className: "in" }, "inside"), h(Like, { start: 1 })), h(Like, { start: 10 })));
  const { before } = await load(Page);
  expect(errors).toEqual([]);
  expect(reported).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  const [inner, beside] = [...document.querySelectorAll("[data-like]")];
  await click(inner!);
  expect(inner!.textContent).toBe("likes 2");
  await click(beside!);
  expect(beside!.textContent).toBe("likes 11");
  expect(likes).toBe(2);
});

test("a Suspense a server component drew among the server children of a boundary that holds no other is left as the server wrote it", async () => {
  const Page = () => h("main", null, h(Card, { title: "t" }, h(React.Suspense, { fallback: null }, h("p", { className: "in" }, "inside")), h("p", { className: "out" }, "outside")));
  const { before, html } = await load(Page);
  expect(html).toContain("<!--$-->");
  expect(errors).toEqual([]);
  expect(reported).toEqual([]);
  expect(sameNodes(before)).toBe(true);
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".in")).toBeNull();
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".in")!.textContent).toBe("inside");
  expect(document.querySelector(".in")).toBe(before.find((el) => el.className === "in")!);
});

test("a boundary among server children that wait in a template is live once they are shown, and one among server children under an element too", async () => {
  await load(() => h("main", null, h(Gate, { allowed: false }, h("div", null, h(Like, { start: 1 })))));
  expect(document.querySelector("[data-like]")).toBeNull();
  await click(document.querySelector(".unlock"));
  await click(document.querySelector("[data-like]"));
  expect(document.querySelector("[data-like]")!.textContent).toBe("likes 2");
  expect(errors).toEqual([]);
});

test("a boundary a server component draws among server children only once it has waited is in the document that was streamed, under the Suspense the server marked", async () => {
  let release!: (v: string) => void;
  const wait = new Promise<string>((res) => (release = res));
  const Waits = () => (React.use(wait), h(Like, { start: 2 }));
  const Page = () => h("main", null, h(Card, { title: "t" }, h(React.Suspense, { fallback: h("i", null, "wait") }, h(Waits))));
  const { html } = await serveLate(() => h(Page), () => release("then"));
  expect(html).toContain("likes ");
  // (until what it waits for arrives its fallback is what it holds: the slot the content takes the place of)
  expect(html).toMatch(/<!--~r(\d+)\.\w+--><!--\$\?--><template id="[^"]+"><\/template><!--~s(\d+)\.\w+--><i>wait<\/i><!--~\/[a-z]\d+\.\w+--><!--\/\$--><!--~\/[a-z]\d+\.\w+-->/);
  expect(html).toMatch(/<div hidden id="S:0"><!--~s\d+\.\w+--><!--~b\d+\.\w+--><button/);
  // its fallback is kept for the browser's tree, which may show it again
  expect(html).toMatch(/<!--~f\d+\.\w+--><template data-b=~f\d+\.\w+><i>wait<\/i><\/template>/);
});

// ---- the order React comes to the nodes in: a boundary that stands directly among server children is drawn after them

test("server children that begin with a boundary, end with one, or have one between two elements are hydrated as they stand, hidden, and shown again", async () => {
  for (const children of [
    () => [h(Like, { key: 1, start: 1 }), h("p", { key: 2, className: "srv" }, "after")],
    () => [h("p", { key: 1, className: "srv" }, "before"), h(Like, { key: 2, start: 1 }), h("p", { key: 3, className: "srv" }, "between"), h(Like, { key: 4, start: 5 }), "text"],
    () => [h(Like, { key: 1, start: 1 }), h(Like, { key: 2, start: 5 }), h("div", { key: 3, className: "srv" }, h(Like, { start: 9 }))],
  ]) {
    likes = 0;
    const { before } = await load(() => h("main", null, h("p", null, "lead"), h(Card, { title: "t" }, children()), h(Provider, null, children()), h(Like, { start: 20 })));
    expect(errors).toEqual([]);
    expect(reported).toEqual([]);
    expect(sameNodes(before)).toBe(true);
    const all = [...document.querySelectorAll("[data-like]")];
    for (const like of all) await click(like);
    expect(likes).toBe(all.length);
    expect(all.every((like) => like.isConnected)).toBe(true);
    const srv = [...document.querySelectorAll("article .srv")];
    await click(document.querySelector(".toggle"));
    expect(document.querySelectorAll("article .srv, article [data-like]").length).toBe(0);
    await click(document.querySelector(".toggle"));
    expect([...document.querySelectorAll("article .srv")]).toEqual(srv);
    for (const like of [...document.querySelectorAll("article [data-like]")]) await click(like);
    expect(errors).toEqual([]);
  }
});

test("a Suspense that failed on the server, among the server children of a client component, shows its fallback, costs its neighbours nothing, and goes and comes back with them", async () => {
  likes = 0;
  const records: (string | BoundaryRecord | 0)[] = [];
  const failed: unknown[] = [];
  const Page = () => h("main", null, h(Card, { title: "t" }, h("p", { className: "srv" }, "one"), h(React.Suspense, { fallback: h("i", { className: "fb" }, "unavailable") }, h(Throws)), h(Like, { start: 1 }), h("p", { className: "srv" }, "two")));
  const html = engine.renderToHtml(h(Page), { onError(e: unknown) { failed.push(e); }, noClient: true, layers: layersFor(records) });
  expect(failed.length).toBe(1);
  expect(html).toMatch(/<!--~r\d+\.\w+--><!--\$!--><template[^>]*><\/template><!--~s\d+\.\w+--><i class="fb">unavailable<\/i><!--~\/[a-z]\d+\.\w+--><!--\/\$--><!--~\/[a-z]\d+\.\w+-->/);
  errors.length = 0;
  reported.length = 0;
  document.body.innerHTML = html;
  (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
  const fb = document.querySelector(".fb")!;
  const srv = [...document.querySelectorAll(".srv")];
  forget();
  await React.act(async () => boot(table));
  for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
  expect(errors).toEqual([]);
  // the fallback the server wrote is the node that is shown, and the rest was hydrated as it stood
  expect(document.querySelector(".fb")).toBe(fb);
  expect([...document.querySelectorAll(".srv")]).toEqual(srv);
  const like = document.querySelector("[data-like]")!;
  await click(like);
  expect(like.textContent).toBe("likes 2");
  await click(document.querySelector(".toggle"));
  expect(document.querySelectorAll(".fb, .srv, [data-like]").length).toBe(0);
  await click(document.querySelector(".toggle"));
  expect(document.querySelector(".fb")).toBe(fb);
  expect([...document.querySelectorAll(".srv")]).toEqual(srv);
  expect(errors).toEqual([]);
});

test("an error no error boundary catches leaves the page empty, as under plain React - the element a hydrated page is the content of, what the server components wrote included - and one an error boundary catches costs what that boundary holds and nothing else", async () => {
  const Page = () => h("div", { id: "root" }, h("main", null, h("em", null, "server text"), h(Catches, null, h("p", null, h(Boom, null))), h(Like, { start: 1 })));
  await load(Page);
  expect(errors).toEqual([]);
  await click(document.querySelector(".boom"));
  // caught: the fallback where the boundary stood, the rest of the page as it was and live
  expect(document.querySelector(".caught")!.textContent).toBe("caught");
  expect(document.querySelector("em")!.textContent).toBe("server text");
  await click(document.querySelector("[data-like]"));
  expect(document.querySelector("[data-like]")!.textContent).toBe("likes 2");
  // not caught
  const Bare = () => h("div", { id: "root" }, h("main", null, h("em", null, "server text"), h("p", null, h(Boom, null)), h(Like, { start: 1 })));
  await load(Bare);
  document.body.append(Object.assign(document.createElement("aside"), { id: "outside" }));
  // (under act React hands the error to whoever is acting; in a browser it reports it - e2e/boundaries-tree.e2e.ts)
  let said = "";
  try {
    await click(document.querySelector(".boom"));
  } catch (error) {
    said = String(error);
  }
  await React.act(async () => void (await Bun.sleep(5)));
  expect(document.getElementById("root")!.innerHTML).toBe("");
  // what is not the page's - an overlay borgo dev hangs on the body - stays, and React said the error
  expect(document.getElementById("outside")).not.toBeNull();
  expect([...errors, ...reported, said].join(" ")).toContain("boom");
});

// (in a browser, beside a page that hydrates whole: e2e/boundaries-tree.e2e.ts, error-page-*)
test("an error no error boundary of the app caught costs the page and not its layouts, as on a page that hydrates whole: thrown in the browser's first render or after a click, the page's ErrorBoundary export or the plain notice stands where the page stood, the layout's client components live on, and onClientError is told once", async () => {
  const told: string[] = [];
  const Layout = ({ children }: { children?: React.ReactNode }) => h("div", { id: "root" }, h("header", null, h(Like, { start: 1 })), h("main", null, children), h("footer", null, "foot"));
  const run = async (fallback: unknown, Bomb: React.FunctionComponent, then?: () => Promise<void>) => {
    told.length = 0;
    inPage = { fallback };
    arming = false;
    try {
      const { html, records } = serve(() => h(Layout, null, h(PageHolder, null, h("article", null, h("em", null, "server text"), h("p", null, h(Bomb, null)), h(Like, { start: 5 })))));
      expect(html).toMatch(/<main><!--~p\d+\.[^>]+-->.*<!--~\/[a-z]\d+\.\w+--><\/main>/);
      document.body.innerHTML = html;
      (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
      const header = document.querySelector("header")!;
      forget();
      arming = true;
      await React.act(async () => boot(table, undefined, makeRouteBoundary, (error) => void told.push(String(error))));
      for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
      await then?.();
      // the layout: its own nodes, and its client component answers
      expect(document.querySelector("header")).toBe(header);
      expect(document.querySelector("footer")!.textContent).toBe("foot");
      await click(header.querySelector("[data-like]"));
      expect(header.querySelector("[data-like]")!.textContent).toBe("likes 2");
      // the page: gone whole, the server's markup and the other client component of it included
      expect(document.querySelector("em")).toBeNull();
      expect(document.querySelectorAll("[data-like]").length).toBe(1);
      return document.querySelector("main")!.innerHTML.replace(/<!--.*?-->/g, "");
    } finally {
      inPage = undefined;
      arming = false;
    }
  };
  expect(await run(Failed, FirstBoom)).toBe('<section class="failed">failed: boom at first</section>');
  expect(told).toEqual(["Error: boom at first"]);
  expect(await run(undefined, FirstBoom)).toStartWith('<main role="alert" data-borgo-error=""><h1>This page stopped working</h1>');
  expect(told).toEqual(["Error: boom at first"]);
  expect(await run(Failed, Boom, () => click(document.querySelector(".boom")))).toBe('<section class="failed">failed: boom</section>');
  expect(told).toEqual(["Error: boom"]);
  // the page's holder is its record and nothing a visitor's data reaches: [-1, [the reference of the export]]
  inPage = { fallback: Failed };
  expect(serve(() => h(PageHolder, null, h(Like, { start: 1 }))).records[1]).toEqual([-1, [refs.get(Failed)]] as never);
  inPage = undefined;
  // where the layers are told of no page, the holder draws what it holds and writes nothing
  expect(serve(() => h(PageHolder, null, h("i", null, "x"))).html).toBe("<i>x</i>");
});

// ---- server children as elements (boundaryLayers, elements): what the page comparison in a browser
// (e2e/boundaries-tree.e2e.ts) does not hold - server components among the children, children not drawn, and
// what a visitor's data can and cannot become
describe("server children as elements", () => {
  const asElementsAt = async (depth: number, page: () => unknown) => {
    asElements = depth;
    try {
      return await load(page);
    } finally {
      asElements = 0;
    }
  };
  const plain = (html: string) => html.replace(/<!--[^>]*-->/g, "");

  test("a client component counts, names and wraps the children a server component handed it, server components among them drawn in their place, and the browser reads the same and keeps the server's nodes", async () => {
    const Row = ({ n }: { n: number }) => h("a", { href: "/r" + n }, "row " + n);
    const Rows = () => [1, 2].map((n) => h(Row, { key: n, n }));
    // (uses a hook: it is the renderer's to render, and one child to the component)
    const Hooked = () => h("s", { id: React.useId() }, "hooked");
    const Page = () => h("main", null, h(Reads, null, h("p", { className: "srv" }, h("b", null, "deep"), " markup"), "text", h(Row, { n: 0, key: "zero" }), h(Rows), h(Like, { start: 4 }), h(Hooked)));
    // what the component read on the server: the elements, and of the one that waits (the renderer's to render) one child
    const read = ["p#.0", "string:text", "a#.$zero", "a#.3:$1", "a#.3:$2", "Like#.4"];
    asElements = 1;
    kids = [];
    serve(Page);
    asElements = 0;
    expect(kids.slice(0, 6)).toEqual(read);
    expect(kids.length).toBe(7);
    kids = [];
    const { html, before } = await asElementsAt(1, Page);
    expect(plain(html).replace(/ (data-like|id)="[^"]*"/g, "")).toBe('<main><ol class="reads" data-count="7"><li><p class="srv"><b>deep</b> markup</p></li><li>text</li><li><a href="/r0">row 0</a></li><li><a href="/r1">row 1</a></li><li><a href="/r2">row 2</a></li><li><button>likes 4</button></li><li><s>hooked</s></li></ol></main>');
    expect(errors).toEqual([]);
    expect(reported).toEqual([]);
    expect(sameNodes(before)).toBe(true);
    expect(kids.slice(0, 6)).toEqual(read);
    expect(document.querySelector(".reads")!.getAttribute("data-count")).toBe("7");
    // the client component among them is live, as an element of its parent's tree
    await click(document.querySelector("[data-like]"));
    expect(document.querySelector("[data-like]")!.textContent).toBe("likes 5");
  });

  // everything a component can reach from an element, as text: types, keys, props
  const all = (node: unknown, out: { types: unknown[]; props: [string, unknown][]; texts: string[] } = { types: [], props: [], texts: [] }) => {
    if (Array.isArray(node)) for (const one of node) all(one, out);
    else if (React.isValidElement(node)) {
      const el = node as React.ReactElement<Record<string, unknown>>;
      out.types.push(el.type);
      if (el.key !== null) out.props.push(["key", el.key]);
      for (const name of Object.keys(el.props)) name === "children" ? all(el.props.children, out) : out.props.push([name, el.props[name]]);
    } else if (typeof node === "string") out.texts.push(node);
    return out;
  };

  test("beside a slot the server writes only what its nodes do not say - nothing for tags, classes and texts; a key, a prop that is no attribute, a number; and 0 where a server component the renderer must call stands in it", async () => {
    const Srv = () => h("s", null, "server");
    const record = (child: unknown) => {
      asElements = 1;
      try {
        return JSON.stringify((serve(() => h("main", null, h(Holds, null, child as React.ReactNode))).records[1] as unknown[])[3]);
      } finally {
        asElements = 0;
      }
    };
    // nothing beside the slot
    expect(record(h("ul", null, h("li", { className: "a", id: "i", "data-x": "1", "aria-label": "l" }, h("b", null, "x"), " and ", h("i", null, "y")), h("li", null, "two")))).toBe('[[["ul",0,0,[2,0]],"children"]]');
    // a key; a style; a number; a place that holds nothing; an href (which React may rewrite on its way out)
    expect(record(h("ul", null, h("li", { key: "k" }, "one"), h("li", null, "two")))).toBe('[[["ul",0,0,[2,0],[[0,[["li","k",0,[9]],1]]]],"children"]]');
    expect(record(h("p", null, h("b", { style: { color: "red" } }, "x")))).toBe('[[["p",0,0,[2,0],[["b",0,{"style":{"color":"red"}},[9]]]],"children"]]');
    expect(record(h("p", null, h("b", null, 1), h("i", null, "y")))).toBe('[[["p",0,0,[2,0],[[0,[["b",0,0,2],1]]]],"children"]]');
    expect(record(h("p", null, h("b", null, "x"), null))).toBe('[[["p",0,0,[2,0],[[0,[1,null]]]],"children"]]');
    expect(record(h("p", null, h("a", { href: "/x" }, "x")))).toBe('[[["p",0,0,[2,0],[["a",0,{"href":"/x"},[9]]]],"children"]]');
    // what the nodes are not as it was written: a first line break dropped, a tbody added
    expect(record(h("div", null, h("pre", null, "\nx")))).toBe('[[["div",0,0,[2,0],[["pre",0,0,"\\nx"]]],"children"]]');
    // an attribute on the list whose value a parser changes (\r\n, a NUL): written, the node's would differ
    expect(record(h("p", null, h("b", { title: "a\r\nb" }, "x")))).toBe('[[["p",0,0,[2,0],[["b",0,{"title":"a\\r\\nb"},[9]]]],"children"]]');
    expect(record(h("p", null, h("b", { "data-x": "a\0b" }, "x")))).toContain('{"data-x":"a\\u0000b"}');
    // ...and a text of that kind, or half a surrogate pair (U+FFFD once the page is bytes), in a text or a value:
    // written, never left to a node that would say something else or not be there (note 51, A-1)
    expect(record(h("p", null, h("b", null, "x"), "\0"))).toContain('[1,"\\u0000"]');
    expect(record(h("p", null, h("b", null, "x"), "a\rb"))).toContain('[1,"a\\rb"]');
    expect(record(h("p", null, h("b", null, "x"), "half \ud83d"))).toContain('[1,"half \\ud83d"]');
    expect(record(h("p", null, h("b", { title: "half \ud83d" }, "x")))).toContain('{"title":"half \\ud83d"}');
    expect(record(h("p", null, h("b", null, "x"), "whole \ud83d\ude00"))).toBe('[[["p",0,0,[2,0]],"children"]]');
    // a tag the browser never makes of a node is written, with what it holds left to the nodes
    expect(record(h("div", null, h("form", null, h("b", null, "x"))))).toBe('[[["div",0,0,[2,0],[["form",0,0,[9]]]],"children"]]');
    for (const tag of ["object", "embed", "base", "link"]) expect(record(h("div", null, h(tag)))).toBe(`[[["div",0,0,[2,0],[["${tag}"]]],"children"]]`);
    // (a tag React moves to the head - a meta, a title - among children the browser builds is React's to move
    // there: borgo's renderer hands the page to react-dom/server, as it does for one inside a client component)
    expect(() => record(h("div", null, h("meta")))).toThrow("hoisted");
    // a server component in it: not to be made of the nodes
    // (a server component in it is called first, and what it drew is what is written of: its nodes say all here)
    expect(record(h("p", null, h("b", null, "x"), h(Srv)))).toBe('[[["p",0,0,[2,0]],"children"]]');
    // (...but one that is the renderer's to call - it calls a hook: nothing can be written of the child)
    const SrvHook = () => h("s", { id: React.useId() }, "server");
    expect(record(h("p", null, h("b", null, "x"), h(SrvHook)))).toBe('[[["p",0,0,[2,0],0],"children"]]');
    // names every object has are props like any other, and never reach a prototype
    expect(record(h("p", null, h("b", { "data-ok": "1", ...JSON.parse('{"__proto__":"x"}') }, "x")))).not.toContain("__proto__");
  });

  test("made of nodes that something else changed before the entry ran: a node gives a tag, a listed attribute and a text and nothing more - never a component, a ref, a key, a function, a style or dangerouslySetInnerHTML the server did not write", async () => {
    const Page = () =>
      h("main", null, h(Holds, null, h("ul", null, h("li", { className: "plain" }, h("b", null, "x"), " text"), h("li", null, h("a", { href: "/safe", title: "t" }, "link"), h("span", { dangerouslySetInnerHTML: { __html: "<em>server</em>" } })), h("li", null, h(Like, { start: 1 })))));
    // what a script or an extension may have done to the document before the page's entry reads it
    const tamper = () => {
      const plain = document.querySelector("li.plain")!;
      for (const [name, value] of [["onclick", "alert(1)"], ["ref", "r"], ["key", "forged"], ["style", "color:red"], ["is", "x-evil"], ["dangerouslysetinnerhtml", "<img>"], ["children", "c"], ["__proto__", "p"], ["constructor", "c"], ["href", "javascript:alert(1)"], ["data-added", "seen"]] as const) plain.setAttribute(name, value);
      plain.querySelector("b")!.textContent = "changed";
      document.querySelector("a")!.setAttribute("href", "javascript:alert(2)");
      document.querySelector("span")!.innerHTML = "<img src=x onerror=alert(3)>";
    };
    asElements = 1;
    let loaded;
    try {
      loaded = await load(Page, null, tamper);
    } finally {
      asElements = 0;
    }
    const token = (globalThis as unknown as { __b: unknown[] }).__b[0] as string;
    const read = all(held!.props.children);
    // a type is a tag's name, or a client component the server recorded
    for (const type of read.types) expect(typeof type === "string" || type === Like).toBe(true);
    expect(read.types.filter((type) => typeof type !== "string")).toEqual([Like]);
    // no prop is a function or an object but the ones the server wrote, and none has a name that is not on the list
    const props = Object.fromEntries(read.props.map(([name, value]) => [name, JSON.stringify(value)]));
    expect(props).toEqual({ className: '"plain"', "data-added": '"seen"', href: '"/safe"', title: '"t"', dangerouslySetInnerHTML: '{"__html":"\u003cem>server\u003c/em>"}'.replace("\\u003c", "<"), start: "1" });
    for (const [, value] of read.props) expect(typeof value).not.toBe("function");
    // what a changed document does change: the texts, the tags, the listed attributes - what it already showed
    expect(read.texts).toEqual(["changed", " text", "link"]);
    // ...and the same elements every time
    expect(held!.props.children).toBe(held!.props.children);
    void loaded;
    void token;
    // A tag that does something by being there is never made of a node; and where the nodes are not the ones the
    // server wrote beside them - one more, one less, another tag - nothing is paired with anything: the component
    // is handed the slot: markup it draws and does not read
    const changes: [string, () => void][] = [
      ["a script among the nodes", () => document.querySelector("li.plain")!.append(document.createElement("script"))],
      ["a style", () => document.querySelector("li.plain b")!.append(document.createElement("style"))],
      ["a form, an iframe, a base, a meta, a link, an object, an embed", () => document.querySelector("li.plain")!.insertAdjacentHTML("beforeend", "<form></form><iframe></iframe><base><meta><link><object></object><embed>")],
      ["an element before the one a prop was written for", () => document.querySelector("a")!.before(document.createElement("a"))],
      ["the element a prop was written for gone", () => document.querySelector("a")!.remove()],
      ["another tag in its place", () => document.querySelector("a")!.replaceWith(document.createElement("b"))],
      ["one element more at the end", () => document.querySelector("ul")!.lastElementChild!.after(document.createElement("li"))],
    ];
    for (const [said, change] of changes) {
      asElements = 1;
      try {
        await load(Page, null, change);
      } finally {
        asElements = 0;
      }
      const got = all(held!.props.children);
      expect(got.types.filter((type) => typeof type === "string"), said).toEqual([]);
      expect(got.types.length, said).toBe(1);
      expect(got.props.map(([name]) => name), said).toEqual(["k"]);
    }
  });

  test("an element whose one child is nothing - null, false, undefined, 0, an empty text, true - at the first level and below it, is that element in the browser, and every client component of the page is live", async () => {
    for (const nothing of [null, false, undefined, 0, "", true]) {
      for (const deep of [false, true]) {
        const inner = h("div", { className: "x" }, nothing as React.ReactNode);
        const { before } = await asElementsAt(1, () => h("main", null, h(Holds, null, deep ? h("section", null, inner) : inner), h(Like, { start: 1 })));
        const said = `${String(nothing) || '""'}${deep ? ", below" : ""}`;
        expect(errors, said).toEqual([]);
        expect(sameNodes(before), said).toBe(true);
        const child = deep ? (held!.props.children as React.ReactElement<{ children?: React.ReactNode }>) : held!;
        expect(child.props.children, said).toBe(nothing as never);
        await click(document.querySelector("[data-like]"));
        expect(document.querySelector("[data-like]")!.textContent, said).toBe("likes 2");
      }
    }
  });

  test("a record the runtime cannot read costs its own boundary, which stays the server's markup, and is said once: the boundaries before and after it are live", async () => {
    const Page = () => h("main", null, h(Like, { start: 1 }), h(Holds, null, h("div", { className: "x" }, h("b", null, "kept"))), h(Like, { start: 5 }));
    asElements = 1;
    let loaded;
    try {
      // (what no server writes: a client component with no reference)
      loaded = await load(Page, (records) => void ((records[2] as unknown[])[3] = [[["div", 0, 0, [3]], "children"]]));
    } finally {
      asElements = 0;
    }
    expect(sameNodes(loaded.before)).toBe(true);
    expect(document.querySelector(".holds b")!.textContent).toBe("kept");
    const likes = [...document.querySelectorAll("[data-like]")];
    for (const like of likes) await click(like);
    expect(likes.map((like) => like.textContent)).toEqual(["likes 2", "likes 6"]);
    expect(reported.length).toBe(1);
  });

  test("a component that looks into its children at every level costs the server a walk of the tree, not one walk per level: every element is read a bounded number of times", () => {
    // (counted, not timed: a prop of each element that says when it is read)
    let reads = 0;
    const counted = () => ({ style: Object.defineProperty({}, "color", { enumerable: true, get: () => (reads++, "red") }) });
    const walked = (tree: React.ReactNode, elements: number) => {
      reads = 0;
      asElements = 1;
      try {
        serve(() => h("main", null, h(Walks, null, tree)));
      } finally {
        asElements = 0;
      }
      return reads / elements;
    };
    // a chain of 1600: what was 2.3 s of one request's time
    let chain: React.ReactElement = h("i", { key: "k", ...counted() }, 1);
    for (let i = 0; i < 1600; i++) chain = h("div", { key: "k" + i, ...counted() }, chain, h("b", null, 2));
    expect(walked(chain, 1601)).toBeLessThan(6);
    // 200 levels, 100 keyed leaves at each
    let wide: React.ReactElement = h("i", null, "x");
    for (let i = 0; i < 200; i++) wide = h("div", counted(), wide, ...Array.from({ length: 100 }, (_, j) => h("b", { key: j, ...counted() }, j)));
    expect(walked(wide, 200 * 101)).toBeLessThan(6);
  });

  test("a child that is not ready when it is asked for - a static segment of the server build whose JSX is still loading - is waited for, and is then the same element it is on every later request", async () => {
    let ready = false;
    let release = () => {};
    let waiting: Promise<void> | undefined;
    let calls = 0;
    // (as StaticHtml of static-runtime.js: throws the promise of its module until that has loaded)
    const Segment = () => {
      calls++;
      if (!ready) throw (waiting ??= new Promise<void>((r) => (release = r)).then(() => void (ready = true)));
      return h("a", { href: "/s" }, "segment");
    };
    const Page = () => h("main", null, h(Reads, null, h(Segment), h("i", null, "after")));
    asElements = 1;
    try {
      const first = await serveLate(Page, () => release());
      expect(plain(first.html)).toContain('<ol class="reads" data-count="2"><li><a href="/s">segment</a></li><li><i>after</i></li></ol>');
      expect(JSON.stringify(first.records[1])).toBe('[11,0,0,[[[0,[["a",0,{"href":"/s"},"segment"],["i",0,0,"after"]]],"children"]]]');
      expect(first.records.length).toBe(2);
      expect(calls).toBe(2);
      const second = serve(Page);
      expect(JSON.stringify(second.records[1])).toBe(JSON.stringify(first.records[1]));
    } finally {
      asElements = 0;
    }
  });

  test("a component that never touches the children it was given is said, also where nothing of them is markup in a template: a text in a tag is in the script, sent, and the notice is the same", async () => {
    const Page = (allowed: boolean) => () => h("main", null, h(Gate, { allowed }, h("p", { className: "secret" }, "SENT-ALL-THE-SAME")));
    const shut = await asElementsAt(1, Page(false));
    expect(undrawn).toEqual(["Gate"]);
    expect(JSON.stringify(shut.records)).toContain("SENT-ALL-THE-SAME");
    expect(shut.html).not.toContain("SENT-ALL-THE-SAME");
    // one template that holds nothing, where the renderer writes what was not drawn
    expect(shut.html.match(/<!--~l\d+\.[a-z0-9]+--><template data-b=~l\d+\.[a-z0-9]+><\/template>/g)!.length).toBe(1);
    expect(errors).toEqual([]);
    await click(document.querySelector(".unlock"));
    expect(document.querySelector(".secret")!.textContent).toBe("SENT-ALL-THE-SAME");
    const open = await asElementsAt(1, Page(true));
    expect(undrawn).toEqual([]);
    expect(open.html).not.toContain("<template");
    expect(errors).toEqual([]);
  });

  test("children the component does not draw are sent as they were - what is markup in a template, what is text in the record - and are shown by a click; <OnlyIfDrawn> still sends nothing", async () => {
    const Page = () => h("main", null, h(Later, null, h("p", { className: "kept" }, h("b", null, "markup")), h("q", null, "text only")), h(Gate, { allowed: false }, h(OnlyIfDrawn, null, h("p", { className: "secret" }, h("b", null, "API_KEY")))));
    const { html, records } = await asElementsAt(1, Page);
    expect(html).toMatch(/<template data-b=[^>]+><b>markup<\/b><\/template>/);
    expect(JSON.stringify(records)).toContain("text only");
    expect(html + JSON.stringify(records)).not.toContain("API_KEY");
    expect(undrawn).toEqual(["Later"]);
    expect(errors).toEqual([]);
    await click(document.querySelector(".open"));
    expect(plain(document.querySelector(".later")!.innerHTML).replace("<template></template>", "")).toBe('<button class="open">open</button><p class="kept"><b>markup</b></p><q>text only</q>');
  });

  test("a visitor's data among them is text in the browser: no element, no script, no boundary comes of markup, of a marker of this very render or of a list that looks like a description", async () => {
    let token = "";
    const Page = () => {
      const marker = `<!--~b1.${token}--><u class="forged">x</u><!--~/-->`;
      const bad = `</script><script>window.pwned = 1</script><img src=x onerror="window.pwned = 1">${marker}`;
      return h("main", null, h(Reads, null, h("a", { title: bad, "data-x": bad, className: "one" }, bad), h("p", { className: "two" }, ["script", 0, "//evil.example/x.js"] as never, [3, 0, 0] as never, [2, 0] as never), h("i", { className: "three", key: bad }, bad, bad)), h(Like, { start: 1 }));
    };
    // (the token of a render is not known before it: served once to read it, then a page is written against a
    // token of its own that the next render is given)
    const realRandom = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = ((a: Uint8Array) => a.fill(37)) as never;
    token = "11111111";
    try {
      const { html, before, records } = await asElementsAt(Infinity, Page);
      expect(records[0]).toBe(token);
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<u");
      expect(errors).toEqual([]);
      expect(reported).toEqual([]);
      expect(sameNodes(before)).toBe(true);
      expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
      expect(document.querySelectorAll("script, img, u, .forged").length).toBe(0);
      const one = document.querySelector("a.one")!;
      expect(one.textContent).toContain(`<!--~b1.${token}-->`);
      expect(one.getAttribute("title")).toBe(one.textContent);
      expect(document.querySelector("p.two")!.textContent).toBe("script0//evil.example/x.js30020");
      expect(document.querySelector("p.two")!.children.length).toBe(0);
      expect(document.querySelectorAll(".reads > li").length).toBe(3);
      // the page's real boundaries are where they were, and live
      await click(document.querySelector("[data-like]"));
      expect(document.querySelectorAll("[data-like]").length).toBe(1);
      expect(document.querySelector("[data-like]")!.textContent).toBe("likes 2");
    } finally {
      crypto.getRandomValues = realRandom as never;
    }
  });
});

test("a tag the renderer would not write is no document at all: a child that crossed as an element with such a tag is the page's error, before anything of it is sent", () => {
  asElements = 1;
  try {
    for (const tag of ["img src=x onerror=alert(1)", "a><script", "p/", ""]) {
      let failed: unknown;
      try {
        serve(() => h("main", null, h(Reads, null, h(tag, null, "x"))));
      } catch (error) {
        failed = error;
      }
      expect([tag, failed instanceof Error]).toEqual([tag, true]);
    }
  } finally {
    asElements = 0;
  }
});

// A server component among the children is called by what describes it, and - where it is the renderer's to render
// after all - would be called by the renderer again. React calls a component once in a render: what a call did
// (a query started, a counter, a log line) must not happen twice
describe("a server component among the children is called as often as React would call it", () => {
  beforeEach(() => void (asElements = 1));
  afterEach(() => void (asElements = 0));

  test("once where it draws; once where it returns a promise, whose value the renderer waits for; once where it throws, and the error is its own; and one that calls a hook is known after its first render, and called once from then on", async () => {
    const calls = { plain: 0, hook: 0, beforeHook: 0, promised: 0, fails: 0 };
    function Plain() {
      calls.plain++;
      return h("b", null, "plain");
    }
    function Hook() {
      calls.beforeHook++;
      const id = React.useId();
      calls.hook++;
      return h("i", { id }, "hook");
    }
    function Promised() {
      calls.promised++;
      return Promise.resolve(h("u", null, "promised"));
    }
    function Fails(): never {
      calls.fails++;
      throw new Error("fails once");
    }
    const page = () => h("main", null, h(Reads, null, h(Plain), h(Hook), h(Promised as never)));
    const first = await serveLate(page, () => {});
    expect(first.html).toContain("<b>plain</b>");
    expect(first.html).toContain("promised</u>");
    expect(first.html).toContain("hook</i>");
    // (the first render of a process meets the hook to know of it: what stands before the hook ran twice, once)
    expect(calls).toEqual({ plain: 1, hook: 1, beforeHook: 2, promised: 1, fails: 0 });
    await serveLate(page, () => {});
    expect(calls).toEqual({ plain: 2, hook: 2, beforeHook: 3, promised: 2, fails: 0 });

    const seen: unknown[] = [];
    let thrown: unknown;
    try {
      const r = engine.renderToHtml(h("main", null, h(Reads, null, h(Fails))), { onError: (e: unknown) => void seen.push(e), noClient: true, layers: layersFor([]) });
      if (typeof r !== "string") await r;
    } catch (e) {
      thrown = e;
    }
    expect(calls.fails).toBe(1);
    expect(String((seen[0] ?? thrown) as Error)).toContain("fails once");
  });

  test("where the client component suspends before it draws them and is rendered again: as often as react-dom/server calls it, once", async () => {
    const calls = { plain: 0 };
    function Plain() {
      calls.plain++;
      return h("b", null, "plain");
    }
    const page = () => h("main", null, h(Slow, null, h(Plain), h("i", null, "x")));
    const { renderToReadableStream } = await import("react-dom/server");
    // react-dom/server, the page as one tree
    let release = (_: string) => {};
    waited = new Promise<string>((r) => (release = r));
    const stream = renderToReadableStream(page() as React.ReactNode);
    await Bun.sleep(5);
    release("late");
    const theirs = await new native.Response(await stream).text();
    expect(theirs).toContain("<u>late</u>");
    const react = calls.plain;
    expect(react).toBe(1);
    // borgo's renderer
    calls.plain = 0;
    waited = new Promise<string>((r) => (release = r));
    const ours = await serveLate(page, () => release("late"));
    waited = null;
    expect(ours.html).toContain("<u>late</u>");
    expect(ours.html).toContain("<b>plain</b>");
    expect(calls.plain).toBe(react);

    // ...and under a Suspense, where the first part of the page leaves without it
    const held = () => h("main", null, h(React.Suspense, { fallback: h("em", null, "wait") }, h(Slow, null, h(Plain), h("i", null, "x"))));
    calls.plain = 0;
    waited = new Promise<string>((r) => (release = r));
    const late = renderToReadableStream(held() as React.ReactNode);
    await Bun.sleep(5);
    release("late");
    expect(await new native.Response(await late).text()).toContain("<u>late</u>");
    const reactHeld = calls.plain;
    calls.plain = 0;
    waited = new Promise<string>((r) => (release = r));
    const oursHeld = await serveLate(held, () => release("late"));
    waited = null;
    expect(oursHeld.html).toContain("<b>plain</b>");
    expect({ react: reactHeld, borgo: calls.plain }).toEqual({ react: 1, borgo: 1 });
  });
});

// Security review 4, B4-4 and B4-5: a record somebody changed. A reference is a place of the page's table and
// never a name every list answers to; a number by its name is one of three names; a kind nobody writes is refused
test("a record that names what the table does not hold itself, a number by another name, or a kind nobody writes, costs that boundary and makes nothing", async () => {
  const Page = () => h("main", null, h(Card, { title: "t" }, h(Like, { start: 1 }), h(Like, { start: 2 })));
  for (const [what, change] of [
    ["a reference that is a name of every list", (r: unknown[][]) => void (r[2] = ["constructor"])],
    ["a reference into a member that is no table", (r: unknown[][]) => void (r[2] = [["constructor", "name"]])],
    ["a number by a name that is none of the three", (r: unknown[][]) => void (r[2] = [r[2]![0], 0, 0, [[[12, "0x41"], "children"]]])],
    ["a kind nobody writes", (r: unknown[][]) => void (r[2] = [r[2]![0], 0, 0, [[[99, ["x"]], "children"]]])],
  ] as [string, (r: unknown[][]) => void][]) {
    const { html, records } = serve(Page);
    errors.length = 0;
    document.body.innerHTML = html;
    const broken = JSON.parse(JSON.stringify(records));
    change(broken);
    (globalThis as { __b?: unknown }).__b = broken;
    forget();
    await React.act(async () => boot(table));
    for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
    const [dead, live] = [...document.querySelectorAll("[data-like]")];
    // the changed boundary stays the server's markup: nothing was made of the record
    expect([what, dead!.textContent]).toEqual([what, "likes 1"]);
    await click(dead!);
    expect([what, dead!.textContent]).toEqual([what, "likes 1"]);
    await click(live!);
    expect([what, live!.textContent]).toEqual([what, "likes 3"]);
  }
});

describe("what is not written because the place says it", () => {
  const elements = async (page: () => unknown) => {
    asElements = 1;
    try {
      return await load(page);
    } finally {
      asElements = 0;
    }
  };

  test("a server child that is all its element holds has its two comments like any other, each with its number: nothing ends where an element ends, and what stands in it is live and the component's to take away and put back", async () => {
    likes = 0;
    const Page = () => h("main", null,
      h(Disclosure, { label: "one" }, h("p", null, h("b", null, "inside"), h(Like, { start: 1 })), h("p", null, h(Like, { start: 5 }), " after")));
    const { html } = await elements(Page);
    // (each says its own number, the one that closes too: security review, note 53, F-1)
    const opened = html.match(/<!--~[se]\d*\.\w+-->/g)!.map((c) => c.slice(5, c.indexOf(".")));
    expect(opened.length).toBe(2);
    for (const k of opened) expect(k).toMatch(/^s\d+$/);
    expect(html.match(/<!--~\/s\d+\.\w+-->/g)!.map((c) => c.slice(6, c.indexOf(".")))).toEqual(opened);
    expect(html).toMatch(/<\/button><!--~\/[be]\d+\.\w+--><!--~\/s\d+\.\w+--><\/p>/);
    expect(html).toMatch(/ after<!--~\/s\d+\.\w+--><\/p>/);
    expect(errors).toEqual([]);
    const [first, second] = [...document.querySelectorAll("[data-like]")];
    await click(first!);
    await click(second!);
    expect([first!.textContent, second!.textContent, likes]).toEqual(["likes 2", "likes 6", 2]);
    await click(document.querySelector("section > button"));
    expect(document.querySelector('[role="region"]')).toBeNull();
    await click(document.querySelector("section > button"));
    expect(document.querySelector('[role="region"] p b')!.textContent).toBe("inside");
    expect(errors).toEqual([]);
  });

  test("the number of a slot that follows the one before it in a list is not in the script - the record is one piece, and the server's - and is in the document on every comment: every row is live, also in a list whose rows were looked into", async () => {
    likes = 0;
    const rows = (n: number) => Array.from({ length: n }, (_, i) => h("li", { key: "k" + i }, h(Like, { start: i }), " row"));
    const Page = () => h("main", null, h(Card, { title: "rows" }, rows(6)), h(Walks, null, rows(3)));
    const { records, html } = await elements(Page);
    // (in the document every comment says its number, and the one that closes says the same: nothing is counted)
    const opened = html.match(/<!--~[se]\d*\./g)!;
    expect(opened.length).toBeGreaterThanOrEqual(6);
    for (const c of opened) expect(c).toMatch(/~s\d+\.$/);
    expect(html.match(/<!--~\/s\d+\./g)!.map((c) => c.replace("/", ""))).toEqual(opened);
    const written = scriptJson(records);
    // six rows: the first slot said, five that follow it - the second written with [2], the four after it as the
    // row before them ([13]: what follows is the same again)
    expect((written.match(/,\[2\]/g) ?? []).length + (written.match(/\[13[,\]]/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(errors).toEqual([]);
    const all = [...document.querySelectorAll("[data-like]")];
    expect(all.length).toBe(9);
    for (const one of all) await click(one);
    expect(likes).toBe(9);
    expect(all.map((b) => b.textContent)).toEqual(all.map((_, i) => "likes " + ((i < 6 ? i : i - 6) + 1)));
  });
  test("a slot comment with no number is no marker, wherever it stands - right after the end of the slot one less too: nothing is made of it, and no row gets another row's number", async () => {
    likes = 0;
    const rows = (n: number) => Array.from({ length: n }, (_, i) => h("li", { key: "k" + i }, h(Like, { start: i * 10 }), " row"));
    const Page = () => h("main", null, h(Card, { title: "rows" }, rows(3)));
    asElements = 1;
    const { html, records } = serve(Page);
    asElements = 0;
    const token = (records[0] as string);
    // (what the runtime counted on until note 53: the second and third rows' comments without their numbers)
    const at = html.indexOf("</li>") + 5;
    expect(html.slice(at, at + 11)).toMatch(/^<li><!--~s\d/);
    const changed = html.slice(0, at) + html.slice(at).replace(/<!--~(\/?)s\d+\./g, "<!--~$1s.");
    errors.length = 0;
    document.body.innerHTML = changed;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
    forget();
    await React.act(async () => boot(table));
    for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
    const all = [...document.querySelectorAll("[data-like]")];
    for (const one of all) await click(one);
    // the second and third rows' slots are no slots: the Card cannot be given its rows, is left where it stands
    // with what stands in it, and each is said. None was given another row's number
    expect(all.map((b) => b.textContent)).toEqual(["likes 0", "likes 10", "likes 20"]);
    expect(likes).toBe(0);
    expect(errors.flatMap((line) => String(line).split("\n\n")).filter((line) => line.includes("the browser moved nodes")).length).toBe(4);
  });
});

// A list of rows of one shape repeats, row after row, what the server knows is the same: the tag, the props, what
// stands beside the slot - and often the row's own key again, in a link. The record says a row is the one before
// it with this key in place of that one's ([13, key]; [13]: the same). The value is the record's, never the node's
describe("a row that is the row before it under another key is written as that", () => {
  const Row = ({ k, i }: { k: string; i: number }) => h("p", { className: "row" }, h("b", null, i), " row ", h("a", { href: "/r/" + k + "?from=" + k, target: "_blank", rel: "noopener" }, "open ", k));
  const keys = ["751764", "166333", "465938", "201571", "888640"];
  for (const [said, page] of [
    ["rows directly among the children", () => h("main", null, h(Holds, null, h(React.Fragment, null, keys.map((k, i) => h(Row, { key: k, k, i })))))],
    ["rows inside an element", () => h("main", null, h(Holds, null, h("div", null, keys.map((k, i) => h(Row, { key: k, k, i })))))],
  ] as const)
    test(`${said}: the key and the link are written once per row, and every row has its own in the browser`, async () => {
      asElements = 1;
      let loaded;
      try {
        loaded = await load(page);
      } finally {
        asElements = 0;
      }
      expect(errors).toEqual([]);
      const script = JSON.stringify(loaded.records);
      // (the first row is written out, and the second where its slot is said by [2]: from the third on, the key once)
      for (const k of keys.slice(2)) expect(script.split(k).length - 1, k).toBe(1);
      expect(script).toContain("[13,");
      const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
      expect(links).toEqual(keys.map((k) => "/r/" + k + "?from=" + k));
      // what the component is handed: every row its key, every link its own href, from the record
      const seen: string[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk);
        const e = v as React.ReactElement<{ href?: string; children?: unknown }> | null;
        if (!e || typeof e !== "object" || !("props" in e)) return;
        if (e.type === "a") seen.push(e.key + "|" + e.props.href);
        if (e.type === "p") seen.push("p:" + e.key);
        walk(e.props.children);
      };
      walk(held!.props.children);
      expect(seen.filter((x) => x.startsWith("p:"))).toEqual(keys.map((k) => "p:" + k));
      expect(seen.filter((x) => !x.startsWith("p:"))).toEqual(keys.map((k) => "null|/r/" + k + "?from=" + k));
    });

  test("a key that is part of another text of the row, or of the row before, is replaced only where the server saw that it gives this row", async () => {
    // keys "1" and "11": "1" is in the class, in the number and in the other key - what is written must read back as written
    const Odd = ({ k }: { k: string }) => h("p", { className: "c1" }, h("a", { href: "/1/" + k, title: "t" + k }, "x"));
    asElements = 1;
    try {
      await load(() => h("main", null, h(Holds, null, h(React.Fragment, null, ["1", "11", "1x", "2"].map((k) => h(Odd, { key: k, k }))))));
    } finally {
      asElements = 0;
    }
    expect(errors).toEqual([]);
    const rows = held!.props.children as unknown as React.ReactElement<{ className: string; children: React.ReactElement<{ href: string; title: string }> }>[];
    expect(rows.map((r) => [r.key, r.props.className, r.props.children.props.href, r.props.children.props.title].join(" "))).toEqual(["1 c1 /1/1 t1", "11 c1 /1/11 t11", "1x c1 /1/1x t1x", "2 c1 /1/2 t2"]);
  });
});

// A kept child - a server component that calls a hook, a class, what stands under a server Suspense - is markup
// React places and the client component cannot read: under React's server components it would be the elements
// the component drew. That is the one difference, and the one who writes the page is told when it bites: in
// development, when a client component reads a prop of what stands for a kept child, one line says who read
// which child, why it is kept and what to do. A production server writes nothing of it, and a production entry
// holds nothing of it (boundaries-budget.test.ts)
describe("a client component that reads a kept child is told so in development", () => {
  const Hooks = () => h("p", { className: "hooked", title: React.useId() }, "hook");
  class Classy extends React.Component { render() { return h("p", { className: "classy" }, "class"); } }
  function Peeks({ children }: { children?: React.ReactNode }) {
    const titles = React.Children.map(children, (c) => (React.isValidElement(c) ? String((c.props as { className?: string }).className) : "")) ?? [];
    return h("div", { className: "peeks", "data-read": titles.join(",") }, children);
  }
  function Draws({ children }: { children?: React.ReactNode }) {
    return h("div", { className: "draws" }, React.Children.count(children), children);
  }
  table.push(Peeks, Draws);
  const more = referenceTable(table);
  for (const c of [Peeks, Draws]) refs.set(c, more.get(c)!);
  const warned: string[] = [];
  const run = async (page: () => unknown, why = true) => {
    const was = console.warn;
    warned.length = 0;
    console.warn = (...a: unknown[]) => void warned.push(a.join(" "));
    asElements = 1;
    sayWhy = why;
    try {
      return await load(page);
    } finally {
      console.warn = was;
      asElements = 0;
      sayWhy = false;
    }
  };
  test("a server component that calls a hook: the line names the reader, the child, the cause and the way out - once", async () => {
    await run(() => h("main", null, h(Peeks, null, h(Hooks), h(Hooks))));
    expect(errors).toEqual([]);
    const lines = warned.filter((l) => l.includes("<Hooks>"));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("<Peeks>");
    expect(lines[0]).toContain("calls a hook");
    expect(lines[0]).toContain("client component");
    // and the page is what it was: the kept children are drawn
    expect(document.querySelectorAll(".peeks .hooked").length).toBe(2);
  });
  test("a class: with its cause", async () => {
    await run(() => h("main", null, h(Peeks, null, h(Classy))));
    expect(errors).toEqual([]);
    expect(warned.find((l) => l.includes("<Classy>"))).toContain("is a class");
  });
  test("what an element of the page holds, where it holds a kept child: the element is read, and reading below it is told", async () => {
    function Below({ children }: { children?: React.ReactNode }) {
      const one = React.Children.only(children) as React.ReactElement<{ className: string; children: React.ReactElement<{ className?: string }> }>;
      return h("div", { className: "below", "data-outer": one.props.className, "data-inner": String(one.props.children.props.className) }, children);
    }
    table.push(Below);
    refs.set(Below, referenceTable(table).get(Below)!);
    // (first on a server that was not asked why: what the component read on the server is what it reads in the
    // browser - the one element that stands for the kept child, never an element made of its nodes)
    await run(() => h("main", null, h(Below, null, h("section", { className: "outer" }, h(Hooks)))), false);
    expect(errors).toEqual([]);
    expect(document.querySelector(".below")!.getAttribute("data-inner")).toBe("undefined");
    await run(() => h("main", null, h(Below, null, h("section", { className: "outer" }, h(Hooks)))));
    expect(errors).toEqual([]);
    expect(document.querySelector(".below")!.getAttribute("data-outer")).toBe("outer");
    expect(warned.length).toBe(1);
    // (the component read below the element on the server, so what is written is the kept child itself)
    expect(warned[0]).toContain("<Below> read the props of <Hooks>");
    expect(document.querySelectorAll(".below .outer .hooked").length).toBe(1);
  });
  test("a client component that only draws and counts its kept children is told nothing", async () => {
    await run(() => h("main", null, h(Draws, null, h(Hooks), h(Classy))));
    expect(errors).toEqual([]);
    expect(warned).toEqual([]);
    expect(document.querySelectorAll(".draws .hooked, .draws .classy").length).toBe(2);
  });
  test("a server that is not asked for it writes nothing of it: the record of a kept child is its slot and no more", async () => {
    const { records } = await run(() => h("main", null, h(Peeks, null, h(Hooks))), false);
    expect(warned).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("Hooks");
    expect(JSON.stringify(records)).not.toContain("hook");
  });
});

// What the page's script may hold is not without end: Chromium refuses a script whose literal nests 988 levels
// deep (Firefox near there), and the records are one literal - a script that is refused is every client component
// of the page dead. So what is written of server children stops well before: below 100 levels of elements a child
// is kept - markup, drawn whole - whether the component looked that deep or a link stands that deep
describe("server children nested deeper than a script may hold are kept from there on, and the page lives", () => {
  const nesting = (json: string) => {
    let depth = 0;
    let max = 0;
    let inString = false;
    for (let i = 0; i < json.length; i++) {
      const c = json[i];
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "[" || c === "{") max = Math.max(max, ++depth);
      else if (c === "]" || c === "}") depth--;
    }
    return max;
  };
  const tower = (levels: number, bottom: React.ReactNode): React.ReactNode => (levels ? h("div", null, tower(levels - 1, bottom)) : bottom);
  for (const [said, Around] of [["only drawn", Holds], ["looked into at every level", Walks]] as const)
    test(`400 levels of elements with a link at the bottom, ${said}: the script nests less than 400 deep, and the link is in the page with its href`, async () => {
      asElements = 1;
      let loaded;
      try {
        loaded = await load(() => h("main", null, h(Around as React.FC<{ children?: React.ReactNode }>, null, tower(400, h("a", { href: "/deep", className: "bottom" }, "deep")))));
      } finally {
        asElements = 0;
      }
      expect(errors).toEqual([]);
      expect(nesting(scriptJson(loaded.records))).toBeLessThan(400);
      expect(document.querySelector("a.bottom")!.getAttribute("href")).toBe("/deep");
      expect(document.querySelectorAll("main div").length).toBeGreaterThanOrEqual(400);
    });
});

// S4-2. A text that is all an element holds was written in the element's description, whatever its length: a
// paragraph a client component is handed stood in the page twice, once as markup and once in the script (1 MB of
// text: 1 MB of script). A text is what a node says: past a few characters it is written once, in the markup, and
// the browser reads it there. A short one stays where it was (the comment that marks a slot is longer than it),
// and so does the text of an element whose node is not what was written (a textarea, a pre, a title)
describe("a long text that is all an element holds is written once", () => {
  const long = "A paragraph of the page, long enough that writing it twice is a waste: " + "word ".repeat(40);
  const once = async (page: () => unknown) => {
    asElements = 1;
    try {
      return await load(page);
    } finally {
      asElements = 0;
    }
  };
  test("in the markup and not in the script, and the component reads the same text", async () => {
    const { records, html } = await once(() => h("main", null, h(Holds, null, h("p", { className: "prose" }, long))));
    expect(errors).toEqual([]);
    expect(html.split("long enough that writing it twice").length - 1).toBe(1);
    expect(scriptJson(records)).not.toContain("long enough");
    expect(held!.type).toBe("p");
    expect(held!.props.children).toBe(long);
    expect(document.querySelector("p.prose")!.textContent).toBe(long);
  });
  test("a text and a number, long together: once, and read as a text and a number", async () => {
    const { records } = await once(() => h("main", null, h(Holds, null, h("p", null, long, 42))));
    expect(errors).toEqual([]);
    expect(scriptJson(records)).not.toContain("long enough");
    expect(held!.props.children).toEqual([long, 42]);
  });
  test("a short text is written as it was, and a long one in a pre too", async () => {
    const short = await once(() => h("main", null, h(Holds, null, h("p", null, "short"))));
    expect(scriptJson(short.records)).toContain('"short"');
    expect(short.html).not.toContain("<!--~s");
    for (const tag of ["pre"]) {
      const kept = await once(() => h("main", null, h(Holds, null, h(tag, null, long))));
      expect(errors).toEqual([]);
      expect(scriptJson(kept.records), tag).toContain("long enough");
      expect(held!.props.children).toBe(long);
    }
  });
});

// THE GUARD AGAINST AN ERROR WITHOUT END. What is shown in a failed page's stead is put where the page stood, and
// what stood there is taken away with its first node (Fallen). Taking away can fail - a node something else moved
// or removed first - and an error thrown from there would be the page's boundary's own again: caught, the notice
// drawn again, the taking away failing again. So it is caught where it happens, said once, and the notice is
// placed all the same
test("taking the failed page's nodes away fails: it is said once, the notice stands where the page stood, and nothing goes round", async () => {
  const Layout = ({ children }: { children?: React.ReactNode }) => h("div", { id: "root" }, h("header", null, h(Like, { start: 1 })), h("main", null, children));
  inPage = { fallback: undefined };
  const told: string[] = [];
  const removeChild = Node.prototype.removeChild;
  let failing = 0;
  let calls = 0;
  try {
    const { html, records } = serve(() => h(Layout, null, h(PageHolder, null, h("article", null, h("em", null, "server text"), h("p", null, h(Boom, null))))));
    document.body.innerHTML = html;
    (globalThis as { __b?: unknown }).__b = (0, eval)(`(${scriptJson(records)})`);
    forget();
    reported.length = 0;
    await React.act(async () => boot(table, undefined, makeRouteBoundary, (error) => void told.push(String(error))));
    for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
    // the page's own element cannot be taken away, as often as it is tried (what React itself removes - the
    // component that threw - goes as ever)
    Node.prototype.removeChild = function <T extends Node>(this: Node, n: T): T {
      if (failing && (n as unknown as Element).localName === "article") {
        calls++;
        throw new Error("taking away failed");
      }
      return removeChild.call(this, n) as T;
    };
    failing = 1;
    await click(document.querySelector(".boom"));
    for (let i = 0; i < 4; i++) await React.act(async () => void (await Bun.sleep(1)));
    failing = 0;
    // said once, however often it failed; the app is told of the page's error and of nothing else
    expect(reported.filter((line) => line.includes("taking away failed")).length).toBe(1);
    expect(told).toEqual(["Error: boom"]);
    expect(calls).toBeLessThan(50);
    // the layout lives
    await click(document.querySelector("header [data-like]"));
    expect(document.querySelector("header [data-like]")!.textContent).toBe("likes 2");
    // and the notice is in the page
    expect(document.querySelector("main [data-borgo-error]")).not.toBeNull();
  } finally {
    Node.prototype.removeChild = removeChild;
    inPage = undefined;
  }
});

// THE URL CLAUSE, by a test (it was by reading): no element the browser builds of the document's nodes carries a
// URL-bearing prop the page's record did not hold. The document is changed before the entry runs, as something
// with the DOM in its hands would change it - an attribute rewritten, an attribute added, a link added, a link
// swapped for another element, the numbers of two slots exchanged - and every href, src, action, formAction,
// xlinkHref, srcSet, poster, data, ping and style of every element the component is then handed is one the
// server wrote in the script. What the DOM itself holds is the changer's already: this is about what React is
// HANDED, and so writes again with its own hands when the children are drawn anew
describe("no URL the page did not send is in what a client component is handed, whatever was done to the document first", () => {
  const URLISH = ["href", "src", "action", "formAction", "xlinkHref", "srcSet", "poster", "data", "ping", "style", "dangerouslySetInnerHTML", "srcDoc"];
  const keys = ["751764", "166333", "465938", "201571"];
  const Row = ({ k, i }: { k: string; i: number }) => h("p", { className: "row", "data-k": k }, h("b", null, i), " row ", h("a", { href: "/r/" + k, className: "open" }, "open ", k), h("img", { src: "/i/" + k + ".png", alt: "" }));
  // (each row a slot of its own: its comment is the row's first node, numbered in the first and not in the others)
  const page = () => h("main", null, h(Holds, null, h(React.Fragment, null, keys.map((k, i) => h(Row, { key: k, k, i })))));
  const EVIL = "javascript:alert(document.domain)//evil.example";
  const handed = (): { urls: string[]; rows: string[] } => {
    const urls: string[] = [];
    const rows: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(walk);
      const e = v as React.ReactElement<Record<string, unknown>> | null;
      if (!e || typeof e !== "object" || !("props" in e)) return;
      for (const name of Object.keys(e.props)) if (URLISH.includes(name) || /^on/i.test(name)) urls.push(name + "=" + JSON.stringify(e.props[name]));
      if (e.type === "a") rows.push(String(e.props.href) + " <- " + [e.props.children].flat().join(""));
      walk(e.props.children);
    };
    walk(held);
    return { urls, rows };
  };
  const sent = keys.flatMap((k) => ['href="/r/' + k + '"', 'src="/i/' + k + '.png"']);
  const changes: [string, () => void][] = [
    ["nothing", () => {}],
    ["the href of a link rewritten", () => document.querySelectorAll("a.open")[1]!.setAttribute("href", EVIL)],
    ["an href put on an element that had none, and handlers and a style on others", () => { document.querySelector("p.row b")!.setAttribute("href", EVIL); document.querySelector("p.row")!.setAttribute("onclick", "alert(1)"); document.querySelectorAll("p.row")[2]!.setAttribute("style", "background:url(" + EVIL + ")"); document.querySelector("img")!.setAttribute("srcset", EVIL + " 1x"); }],
    ["a link added in a row", () => { const a = document.createElement("a"); a.setAttribute("href", EVIL); a.textContent = "free"; document.querySelectorAll("p.row")[1]!.append(a); }],
    ["a link swapped for a form with an action", () => { const f = document.createElement("form"); f.setAttribute("action", EVIL); document.querySelectorAll("a.open")[2]!.replaceWith(f); }],
    ["an image swapped for an iframe, an object and a script", () => { const images = [...document.querySelectorAll("img")]; for (const [i, tag] of ["iframe", "object", "script"].entries()) { const x = document.createElement(tag); x.setAttribute(tag === "object" ? "data" : "src", EVIL); images[i]!.replaceWith(x); } }],
    ["the comments of two rows exchanged", () => {
      const marks = [...document.querySelectorAll("p.row")].map((p) => p.firstChild as Comment);
      const a = marks[0]!.data;
      marks[0]!.data = marks[2]!.data;
      marks[2]!.data = a;
    }],
    ["every row's comment given the number of the first", () => { const marks = [...document.querySelectorAll("p.row")].map((p) => p.firstChild as Comment); for (const m of marks) m.data = marks[0]!.data; }],
  ];
  for (const [said, change] of changes)
    test(said, async () => {
      asElements = 1;
      const was = console.warn;
      console.warn = () => {};
      try {
        await load(page, null, change);
      } finally {
        asElements = 0;
        console.warn = was;
      }
      const { urls } = handed();
      // every one of them is one the server wrote, name and value - and nothing is a handler
      for (const u of urls) {
        const [name, value] = [u.slice(0, u.indexOf("=")), JSON.parse(u.slice(u.indexOf("=") + 1))];
        expect(/^on/i.test(name), u).toBe(false);
        expect(sent, said + ": " + u).toContain(name + '="' + value + '"');
      }
      expect(JSON.stringify(urls)).not.toContain("evil.example");
      // (and where nothing was changed they are all there: the test reads what it thinks it reads)
      if (said === "nothing") expect(urls.length).toBe(8);
    });

  // WHAT RENUMBERING GIVES. The URL of a link is the record's, found by the number of the slot its row stands in,
  // and the number is in the document, on both comments of the slot. One comment given another number is a pair
  // parted, and binds nothing (the test above: no row is handed another's). Whoever rewrites BOTH comments of
  // two rows - a script in the page, never a parser - has the record of one row read with the nodes of the
  // other. Pinned here so that it is known, not so that it stays
  test("both comments of two rows exchanged, as only a script can: a row is handed the link the server wrote for the other - a URL of this page, on another link of this page", async () => {
    asElements = 1;
    const was = console.warn;
    console.warn = () => {};
    try {
      await load(page, null, () => {
        const rows = [...document.querySelectorAll("p.row")];
        const marks = (p: Element) => [...p.childNodes].filter((n) => n.nodeType === 8 && /^~\/?s\d/.test((n as Comment).data)) as Comment[];
        const [a, b] = [marks(rows[0]!), marks(rows[2]!)];
        const was = [a[0]!.data, a.at(-1)!.data];
        [a[0]!.data, a.at(-1)!.data] = [b[0]!.data, b.at(-1)!.data];
        [b[0]!.data, b.at(-1)!.data] = was;
      });
    } finally {
      asElements = 0;
      console.warn = was;
    }
    const { rows } = handed();
    // every URL is one of the page's four, and at least one stands with the text of another row's link
    for (const row of rows) expect(keys.map((k) => "/r/" + k)).toContain(row.split(" <- ")[0]!);
    const crossed = rows.filter((row) => !row.endsWith(row.split(" <- ")[0]!.slice(3)));
    expect(crossed.length).toBeGreaterThan(0);
  });
});

// <Kept>: the author's word for it. Server children wrapped in it are markup the browser places and never
// reads - nothing is written of them beside the markup, nothing is built of their nodes - whatever they hold: the
// one way to hand a client component five thousand rows it only passes on, at the cost of the markup alone. They
// are sent whether or not they are drawn (that is <OnlyIfDrawn>'s to change), and drawn they are whole
describe("<Kept>: server children the browser is to place and not read", () => {
  const rows = () => h("ul", { className: "rows" }, ["a", "b", "c"].map((k) => h("li", { key: k, className: "row" }, h("a", { href: "/r/" + k }, "open ", k))));
  const run = async (page: () => unknown) => {
    asElements = 1;
    try {
      return await load(page);
    } finally {
      asElements = 0;
    }
  };
  test("directly in the prop: one slot, nothing written of what it holds, and the page draws it whole, also after it was hidden", async () => {
    const { records, html } = await run(() => h("main", null, h(Gate, { allowed: true }, h(Kept, null, rows())), h(Holds, null, h(Kept, null, rows()))));
    expect(errors).toEqual([]);
    const script = scriptJson(records);
    expect(script).not.toContain("/r/a");
    expect(script).not.toContain("row");
    expect(html.split('href="/r/a"').length - 1).toBe(2);
    // what the component is handed is one thing that stands for the markup: no <ul> to read
    expect(typeof held!.type).toBe("function");
    expect(document.querySelectorAll(".holds a").length).toBe(3);
    expect([...document.querySelectorAll(".holds a")].map((a) => a.getAttribute("href"))).toEqual(["/r/a", "/r/b", "/r/c"]);
  });
  test("below an element of the page: the element is read, what <Kept> holds in it is not", async () => {
    const { records } = await run(() => h("main", null, h(Holds, null, h("section", { className: "outer", title: "t" }, h("h2", null, "head"), h(Kept, null, rows())))));
    expect(errors).toEqual([]);
    expect(scriptJson(records)).not.toContain("/r/a");
    expect(held!.type).toBe("section");
    expect((held!.props as { title?: string }).title).toBe("t");
    expect(document.querySelectorAll("section.outer .rows a").length).toBe(3);
  });
  test("children that are not drawn are sent all the same, hidden: it is not <OnlyIfDrawn>", async () => {
    const { html } = await run(() => h("main", null, h(Gate, { allowed: false }, h(Kept, null, rows()))));
    expect(html).toContain('href="/r/a"');
    expect(document.querySelectorAll("main > ul.rows").length).toBe(0);
  });
});
