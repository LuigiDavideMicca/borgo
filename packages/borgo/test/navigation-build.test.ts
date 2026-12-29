import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyPages, type ParseSync } from "../src/boundaries";
import { navigationBuild } from "../src/build";
import { named, NAVIGATION_FORMAT, navigationBuildId, readNavigation, templateId, setName, templatesOf, writeNavigation, type ModuleDraws, type NavigationIo, type Template } from "../src/navigation-build";
import { rendererSwitches } from "../src/ssr-string/switches";
import { decode } from "./navigation-format";
import { engine, transform } from "./ssr-string/engine";

// docs/design/navigation-format.md, 2.5. What a route's public file may hold: the templates everybody is drawn who is
// drawn the page. An app in memory: the files by name, a request resolved by its last part
const draws = (source: string, file = "m.tsx"): ModuleDraws => {
  const made = transform(source, file, "", null, null, { nav: true } as never);
  if (made.error) throw new Error(made.error);
  return made.nav;
};
function app(files: Record<string, string>): NavigationIo {
  const known = new Map<string, ModuleDraws>();
  return {
    // (what is not in the list is a "use client" module, a package or borgo's own)
    module: (file) => (file in files ? (known.get(file) ?? known.set(file, draws(files[file]!, `${file}.tsx`)).get(file)!) : null),
    resolve: (request) => request.replace(/^.*\//, ""),
  };
}
const fileOf = (files: Record<string, string>, layouts: string[] = []) => JSON.stringify(templatesOf(app(files), { file: "page", layouts }));
const REACT = `import { Suspense, Fragment, StrictMode, Activity, memo, forwardRef, createContext } from "react";\n`;
const PUBLIC = `<h1 id="p">PUBLIC</h1>`;
const SECRET = `<p id="s">SECRET</p>`;

// each draws PUBLIC to everybody, and SECRET to some
const hidden: Record<string, string | Record<string, string>> = {
  "an early return": `export default function P({ ok }) { if (!ok) return ${PUBLIC}; return <main id="m">${SECRET}</main>; }`,
  "an early return of nothing": `const S = ({ ok }) => { if (!ok) return null; return ${SECRET}; };\nexport default function P() { return <main id="m">${PUBLIC}<S /></main>; }`,
  "?:": `export default function P({ ok }) { return <main id="m">${PUBLIC}{ok ? ${SECRET} : null}</main>; }`,
  "?: of components": `const S = () => ${SECRET}; const N = () => <i id="n">n</i>;\nexport default function P({ ok }) { return <main id="m">${PUBLIC}{ok ? <S /> : <N />}</main>; }`,
  "&&": `export default ({ ok }) => <main id="m">${PUBLIC}{ok && ${SECRET}}</main>;`,
  "||": `export default ({ no }) => <main id="m">${PUBLIC}{no || ${SECRET}}</main>;`,
  "??": `export default ({ no }) => <main id="m">${PUBLIC}{no ?? ${SECRET}}</main>;`,
  "the whole page a ?:": { page: `import L from "./layout2";\nexport default ({ ok }) => ok ? ${SECRET} : null;`, layout: `export default ({ children }) => <div id="d">${PUBLIC}{children}</div>;` },
  "a switch": `const S = ({ k }) => { switch (k) { case 1: return ${SECRET}; } };\nexport default () => <main id="m">${PUBLIC}<S k={1} /></main>;`,
  "a loop": `const S = ({ rows }) => { for (const r of rows) return ${SECRET}; };\nexport default ({ rows }) => <main id="m">${PUBLIC}<S rows={rows} /></main>;`,
  "a while and a break": `const S = ({ ok }) => { while (ok) { return ${SECRET}; } };\nexport default ({ ok }) => <main id="m">${PUBLIC}<S ok={ok} /></main>;`,
  "try and catch": `const S = ({ check }) => { try { check(); return ${SECRET}; } catch {} };\nexport default () => <main id="m">${PUBLIC}<S /></main>;`,
  "a catch that answers": `const S = ({ check }) => { try { check(); } catch { return null; } return ${SECRET}; };\nexport default () => <main id="m">${PUBLIC}<S /></main>;`,
  "a finally that answers": `const S = ({ no }) => { try { } finally { if (no) return null; } return ${SECRET}; };\nexport default () => <main id="m">${PUBLIC}<S /></main>;`,
  "a label": `const S = ({ no }) => { a: { if (no) break a; return ${SECRET}; } };\nexport default () => <main id="m">${PUBLIC}<S /></main>;`,
  "a list": `export default ({ rows }) => <main id="m">${PUBLIC}{rows.map((r) => <p id="s" key={r}>SECRET</p>)}</main>;`,
  "a function called": `export default ({ ok }) => { const s = () => ${SECRET}; return <main id="m">${PUBLIC}{ok ? s() : null}</main>; };`,
  "what waits, and may fail": `const S = async ({ check }) => { await check(); return ${SECRET}; };\nexport default () => <main id="m">${PUBLIC}<Suspense><S /></Suspense></main>;`,
  "what stands in": `export default ({ x }) => <main id="m">${PUBLIC}<Suspense fallback={${SECRET}}>{x}</Suspense></main>;`,
  "a hidden part": `export default ({ ok }) => <main id="m">${PUBLIC}<Activity mode={ok ? "visible" : "hidden"}>${SECRET}</Activity></main>;`,
  "a component in a prop": `const S = () => ${SECRET}; const Pick = ({ of: Of, ok }) => ok ? <Of /> : null;\nexport default ({ ok }) => <main id="m">${PUBLIC}<Pick of={S} ok={ok} /></main>;`,
  "an element in a prop": `const Show = ({ ok, what }) => ok ? what : null;\nexport default ({ ok }) => <main id="m">${PUBLIC}<Show ok={ok} what={${SECRET}} /></main>;`,
  "a component chosen at run time": `const S = () => ${SECRET}; const N = () => <i id="n">n</i>;\nexport default ({ ok }) => { const Of = ok ? S : N; return <main id="m">${PUBLIC}<Of /></main>; };`,
  "a component given another value": `let S = () => <i id="n">n</i>; const T = () => ${SECRET};\nif (globalThis.x) S = T;\nexport default () => <main id="m">${PUBLIC}<S /></main>;`,
  "a name that is another component inside": { page: `import { S } from "./s";\nexport default ({ S: Other }) => { const S = Other; return <main id="m">${PUBLIC}<S /></main>; };`, s: `export const S = () => ${SECRET};` },
  "a guard around it": `const Guard = ({ ok, children }) => ok ? children : null;\nconst S = () => ${SECRET};\nexport default ({ ok }) => <main id="m">${PUBLIC}<Guard ok={ok}><S /></Guard></main>;`,
  "a guard in another module, through a barrel": { page: `import { Guard } from "./all";\nimport { S } from "./s";\nexport default () => <main id="m">${PUBLIC}<Guard><S /></Guard></main>;`, all: `export * from "./guard"; export { S } from "./s";`, guard: `export function Guard({ children }) { if (globalThis.no) return null; return <div id="g">{children}</div>; }`, s: `export const S = () => ${SECRET};` },
  "a guard that is not of the app": `import { OnlyIfDrawn } from "borgo-framework";\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<OnlyIfDrawn><S /></OnlyIfDrawn></main>;`,
  "children that are written over": `const Box = ({ children, no }) => { if (no) children = null; return <div id="b">b{children}</div>; };\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "children written over in the props": `const Box = (props) => { if (props.no) props.children = null; return <div id="b">b{props.children}</div>; };\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "props that somebody else is given": `const Box = (props) => { hide(props); return <div id="b">b{props.children}</div>; };\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "other children of the same name": `const Box = ({ children }) => { const f = (children) => children; return <div id="b">b{f(null)}</div>; };\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "children declared again": `const Box = ({ children }) => { var children = null; return <div id="b">b{children}</div>; };\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "what only a document has": `export default () => <main id="m">${PUBLIC}<noscript><p id="s">SECRET</p></noscript></main>;`,
  "children with something in their stead": `const Box = ({ children: kids = null }) => <div id="b">b{kids}</div>;\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Box><S /></Box></main>;`,
  "a wrapper of the app's": `const gated = (C) => (p) => p.ok ? <C {...p} /> : ${PUBLIC};\nexport default gated(function P() { return ${SECRET}; });`,
  "what a wrapper holds is not what it exports": `const gated = (f) => f();\nexport default gated(() => { function S() { return ${SECRET}; } return () => (globalThis.ok ? <S /> : null); });`,
  "an element kept in a variable": `const s = ${SECRET};\nexport default ({ ok }) => <main id="m">${PUBLIC}{ok ? s : null}</main>;`,
  "a text of another module": { page: `import { TEXT } from "./texts";\nexport default () => <main id="m">${PUBLIC}<p id="s">{TEXT}</p></main>;`, texts: `export const TEXT = "SECRET";` },
  "a text chosen": `export default ({ ok }) => <main id="m">${PUBLIC}<p title={ok ? "SECRET" : ""}>x{ok ? "SECRET" : ""}</p></main>;`,
  "a client component around it": { page: `import { Tabs } from "./client-only";\nconst S = () => ${SECRET};\nexport default () => <main id="m">${PUBLIC}<Tabs><S /></Tabs></main>;` },
  "an element whose handler and ref say it": `export default () => <main id="m">${PUBLIC}<p id="x" key="SECRET" onClick={() => alert("SECRET")} suppressHydrationWarning={"SECRET"}>x</p></main>;`,
  "a comment": `export default () => <main id="m">${PUBLIC}{/* SECRET */}<p id="x">x</p></main>;`,
};
for (const [name, source] of Object.entries(hidden)) {
  test(`not in the public file: ${name}`, () => {
    const files = typeof source === "string" ? { page: source } : source;
    const with_ = Object.fromEntries(Object.entries(files).map(([file, text]) => [file, REACT + text]));
    const text = fileOf(with_, "layout" in files ? ["layout"] : []);
    expect(text).not.toContain("SECRET");
    // (what everybody is drawn is there, where the page has any of its own that is sure)
    if (!["an early return", "a wrapper of the app's", "what a wrapper holds is not what it exports"].includes(name)) expect(text).toContain("PUBLIC");
  });
}

// ...and what is drawn to everybody is there, by every road that is sure
const shown: Record<string, string | Record<string, string>> = {
  "statements before the one return, a throw among them": `export default async function P({ load }) { const a = await load(); if (!a) throw new Error("x"); const b = [1].map((x) => { return x; }); return <main id="m">${SECRET}</main>; }`,
  "fragments, arrays, types, a sequence, React's wrappers": `const Ctx = createContext(0);\nexport default () => (0, (<><StrictMode><Fragment>{[<Ctx value={1}>{${SECRET} as any}</Ctx>]}</Fragment></StrictMode></>));`,
  "a component used conditionally and not": `const S = () => ${SECRET};\nexport default ({ ok }) => <main id="m">m{ok ? <S /> : null}<S /></main>;`,
  "memo and forwardRef": `const S = memo(forwardRef(function (p, r) { return ${SECRET}; }));\nexport default () => <main id="m">m<S /></main>;`,
  "a component around it that draws its children": { page: `import Card from "./card";\nconst S = () => ${SECRET};\nexport default () => <main id="m">m<Card><S /></Card></main>;`, card: `import { Box as B } from "./all";\nfunction Card(props) { return <B>{props.children}</B>; }\nexport { Card as default };`, all: `export * from "./box";`, box: `export const Box = ({ children, title }) => { const id = "b" + title; return <div id={id}>b{children}</div>; };` },
  "under html and body": `export default () => <html lang="en"><body>${SECRET}</body></html>;`,
  "its layouts draw the page": { page: `export default () => ${SECRET};`, layout: `export default function L({ children }) { return <html><body><div id="l">l{children}</div></body></html>; }` },
};
for (const [name, source] of Object.entries(shown)) {
  test(`in the public file: ${name}`, () => {
    const files = Object.fromEntries(Object.entries(typeof source === "string" ? { page: source } : source).map(([file, text]) => [file, REACT + text]));
    expect(fileOf(files, "layout" in files ? ["layout"] : [])).toContain("SECRET");
  });
}

test("a layout that may answer in place of the page hides it, and every layout inside", () => {
  const files = {
    page: `export default () => ${SECRET};`,
    inner: `export default ({ children }) => <div id="i">SECRET of the inner layout{children}</div>;`,
    outer: `const Out = () => <div id="o">PUBLIC</div>;\nexport default ({ user, children }) => { return <main id="m">PUBLIC<Out />{user ? children : <p id="l">sign in</p>}</main>; };`,
  };
  const text = fileOf(files, ["outer", "inner"]);
  expect(text).toContain("PUBLIC");
  expect(text).not.toContain("SECRET");
  expect(text).not.toContain("sign in");
});

test("components that draw one another end", () => {
  const files = { page: `import { B } from "./b";\nexport const A = ({ children }) => <div id="a">A<B>{children}</B></div>;\nexport default () => <A>${SECRET}<A /></A>;`, b: `import { A } from "./page";\nexport const B = ({ children }) => <div id="b">B<A>{children}</A></div>;` };
  const text = fileOf(files);
  expect(text).toContain('"B"');
  expect(text).not.toContain("SECRET");
});

const only = (source: string): Template => {
  const all = [...draws(`export default (p) => ${source};`).templates.values()];
  expect(all).toHaveLength(1);
  return all[0]!;
};
test("a template is the document's own names, values and texts", () => {
  expect(only(`<label className="a" htmlFor="b" tabIndex={0} hidden data-on={true} style={{ marginTop: 1 }}>x</label>`)).toEqual([1, ["label", { class: "a", for: "b", tabindex: "0", hidden: "", "data-on": "true", style: 0 }, "x"]]);
  expect(only(`<a href="java\\nscript:x" title={p.t}>a &amp; &lt;b&gt;{p.x}{"q\\"\\r\\n\\0'"}<br/></a>`)).toEqual([2, ["a", { href: "java\\nscript:x", title: 0 }, "a & <b>", 1, `q"\n'`, ["br", {}]]]);
  expect(only(`<a href={"javascript:alert(1)"}>x</a>`)).toEqual([0, ["a", { href: "javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')" }, "x"]]);
  expect(only(`<p title={"a\\r\\0\\"<"}>x</p>`)).toEqual([0, ["p", { title: `a\n\uFFFD"<` }, "x"]]);
  expect(only(`<a href="">x</a>`)).toEqual([0, ["a", { href: "" }, "x"]]);
  expect(only(`<svg viewBox="0 0 1 1" strokeWidth={2}><use xlinkHref="#a"/><p>{"a"}{"b"}</p></svg>`)).toEqual([0, ["svg", { viewBox: "0 0 1 1", "stroke-width": "2" }, ["use", { "xlink:href": "#a" }], ["p", {}, "a", "b"]]]);
});
test("what a template cannot say stays an element: names a reader refuses, elements with rules of their own, a name twice", () => {
  // (each stands in a <div> with a text, which is a template all the same, and there it is a hole or gone)
  for (const [jsx, left] of [
    [`<p nonce="N">x</p>`, "nonce"],
    [`<p nonce={p.n}>x</p>`, "nonce"],
    [`<p onclick={p.n}>x</p>`, "onclick"],
    [`<p className="a" class="b">x</p>`, `"b"`],
    [`<p className="a" class={p.c}>x</p>`, `"a"`],
    [`<p defaultValue={p.v}>x</p>`, "defaultValue"],
    [`<p onClick={p.a && p.b}>x</p>`, '"":'],
    [`<textarea defaultValue="V"/>`, "textarea"],
    [`<pre>{"\\nV"}</pre>`, "pre"],
    [`<select defaultValue="V"><option value="V">o</option></select>`, "select"],
    [`<input name="__borgo_csrf" value="TOKEN"/>`, "TOKEN"],
    [`<script>{"V"}</script>`, "script"],
    [`<b dangerouslySetInnerHTML={{ __html: "V" }}/>`, "V"],
  ] as const) {
    const text = JSON.stringify([...draws(`export default (p) => <div id="d">t${jsx}</div>;`).templates.values()]);
    expect(text).toContain('"t",');
    expect({ jsx, there: text.includes(left) }).toEqual({ jsx, there: false });
  }
});
test("naming an attribute for a template leaves nothing unescaped behind for a page", () => {
  const style = { [`a"><img src=x onerror=1 b`]: "1" };
  const React = require("react") as typeof import("react");
  expect(engine.compileHelpers.bare(() => engine.compileHelpers.attr("style", style))[1]).toContain('"><img');
  expect(engine.renderToHtml(React.createElement("p", { style }), {})).not.toContain("<img");
  expect(engine.renderToHtml(React.createElement("p", { title: `"<` }), {})).toBe('<p title="&quot;&lt;"></p>');
  expect(() => engine.compileHelpers.bare(() => { throw new Error("x"); })).toThrow("x");
  expect(engine.renderToHtml(React.createElement("p", null, "<"), {})).toBe("<p>&lt;</p>");
});
test("the reader of the format takes the templates as they are written, and every hole is one of theirs", () => {
  const io = app({ page: `export default (p) => <main id="m"><h1 title={p.t}>T{p.a}</h1><p id="x">a{p.b}<br/></p></main>;` });
  const templates = templatesOf(io, { file: "page", layouts: [] });
  const [id] = Object.keys(templates);
  const wire = [["borgo", 1, "abc12345", "b", "r", { tpl: "t.json" }], ["n", "abc12345", ["t", id!, "t<", "a", 7]], ["z", "abc12345", 2]].map((l) => JSON.stringify(l) + "\n").join("");
  expect((decode(Buffer.from(wire), { build: "b", file: "t.json", templates: templates as never }) as { dom: unknown }).dom).toEqual([["main", { id: "m" }, ["h1", { title: "t<" }, "Ta"], ["p", { id: "x" }, "a7", ["br", {}]]]] as never);
});

test("a template is one on every system: line ends, and the first output is the same with the second or without", () => {
  const source = `export default (p) => (\n  <main title={\`x\ny\`}>\n    a\n    b {\`q\nr\`}\n    <p id="p">\n      c\n    </p>{p.x}\n  </main>\n);`;
  expect([...draws(source.replaceAll("\n", "\r\n")).templates.values()]).toEqual([...draws(source).templates.values()]);
  expect(transform(source, "m.tsx", "r", null, null, { nav: true } as never).code).toBe(transform(source, "m.tsx", "r").code);
  expect(transform(source, "m.tsx", "r").nav).toBeUndefined();
});

test("the id of the build: what the halves share, in no order, and nothing else", () => {
  const files = ["t-1.json", "t-2.json"], code = ["b-1.js", "b-2.js"];
  const id = navigationBuildId(files, code);
  expect(id).toMatch(/^[0-9a-f]{16}$/);
  expect(navigationBuildId([...files].reverse(), [...code, "b-1.js"])).toBe(id);
  const others = [navigationBuildId(["t-1.json", "t-3.json"], code), navigationBuildId(files, ["b-1.js", "b-3.js"]), navigationBuildId(files, code, NAVIGATION_FORMAT + 1), navigationBuildId([...files, "b-1.js"], ["b-2.js"])];
  expect(new Set([id, ...others]).size).toBe(5);
  // a word of a template is another set, and so another build
  const of = (word: string) => setName(templatesOf(app({ page: `export default () => <p id="a">${word}</p>;` }), { file: "page", layouts: [] }));
  expect(of("a")).toMatch(/^[0-9a-f]{12}$/);
  expect(of("a")).not.toBe(of("b"));
  expect(() => named([[0, "a"], [0, "b"]], () => "same")).toThrow("one name");
  expect(named([[0, "a"], [0, "a"]]).size).toBe(1);
  expect(templateId([0, "a"])).toMatch(/^[\w-]{8}$/);
});

test("the client modules of a page are in one order on every system, when a navigation asks", () => {
  const parse = (require("oxc-parser") as { parseSync: ParseSync }).parseSync;
  const sources = (sep: string) => ({ [`${sep}app${sep}page.tsx`]: `import "./1"; import "./2"; import {A} from "./1"; import {B} from "./2";`, [`${sep}app${sep}aB${sep}x.tsx`]: `"use client"; export const A = 1;`, [`${sep}app${sep}a${sep}y.tsx`]: `"use client"; export const B = 1;` });
  const order = (sep: string, ordered: boolean) => {
    const files = sources(sep);
    const where = (file: string) => file.replaceAll(sep, "/");
    const page = classifyPages([{ file: "page.tsx", roots: [`${sep}app${sep}page.tsx`] }], { read: (file) => files[file]!, resolve: (request) => `${sep}app${sep}${request === "./1" ? `aB${sep}x.tsx` : `a${sep}y.tsx`}`, parse, ...(ordered ? { order: where } : {}) }, where);
    return page.pages["page.tsx"]!.modules.map((m) => where(m.file));
  };
  expect(order("\\", true)).toEqual(order("/", true));
  // (without it they are as they were, which is not one order: the reason there is one)
  expect(order("\\", false)).not.toEqual(order("/", false));
});

test("only with both variables, not under dev and not in an export", () => {
  const on = { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1" };
  expect(navigationBuild(false, on)).toBe(true);
  expect(navigationBuild(true, on)).toBe(false);
  expect(navigationBuild(false, { ...on, BORGO_STATIC: "1" })).toBe(false);
  expect(navigationBuild(false, { BORGO_ENGINE: "2" })).toBe(false);
  expect(navigationBuild(false, { BORGO_NAVIGATION: "1" })).toBe(false);
  expect(rendererSwitches({}).navigationBuild).toBe(false);
});
test("the record of a build is read back, and one that is not a record is none", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-nav-"));
  try {
    expect(readNavigation(dir)).toBeNull();
    const record = { build: "0123456789abcdef", client: "nav-abc123.js", routes: { "index.tsx": "0123456789ab" }, templates: { "0123456789ab": { a: [0, "x"] } } };
    writeNavigation(dir, record);
    expect(readNavigation(dir)).toEqual(record);
    writeNavigation(dir, { ...record, routes: { ...record.routes, "x.tsx": "constructor" } });
    expect(readNavigation(dir)).toEqual(record);
    writeFileSync(join(dir, readdirSync(dir)[0]!), "{");
    expect(readNavigation(dir)).toBeNull();
    expect(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")).toBe("{");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
