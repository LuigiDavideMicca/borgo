// Program of escape-fuzz.test.ts. Random hostile inputs in every context the renderer writes: (1) the output must
// equal react-dom/server's byte for byte, (2) parsed by a real HTML parser (HTMLRewriter) no injected element or
// attribute may exist, and no attribute whose name begins with "on" outside a custom element (where React writes
// every valid name, and so does the renderer). Run twice: with the JavaScript escape and with Bun.escapeHTML.
import * as React from "react";
import { jsx } from "react/jsx-runtime";
import { renderToString } from "react-dom/server";
import { escapeHtml, FULL, renderToHtml, report, setNativeEscape } from "../engine";
const N = FULL ? 20000 : 2500;
let seed = 0x9e3779b9;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
const atoms = ["<", ">", '"', "'", "&", "/", "=", " ", "\n", "\t", "\0", "\u2028", "\u2029", "\ud83d", "\ude00", "é", "-->", "<!--", "</script>", "</SCRIPT >", "<script>", "</style>", "</sTyle>", "<style>", "</textarea>", "</title>", "</option>", "<x-pwn>", '" x-pwn="1', "' x-pwn='1", " x-pwn=1 ", "><x-pwn>", "javascript:", "JaVa\tScRiPt:alert(1)", "\u0001javascript:x", "&lt;", "&#x27;", "&amp;quot;", "\\", "`", "${", "}}", "{{", "\r", "]]>", "<![CDATA[", "<?", "url(", ")", ";", ":", "x", "a", "1", "onload", "expression("];
const str = () => { let s = ""; const n = 1 + Math.floor(rnd() * 8); for (let i = 0; i < n; i++) s += atoms[Math.floor(rnd() * atoms.length)]; return s; };
const names = () => { const pool = ["title", "className", "id", "href", "src", "data-x", "aria-label", "alt", "value", "placeholder", "name", "lang", "role", "action", "formAction", "xlinkHref", "download", "content", "style2", "srcSet", "poster", "cite", "data", "is", "slot", "itemProp", "onclick", "onMouseOver", "ONLOAD", "srcdoc", "formaction"]; return rnd() < 0.15 ? str().slice(0, 12) : pool[Math.floor(rnd() * pool.length)]; };
const h = React.createElement;
// The shapes a props object reaches a renderer in, beyond a plain literal. jsx() hands a config without a key to
// the element as its props, as it is; with a key it copies by ASSIGNMENT, so a "__proto__" key of a JSON row
// becomes the prototype of the props. React writes own props only, and so must the renderer: whatever is drawn
// here for the inherited side (markup, handlers, urls, a style, children) may appear in neither output.
function hostile(voidTag: boolean): any {
  const o: any = { dangerouslySetInnerHTML: { __html: "<x-pwn></x-pwn>" }, onclick: str(), onClick: str(), href: "javascript:" + str(), style: { color: str() }, className: str(), "x-pwn": "1", nonce: str(), value: str() };
  if (!voidTag && rnd() < 0.5) { delete o.dangerouslySetInnerHTML; o.children = h("x-pwn", null); }
  return o;
}
function shaped(p: any, voidTag: boolean): any {
  const r = rnd();
  if (r < 0.70) return p;
  // a row of JSON with a "__proto__" key, spread with a key
  if (r < 0.80) { const row = JSON.parse(JSON.stringify({ key: "k" }).slice(0, -1) + ',"__proto__":' + JSON.stringify(hostile(voidTag), (_k, v) => (v && v.$$typeof ? undefined : v)) + "}"); return Object.assign(row, p); }
  // props that inherit, with no key
  if (r < 0.86) return Object.assign(Object.create(hostile(voidTag)), p);
  if (r < 0.90) return Object.assign(Object.create(null), p);
  if (r < 0.94) return new Proxy(p, {});
  // a getter whose value is another hostile string at each read
  if (r < 0.98) { let n = 0; const vals = [str(), str(), str(), str()]; return Object.defineProperty(p, rnd() < 0.5 ? "title" : "data-g", { enumerable: true, configurable: true, get: () => vals[n++ % 4] }); }
  return Object.defineProperty(p, "title", { enumerable: true, configurable: true, get() { throw new Error("a getter that throws"); } });
}
function tree() {
  const p: any = {}; const k = 1 + Math.floor(rnd() * 4);
  for (let i = 0; i < k; i++) p[names()] = rnd() < 0.9 ? str() : rnd() < 0.5 ? Math.floor(rnd() * 100) : true;
  const style: any = {}; style[rnd() < 0.5 ? "color" : rnd() < 0.5 ? "--" + str().slice(0, 6) : "backgroundImage"] = str();
  const tags = ["div", "a", "p", "span", "img", "input", "button", "td", "my-element", "object", "iframe", "area"];
  const tag = tags[Math.floor(rnd() * tags.length)];
  const voidTag = tag === "img" || tag === "input" || tag === "area";
  if (tag === "img") p.loading = "lazy";
  if (!voidTag) p.children = [str(), str(), h("b", { key: "b" }, str())];
  // @ts-expect-error a shape React's types do not describe, on purpose
  return h("section", { style: shaped(style, false) }, jsx(tag, shaped(p, voidTag)), h("textarea", { defaultValue: str() }), h("script", null, str()), h("script", { type: "application/json", dangerouslySetInnerHTML: { __html: JSON.stringify(str()).replace(/</g, "\\u003c") } }), h("style", null, str()), h("select", { defaultValue: str() }, h("option", { value: str() }, str())), h("svg", null, h("title", null, str()), h("text", { [names()]: str() }, str())), h("pre", null, "\n" + str()));
}
async function parsed(html: string) {
  let bad = 0;
  await new HTMLRewriter().on("x-pwn", { element() { bad++; } }).on("*", { element(e) { for (const [n] of e.attributes) if (n === "x-pwn" || (/^on/i.test(n) && !e.tagName.includes("-"))) bad++; if (e.tagName === "script" && e.getAttribute("type") == null && e.hasAttribute("src")) bad++; } }).transform(new Response(html)).text();
  return bad;
}
let same = 0, diff = 0, bothThrew = 0, injected = 0, escSame = 0; const firstDiffs: string[] = [];
for (const native of [false, true]) {
  setNativeEscape(native); seed = 0x9e3779b9;
  for (let i = 0; i < N; i++) {
    const st = seed; let f: string | null = null, o: string | null = null, fe = "", oe = "";
    const errs = console.error; console.error = () => {};
    seed = st; try { f = renderToString(tree()); } catch (e: any) { fe = e.message; }
    seed = st; try { o = renderToHtml(tree(), {}) as string; } catch (e: any) { oe = e.message; }
    console.error = errs;
    if (f === null || o === null) { if (f === null && o === null && fe === oe) bothThrew++; else { diff++; if (firstDiffs.length < 5) firstDiffs.push(`throw mismatch fizz:${fe} ours:${oe}`); } continue; }
    if (f === o) same++; else { diff++; if (firstDiffs.length < 5) { let j = 0; while (f[j] === o[j]) j++; firstDiffs.push(`at ${j}: fizz ${JSON.stringify(f.slice(j - 30, j + 50))} ours ${JSON.stringify(o.slice(j - 30, j + 50))}`); } }
    if (i % 10 === 0) injected += await parsed(o);
    const s = str(); if (escapeHtml(s) === Bun.escapeHTML(s)) escSame++; else if (firstDiffs.length < 5) firstDiffs.push("escape differs for " + JSON.stringify(s));
  }
}
report({ trees: 2 * N, same, bothThrew, diff, injected, escSame, escOf: 2 * N - bothThrew - diff, firstDiffs });
