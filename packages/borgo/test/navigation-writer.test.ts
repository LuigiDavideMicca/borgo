import { expect, setDefaultTimeout, test } from "bun:test";
import * as React from "react";
import { createContext, Suspense, use, useContext, useId, useState } from "react";
import { templateId } from "../src/navigation-build";
import { goAnswer, loadAnswer, navigationAnswer, pageComponents, registerTemplates } from "../src/navigation-writer";
import { OnlyIfDrawn } from "../src/only-if-drawn";
import { answerOf, PAGE, read } from "./navigation-writer";
import { engine } from "./ssr-string/engine";
import { program } from "./ssr-string/run";
// @ts-ignore javascript
import { __ssrS, __ssrT } from "../src/ssr-string/static-runtime.js";

// The writer of a navigation (src/navigation-writer.ts, and `wire` in src/ssr-string/engine.js) against the document:
// the same components drawn both ways must be the same page. The reader is the reference's (navigation-format.ts)
setDefaultTimeout(240_000);
const h = React.createElement as (type: unknown, props?: unknown, ...children: unknown[]) => React.ReactElement;
const linesOf = (text: string): any[] => text.trimEnd().split("\n").map((l) => JSON.parse(l));
const wait = (ms: number, value = "in time") => new Promise<string>((go) => setTimeout(go, ms, value));
const waits = (ms: number, value?: string) => {
  const p = wait(ms, value);
  return () => use(p);
};

test("every case of the renderer's corpus and of navigation-cases.tsx is the page its document is", async () => {
  const got = await program("navigation-writer");
  expect(got.wrong).toEqual([]);
  // (what the renderer hands to react-dom/server has no answer either)
  expect(got.loads).toEqual({ "fb-title-meta-link": "element", "fb-stylesheet-precedence": "element", "fb-async-script": "element", "fb-form-action-fn": "error", "fb-preload-font": "error", "fb-view-transition": "error", "fb-suspense-list": "element", "fb-html-document": "element" });
  // (and these have a <script>, a <style>, a <meta> or an `on` among the rest)
  expect(got.documents).toEqual({ "inner-html": "element", "svg-math": "element", "void-and-misc": "element", "custom-element": "element" });
  expect([...new Set(got.again)]).toEqual(["client: guarded and late", "client: context, late"]);
  expect(got.same).toBe((got.cases - 12) * 3);
  expect(got.templates).toBeGreaterThan(300);
  expect(got.lists).toBeGreaterThan(3);
  expect(got.late).toBeGreaterThan(60);
  expect(got.errors).toBeGreaterThan(5);
});

test("the pages of examples/tasks are their documents, and hold no word of the data that a document does not", async () => {
  const got = await program("navigation-pages");
  expect(got.wrong).toEqual([]);
  expect(got.pages).toBe(8);
  expect(got.drawn).toBeGreaterThan(20);
  expect(got.unseen).toBeGreaterThan(50);
});

test("the cases of the format, given to the writer as components, are drawn as the file says", async () => {
  const got = await program("navigation-cases");
  expect(got.wrong).toEqual([]);
  expect([got.drawn, got.said, got.refused]).toEqual([57, 8, 79]);
});

test("an attribute, an address and a value of any kind say in an answer what they say in the document", async () => {
  const got = await program("navigation-attributes");
  expect(got.wrong).toEqual([]);
  expect(got.same).toBeGreaterThan(28_000);
  expect(got.refused).toBe(0);
});

// ---- invariant 1: what is not drawn is not sent
test("what a component reads and does not draw is not in the answer", async () => {
  const row = { name: "Ada", salary: 7654321, email: "LEAK_email", tags: ["LEAK_tag"], owner: { name: "LEAK_owner" } };
  const Row = ({ row }: { row: any }) => {
    const [kept] = useState("LEAK_state" + row.email);
    const total = row.tags.length + row.owner.name.length;
    return h("li", { className: row.salary > 1000 ? "rich" : null }, row.name, row.email === "x" && row.owner.name, total > 99 ? row.tags[0] : null, kept.length > 999 ? kept : "");
  };
  const { text } = await answerOf(h("ul", null, [row, row].map((r, i) => h(Row, { key: i, row: r }))));
  expect(text).not.toContain("LEAK");
  expect(text).not.toContain("7654321");
  expect(read(text)).toMatchObject({ dom: [["ul", {}, ["li", { class: "rich" }, "Ada"], ["li", { class: "rich" }, "Ada"]]] });
});

test("an error says a digest: not its words, nor what its part had drawn", async () => {
  const Late = waits(2);
  const Breaks = () => {
    Late();
    return h("b", null, "LEAK_before", h(() => { throw new Error("LEAK_message"); }));
  };
  const el = () => h("div", null, h(Suspense, { fallback: h("i", null, "stands in") }, h(Breaks)));
  const got = await answerOf(el(), {}, { onError: () => "abc-123" });
  expect(got.text).not.toContain("LEAK");
  expect(linesOf(got.text)[2]).toEqual(["x", linesOf(got.text)[0][2], 1, "abc-123"]);
  // (what an app's onError gives that is no digest is not sent)
  for (const said of ["pq: password for LEAK", "x".repeat(65), { toString: () => "LEAK" }, undefined]) {
    const { text } = await answerOf(el(), {}, { onError: () => said });
    expect(linesOf(text)[2][3]).toBe("");
    expect(text).not.toContain("LEAK");
  }
  // (outside a Suspense it is the page's, which was not drawn)
  const whole = await answerOf(h("div", null, "LEAK_before", h(() => { throw new Error("LEAK_message"); })));
  expect(linesOf(whole.text).slice(1)).toEqual([["load", expect.any(String), "error"]]);
  expect(whole.text).not.toContain("LEAK");
  expect(linesOf(whole.text)[0][5]).toEqual({});
  expect(whole.errors.map(String)).toEqual(["Error: LEAK_message"]);
});

test("the template of an element that was given up does not travel", async () => {
  const t = [0, ["p", {}, "LEAK_literal"]] as never;
  registerTemplates(new Map([["<p>LEAK_literal</p>", t]]));
  const el = () => __ssrS(h, "<p>LEAK_literal</p>", () => h("p", null, "LEAK_literal"));
  const Breaks = () => h("div", null, el(), h(() => { throw new Error("no"); }));
  const got = await answerOf(h("main", null, h(Suspense, { fallback: "sorry" }, h(Breaks))));
  expect(got.text).not.toContain("LEAK");
  // ...and one that is drawn does, unless the route's file has it
  expect(linesOf((await answerOf(h("main", null, el(), el()))).text).map((l) => l[0])).toEqual(["borgo", "d", "n", "z"]);
  const named = await answerOf(h("main", null, el()), { file: new Set([templateId(t)]) });
  expect(linesOf(named.text).map((l) => l[0])).toEqual(["borgo", "n", "z"]);
  expect(named.text).not.toContain("LEAK");
});

const Closed = ({ children }: any) => h("div", null, useState(false)[0] ? children : "closed");
const Theme = createContext("none");
const Gives = ({ children }: any) => h(Theme, { value: "given" }, children);
test("what stands in <OnlyIfDrawn> and no component draws is not sent, whatever is around it", async () => {
  const guard = (...kids: unknown[]) => h(OnlyIfDrawn, null, h("p", null, ...kids));
  let ran = 0;
  const Asks = () => (ran++, "LEAK_component");
  const alone = await answerOf(h(Closed, null, guard("LEAK", h(Asks))), { values: [Closed] });
  expect(alone.text).not.toContain("LEAK");
  expect(ran).toBe(0);
  expect(read(alone.text)).toMatchObject({ dom: [["#c", 0, null, {}, [[["children"], 0]]]] });
  // in a slot that is sent though it is not drawn, and in a component within a component
  const inside = await answerOf(h(Closed, null, h(() => h("section", null, useId(), h(Closed, null, guard("LEAK_2")), h(Closed, { side: guard("LEAK_3") }))), guard("LEAK_4")), { values: [Closed] });
  expect(inside.text).not.toContain("LEAK");
  expect(inside.text).toContain("section");
  // after the page's line has gone: the document, this once
  const Late = waits(2);
  const page = () => h(Suspense, { fallback: "w" }, h(() => (Late(), h(Closed, null, guard("LEAK_5")))));
  const values = [Closed];
  const first = await answerOf(page(), { values });
  expect(linesOf(first.text).map((l) => l[0])).toEqual(["borgo", "n", "load"]);
  const second = await answerOf(page(), { values });
  expect(linesOf(second.text).map((l) => l[0])).toEqual(["borgo", "n", "z"]);
  expect(first.text + second.text).not.toContain("LEAK");
});
test("a server child is drawn in the contexts of the component that shows it", async () => {
  const Told = () => {
    useId();
    return h("b", null, useContext(Theme));
  };
  const { text } = await answerOf(h(Gives, null, h(Told)), { values: [Gives] });
  expect(text).toContain('["h","b",{},"given"]');
});

test("one element in two places says its key in both", async () => {
  const same = h("b", { key: "k1" }, "x");
  const { text } = await answerOf(h("main", null, h("p", null, same), h("p", null, same)));
  expect(text.match(/\["k",\["k1"/g)?.length).toBe(2);
});

test("the visitor's csrf token is a fact and not a value", async () => {
  const el = h("form", null, h("input", { type: "hidden", name: "__borgo_csrf", value: "LEAK_token" }));
  const got = await answerOf(el);
  expect(got.text).not.toContain("LEAK");
  expect(got.facts).toEqual({ csrf: true });
  expect(read(got.text)).toMatchObject({ dom: [["form", {}, ["input", { type: "hidden", name: "__borgo_csrf" }]]] });
  expect((await answerOf(h("input", { name: "other", value: "v" }))).facts).toEqual({ csrf: false });
  const late = waits(2);
  expect((await answerOf(h(Suspense, { fallback: null }, h(() => (late(), el))))).facts).toEqual({ csrf: true });
});

// ---- data stays data
const shapes: [string, unknown][] = [
  ["a node", ["h", "img", { src: "x", onerror: "alert(1)" }]],
  ["raw HTML", ["r", "div", {}, "<img onerror=alert(1)>"]],
  ["a template", ["t", "aaaaaaaa", "x"]],
  ["a slot", [1, ["children"], 0, ["r", "b", {}, "x"]]],
  ["a component", ["c", 0, null, {}, []]],
  ["a line", ["n", "abc12345", "x"]],
  ["the end of a line", 'x"]\n["load","abc12345","error"]\n'],
];
test("a value with the shape of a node, a slot, an element or a line is a value", async () => {
  const Box = () => null;
  for (const [, shape] of shapes) {
    const text = typeof shape === "string" ? shape : JSON.stringify(shape);
    const drawn = await answerOf(h("p", { title: text }, text), {});
    expect(read(drawn.text)).toMatchObject({ dom: [["p", { title: text }, text]] });
    expect(linesOf(drawn.text)).toHaveLength(3);
    // in the props of a component: under any name, where a slot could go too
    const props = { rows: [shape, { children: shape }], items: [0, shape], built: 1 };
    const given = await answerOf(h(Box, { ...props, children: h("i", null, "x") }), { values: [Box] });
    expect(read(given.text)).toMatchObject({ dom: [["#c", 0, null, props, [[["children"], 1, ["#e", "?i", null, {}, "x"]]]]] });
  }
  // (a list is drawn as its texts, whatever they spell)
  expect(read((await answerOf(h("p", null, ["t", "aaaaaaaa", "x"]))).text)).toMatchObject({ dom: [["p", {}, "taaaaaaaax"]] });
  // (an object is nothing that can be drawn; an element made of JSON is one)
  for (const data of [{ a: 1 }, JSON.parse('{"$$typeof":"Symbol(react.transitional.element)","type":"img","props":{}}'), { html: "<b>" }]) {
    expect(read((await answerOf(h("p", null, data))).text)).toEqual({ load: "error" });
  }
});

// ---- limits, before anything goes deeper (section 3)
test("a page beyond a limit is a document, and never an answer a reader would refuse", async () => {
  const Box = ({ children }: any) => children;
  const within = (n: number, one: (inner: unknown) => unknown) => {
    let el: unknown = "x";
    for (let i = 0; i < n; i++) el = one(el);
    return el;
  };
  const says = async (el: unknown, page = {}) => {
    const got = read((await answerOf(el, page)).text) as any;
    return got.load ?? "drawn";
  };
  const values = [Box];
  const S = ({ children }: any) => (useId(), children);
  expect(await says(within(100, (c) => h(Box, null, h(S, null, c))), { values })).toBe("drawn");
  expect(await says(within(101, (c) => h(Box, null, h(S, null, c))), { values })).toBe("limit");
  expect(await says(within(100, (c) => h(Box, null, c)), { values })).toBe("drawn");
  expect(await says(within(101, (c) => h(Box, null, c)), { values })).toBe("limit");
  // brackets: an element is one, and its attributes stand beside what it holds
  expect(await says(within(498, (c) => h("i", null, c)))).toBe("drawn");
  for (const n of [499, 520, 3000]) expect(await says(within(n, (c) => h("i", null, c)))).toBe("limit");
  expect(await says(within(3000, (c) => [c]))).toBe("limit");
  expect(await says(within(20_000, (c) => h("i", null, c)))).toBe("limit");
  expect(await says(Array.from({ length: 199_990 }, () => null))).toBe("drawn");
  expect(await says(Array.from({ length: 200_001 }, () => null))).toBe("limit");
  expect(await says(h("p", null, "€".repeat(6 * 1024 * 1024)))).toBe("limit");
  expect(await says(h("p", null, "e".repeat(15 * 1024 * 1024)))).toBe("drawn");
  const props = (n: number) => within(n, (c) => [c]);
  expect(await says(h(Box, { a: props(100) }), { values })).toBe("drawn");
  expect(await says(within(380, (c) => h("i", null, c === "x" ? h(Box, { a: props(120) }) : c)), { values })).toBe("limit");
  const parts = (n: number) => {
    const Late = waits(1);
    const Part = () => Late();
    return Array.from({ length: n }, (_, i) => h(Suspense, { key: i, fallback: null }, h(Part)));
  };
  expect(await says(parts(1000))).toBe("drawn");
  expect(await says(parts(1001))).toBe("limit");
});
test("a limit met after the page's line has gone ends the answer with the word", async () => {
  const Late = waits(2);
  let deep: unknown = "x";
  for (let i = 0; i < 600; i++) deep = h("i", null, deep);
  const { text } = await answerOf(h(Suspense, { fallback: "w" }, h(() => (Late(), deep))));
  expect(linesOf(text).slice(1).map((l) => [l[0], l[2]])).toEqual([["n", ["w", 1, "w"]], ["load", "limit"]]);
  expect(read(text)).toEqual({ load: "limit" });
});

// ---- streaming, two at once, giving up
test("the page leaves when what it does not wait for is ready, and each part when it is", async () => {
  const [One, Two] = [waits(30, "one"), waits(8, "two")];
  const el = h("main", null, "now", h(Suspense, { fallback: "w1" }, h(() => One())), h(Suspense, { fallback: "w2" }, h(() => Two())));
  const { pieces } = await answerOf(el);
  expect(pieces.map((p) => linesOf(p).map((l) => (l[0] === "w" ? l[2] : l[0])))).toEqual([["borgo", "n"], [2], [1, "z"]]);
  for (const piece of pieces) expect(piece.endsWith("\n")).toBe(true);
});
test("answers made at once are each its own: token, ids, numbers, components", async () => {
  const Box = ({ children }: any) => children;
  const cached = new Map<string, () => unknown>();
  const Part = ({ who, ms }: any) => {
    const key = who + ms;
    if (!cached.has(key)) cached.set(key, waits(ms, who));
    cached.get(key)!();
    return h("b", { id: useId() }, who);
  };
  const page = (who: string, at: number[]) => h("main", { id: who }, h(Box, null, h(Part, { who, ms: at[0] })), at.map((ms, i) => h(Suspense, { key: i, fallback: who }, h(Part, { who, ms }))));
  const all = await Promise.all(["alpha", "beta", "gamma", "delta"].map((who, i) => answerOf(page(who, [3 + i, 12 - i, 7]), { values: [Box] })));
  const tokens = all.map(({ text }) => linesOf(text)[0][2]);
  expect(new Set(tokens).size).toBe(4);
  for (const [i, { text }] of all.entries()) {
    const who = ["alpha", "beta", "gamma", "delta"][i]!;
    for (const other of ["alpha", "beta", "gamma", "delta"]) if (other !== who) expect(text).not.toContain(other);
    for (const line of linesOf(text).slice(1)) expect(line[1]).toBe(tokens[i]);
    const ids = [...text.matchAll(/"id":"([^"]*R_[^"]*)"/g)].map(([, id]) => id!);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toContain(tokens[i]);
    expect(read(text)).toHaveProperty("dom");
  }
  // a document rendered while an answer waits is a document, and the answer goes on as an answer
  const Late = waits(6);
  const pending = answerOf(h("p", null, h(Suspense, { fallback: "w" }, h(() => h("i", null, Late())))));
  await wait(1);
  expect(engine.renderToHtml(h("p", null, "x", 1), {})).toBe("<p>x<!-- -->1</p>");
  expect(read((await pending).text)).toMatchObject({ dom: [["p", {}, ["i", {}, "in time"]]] });
});
test("an answer that is given up renders no more, holds nothing and says nothing", async () => {
  let ran = 0;
  const [Late, Later] = [waits(5), waits(10)];
  const errors: unknown[] = [];
  const page = (outside: boolean) => {
    const part = h(() => (Late(), ran++, Later(), ran++, "x"));
    return h("main", null, outside ? part : h(Suspense, { fallback: "w" }, part));
  };
  const start = (outside: boolean) => navigationAnswer(engine, React as never, page(outside), PAGE, { onError: (e) => errors.push(e) }).lines;
  // after its first lines
  const one = start(false);
  expect((await one.next()).value).toContain('["w",1,"w"]');
  await one.return!();
  expect(await one.next()).toEqual({ value: undefined, done: true });
  // before them, while the page itself waits
  const two = start(true);
  const first = two.next();
  await wait(1);
  await two.return!();
  expect(await first).toEqual({ value: undefined, done: true });
  // before anything was asked for: nothing is rendered at all
  const three = start(true);
  await three.return!();
  expect(await three.next()).toEqual({ value: undefined, done: true });
  await wait(30);
  expect(ran).toBe(0);
  expect(errors).toEqual([]);
});

// ---- the header, and the answers that draw no page
test("the header says the file of the templates and the components, and a refused page's says nothing", async () => {
  const Tabs = Object.assign(() => null, { List: () => null });
  const { text } = await answerOf(h(Tabs.List), { values: [() => null, Tabs], header: { csp: "default-src 'self'" } });
  expect(linesOf(text)[0].slice(3)).toEqual(["b", "pages/p.tsx", { tpl: "t-0.json", code: [[0, "boundary.js", "0"], [1, "boundary.js", "1"], [2, "boundary.js", "1.List"]], csp: "default-src 'self'" }]);
  expect(linesOf(text)[1][2]).toEqual(["c", 2, null, {}, []]);
  expect(linesOf((await answerOf(h("script"))).text).map((l) => [l[0], l[5] ?? l[2]])).toEqual([["borgo", {}], ["load", "element"]]);
  expect(pageComponents([], "x.js").code).toEqual([]);
});
test("sent elsewhere, or to the document", () => {
  for (const url of ["/login?next=%2Fa", "https://id.example/x", "HTTP://a.example"]) expect(read(goAnswer(PAGE, url))).toEqual({ go: url });
  for (const url of ["javascript:alert(1)", "//evil.example", "/\\evil.example", "/a b", "/a\nb", "x", ""]) expect(read(goAnswer(PAGE, url))).toEqual({ load: "error" });
  for (const why of ["build", "element", "raw", "limit", "hydrate", "entry", "error"] as const) expect(read(loadAnswer(PAGE, why))).toEqual({ load: why });
  expect(goAnswer(PAGE, "/a")).not.toContain("tpl");
});
test("raw HTML is one node, and one that names a script is a document", async () => {
  const raw = (html: string) => h("div", { className: "c", dangerouslySetInnerHTML: { __html: html } });
  expect(linesOf((await answerOf(raw("<b>x</b>"))).text)[1][2]).toEqual(["r", "div", { class: "c" }, "<b>x</b>"]);
  for (const type of ["img", "textarea", "option", "title"]) expect(read((await answerOf(h(type === "title" ? "svg" : "div", null, h(type, { dangerouslySetInnerHTML: { __html: "x" } })))).text)).toEqual({ load: expect.stringMatching(/^(?:raw|error)$/) as never });
  expect(read((await answerOf(h("p", { dangerouslySetInnerHTML: { __html: "x" }, children: "y" } as never))).text)).toEqual({ load: "error" });
  for (const html of ["<script>x</script>", "a</SCRIPT>", "<svg><script/>"]) expect(read((await answerOf(raw(html))).text)).toEqual({ load: "raw" });
});
test("keys as a list writes them", async () => {
  const rows = (...keys: unknown[]) => h("ul", null, keys.map((key) => h("li", { key })));
  const keys = async (el: unknown) => linesOf((await answerOf(el)).text)[1][2][3].slice(1).map((row: unknown[]) => row[0]);
  expect(await keys(rows("1", 1, "01", "-1", "a", "a", "", "1e3", "9007199254740993", "a\r\nb"))).toEqual([1, null, "01", "-1", "a", null, "", "1e3", "9007199254740993", "a\nb"]);
  // rows of one template are a list of its values
  const t = [1, ["li", {}, "n ", 0]] as never;
  const ops = [0, "<li>", 5, 0, -1, 0, 1, "n ", 3, 0, 1, 2, 6, 0, "</li>"];
  registerTemplates(new Map([[JSON.stringify(ops), t]]));
  const row = (n: unknown, key: unknown) => __ssrT(h, ops, [n], (v: unknown[]) => h("li", null, "n ", v[0]), key);
  const list = linesOf((await answerOf(h("ul", null, [row(1, "a"), row("x", "b"), row(null, "b")]))).text);
  expect(list[2][2][3]).toEqual(["l", templateId(t), ["a", 1], ["b", "x"], [null, null]]);
});
