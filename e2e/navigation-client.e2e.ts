// A navigation by data in a browser (docs/design/navigation-format.md, step 4): what the reader of answers draws is the
// document's page - every case of the renderer's corpus and of navigation-cases.tsx, before and after its clicks - and
// what it refuses touches nothing. The server is packages/borgo/test/navigation-client/server.ts, a process of its own.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const program = fileURLToPath(new URL("../packages/borgo/test/navigation-client/server.ts", import.meta.url));
let server: ChildProcess | undefined;
let base = "";
test.beforeAll(async () => {
  test.setTimeout(100_000);
  server = spawn("bun", [program], { env: { ...process.env, NODE_ENV: "production" }, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the server of the cases did not start")), 90_000);
    let out = "";
    server!.stdout!.on("data", (d: Buffer) => {
      out += d.toString();
      const m = /PORT (\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + m[1]);
      }
    });
    server!.once("exit", (code) => reject(new Error("the server of the cases exited " + code)));
  });
});
test.afterAll(() => {
  server?.kill();
});
const start = async (page: Page) => {
  await page.goto(base + "/start", { waitUntil: "load" });
  await page.addScriptTag({ url: base + "/file/page.js", type: "module" });
  await page.waitForFunction("window.nc !== undefined");
  await page.evaluate("nc.settle(nc.here)");
};
type Listed = { module: string; i: number; name: string };
type Compared = { whole: string[]; drawn: string[]; said: string[] };
// a page whose document is all there is: an element no answer has, an error of the page's own (navigation-writer.test.ts
// names each)
const DOCUMENTS = /^load (element|raw|error) false/;

// markup a parser does not leave as it was written: the document is another page, under React too (2.2)
const MOVED = ["client: in an element"];

for (const [module, part] of ["corpus", "corpus-true", "corpus-false", "navigation-cases", "navigation-cases-true", "navigation-cases-false"].flatMap((m) => [0, 1].map((p) => [m, p] as const)))
  test(`the page drawn is the document's: ${module}, part ${part + 1}`, async ({ page }) => {
    test.setTimeout(150_000);
    const list = ((await (await fetch(base + "/cases")).json()) as Listed[]).filter((c) => c.module === module).filter((_, i) => i % 2 === part);
    expect(list.length).toBeGreaterThan(20);
    await start(page);
    const wrong: unknown[] = [];
    const left: string[] = [];
    for (const { i, name } of list) {
      const got = await page.evaluate(([q, clicks]) => (window as any).nc.compare(q, clicks) as Promise<Compared>, [`module=${module}&i=${i}`, name.startsWith("click")] as const);
      if (got.said.some((s) => DOCUMENTS.test(s))) left.push(name);
      else if (MOVED.includes(name)) expect(got.said).toEqual([]);
      else if (got.said.length || JSON.stringify(got.whole) !== JSON.stringify(got.drawn)) {
        const at = got.whole.findIndex((one, k) => one !== got.drawn[k]);
        wrong.push([name, got.said, at, got.whole[at]?.slice(0, 900), got.drawn[at]?.slice(0, 900), got.drawn.slice(got.whole.length)]);
      }
    }
    expect(wrong).toEqual([]);
    expect(left.length).toBeLessThan(12);
  });

test("the cases of the format: drawn as the reference reads them, or refused by the same word with the page untouched", async ({ page }) => {
  test.setTimeout(150_000);
  await start(page);
  const { tab, cases } = await (await fetch(base + "/fixtures")).json();
  expect(cases.length).toBeGreaterThan(120);
  const wrong: unknown[] = [];
  for (const c of cases) {
    const got = await page.evaluate(([c, tab]) => (window as any).nc.formatCase(c, tab), [c, c.tab ?? tab]);
    if (got) wrong.push(got);
  }
  expect(wrong).toEqual([]);
  expect(await page.evaluate("self.said")).toEqual([]);
});

test("the cases with a second answer: what is the same place is the same element, and the rest is new or gone", async ({ page }) => {
  await start(page);
  const { tab, cases } = await (await fetch(base + "/fixtures")).json();
  const then = cases.filter((c: { then?: unknown }) => c.then);
  expect(then.length).toBeGreaterThan(5);
  for (const c of then) expect(await page.evaluate(([c, tab]) => (window as any).nc.thenCase(c, tab), [c, c.tab ?? tab])).toBe(null);
  expect(await page.evaluate("self.said")).toEqual([]);
});

// ---- from one answer to another. In a frame each page is drawn anew too, and the two are to be the same page: what stays
// is the same element, what goes has its clean-ups run once, nothing is left behind (test/navigation-client/change.ts).
// BORGO_NAV_CHAINS=<from>-<to> runs more of them
const CHAINS = (process.env.BORGO_NAV_CHAINS ?? "1-40").split("-").map(Number) as [number, number];
for (const [steps, change] of [
  [6, 0.04],
  [6, 0.15],
  [6, 0.4],
  // (two answers that have next to nothing in common)
  [3, 1],
] as const)
  test(`chains of ${steps} answers, ${change * 100}% of each another: the page is as if drawn anew`, async ({ page }) => {
    test.setTimeout(60_000 + (CHAINS[1] - CHAINS[0]) * 1500);
    await start(page);
    await page.evaluate(async () => {
      const frame = document.createElement("iframe");
      frame.src = "/start";
      document.body.append(frame);
      await new Promise((done) => (frame.onload = done));
      const script = frame.contentDocument!.createElement("script");
      Object.assign(script, { type: "module", src: "/file/page.js" });
      frame.contentDocument!.head.append(script);
      while (!(frame.contentWindow as any).nc) await new Promise((done) => setTimeout(done, 20));
      (window as any).anew = frame.contentWindow;
    });
    const seeds = 1000 * steps * change;
    for (let seed = CHAINS[0]; seed <= CHAINS[1]; seed++) expect(await page.evaluate(([seed, steps, change]) => (window as any).nc.change.chain(seed, steps, change, (window as any).anew), [seeds + seed, steps, change] as const)).toBe(null);
    expect(await page.evaluate("self.said")).toEqual([]);
  });

// (`page`: the lines of one answer after its first, whose parts may wait)
const CHANGES = `
  const say = async (n, tab = {}, late = [], end = true) => { const a = byLine({ files, ...tab }); await a.feed(first()); await a.feed(["n", T, n]); for (const l of late) await a.feed(l); if (end) { await a.feed(["z", T, late.length + 2]); await a.end(); } await settle(here); return a; };
  const at = (s) => here().querySelector(s);`;
test("a change where it stands: attributes and never what was typed or chosen, texts, a drawing, a frame, what is scrolled, the island beside it", async ({ page }) => {
  await start(page);
  const got = await run<Record<string, unknown>>(page, `${CHANGES}
    const page = (n) => ["f",
      ["h", "form", { id: "form", class: "c" + n, ...(n > 1 ? { title: "t" } : { lang: "en" }) }, ["h", "input", { name: "typed", value: "given " + n }], ["h", "input", { name: "left", value: "given " + n }], ["h", "input", { name: "box", type: "checkbox", ...(n > 1 ? { checked: "" } : {}) }],
        ["h", "textarea", { name: "area" }, "area " + n], ["h", "select", { name: "one" }, ["h", "option", {}, "a"], ["h", "option", n > 1 ? { selected: "" } : {}, "b"], ["h", "option", {}, "c"]], ["h", "select", { name: "left" }, ["h", "option", {}, "a"], ["h", "option", n > 1 ? { selected: "" } : {}, "b"]], ["h", "select", { name: "come" }, ["h", "option", {}, "a"], ["h", "option", {}, "c"], n > 1 ? ["h", "option", { selected: "" }, "b"] : null], ["h", "input", { type: "hidden", name: "__borgo_csrf" }]],
      ["h", "svg", { viewBox: "0 0 9 " + n }, ["h", "text", { "xlink:href": "#" + n }, "drawn " + n, ["h", "a", {}, n > 1 ? ["h", "circle", {}] : "a"]]],
      ["h", "math", {}, ["h", "mi", {}, n]],
      ["h", "iframe", { id: "frame" }],
      ["h", "div", { id: "scrolls", style: "height:20px;overflow:auto" }, ["h", "div", { style: "height:900px" }, "tall " + n]],
      ["r", "div", { id: "raw" }, n > 1 ? "<b>two</b>" : "<i>one</i>"], ["r", "div", { id: "same" }, "<i>one</i>"],
      n > 1 ? ["h", "b", {}, "now an element"] : "a text", n > 1 ? null : "gone", n > 1 ? "came" : null];
    const one = await say(page(1));
    const form = at("form").elements;
    const all = [...here().querySelectorAll("form, form *, svg, text, math, mi, iframe, div, #same i")];
    form[0].value = "mine"; form[3].value = "mine"; form[4].value = "c"; form[6].value = "c"; form[2].click(); form[2].click();
    form[0].focus(); form[0].setSelectionRange(1, 3);
    at("#scrolls").scrollTop = 77; at("iframe").contentWindow.mine = 1; at("text").firstChild.mine = 1;
    const two = await say(page(2));
    const texts = [...here().childNodes].slice(-2).map((n) => n.outerHTML ?? n.data);
    return { said: [one.said, two.said], kept: all.filter((el) => !el.isConnected).map((el) => el.outerHTML), typed: [form[0].value, form[0].defaultValue, form[1].value, form[2].checked, form[2].defaultChecked, form[3].value, form[3].defaultValue, form[4].value, form[5].value, form[6].value, form[7].getAttribute("value")],
      focus: [document.activeElement === form[0], form[0].selectionStart, form[0].selectionEnd], attributes: [at("form").className, at("form").title, at("form").hasAttribute("lang"), at("svg").getAttribute("viewBox"), at("text").getAttributeNS("http://www.w3.org/1999/xlink", "href"), at("circle").namespaceURI, at("mi").textContent],
      text: at("text").firstChild.mine, frame: at("iframe").contentWindow.mine, scrolls: at("#scrolls").scrollTop, raw: at("#raw").innerHTML, texts };`);
  expect(got).toEqual({
    said: [[], []],
    kept: [],
    // (what nobody touched follows its default, as in a document; the visitor's own token, whatever the answer says)
    typed: ["mine", "given 2", "given 2", false, true, "mine", "area 2", "c", "b", "c", "token"],
    focus: [true, 1, 3],
    attributes: ["c2", "t", false, "0 0 9 2", "#2", "http://www.w3.org/2000/svg", "2"],
    text: 1,
    frame: 1,
    scrolls: 77,
    raw: "<b>two</b>",
    texts: ["<b>now an element</b>", "came"],
  });
});

test("a part that waits again shows what it showed, with what is typed in it, until its content comes or fails", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `${CHANGES}
    const seen = []; const part = (n) => ["f", ["h", "input", {}], ["c", ${COUNTER}, null, { label: "n" + n }, []]];
    const page = (w) => ["f", "page ", ["w", w, "waits"]];
    await say(page(1), {}, [["w", T, 1, part(1)]]);
    const input = at("input"); input.value = "typed"; await click(0);
    const b = await say(page(1), {}, [], false); seen.push(here().textContent, at("input") === input);
    await b.feed(["w", T, 1, part(2)]); await b.feed(["z", T, 3]); await b.end(); await settle(here); seen.push(here().textContent, at("input") === input, input.value);
    const c = await say(page(1), {}, [["x", T, 1, "d1"]]); seen.push(here().textContent, at("input"));
    const d = await say(page(1), {}, [], false); seen.push(here().textContent);
    await d.feed(["w", T, 1, part(3)]); await d.feed(["z", T, 3]); await d.end(); await settle(here); seen.push(here().textContent);
    // (in time, this once: the same place)
    const again = at("input"); await say(["f", "page ", ["w", 0, part(4)]]); seen.push(here().textContent, at("input") === again);
    return [b.said, c.said, d.said, ...seen];`);
  expect(got).toEqual([[], [], [], "page n1 1", true, "page n2 1", true, "typed", "page waits", null, "page waits", "page n3 0", "page n4 0", true]);
});

test("a page that another script changed, one whose own segment failed, and one of another visitor are drawn anew and whole, and no document is loaded", async ({ page }) => {
  await start(page);
  const got = await run<Record<string, unknown>>(page, `${CHANGES}
    const out = {};
    const page = (n, more = null) => ["g", "layout", "", ["h", "main", {}, ["c", ${COUNTER}, null, {}, []], ["g", "page", "/p", ["f", ["h", "p", {}, "text " + n, ["h", "b", {}, n]], more], null]]];
    const count = async () => { await click(0); return at("[data-click]").textContent; };
    await say(page(1)); await count();
    const see = async (name, n, tab) => { const main = at("main"); const a = await say(page(n), tab); out[name] = [a.said.join(), here().textContent, at("main") === main]; };
    await see("the same", 2); await count();
    // (a translation puts each text in an element of its own; an extension takes one away)
    const p = at("p"); const font = document.createElement("font"); p.firstChild.replaceWith(font); font.append("testo");
    await see("a text that was moved", 3); await count();
    at("b").remove(); await see("an element that is gone, and nothing goes before it", 4); await see("and after", 5);
    await count(); await see("another visitor", 6, { who: "bob" }); await count(); await see("the same one", 7, { who: "bob" }); await see("nobody", 8);
    const c = await say(page(9, ["c", 17, null, {}, []])); await count(); await click(1); await settle(here); out.failed = here().textContent.replace(/This page.*/, "NOTICE");
    await see("after an error of the page, which its layout outlived", 10);
    return out;`);
  expect(got).toEqual({
    "the same": ["", " 1text 22", true],
    "a text that was moved": ["", " 0text 33", false],
    "an element that is gone, and nothing goes before it": expect.anything(),
    "and after": expect.anything(),
    "another visitor": ["", " 0text 66", false],
    "the same one": ["", " 1text 77", true],
    nobody: ["", " 0text 88", false],
    failed: " 1NOTICE",
    "after an error of the page, which its layout outlived": ["", " 1text 1010", true],
  });
});

test("another key, or another component, starts anew with all that is in it; a change that fails before the page is touched leaves it whole and alive; a row goes before one that was taken away", async ({ page }) => {
  await start(page);
  const got = await run<Record<string, unknown>>(page, `${CHANGES}
    const out = {};
    const held = (c, key, n = 1) => ["c", c, key, { open: true }, [[n, ["children"], 0, ["h", "p", {}, ["h", "input", {}], ["h", "iframe", {}], ["c", ${COUNTER}, null, {}, []]]]]];
    const counted = () => at("p").textContent;
    for (const [name, next] of Object.entries({ "the same": held(${TOGGLE}, "a"), "another key": held(${TOGGLE}, "b"), "no key": held(${TOGGLE}, null), "another component": held(0, "a") })) {
      await say(null); await say(held(${TOGGLE}, "a"));
      const input = at("input"); await click(1); input.focus(); at("iframe").contentWindow.mine = 1;
      out[name] = [(await say(next)).said.join(), at("input") === input, document.activeElement === input, at("iframe").contentWindow.mine === 1, counted()];
    }
    await say(null); await say(["f", "one", held(${TOGGLE}, "a")]); await click(1);
    // (what it makes for a new row cannot be made: the server children before it are changed already, on paper)
    let left = 0;
    const a = await say(["f", "two", ["c", ${TOGGLE}, "a", { open: true }, [[1, ["children"], 0, ["h", "p", {}, ["h", "input", {}]]]]], ["w", 0, "new"], held(${TOGGLE}, "c", 2)], { of: (kit) => ({ ...kit, fragment: () => { if (left++) throw new TypeError("no more"); return kit.fragment(); } }) });
    out.failed = [a.said.join(), here().textContent];
    await click(0); out.hidden = here().textContent; await click(0); out.shown = here().textContent; await click(1); out.alive = here().textContent;
    const rows = (keys) => ["k", ...[...keys].map((k) => [k, ["h", "p", { id: k }, k]])];
    await say(rows("abc")); at("#b").remove();
    out.row = [(await say(rows("axbc"))).said.join(), here().textContent];
    // (an island that comes while the server children it stands in are hidden)
    const told = []; self.__bi = (el) => { if (!el) told.push([...document.querySelectorAll("[data-borgo-island]")].map((one) => one.title).join()); };
    const drawn = async (name, title) => { const a = byLine({ files, islands: "none.js" }); await a.feed(first()); await a.feed(["i", T, "", [], { a: [name, "load", {}] }]); await a.feed(["n", T, ["c", ${TOGGLE}, null, { open: true }, [[1, ["children"], 0, ["h", "i", { "data-borgo-island": name, "data-borgo-iid": "a", title }, title]]]]]); await a.feed(["z", T, 3]); await a.end(); await settle(here); };
    await drawn("A", "one"); await click(0); await drawn("B", "two"); told.length = 0; await click(0); out.island = [...told];
    // (one that is there stays, with what is in it, and its element says what the new answer says)
    const marker = () => at("[data-borgo-island]"); const there = marker(); there.append(" its own");
    await drawn("B", "three"); out.stays = [marker() === there, there.title, there.textContent];
    await drawn("A", "three"); out.other = [marker() === there, marker().textContent];
    return out;`);
  expect(got).toEqual({
    "the same": ["", true, true, true, " 1"],
    "another key": ["", false, false, false, " 0"],
    "no key": ["", false, false, false, " 0"],
    "another component": ["", false, false, false, " 0"],
    failed: ["load error false", "onehide 1"],
    hidden: "oneshow",
    // (it was away: a counter of its own again)
    shown: "onehide 0",
    alive: "onehide 1",
    row: ["", "axbc"],
    island: ["two"],
    stays: [true, "three", "two its own"],
    other: [false, "three"],
  });
});

test("rows that move keep the focus and the frame in them, where the browser can move a node", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `${CHANGES}
    const rows = (keys) => ["k", ...[...keys].map((k) => [k, ["h", "p", { id: k }, ["h", "input", {}], ["h", "iframe", {}], ["c", ${COUNTER}, null, { label: k }, []]]])];
    await say(rows("abcde"));
    for (const k of "abcde") at("#" + k + " iframe").contentWindow.mine = k;
    const seen = [];
    for (const keys of ["edcba", "xaybz", "a", "cab", "ca"]) {
      at("#a input").focus();
      const was = at("#a"); await say(rows(keys));
      const moves = "moveBefore" in Element.prototype;
      seen.push([[...here().children].map((p) => p.id).join(""), at("#a") === was, !moves || document.activeElement === at("#a input"), !moves || at("#a iframe").contentWindow.mine]);
    }
    return seen;`);
  expect(got.map((one) => (one as unknown[]).map((v) => (v === "a" ? true : v)))).toEqual([["edcba", true, true, true], ["xaybz", true, true, true], [true, true, true, true], ["cab", true, true, true], ["ca", true, true, true]]);
});

test("a layout that stays holds nothing of the pages that went in it", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "the count of a page's nodes is Chromium's");
  test.setTimeout(240_000);
  await start(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const nodes = async (from: number) => {
    const said = await run<unknown[]>(page, `${CHANGES}
      const all = [];
      for (let i = ${from}; i < ${from} + 60; i++) {
        const rows = Array.from({ length: 10 }, (_, j) => ["k" + ((i * 7 + j) % 40), ["f", ["w", j + 1, "waits"], ["c", ${TOGGLE}, null, { open: true }, [[j + 1, ["children"], 0, ["h", "p", {}, ["h", "b", {}, i]]]]]]]);
        all.push(...(await say(["g", "layout", "", ["h", "main", {}, ["k", ...rows]]], {}, rows.map((_, j) => ["w", T, j + 1, ["c", ${COUNTER}, null, {}, []]]))).said);
      }
      return all;`);
    expect(said).toEqual([]);
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Performance.getMetrics")).metrics.find((one) => one.name === "Nodes")!.value;
  };
  const one = await nodes(0);
  await nodes(60);
  expect(await nodes(120)).toBeLessThan(one + 150);
});

// ---- what an answer does over time. `run`: a function of the page, given what test/navigation-client/page.ts exports
const run = <T>(page: Page, body: string) => page.evaluate(`(async () => { const { byLine, app, T, first, read, settle, here, nodesOf } = nc; const files = { "app.js": app, "t.json": { "p-1": [2, ["h1", {}, 0], ["p", { class: 1 }, "x"]] } }; const html = () => JSON.stringify(nodesOf(here())); const click = async (at) => { here().querySelectorAll("[data-click]")[at].dispatchEvent(new MouseEvent("click", { bubbles: true })); await settle(here); }; ${body} })()`) as Promise<T>;
const COUNTER = 13;
const TOGGLE = 12;

test("parts that come in any order, one in another, one that fails: each in its own place", async ({ page }) => {
  await start(page);
  const got = await run<string[]>(page, `
    const lines = { 1: ["w", T, 1, ["f", "one ", ["w", 3, ["h", "i", {}, "w3"]]]], 2: ["w", T, 2, ["h", "b", {}, "two"]], 4: ["w", T, 4, null], 5: ["x", T, 5, "digest"], 3: ["w", T, 3, ["f", ["h", "u", {}, "three"], ["c", ${COUNTER}, null, { label: "in" }, []]]] };
    const orders = []; const mix = (left, done) => { if (!left.length) orders.push(done); for (const n of left) if (n !== 3 || done.includes(1)) mix(left.filter((x) => x !== n), [...done, n]); }; mix([1, 2, 3, 4, 5], []);
    const seen = new Set();
    for (const order of orders) {
      const a = byLine({ files });
      await a.feed(first());
      await a.feed(["n", T, ["f", "a", ["w", 1, ["h", "i", {}, "w1"]], ["w", 2, null], "b", ["h", "ul", {}, ["w", 4, ["h", "li", {}, "w4"]], ["h", "li", {}, "x"], ["w", 5, ["h", "li", {}, "stays"]]], "c"]]);
      for (const n of order) await a.feed(lines[n]);
      await a.feed(["z", T, 7]);
      await a.end();
      await settle(here);
      seen.add(JSON.stringify([a.said, read(here())]));
    }
    return [String(orders.length), ...seen];`);
  expect(got[0]).toBe("60");
  expect(got.slice(1)).toEqual([JSON.stringify([[], JSON.stringify(["aone ", ["xhtml:u", [], "three"], ["xhtml:button", ["|class=counter", "|data-click=true"], "in 0"], ["xhtml:b", [], "two"], "b", ["xhtml:ul", [], ["xhtml:li", [], "x"], ["xhtml:li", [], "stays"]], "c"])])]);
});

test("a part changes in place beside forms whose controls are named after what is asked of a node", async ({ page }) => {
  await start(page);
  const got = await run<[string[], string]>(page, `
    const names = ["nextSibling", "parentNode", "appendChild", "insertBefore", "childNodes", "removeChild", "firstChild", "remove"];
    const form = (id) => ["h", "form", { id }, ...names.map((name) => ["h", "input", { name }])];
    const a = byLine({ files });
    await a.feed(first());
    await a.feed(["n", T, ["f", form("a"), ["w", 1, ["f", form("gone"), form("gone too")]], form("b"), ["c", ${TOGGLE}, null, { open: true }, [[1, ["children"], 0, ["f", form("c"), ["w", 2, ["f", form("gone"), form("gone too")]], form("d")]]]]]]);
    await a.feed(["w", T, 1, ["f", form("late"), "text"]]);
    await a.feed(["w", T, 2, ["f", form("late 2"), "text 2"]]);
    await a.feed(["z", T, 4]); await a.end(); await settle(here);
    const list = () => JSON.stringify([...here().querySelectorAll("form")].map((f) => f.getAttribute("id")));
    const was = list(); await click(0); const hidden = list(); await click(0);
    return [a.said, [was, hidden, list()].join(" ")];`);
  expect(got).toEqual([[], '["a","late","b","c","late 2","d"] ["a","late","b"] ["a","late","b","c","late 2","d"]']);
});

test("what goes may be a circle, or a form whose controls have the names of ours", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `${CHANGES}
    const page = (n) => ["f",
      ["h", "svg", {}, n > 1 ? ["h", "g", {}] : ["f", ["h", "circle", { r: "3" }], ["h", "radialGradient", { r: "1" }]]],
      n > 1 ? null : ["f", ...["r", "o", "z", "k", "$l", "$e", "nodeType"].map((name) => ["h", "form", {}, ["h", "input", { name }]]), "end"],
      ["h", "p", {}, "stays"]];
    const one = await say(page(1));
    const p = at("p");
    const two = await say(page(2));
    return [one.said, two.said, at("p") === p, here().innerHTML.replace(/<!--.*?-->/g, "")];`);
  expect(got).toEqual([[], [], true, "<svg><g></g></svg><p>stays</p>"]);
});

test("a part that comes while the server child it stands in is hidden is there when the child is shown", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const a = byLine({ files }); const seen = [];
    await a.feed(first());
    await a.feed(["n", T, ["c", ${TOGGLE}, null, { open: true }, [[1, ["children"], 0, ["f", "a", ["w", 1, "wait"], ["c", ${COUNTER}, null, { label: "n" }, []]]]]]]);
    await settle(here); await click(1); seen.push(here().textContent); await click(0); seen.push(here().textContent);
    await a.feed(["w", T, 1, ["f", "late ", ["c", ${COUNTER}, null, { label: "l" }, []]]]); await a.feed(["z", T, 3]); await a.end();
    seen.push(here().textContent); await click(0); seen.push(here().textContent); await click(1); seen.push(here().textContent);
    return [a.said, ...seen];`);
  expect(got).toEqual([[], "hideawaitn 1", "show", "show", "hidealate l 0n 0", "hidealate l 1n 0"]);
});

test("a part takes the place of a fallback whose client component has changed what it shows, and is there for a server child first shown after it came", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const a = byLine({ files }); const seen = [];
    const held = (w) => ["f", "a", ["w", w, ["c", 19, null, {}, []]], "b"];
    await a.feed(first());
    await a.feed(["n", T, ["f", held(1), ["c", ${TOGGLE}, null, { open: true }, [[1, ["children"], 0, held(2)]]], ["c", ${TOGGLE}, null, {}, [[2, ["children"], 0, held(3)]]]]]);
    await settle(here); await click(0); await click(2); seen.push(here().textContent);
    for (const n of [1, 2, 3]) await a.feed(["w", T, n, ["h", "u", {}, "part " + n]]);
    await a.feed(["z", T, 5]); await a.end(); await settle(here); seen.push(here().textContent); await click(1); seen.push(here().textContent);
    return [a.said, ...seen];`);
  expect(got).toEqual([[], "amoresaidand saidbhideamoresaidand saidbshow", "apart 1bhideapart 2bshow", "apart 1bhideapart 2bhideapart 3b"]);
});

// (each answer the format can say, cut after each line and in the middle of each)
test("a cut answer loads the document once, wherever it is cut", async ({ page }) => {
  test.setTimeout(100_000);
  await start(page);
  const got = await run<unknown[]>(page, `
    const lines = [first(), ["n", T, ["f", ["t", "p-1", "title", "c"], ["w", 1, "wait"], ["c", ${COUNTER}, null, {}, []]]], ["d", T, "x-1", [0, "new"]], ["w", T, 1, ["t", "x-1"]], ["z", T, 4]].map((l) => JSON.stringify(l) + "\\n");
    const wrong = []; let count = 0;
    for (let i = 0; i <= lines.length; i++) for (const half of [0, 1]) {
      if (i === lines.length && half) continue;
      const a = byLine({ files });
      for (const l of lines.slice(0, i)) await a.feed(l);
      if (half) await a.feed(lines[i].slice(0, -1));
      await a.end(); count++;
      const whole = i === lines.length;
      const drawn = i > 1;
      if (JSON.stringify(a.said) !== JSON.stringify(whole ? [] : ["load truncated " + drawn])) wrong.push([i, half, a.said]);
    }
    return [count, wrong];`);
  expect(got).toEqual([11, []]);
});

test("an answer that another overtakes, at every line: only the last is on the page, and nothing is asked of the tab for the first", async ({ page }) => {
  test.setTimeout(100_000);
  await start(page);
  const got = await run<unknown[]>(page, `
    const lines = (n) => [first(), ["n", T, ["f", "page " + n, ["w", 1, "wait"], ["c", ${COUNTER}, null, { label: n }, []]]], ["w", T, 1, ["c", ${COUNTER}, null, { label: "late " + n }, []]], ["z", T, 3]];
    const wrong = []; let count = 0;
    for (const aborted of [false, true]) for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
      const [a, b] = [byLine({ files }), byLine({ files })];
      for (const l of lines("A").slice(0, i)) await a.feed(l);
      if (aborted) a.stop.abort();
      for (const l of lines("B").slice(0, j)) await b.feed(l);
      if (j < 2 && !aborted) { b.stop.abort(); continue; }
      for (const l of lines("A").slice(i)) await a.feed(aborted || i > 1 ? l : ["borgo"]);
      for (const l of lines("B").slice(j)) await b.feed(l);
      await b.end(); await a.end(); await settle(here); count++;
      const is = here().textContent;
      // (one that was not told to stop and never drew a page is wrong here on purpose: it says so, and touches nothing)
      const said = aborted || i > 1 ? [] : [i ? "load token false" : "load version false"];
      if (is !== "page Blate B 0B 0" || b.said.length || JSON.stringify(a.said) !== JSON.stringify(said)) wrong.push([aborted, i, j, is, a.said, b.said]);
    }
    return [count, wrong, self.said];`);
  expect(got).toEqual([40, [], []]);
});

test("a component that fails while the page is drawn: the document, once; in the page's own segment its notice, as a document shows", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const a = byLine({ files }); await a.feed(first()); await a.feed(["n", T, ["f", "x", ["c", 17, null, { now: true }, []]]]); await a.feed(["z", T, 2]); await a.end();
    return a.said;`);
  expect(got).toEqual(["load error true"]);
  for (const when of ["now", "click"])
    for (const own of ["", "&own=1"]) {
      await start(page);
      const [doc, nav] = await page.evaluate(async (q) => {
        const nc = (window as any).nc;
        const frame = document.createElement("iframe");
        frame.src = "/doc?" + q;
        document.body.append(frame);
        await new Promise((r) => (frame.onload = r));
        const inFrame = () => frame.contentDocument!.getElementById("root")!;
        const out: string[] = [];
        const said = await nc.answer("/nav?" + q);
        for (const root of [inFrame, nc.here]) {
          await nc.settle(root);
          const click = async (find: (b: Element) => boolean) => {
            Array.from(root().querySelectorAll("[data-click]") as NodeListOf<Element>).filter(find).forEach((b) => b.dispatchEvent(new MouseEvent("click", { bubbles: true })));
            await nc.settle(root);
          };
          await click((b) => b.textContent === "layout 0");
          await click((b) => b.textContent === "fail");
          out.push(nc.read(root()));
        }
        frame.remove();
        return [out[0], said.length ? said.join() : out[1]];
      }, "fails=" + when + own);
      expect(doc).toContain("layout 1");
      expect(doc).not.toContain('"the page"');
      expect(nav).toBe(doc);
    }
});

test("islands: the entry is asked for before the page is touched, told of each element, of the page that goes and of the one that came", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const answer = async (tab, n) => { const a = byLine({ files, ...tab }); await a.feed(first()); await a.feed(["i", T, "", [], { a: ["i", "load", {}] }]); await a.feed(["n", T, n]); await a.feed(["z", T, 3]); await a.end(); return a.said; };
    const island = ["f", "page ", ["h", "div", { "data-borgo-island": "i", "data-borgo-iid": "a" }], ["c", 0, null, {}, []]];
    const was = html(); const out = [await answer({}, island), html() === was];
    self.log = []; self.see = (x) => self.log.push([x === undefined ? "look" : typeof x === "function" ? "goes" : x.getAttribute("data-borgo-island") + " " + x.isConnected, here().textContent.includes("page ")]);
    self.entry = () => { self.log.push(["entry", here().textContent.includes("page ")]); self.__bi = self.see; };
    const entry = URL.createObjectURL(new Blob(["self.entry()"], { type: "text/javascript" }));
    out.push(await answer({ islands: "i.js", files: { ...files, "i.js": entry } }, island), self.log); self.log = [];
    out.push(await answer({}, "plain"), self.log); delete self.__bi;
    return out;`);
  expect(got).toEqual([["load component false"], true, [], [["entry", false], ["i false", false], ["goes", false], ["look", true]], [], [["goes", true], ["look", false]]]);
});

test("islands, by the entry a build writes: each works where it stands, in a child shown later and in a late part, once, and goes with its page", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    self.log = []; const seen = [];
    const island = (label) => ["h", "div", { "data-borgo-island": "Clock", "data-borgo-iid": label }, ["h", "button", { id: label }, label + " 0"]];
    const rows = (...labels) => ["i", T, "", [], Object.fromEntries(labels.map((label) => [label, ["Clock", "load", { label }]]))];
    // (no row says it: it is the page's own text, whatever it calls itself)
    const forged = ["f", ["h", "div", { "data-borgo-island": "Clock", "data-borgo-iid": "x", "data-borgo-client": "load", "data-borgo-props": '{"label":"evil"}' }], ["r", "p", {}, '<div data-borgo-island="Clock" data-borgo-iid="a" data-borgo-props="{}"></div>']];
    // (the button is the server's, there before the islands' file: it is pressed once its island has said it is up)
    const press = async (id) => { for (let i = 0; i < 2_000 && !self.log.includes("up " + id); i++) await new Promise((r) => setTimeout(r, 5)); document.getElementById(id).click(); await settle(here); };
    const a = byLine({ islands: "i.js", files: { ...files, "i.js": "/file/islands.js" } });
    await a.feed(first()); await a.feed(rows("a", "b"));
    await a.feed(["n", T, ["f", forged, island("a"), ["c", ${TOGGLE}, null, {}, [[1, ["children"], 0, island("b")]]], ["w", 1, "wait"]]]);
    await settle(here); await press("a");
    await a.feed(rows("c")); await a.feed(["w", T, 1, island("c")]); await a.feed(["z", T, 5]); await a.end(); await settle(here);
    await press("c"); await click(0); await press("b"); await press("b"); await press("a");
    seen.push(a.said, here().textContent, self.log); self.log = [];
    const b = byLine({ files }); await b.feed(first()); await b.feed(rows("d")); await b.feed(["n", T, ["f", "next ", island("d")]]); await b.feed(["z", T, 3]); await b.end(); await settle(here); await press("d");
    seen.push(b.said, here().textContent, self.log, self.said);
    return seen;`);
  expect(got).toEqual([[], "a 2hideb 2c 1", ["up a", "up c", "up b"], [], "next d 1", ["down a", "down c", "down b", "up d"], []]);
});

test("the first island of a tab may come in a late part: its entry is asked for then", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    self.log = [];
    const island = (label) => ["h", "div", { "data-borgo-island": "Clock", "data-borgo-iid": label }, ["h", "button", { id: label }, label + " 0"]];
    const a = byLine({ islands: "i.js", files: { ...files, "i.js": "/file/islands.js" } });
    await a.feed(first()); await a.feed(["n", T, ["w", 1, "wait"]]); await settle(here);
    for (let i = 0; i < 2_000 && here().textContent !== "wait"; i++) await new Promise((r) => setTimeout(r, 5));
    const before = here().textContent;
    await a.feed(["i", T, "", [], { c: ["Clock", "load", { label: "c" }] }]); await a.feed(["w", T, 1, island("c")]); await a.feed(["z", T, 4]); await a.end(); await settle(here);
    for (let i = 0; i < 2_000 && !self.log.includes("up c"); i++) await new Promise((r) => setTimeout(r, 5));
    document.getElementById("c").click(); await settle(here);
    return [before, a.said, here().textContent, self.log];`);
  expect(got).toEqual(["wait", [], "c 1", ["up c"]]);
});

test("a visitor with no token yet, and a page whose component file does not come or whose templates it was not told, load the document: nothing was touched", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const was = html(); const out = [];
    for (const [tab, n] of [[{ csrf: () => undefined }, ["h", "form", {}, ["h", "input", { type: "hidden", name: "__borgo_csrf" }]]], [{ files: { ...files, "app.js": "/file/none.js" } }, "x"], [{ held: new Map() }, "x"]]) {
      const a = byLine({ files, ...tab }); await a.feed(first()); await a.feed(["n", T, n]); await a.end(); out.push(a.said, html() === was);
    }
    return out;`);
  expect(got).toEqual([["load csrf false"], true, ["load component false"], true, ["load template false"], true]);
});

// The limits of 3, against the stack: each shape at the depth the format lets through, and again where half of the stack
// is in use already when React is asked to draw it. Elements in lines of text (<span>): Chromium's own layout does not
// live through some 200 blocks in one another, in a document either
test("the deepest answers the limits let through are drawn, and what is deeper is refused", async ({ page }) => {
  test.setTimeout(100_000);
  await start(page);
  const got = await run<Record<string, unknown>>(page, `
    // (the line's own bracket, and what each shape spends)
    const nest = (n, one, last) => { let v = last; for (let i = 0; i < n; i++) v = one(v, i); return v; };
    const shapes = {
      elements: nest(498, (v) => ["h", "span", {}, v], "x"),
      "elements in a server child": ["c", 0, null, {}, [[1, ["children"], 0, nest(494, (v) => ["h", "span", {}, v], "x")]]],
      "components, and what the last shows made anew in a drawing": nest(99, (v, i) => ["c", 0, null, {}, [[1000 + i, ["children"], 0, v]]], ["c", 16, null, { open: true }, [[1, ["children"], 0, nest(190, (v) => ["h", "g", {}, v], "x")]]]),
      fragments: nest(498, (v) => ["f", v], "x"),
      drawings: nest(498, (v) => ["h", "g", {}, v], "x"),
      lists: nest(249, (v) => ["k", [null, v]], "x"),
      "components, each in a server child": nest(100, (v, i) => ["c", 0, null, {}, [[1000 + i, ["children"], 0, v]]], "x"),
      "components, each in a described one": nest(100, (v, i) => ["c", 0, null, {}, [[1000 + i, ["children"], 1, v]]], "x"),
      "components that show a server child twice": nest(9, (v, i) => ["c", 9, null, {}, [[1000 + i, ["children"], 0, v]]], "x"),
      "components in elements": nest(100, (v, i) => ["c", 18, null, {}, [[1000 + i, ["children"], 0, ["h", "span", {}, v]]]], "x"),
      "components in a described child of one another": nest(100, (v, i) => ["c", 18, null, {}, [[1000 + i, ["children"], 1, ["e", "i", null, {}, v]]]], "x"),
      "a described child": ["c", 0, null, {}, [[1, ["children"], 1, nest(494, (v) => ["a", v], "x")]]],
      "described elements": ["c", 0, null, {}, [[1, ["children"], 1, nest(494, (v) => ["e", "span", null, {}, v], "x")]]],
      props: ["c", 0, null, { v: nest(127, (v) => [v], 1) }, []],
    };
    const deeper = {
      elements: nest(499, (v) => ["h", "div", {}, v], "x"),
      "components, each in a server child": nest(101, (v, i) => ["c", 0, null, {}, [[1000 + i, ["children"], 0, v]]], "x"),
      props: ["c", 0, null, { v: nest(130, (v) => [v], 1) }, []],
    };
    const draw = async (n, spent = 0) => { const a = byLine({ files, spent }); await a.feed(first()); await a.feed(["n", T, n]); await a.feed(["z", T, 2]); await a.end(); await settle(here); return a.said.join() || (here().textContent.length > 0 ? "drawn" : "nothing"); };
    const out = { drawn: {}, refused: {}, half: {}, said: self.said };
    for (const [name, n] of Object.entries(shapes)) out.drawn[name] = await draw(n);
    for (const [name, n] of Object.entries(shapes)) out.half[name] = await draw(n, 0.5);
    for (const [name, n] of Object.entries(deeper)) out.refused[name] = await draw(n);
    out.after = await draw(["h", "p", {}, "still here"]);
    return out;`);
  expect(Object.entries(got.drawn as object).filter(([, how]) => how !== "drawn")).toEqual([]);
  expect(Object.entries(got.half as object).filter(([, how]) => how !== "drawn")).toEqual([]);
  expect(new Set(Object.values(got.refused as object))).toEqual(new Set(["load limit false"]));
  expect([got.after, got.said]).toEqual(["drawn", []]);
});

test("no sink but one, and none that a page can put its own in the way of", async ({ page }) => {
  await start(page);
  // (every way a browser has of reading text as markup or as code is made to say so; the one node that is markup, "r",
  // is the only one that may)
  const got = await run<unknown[]>(page, `
    const used = [];
    const inner = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    Object.defineProperty(Element.prototype, "innerHTML", { ...inner, set(v) { used.push(v); inner.set.call(this, v); } });
    for (const [of, name] of [[Element.prototype, "insertAdjacentHTML"], [Element.prototype, "setHTMLUnsafe"], [Range.prototype, "createContextualFragment"], [DOMParser.prototype, "parseFromString"], [Document.prototype, "write"], [self, "eval"]]) if (of[name]) of[name] = () => { used.push(name); };
    const bad = '"><img src=x onerror=self.said.push(1)><script>self.said.push(2)</scr' + "ipt>";
    const a = byLine({ files }); await a.feed(first());
    await a.feed(["n", T, ["f", bad, ["t", "p-1", bad, bad], ["h", "div", { title: bad, "data-x": bad }, bad], ["h", "textarea", {}, bad], ["h", "iframe", { title: bad }, bad], ["c", ${COUNTER}, bad, { label: bad }, []], ["c", 0, null, {}, [[1, ["children"], 1, ["e", "b", bad, { title: bad }, bad]]]], ["w", 1, bad], ["r", "p", {}, "<b>the one</b>"]]]);
    await a.feed(["w", T, 1, bad]); await a.feed(["z", T, 3]); await a.end(); await settle(here);
    return [a.said, used, here().querySelectorAll("img, script").length, self.said];`);
  expect(got).toEqual([[], ["<b>the one</b>"], 0, []]);
});
