// Program of navigation-writer.test.ts: the cases of fixtures/navigation-format.json that end well, given to the writer
// as components. Each answer of the file is made into the React tree that draws it (a template is the elements it says,
// a waiting part a Suspense whose promises end in the order of the file's lines) and the writer's own answer, read by
// the reference reader, must draw what the file says.
import { readFileSync } from "node:fs";
import * as React from "react";
import { goAnswer, loadAnswer, Segment } from "../../../src/navigation-writer";
import { Kept } from "../../../src/kept";
import { decode, encode } from "../../navigation-format";
import { answerOf, PAGE, read } from "../../navigation-writer";
import { report } from "../engine";

type Json = any;
const file = JSON.parse(readFileSync(new URL("../../fixtures/navigation-format.json", import.meta.url), "utf8"));
const h = React.createElement;
const NAMES: Record<string, string> = { class: "className", for: "htmlFor", tabindex: "tabIndex", "xlink:href": "xlinkHref", "xml:lang": "xmlLang", viewbox: "viewBox" };
// the components of `code`, by their number: what one draws is not the answer's to say
const table = Array.from({ length: 12 }, (_, i) => Object.defineProperty(({ children }: Json) => children ?? null, "name", { value: "C" + i }));

function treeOf(lines: Json[], templates: Record<string, Json>): React.ReactElement {
  const known = { ...templates };
  const late = new Map<number, Json[]>();
  const order: number[] = [];
  let page: Json = null;
  for (const line of lines) {
    if (line[0] === "d") known[line[2]] = line[3];
    if (line[0] === "n") page = line[2];
    if (line[0] === "w" || line[0] === "x") late.set(line[2], line), order.push(line[2]);
  }
  const ends = new Map<number, Promise<void>>();
  const Part = ({ n }: { n: number }) => {
    if (!ends.has(n)) ends.set(n, new Promise((go) => setTimeout(go, 2 + 4 * order.indexOf(n))));
    React.use(ends.get(n)!);
    const line = late.get(n)!;
    if (line[0] === "x") throw Object.assign(new Error("a part failed"), { digest: line[3] });
    return node(line[3]);
  };
  const attributes = (tag: string, given: Record<string, Json>) => Object.fromEntries(Object.entries(given).filter(([, v]) => v !== null).map(([name, v]) => {
    if (name === "style") return ["style", Object.fromEntries(String(v).split(";").filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).replace(/-(\w)/g, (_, c) => c.toUpperCase()), d.slice(d.indexOf(":") + 1)]))];
    if (tag === "input" && (name === "value" || name === "checked")) return name === "value" ? ["defaultValue", v] : ["defaultChecked", true];
    return [NAMES[name] ?? name, v === "" ? (/^(?:disabled|open|hidden|required|multiple)$/.test(name) ? true : "") : v];
  }));
  const element = (tag: string, attrs: Record<string, Json>, kids: Json[]) => {
    const props = attributes(tag, attrs);
    if (tag === "textarea") return h(tag, { ...props, defaultValue: kids.join("") });
    return h(tag, props, ...kids);
  };
  const template = (part: Json, values: Json[]): Json => {
    if (typeof part === "string") return part;
    if (typeof part === "number") return node(values[part]);
    const attrs = Object.fromEntries(Object.entries(part[1]).map(([name, v]: Json) => [name, typeof v === "number" ? values[v] : Array.isArray(v) ? v.map((p: Json) => (typeof p === "number" ? values[p] : p)).join("") : v]));
    return element(part[0], attrs, part.slice(2).map((p: Json) => template(p, values)));
  };
  const instance = (id: string, values: Json[], key?: Json) => h(React.Fragment, key == null ? null : { key }, ...known[id].slice(1).map((p: Json) => template(p, values)));
  const elements = (n: Json): Json => {
    if (!Array.isArray(n)) return n;
    if (n[0] === "a") return n.slice(1).map(elements);
    if (n[0] === "s") return h(Kept, n.length === 4 ? { key: n[3] } : null, node(n[2]));
    if (n[0] === "c") return node(n);
    return h(n[1] || React.Fragment, { ...n[3], ...(n[2] === null ? {} : { key: n[2] }) }, ...n.slice(4).map(elements));
  };
  const node = (n: Json): Json => {
    if (!Array.isArray(n)) return n;
    switch (n[0]) {
      case "t": return instance(n[1], n.slice(2));
      case "h": return element(n[1], n[2], n.slice(3).map(node));
      case "r": return h(n[1], { ...attributes(n[1], n[2]), dangerouslySetInnerHTML: { __html: n[3] } });
      case "f": return h(React.Fragment, null, ...n.slice(1).map(node));
      case "l": return n.slice(2).map((row: Json[]) => instance(n[1], row.slice(1), row[0]));
      case "k": return n.slice(1).map((row: Json[]) => h(React.Fragment, row[0] === null ? null : { key: row[0] }, node(row[1])));
      case "g": return h(Segment, { name: n[1], address: n[2] } as never, node(n[3]));
      case "w": return n[1] === 0 ? h(React.Suspense, { fallback: null }, node(n[2])) : h(React.Suspense, { fallback: node(n[2]) }, h(Part, { n: n[1] }));
      case "c": {
        const props = structuredClone(n[3]);
        for (const [, path, built, held] of n[4]) {
          const last = path.length - 1;
          path.slice(0, last).reduce((o: Json, k: Json) => o[k], props)[path[last]] = built ? elements(held) : h(Kept, null, node(held));
        }
        return h(table[n[1]]!, { ...props, ...(n[2] === null ? {} : { key: n[2] }) });
      }
    }
    throw new Error("no such node");
  };
  return h(React.Fragment, null, node(page));
}
const linesOf = (w: Json): Json[] => ((w.text ?? "") + (w.lines ?? []).map((l: Json) => JSON.stringify(l) + "\n").join("") + (w.pieces ?? []).map(([s, n]: Json) => s.repeat(n)).join("")).trimEnd().split("\n").map((l: string) => JSON.parse(l));

const out: any = { wrong: [], drawn: 0, said: 0, refused: 0 };
// (the order of attributes and of slots is nobody's to read, an element's children are one list or several, and the key of
// a component beside others is the one of its place among them)
const same = (v: Json): Json => {
  if (!Array.isArray(v)) return v === null || typeof v !== "object" ? v : Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, same(x)]));
  if (v[0] === "#c") return ["#c", v[1], same(v[3]), v[4].map(same).sort((a: Json, b: Json) => (JSON.stringify(a[0]) < JSON.stringify(b[0]) ? -1 : 1))];
  if (v[0] === "#e" && v.length === 5 && v[4]?.[0] === "#a") return [...v.slice(0, 4), ...v[4].slice(1)].map(same);
  return v.map(same);
};
const one = async (name: string, wire: Json, tab: Json, dom?: Json) => {
  const lines = linesOf(wire);
  dom ??= (decode(Buffer.from(lines.map((l) => JSON.stringify(l) + "\n").join("")), tab) as Json).dom;
  const got = await answerOf(treeOf(lines, lines[0][5].t ?? tab.templates), { values: table, header: {} }, { onError: (e) => (e as { digest?: string }).digest });
  let drawn: Json;
  try { drawn = read(got.text); } catch (e) { return void out.wrong.push([name, "refused " + (e as Error).message, got.text.slice(0, 600)]); }
  const a = JSON.stringify(same(drawn.dom)), b = JSON.stringify(same(dom));
  if (a !== b) return void out.wrong.push([name, a?.slice(0, 700) ?? JSON.stringify(drawn), b.slice(0, 700), got.text.slice(0, 700)]);
  for (const line of lines) if (line[0] === "x" && !got.text.includes(`,${JSON.stringify(line[3])}]\n`)) return void out.wrong.push([name, "the digest", got.text]);
  out.drawn++;
};
for (const c of file.cases) {
  if (c.refuse) { out.refused++; continue; }
  const tab = c.tab ?? file.tab;
  const wire = c.wire ?? { text: encode(c.source, tab.templates) };
  if (c.load || c.go) {
    const drawn: Json = read(c.go ? goAnswer(PAGE, c.go) : loadAnswer(PAGE, c.load));
    if (drawn.go !== c.go || drawn.load !== c.load) out.wrong.push([c.name, JSON.stringify(drawn)]);
    out.said++;
    continue;
  }
  try {
    await one(c.name, wire, tab, c.dom);
    if (c.then) await one(c.name + " (then)", c.then.wire, tab, c.then.dom);
  } catch (e) { out.wrong.push([c.name, String((e as Error).stack).slice(0, 500)]); }
}
// what the writer says of an address no answer may send to
for (const c of file.cases) if (c.refuse === "url" && c.wire?.lines?.[1]?.[0] === "go") {
  const said: Json = read(goAnswer(PAGE, c.wire.lines[1][2]));
  if (said.load !== "error") out.wrong.push([c.name, JSON.stringify(said)]);
  else out.said++;
}
report(out);
