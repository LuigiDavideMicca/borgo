// Program of escape-fuzz.test.ts. Random hostile inputs in every context the renderer writes: (1) the output must
// equal react-dom/server's byte for byte, (2) parsed by a real HTML parser (HTMLRewriter) no injected element or
// attribute may exist, and no attribute whose name begins with "on" outside a custom element (where React writes
// every valid name, and so does the renderer). Run twice: with the JavaScript escape and with Bun.escapeHTML.
import * as React from "react";
import { renderToString } from "react-dom/server";
import { escapeHtml, FULL, renderToHtml, report, setNativeEscape } from "../engine";
const N = FULL ? 20000 : 2500;
let seed = 0x9e3779b9;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
const atoms = ["<", ">", '"', "'", "&", "/", "=", " ", "\n", "\t", "\0", "\u2028", "\u2029", "\ud83d", "\ude00", "é", "-->", "<!--", "</script>", "</SCRIPT >", "<script>", "</style>", "</sTyle>", "<style>", "</textarea>", "</title>", "</option>", "<x-pwn>", '" x-pwn="1', "' x-pwn='1", " x-pwn=1 ", "><x-pwn>", "javascript:", "JaVa\tScRiPt:alert(1)", "\u0001javascript:x", "&lt;", "&#x27;", "&amp;quot;", "\\", "`", "${", "}}", "{{", "\r", "]]>", "<![CDATA[", "<?", "url(", ")", ";", ":", "x", "a", "1", "onload", "expression("];
const str = () => { let s = ""; const n = 1 + Math.floor(rnd() * 8); for (let i = 0; i < n; i++) s += atoms[Math.floor(rnd() * atoms.length)]; return s; };
const names = () => { const pool = ["title", "className", "id", "href", "src", "data-x", "aria-label", "alt", "value", "placeholder", "name", "lang", "role", "action", "formAction", "xlinkHref", "download", "content", "style2", "srcSet", "poster", "cite", "data", "is", "slot", "itemProp", "onclick", "onMouseOver", "ONLOAD", "srcdoc", "formaction"]; return rnd() < 0.15 ? str().slice(0, 12) : pool[Math.floor(rnd() * pool.length)]; };
const h = React.createElement;
function tree() {
  const p: any = {}; const k = 1 + Math.floor(rnd() * 4);
  for (let i = 0; i < k; i++) p[names()] = rnd() < 0.9 ? str() : rnd() < 0.5 ? Math.floor(rnd() * 100) : true;
  const style: any = {}; style[rnd() < 0.5 ? "color" : rnd() < 0.5 ? "--" + str().slice(0, 6) : "backgroundImage"] = str();
  const tags = ["div", "a", "p", "span", "img", "input", "button", "td", "my-element", "object", "iframe", "area"];
  const tag = tags[Math.floor(rnd() * tags.length)];
  const voidTag = tag === "img" || tag === "input" || tag === "area";
  if (tag === "img") p.loading = "lazy";
  return h("section", { style }, voidTag ? h(tag, p) : h(tag, p, str(), str(), h("b", null, str())), h("textarea", { defaultValue: str() }), h("script", null, str()), h("script", { type: "application/json", dangerouslySetInnerHTML: { __html: JSON.stringify(str()).replace(/</g, "\\u003c") } }), h("style", null, str()), h("select", { defaultValue: str() }, h("option", { value: str() }, str())), h("svg", null, h("title", null, str()), h("text", { [names()]: str() }, str())), h("pre", null, "\n" + str()));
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
