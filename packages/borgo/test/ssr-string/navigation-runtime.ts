// The runtime of a transformed module with the templates of a navigation in place of the transform's own output
// (src/ssr-string/navigation-templates.js): each element that became a string or a list of operations is looked up,
// its template taken - which must be there -, and operations are made again from THE TEMPLATE and the values of its
// holes. So the page that comes out is the template's word, and is compared with the page as it was.
import { escapeHtml, engine } from "./engine";
// @ts-ignore javascript
import { __ssrM, __ssrT as template } from "../../src/ssr-string/static-runtime.js";

export { __ssrM };
type Part = string | number | [string, Record<string, string | number>, ...Part[]];
type Template = [number, ...Part[]];
const known = new Map<string, Template>();
export const register = (templates: Map<string, Template>) => templates.forEach((t, as) => known.set(as, t));
export const drawnFrom = { templates: 0, values: 0 };
const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "param", "source", "track", "wbr"]);

const holds = (p: Part): boolean => typeof p === "number" || (Array.isArray(p) && (Object.values(p[1]).some((v) => typeof v === "number") || p.slice(2).some((k) => holds(k as Part))));
function operations(t: Template, h: unknown[], was: unknown[]): unknown[] {
  // where the holes and the elements stand among their siblings: useId's, and in no template
  const props = new Map<number, string>();
  const places: unknown[][] = [];
  for (let i = 0; i < was.length; ) {
    const op = was[i] as number;
    const size = op === 3 || op === 5 ? 4 : op === 4 || op === 7 ? 3 : op === 6 ? 1 : 2;
    if (op === 4 || op === 7) props.set(was[i + 2] as number, was[i + 1] as string);
    if (op === 3 || op === 5) places.push(was.slice(i, i + 4));
    i += size;
  }
  const ops: unknown[] = [];
  const used = new Set<number>();
  const next = (op: number) => {
    const place = places.shift();
    if (place?.[0] !== op) throw new Error("the template has its holes in another order: " + JSON.stringify(t));
    return place;
  };
  const one = (p: Part) => {
    if (typeof p === "string") return ops.push(2, escapeHtml(p));
    if (typeof p === "number") {
      const place = next(3);
      if (place[1] !== p) throw new Error("another hole");
      used.add(p);
      drawnFrom.values++;
      return ops.push(...place);
    }
    const [name, attrs, ...kids] = p;
    let open = "<" + name;
    for (const [attr, v] of Object.entries(attrs)) {
      if (typeof v === "number") {
        used.add(v);
        drawnFrom.values++;
        const prop = props.get(v)!;
        const value = h[v];
        const pair = value == null ? null : engine.compileHelpers.bare(() => (name === "a" && prop === "href" && value === "" ? ' href=""' : engine.compileHelpers.attr(prop, value)));
        if (pair && pair[0] !== attr) throw new Error(`${prop} is ${pair[0]} and not ${attr}`);
        if (pair) open += ` ${attr}="${escapeHtml(pair[1])}"`;
      } else open += ` ${attr}="${escapeHtml(v)}"`;
    }
    if (VOID.has(name)) return ops.push(0, open + "/>");
    ops.push(0, open + ">");
    const push = kids.some(holds);
    if (push) ops.push(...next(5));
    kids.forEach(one);
    if (push) ops.push(6);
    ops.push(0, `</${name}>`);
  };
  (t.slice(1) as Part[]).forEach(one);
  if (places.length || used.size !== t[0] || h.length !== t[0]) throw new Error("holes left over: " + JSON.stringify(t));
  return ops;
}
const find = (as: string): Template => {
  const t = known.get(as);
  if (!t) throw new Error("no template for " + as);
  drawnFrom.templates++;
  return t;
};
export const __ssrT = (ce: unknown, t: unknown[], h: unknown[], f: unknown, key?: unknown) => template(ce, operations(find(JSON.stringify(t)), h, t), h, f, key);
export const __ssrS = (ce: unknown, html: string, f: () => unknown, key?: unknown) => template(ce, operations(find(html), [], []), [], f, key);
