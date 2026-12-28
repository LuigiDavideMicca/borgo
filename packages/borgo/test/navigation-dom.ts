// The page an answer draws and the page its document is, made comparable: what the reference reader drew
// (navigation-format.ts) and what an HTML parser makes of the document are both taken to one plain tree. A client
// component of an answer is rendered here with the props and the children it was given, as the browser would.
import { parseFragment, defaultTreeAdapter as tree, html as H } from "parse5";
import type { Drawn } from "./navigation-format";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Dom = string | [string, Record<string, string>, ...Dom[]];
const SPACES: Record<string, string> = { [H.NS.SVG]: "svg:", [H.NS.MATHML]: "math:", [H.NS.HTML]: "" };

// what the scripts of a document's late parts do, done to the parsed page
function lateParts(root: any): void {
  const byId = (node: any, id: string): any => {
    for (const child of node.childNodes ?? []) {
      if (child.attrs?.some((a: any) => a.name === "id" && a.value === id)) return child;
      const found = byId(child, id);
      if (found) return found;
    }
  };
  const scripts: string[] = [];
  const walk = (node: any) => {
    for (const child of [...(node.childNodes ?? [])]) {
      if (child.tagName === "script") {
        scripts.push(child.childNodes[0]?.value ?? "");
        tree.detachNode(child);
      } else walk(child);
    }
  };
  walk(root);
  for (const script of scripts) {
    for (const [, place, part] of script.matchAll(/\$RC\("([^"]+)","([^"]+)"/g)) {
      const at = byId(root, place!);
      const content = byId(root, part!);
      // (a row of a table came in a table of its own, which stays behind, empty and hidden)
      let holder = content;
      while (holder.parentNode !== root && !holder.attrs.some((a: any) => a.name === "hidden")) holder = holder.parentNode;
      tree.detachNode(content);
      if (holder !== content) tree.detachNode(holder);
      const parent = at.parentNode;
      const from = parent.childNodes.indexOf(at);
      let depth = 0;
      let end = from;
      for (; end < parent.childNodes.length; end++) {
        const data = parent.childNodes[end].nodeName === "#comment" ? parent.childNodes[end].data : "";
        if (data === "/$" && depth-- === 0) break;
        if (/^\$[?!~]?$/.test(data)) depth++;
      }
      parent.childNodes.splice(from, end - from, ...content.childNodes);
      for (const c of content.childNodes) c.parentNode = parent;
    }
  }
}
// `document`: with the comments and scripts of the renderer's own, which no answer has
export function domOf(html: string, at = "div", space = ""): Dom[] {
  const ns = space === "svg:" ? H.NS.SVG : space === "math:" ? H.NS.MATHML : H.NS.HTML;
  const root = parseFragment(tree.createElement(at, ns, []), html, {});
  lateParts(root);
  const read = (node: any): Dom[] => {
    const out: Dom[] = [];
    for (const child of node.childNodes) {
      if (child.nodeName === "#comment") continue;
      if (child.nodeName === "#text") add(out, child.value);
      // (the renderer's place for a late part, the server children no component drew, a hint)
      else if (child.tagName === "template" && (child.attrs.some((a: any) => a.name === "id" && /^[\w-]*B:/.test(a.value)) || child.attrs.some((a: any) => a.name === "data-dgst" || a.name === "data-b"))) continue;
      else if (child.tagName === "link" && child.attrs.some((a: any) => a.name === "rel" && a.value === "preload")) continue;
      else out.push([SPACES[child.namespaceURI] + child.tagName, attributes(child.attrs.map((a: any) => [a.prefix ? `${a.prefix}:${a.name}` : a.name, a.value])), ...read(child.content ?? child)]);
    }
    return out;
  };
  return read(root);
}
const attributes = (pairs: [string, string][]) => Object.fromEntries(pairs.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
const add = (list: Dom[], one: Dom) => {
  const last = list.length - 1;
  if (typeof one === "string" && typeof list[last] === "string") list[last] = (list[last] as string) + one;
  else if (one !== "") list.push(one);
};

// `render`: a client component and what it is given, to HTML. `components`: by the number the answer calls them
export async function domOfAnswer(drawn: Drawn, components: unknown[] = [], React?: any, render?: (element: unknown, n: number) => string | Promise<string>): Promise<Dom[]> {
  let at = 0;
  const places = new Map<string, Json[]>(); // a server child, by the number of its placeholder
  const nested = new Map<Json, string>();
  // a server child, for the component that shows it: a <template>, which a parser leaves where it is, holding the client
  // components that stand in it - rendered there, in the contexts around it
  const held = (nodes: Json[], more = {}): unknown => {
    const n = "s" + ++at;
    places.set(n, nodes);
    const inside: unknown[] = [];
    const look = (list: Json[]) => {
      for (const one of list) {
        if (!Array.isArray(one)) continue;
        if (one[0] === "#c") {
          const c = "c" + ++at;
          nested.set(one, c);
          inside.push(React.createElement("template", { key: c, "data-n": c }, component(one)));
        } else look(one.slice(2));
      }
    };
    look(nodes);
    return React.createElement("template", { "data-n": n, ...more }, ...inside);
  };
  const asElement = (n: Json): unknown => {
    if (!Array.isArray(n)) return n;
    const [kind, name, key, props, ...kids] = n as [string, string, string | null, object, ...Json[]];
    if (kind === "#a") return n.slice(1).map(asElement);
    if (kind === "#c") return component(n);
    if (kind === "#s") {
      const keyed = n[1] !== null && typeof n[1] === "object" && !Array.isArray(n[1]);
      return held(n.slice(keyed ? 2 : 1), keyed ? (n[1] as object) : {});
    }
    return React.createElement(name === "" ? React.Fragment : name.replace(/^(?:svg:|math:|\?)/, ""), { ...props, ...(key === null ? {} : { key }) }, ...kids.map(asElement));
  };
  const component = (n: Json[]): unknown => {
    const [, ref, key, props, slots] = n as [string, number, string | null, any, [string[], number, ...Json[]][]];
    const given = JSON.parse(JSON.stringify(props));
    for (const [path, built, ...kids] of slots) {
      const last = path.length - 1;
      const holder = path.slice(0, last).reduce((o: any, p) => o[p], given);
      holder[path[last]!] = built ? asElement(kids[0] ?? null) : held(kids);
    }
    return React.createElement(components[ref], { ...given, ...(key === null ? {} : { key }) });
  };
  // the markup of a component with each placeholder's own nodes in place of it
  const filled = (list: Dom[]): Dom[] => {
    const out: Dom[] = [];
    for (const one of list) {
      if (typeof one === "string") add(out, one);
      else if (one[1]["data-n"]?.[0] === "s" && one[0].endsWith("template")) {
        const inside = new Map((one.slice(2) as Dom[]).filter((k) => typeof k !== "string").map((k) => [(k as any)[1]["data-n"], (k as any).slice(2) as Dom[]]));
        plain(places.get(one[1]["data-n"])!, inside).forEach((k) => add(out, k));
      } else out.push([one[0], one[1], ...filled(one.slice(2) as Dom[])]);
    }
    return out;
  };
  const made = new Map<Json, Dom[]>();
  const plain = (list: Json[], inside: Map<string, Dom[]>): Dom[] => {
    const out: Dom[] = [];
    for (const one of list) {
      if (typeof one === "string") add(out, one);
      else if (Array.isArray(one) && one[0] === "#c") (made.get(one) ?? filled(inside.get(nested.get(one)!) ?? [])).forEach((k) => add(out, k));
      else {
        // ("?": the namespace is that of the place the component shows it in, and these cases show none in an <svg>)
        const [said, attrs, ...kids] = one as [string, Record<string, string>, ...Json[]];
        const name = said.replace("?", "");
        const html = (kids[0] as any)?.html;
        const own = attributes(Object.entries(attrs).map(([k, v]) => [name.includes(":") ? k : k.toLowerCase(), v]));
        const [, space, tag] = /^(svg:|math:|)(.*)$/.exec(name)!;
        out.push([space ? name : name.toLowerCase(), own, ...(typeof html === "string" ? domOf(html, tag, space) : plain(kids, inside))]);
      }
    }
    return out;
  };
  const top = async (list: Json[]) => {
    for (const one of list) {
      if (!Array.isArray(one)) continue;
      if (one[0] === "#c") made.set(one, filled(domOf(await render!(component(one), ++at))));
      else await top(one.slice(2));
    }
  };
  await top(drawn.dom);
  return plain(drawn.dom, new Map());
}

// useId's values are an answer's own: each is called by the place it first comes at
export function sameIds(dom: Dom[]): string {
  const seen = new Map<string, number>();
  return JSON.stringify(dom).replace(/[\w-]*?_?[Rr]_[0-9a-zH]*_/g, (id) => {
    if (!seen.has(id)) seen.set(id, seen.size);
    return `ID${seen.get(id)}`;
  });
}
