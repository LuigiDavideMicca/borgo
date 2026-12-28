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
    const answer = async (tab, n) => { const a = byLine({ files, ...tab }); await a.feed(first()); await a.feed(["n", T, n]); await a.feed(["z", T, 2]); await a.end(); return a.said; };
    const island = ["f", "page ", ["h", "div", { "data-borgo-island": "i" }], ["c", 0, null, {}, []]];
    const was = html(); const out = [await answer({}, island), html() === was];
    self.log = []; self.see = (x) => self.log.push([x === undefined ? "look" : x === null ? "goes" : x.getAttribute("data-borgo-island") + " " + x.isConnected, here().textContent.includes("page ")]);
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
    const island = (label) => ["h", "div", { "data-borgo-island": "Clock", "data-borgo-props": JSON.stringify({ label }) }, ["h", "button", { id: label }, label + " 0"]];
    const press = async (id) => { document.getElementById(id).click(); await settle(here); };
    const a = byLine({ islands: "i.js", files: { ...files, "i.js": "/file/islands.js" } });
    await a.feed(first());
    await a.feed(["n", T, ["f", island("a"), ["c", ${TOGGLE}, null, {}, [[1, ["children"], 0, island("b")]]], ["w", 1, "wait"]]]);
    await settle(here); await press("a");
    await a.feed(["w", T, 1, island("c")]); await a.feed(["z", T, 3]); await a.end(); await settle(here);
    await press("c"); await click(0); await press("b"); await press("b"); await press("a");
    seen.push(a.said, here().textContent, self.log); self.log = [];
    const b = byLine({ files }); await b.feed(first()); await b.feed(["n", T, ["f", "next ", island("d")]]); await b.feed(["z", T, 2]); await b.end(); await settle(here); await press("d");
    seen.push(b.said, here().textContent, self.log, self.said);
    return seen;`);
  expect(got).toEqual([[], "a 2hideb 2c 1", ["up a", "up c", "up b"], [], "next d 1", ["down a", "down c", "down b", "up d"], []]);
});

test("a visitor with no token yet, and a page whose first component file does not come, load the document: nothing was touched", async ({ page }) => {
  await start(page);
  const got = await run<unknown[]>(page, `
    const was = html(); const out = [];
    for (const [tab, n] of [[{ csrf: () => undefined }, ["h", "form", {}, ["h", "input", { type: "hidden", name: "__borgo_csrf" }]]], [{ files: { ...files, "app.js": "/file/none.js" } }, "x"], [{ files: { ...files, "t.json": "/file/none.json" } }, "x"]]) {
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
