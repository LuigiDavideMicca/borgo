// Fuzz for the two layers: random trees of server components, client boundaries, server children passed into client
// components (rendered and not rendered), async server components, hostile strings in text and props.
//  A  the layered document with its markers removed by their exact grammar == Fizz's document of the same tree with
//     React's text separators removed (so: same markup, and no text or prop can forge or break a marker)
//  B  every boundary's props decode back to the values that were passed (codec round trip)
//  C  the bytes inside a boundary without server children == react-dom/server's bytes for that component alone
//     (what the per-boundary hydrateRoot will compare against)
import * as React from "react";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { FULL, renderToHtml, report } from "../engine";
const h = React.createElement;
const N = FULL ? 3000 : 400;
let seed = Number(process.argv[2] ?? 12345);
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const BITS = ["<", ">", "&", '"', "'", "`", "--", "-->", "<!--", "<!--~/-->", "<!--~b0-->", "~", "$", "$s0", "$u", "\u2028", "\u2029", "\\", "\\u0060", "</script>", "é", "😀", " ", "a", "b", "0", "{", "}", ":", "\n", "]]>", "&amp;", "<template>", "</template>"];
const str = () => { let s = ""; const n = Math.floor(rnd() * 5); for (let i = 0; i < n; i++) s += pick(BITS); return s; };
// client components
function Counter({ label, start, flag }: any) { const [n] = React.useState(start); return h("button", { title: label }, label, ": ", n, flag ? "!" : null); }
function Echo({ data }: any) { const s = React.useMemo(() => JSON.stringify(data), [data]); return h("pre", null, "echo ", s); }
function Frame({ title, children }: any) { return h("div", { className: "frame" }, h("b", null, title), children, "end"); }
function Hide({ children, note }: any) { void children; return h("i", null, "hidden ", note); }
const CLIENT = new Map<any, string>([[Counter, "0"], [Echo, "1"], [Frame, "2"], [Hide, "3"]]);
// server components
function Box({ title, children }: any) { return h("section", { title }, h("h2", null, title, "!"), children); }
function List({ items }: any) { return h("ul", null, items.map((t: string, i: number) => h("li", { key: i }, t, i))); }
async function Later({ text }: any) { await null; return h("p", null, "later ", text); }
type Spec = { k: string; a?: any; c?: Spec[] };
function gen(d: number, inHide: boolean): Spec {
  const r = rnd();
  if (d <= 0 || r < 0.18) return { k: "text", a: str() };
  const kids = () => Array.from({ length: Math.floor(rnd() * 3) }, () => gen(d - 1, inHide));
  if (r < 0.3) return { k: "host", a: pick(["div", "p", "span", "em"]), c: kids() };
  if (r < 0.4) return { k: "Box", a: str(), c: kids() };
  if (r < 0.48) return { k: "List", a: [str(), str()] };
  if (r < 0.55) return { k: "Later", a: str() };
  if (r < 0.7) return { k: "Counter", a: { label: str(), start: Math.floor(rnd() * 9), flag: rnd() < 0.5 } };
  if (r < 0.8) return { k: "Echo", a: { data: pick<any>([str(), [str(), 1, null], { a: str(), b: { c: [true, str()] } }, -1.5, "$" + str()]) } };
  if (r < 0.93 || inHide) return { k: "Frame", a: str(), c: kids() };
  return { k: "Hide", a: str(), c: Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => gen(d - 1, true)) };
}
const expected: any[] = [];
// children that are only text are ordinary props; a server element among them makes the prop a slot
const slotOr = (c: any[]) => (c.some((x) => typeof x !== "string") ? "SLOT" : c.length === 1 ? c[0] : c);
function build(s: Spec, key?: number): any {
  const kids = () => (s.c ?? []).map((c, i) => build(c, i));
  switch (s.k) {
    case "text": return s.a;
    case "host": return h(s.a, { key }, ...kids());
    case "Box": return h(Box, { key, title: s.a }, ...kids());
    case "List": return h(List, { key, items: s.a });
    case "Later": return h(Later, { key, text: s.a });
    case "Counter": expected.push({ k: "0", p: s.a }); return h(Counter, { key, ...s.a });
    case "Echo": expected.push({ k: "1", p: s.a }); return h(Echo, { key, ...s.a });
    case "Frame": { const e = { k: "2", p: { title: s.a } as any }; expected.push(e); const c = kids(); if (c.length) e.p.children = slotOr(c); return h(Frame, { key, title: s.a }, ...c); }
    default: { const e = { k: "3", p: { note: s.a } as any }; expected.push(e); const c = kids(); e.p.children = slotOr(c); return h(Hide, { key, note: s.a }, ...c); }
  }
}
const silent = { onError: () => "d" };
const fizz = async (el: any) => { const st = await renderToReadableStream(el, silent); await st.allReady; return new Response(st).text(); };
const ours = async (el: any) => { const r: any = renderToHtml(el, { ...silent, layers: { ref: (t: any) => CLIENT.get(t) } }); if (typeof r === "string") return r; const { shell, rest } = await r; let s = shell; for await (const c of rest) s += c; return s; };
const MARK = /<!--~b\d+(?::[^]*?)?-->|<!--~\/(?:s\d+)?-->|<!--~s\d+-->|<!-- -->/g;
function strip(s: string) { // late slots first (their templates do not nest: Hide never contains Hide)
  return s.replace(/<!--~l\d+--><template>[^]*?<\/template>(?=<!--~l|<!--~\/|<|[^<]|$)/g, (m) => (lateOk(m) ? "" : m)).replace(MARK, "");
}
const lateOk = (m: string) => true;
const revive = (v: any): any => typeof v === "string" ? (v.startsWith("$$") ? v.slice(1) : /^\$[st]\d+$/.test(v) ? "SLOT" : v) : Array.isArray(v) ? v.map(revive) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])) : v;
let same = 0, bad = 0, bounds = 0, propsOk = 0, innerChecked = 0, innerOk = 0, async_ = 0, late = 0;
for (let i = 0; i < N; i++) {
  const spec: Spec = { k: "host", a: "main", c: [gen(4, false), gen(4, false)] };
  expected.length = 0;
  const L = await ours(build(spec));
  const exp = expected.slice();
  const F = await fizz(build(spec));
  if (/later /.test(F)) async_++;
  if (L.includes("<!--~l")) late++;
  // Hide's children are not in Fizz's document: remove the late-slot templates (and what they contain) from ours
  let l2 = L;
  for (;;) { const a = l2.indexOf("<!--~l"); if (a < 0) break; const t = l2.indexOf("<template>", a); let depth = 0, j = t; const re = /<template>|<\/template>/g; re.lastIndex = t; let m; while ((m = re.exec(l2))) { depth += m[0] === "<template>" ? 1 : -1; if (depth === 0) { j = m.index + m[0].length; break; } } l2 = l2.slice(0, a) + l2.slice(j); }
  const A = l2.replace(MARK, ""), B = F.replace(/<!-- -->/g, "");
  if (A === B) same++; else { bad++; if (bad <= 3) { let k = 0; while (A[k] === B[k]) k++; console.log("DIFF sample", i, "at", k, JSON.stringify(A.slice(Math.max(0, k - 80), k + 80)), "| fizz", JSON.stringify(B.slice(Math.max(0, k - 80), k + 80))); } }
  // B: props round trip, in document order
  const marks = [...L.matchAll(/<!--~b(\d+)(?::([^]*?))?-->/g)];
  bounds += marks.length;
  if (marks.length !== exp.length) { bad++; if (bad <= 3) console.log("MARKERS sample", i, marks.length, "vs", exp.length); continue; }
  marks.forEach((m, k) => {
    let got: any; try { got = m[2] === undefined ? {} : revive(JSON.parse(m[2].replaceAll("`", '"'))); } catch (e) { got = "UNPARSABLE " + m[2]; }
    const want = JSON.parse(JSON.stringify(exp[k].p));
    if (m[1] === exp[k].k && JSON.stringify(got) === JSON.stringify(want)) propsOk++; else { bad++; if (bad <= 3) console.log("PROPS sample", i, JSON.stringify(got), "vs", JSON.stringify(want)); }
    // C: a boundary without server children: its bytes are react-dom/server's bytes for the component alone
    if (m[1] === "0" || m[1] === "1") {
      innerChecked++;
      const from = m.index! + m[0].length, to = L.indexOf("<!--~/-->", from);
      const alone = renderToString(h(m[1] === "0" ? Counter : Echo, exp[k].p));
      if (L.slice(from, to) === alone) innerOk++; else { bad++; if (bad <= 3) console.log("INNER sample", i, JSON.stringify(L.slice(from, to)), "vs", JSON.stringify(alone)); }
    }
  });
}
report({ trees: N, async: async_, late, same, bounds, propsOk, innerOk, innerChecked, bad });
