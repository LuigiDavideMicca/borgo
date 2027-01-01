// What a page of the comparison runs in the browser (e2e/navigation-client.e2e.ts): a page is read from its nodes, a
// document in a frame and an answer drawn here by what `borgo build` ships, and each is a text the other is held to.
import * as React from "react";
import { encode, type Tab as FormatTab } from "../navigation-format";
import { read } from "./read";

type Tab = Record<string, unknown>;
type Navigate = (kit: unknown, source: ReadableStream<Uint8Array>, tab: Tab) => Promise<void>;
type Entry = { nav: [unknown[], unknown, () => unknown] };
const w = window as unknown as { said: string[] };

export const settle = async (root: () => Node | null) => {
  for (let last = "", same = 0, i = 0; same < 3 && i < 200; i++) {
    await new Promise((r) => setTimeout(r, 6));
    const now = root() ? read(root()!) : "";
    same = now === last ? same + 1 : 0;
    last = now;
  }
};
const clickAll = async (root: () => ParentNode & Node) => {
  const seen: string[] = [read(root())];
  // (each that is there, twice round: what one shows is clicked in the next)
  for (let round = 0; round < 3; round++)
    for (let i = 0; i < Math.min(root().querySelectorAll("[data-click]").length, 12); i++) {
      (root().querySelectorAll("[data-click]")[i] as HTMLElement | undefined)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await settle(root);
      seen.push(read(root()));
    }
  return seen;
};

export const here = () => document.getElementById("root")!;
export const load = (path: string) => import(/* @vite-ignore */ new URL(path, location.href).href);
export async function answer(url: string | ReadableStream<Uint8Array>, tab: Tab = {}): Promise<string[]> {
  const [entry, client] = (await Promise.all([load("/file/entry.js"), load("/file/nav.js")])) as [Entry, { navigate: Navigate }];
  const said: string[] = [];
  const source = typeof url === "string" ? (await fetch(url)).body! : url;
  await client.navigate(entry.nav[2](), source, {
    build: "b",
    held: new Map([["t-0.json", {}]]),
    csrf: () => "the-visitor-token",
    load: (why: string, page: boolean, e?: Error) => said.push(`load ${why} ${page}` + (why === "error" ? " " + (e === undefined ? "by the server" : (e.stack ?? e)) : "")),
    go: (to: string) => said.push("go " + to),
    ...tab,
  });
  return said;
}
export async function documentOf(url: string, clicks: boolean): Promise<string[]> {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:absolute;width:600px;height:600px;left:0;top:0;opacity:0";
  frame.src = url;
  document.body.append(frame);
  await new Promise((r) => (frame.onload = r));
  const root = () => frame.contentDocument!.getElementById("root")!;
  // (a page whose render fails has no document either)
  if (!root()) return frame.remove(), [];
  await settle(root);
  const out = clicks ? await clickAll(root) : [read(root())];
  const errors = (frame.contentWindow as unknown as { said: string[] }).said ?? [];
  frame.remove();
  return [...out, ...errors.map((e) => "said: " + e)];
}
// one case: the document's page and the answer's, after the same clicks
export async function compare(query: string, clicks: boolean) {
  const whole = await documentOf("/doc?" + query, clicks);
  w.said.length = 0;
  // (`who`: another visitor each time, for whom the page is drawn anew: the cases share their components, and those would
  // stay as the clicks of the case before left them)
  const who = query + performance.now();
  let said = await answer("/nav?" + query, { who });
  // (a guard met when the page's line had gone: the document this once, and the next answer knows)
  if (said[0] === "load error true by the server") said = await answer("/nav?" + query, { who });
  await settle(here);
  // (a client component that waits in the browser: React shows it at most every 300 ms)
  for (let i = 0; i < 40 && !said.length && read(here()) !== whole[0]; i++) await new Promise((r) => setTimeout(r, 25));
  const drawn = said.length ? [] : clicks ? await clickAll(here) : [read(here())];
  return { whole, drawn: [...drawn, ...w.said.map((e) => "said: " + e)], said };
}
// ---- the cases of the format (fixtures/navigation-format.json), drawn. Every client component is one that says what it
// was given and shows every server child of its; what the reference reader says of a case is made the same text
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type FormatCase = { name: string; tab?: FormatTab; source?: Parameters<typeof encode>[0]; wire?: { text?: string; lines?: unknown[]; pieces?: [string, number][]; hex?: string }; dom?: Json[]; refuse?: string; load?: string; go?: string; nodes?: number };
const h = React.createElement;
let files = 0;
const given = new Map<string, unknown>();
const probes: Record<number, React.ComponentType<any>> = {};
const probe = (ref: number) =>
  (probes[ref] ??= Object.assign(
    function Probe(props: Record<string, unknown>) {
      const shown: unknown[] = [];
      const say = (v: any): unknown => {
        if (Array.isArray(v)) return v.map(say);
        if (!React.isValidElement(v)) return v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, say(x)])) : v;
        const { children, k, ...more } = v.props as Record<string, any>;
        if (typeof v.type === "function" && !(v.type as any).ref) return { slot: shown.push(h("x-slot", { key: shown.length }, v)) - 1, ...(v.key !== k && v.key !== null ? { key: v.key } : {}) };
        const type = typeof v.type === "function" ? "c" + (v.type as any).ref : typeof v.type === "string" ? v.type : "";
        return { type, key: v.key, props: say(more), kids: (children === undefined ? [] : Array.isArray(children) ? children : [children]).map(say) };
      };
      const id = React.useId();
      given.set(id, say(props));
      return h("x-c", { "data-id": id, "data-ref": ref }, ...(shown as React.ReactNode[]));
    },
    { ref },
  ));
const nodesOf = (of: Node): unknown[] => {
  const out: unknown[] = [];
  for (const n of Array.from(of.childNodes)) {
    if (n.nodeType === 3 && typeof out.at(-1) === "string") out[out.length - 1] += (n as Text).data;
    else if (n.nodeType === 3) out.push((n as Text).data);
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (e.localName === "x-c") {
        const slots = Array.from(e.children, nodesOf);
        const fill = (v: any): unknown => (Array.isArray(v) ? v.map(fill) : v !== null && typeof v === "object" ? ("slot" in v ? { slot: slots[v.slot], ...("key" in v ? { key: v.key } : {}) } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))) : v);
        out.push({ c: Number(e.getAttribute("data-ref")), props: fill(given.get(e.getAttribute("data-id")!)) });
      } else {
        const space = /svg$/.test(e.namespaceURI!) ? "svg:" : /MathML$/.test(e.namespaceURI!) ? "math:" : "";
        out.push([space + e.localName, Object.fromEntries(Array.from(e.attributes, (a) => [a.name, a.value])), ...nodesOf(e)]);
      }
    }
  }
  return out;
};
// (`?`: in the namespace of where it is shown)
const expected = (list: Json[], ns = ""): unknown[] => list.map((n: any) => {
  if (!Array.isArray(n)) return n;
  if (n[0] === "#c") {
    const props = structuredClone(n[3]);
    for (const [path, built, ...kids] of n[4]) {
      const last = path.at(-1);
      path.slice(0, -1).reduce((o: any, k: any) => o[k], props)[last] = built ? asked(kids[0] ?? null) : { slot: expected(kids, ns) };
    }
    return { c: n[1], props };
  }
  const name = n[0].replace("?", ns);
  const attrs = Object.fromEntries(Object.entries(n[1]).map(([k, v]) => [name.includes(":") ? k : k.toLowerCase(), v]));
  // (the visitor's own token, which the answer does not say)
  if (name === "input" && attrs.name === "__borgo_csrf") attrs.value = "the-visitor-token";
  const html = n[2]?.html;
  if (typeof html !== "string") return [name.includes(":") ? name : name.toLowerCase(), attrs, ...expected(n.slice(2), /^(svg:(?!foreignObject)|math:)/.exec(name)?.[1] ?? "")];
  const e = name.startsWith("svg:") ? document.createElementNS("http://www.w3.org/2000/svg", name.slice(4)) : document.createElement(name);
  e.innerHTML = html;
  return [name, attrs, ...nodesOf(e)];
});
const asked = (n: any): unknown => {
  if (!Array.isArray(n)) return n;
  if (n[0] === "#a") return n.slice(1).map(asked);
  if (n[0] === "#s") return typeof n[1] === "object" && n[1] !== null && !Array.isArray(n[1]) ? { slot: expected(n.slice(2)), key: n[1].key } : { slot: expected(n.slice(1)) };
  if (n[0] === "#c") {
    const { c, props } = expected([n])[0] as { c: number; props: Record<string, unknown> };
    const { children, ...more } = props;
    return { type: "c" + c, key: n[2], props: more, kids: children === undefined ? [] : Array.isArray(children) ? children : [children] };
  }
  const kids = n.slice(4).map(asked);
  return { type: n[1].replace(/^(svg:|math:|\?)/, ""), key: n[2], props: n[3], kids: kids.length === 1 && Array.isArray(kids[0]) ? kids[0] : kids };
};
const sorted = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
export async function formatCase(c: FormatCase, tab: FormatTab): Promise<unknown[] | null> {
  const w = c.wire;
  const text = w ? (w.text ?? "") + (w.lines ?? []).map((l) => (typeof l === "string" ? l : JSON.stringify(l)) + "\n").join("") + (w.pieces ?? []).map(([s, n]) => s.repeat(n)).join("") : encode(c.source!, tab.templates);
  const bytes = new Uint8Array([...new TextEncoder().encode(text.length < 1e5 ? text : ""), ...(w?.hex?.match(/../g) ?? []).map((x) => parseInt(x, 16))]);
  // (in pieces that end anywhere: a line, a character)
  const source = new ReadableStream<Uint8Array>({
    start(to) {
      if (text.length >= 1e5) to.enqueue(new TextEncoder().encode(text));
      else for (let i = 0; i < bytes.length; i += 37) to.enqueue(bytes.subarray(i, i + 37));
      to.close();
    },
  });
  const names = new Map<string, number>();
  for (const l of text.split("\n")[0]!.startsWith('["borgo"') ? [JSON.parse(text.split("\n")[0]!)] : []) for (const one of Array.isArray(l[5]?.code) ? l[5].code : []) names.set(one[1] + "|" + one[2], one[0]);
  // (each file as an address of its own: a table of the components the answer names in it)
  const file = (name: string) => {
    const table = Object.fromEntries([...names].filter(([k]) => k.startsWith(name + "|")).map(([k, ref]) => [k.split("|")[1], ref]));
    const at = `__${++files}`;
    Object.assign(self, { [at]: Object.fromEntries(Object.entries(table).map(([k, ref]) => [k, probe(ref)])) });
    const [source, type] = /\.js$/.test(name) ? ["export const nav = [self." + at + "];", "text/javascript"] : ["no such file", "text/plain"];
    return URL.createObjectURL(new Blob([source], { type }));
  };
  const before = read(here());
  let shown = false;
  const said = await answer(source, { shown: () => (shown = true), build: tab.build, csp: tab.csp, held: new Map([[tab.file, tab.templates]]), file });
  await settle(here);
  if (c.refuse || c.load || c.go) {
    const want = c.go ? "go " + c.go : "load " + (c.refuse ?? c.load);
    // (refused before the page's line was drawn, and nothing on the page has changed)
    const touched = shown;
    return said.length === 1 && (said[0] === want || said[0]!.startsWith(want + " ")) && (touched || read(here()) === before) ? null : [c.name, want, said, touched || read(here()) === before];
  }
  if (said.length) return [c.name, said];
  if (!c.dom) return null;
  const [a, b] = [sorted(nodesOf(here())), sorted(expected(c.dom))];
  return a === b ? null : [c.name, a.slice(0, 700), b.slice(0, 700)];
}
// A case with an answer that comes after the first: what was there is the same element, or is gone, or is new. (Every place the
// cases name begins with one of these)
export async function thenCase(c: FormatCase & { then: { wire: FormatCase["wire"]; kept: string[]; made: string[]; gone: string[] } }, tab: FormatTab): Promise<unknown[] | null> {
  const there = () => [...here().querySelectorAll("x-c, p, header")];
  const first = await formatCase({ name: c.name, wire: c.wire }, tab);
  const was = there();
  const then = await formatCase({ name: c.name, wire: c.then.wire }, tab);
  const now = there();
  const kept = was.filter((el) => now.includes(el));
  const got = [kept.length, now.length - kept.length, was.length - kept.length];
  return !first && !then && got.join() === [c.then.kept.length, c.then.made.length, c.then.gone.length].join() ? null : [c.name, first, then, got];
}
// (`f` with `n` calls below it, none of them the last thing its caller does; and how many of them there is room for)
const down = (n: number, f: () => void): number => {
  if (n > 0) return down(n - 1, f) + 1;
  f();
  return 0;
};
export const room = () => {
  let [fits, not] = [0, 1 << 20];
  while (not - fits > 50) {
    const n = (fits + not) >> 1;
    try {
      down(n, () => {});
      fits = n;
    } catch {
      not = n;
    }
  }
  return fits;
};
// ---- answers given line by line: `feed` says one more line, `end` that there is none. `tab.files`: a module or a set of
// templates by its name
export function byLine(tab: Tab = {}) {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({ start: (c) => void (to = c), cancel: () => void (one.cancelled = true) });
  const said: string[] = [];
  const stop = new AbortController();
  // (`of`: what the runtime gives the reader, with something of it changed)
  const { files = {}, spent = 0, of = (kit) => kit, ...more } = tab as { files?: Record<string, unknown>; spent?: number; of?: (kit: any) => any };
  const file = (name: string) => files[name] as string;
  let drawn = false, over = false;
  const shown = () => ((drawn = true), (more as { shown?: () => void }).shown?.());
  const done = (async () => {
    const [entry, client] = (await Promise.all([load("/file/entry.js"), load("/file/nav.js")])) as [Entry, { navigate: Navigate }];
    const kit = of(entry.nav[2]()) as { flushSync: (f: () => void) => void };
    // (`spent`: how much of the stack is in use already where React is asked to draw)
    const at = Math.floor(spent && spent * room());
    await client.navigate(spent ? { ...kit, flushSync: (f: () => void) => void down(at, () => kit.flushSync(f)) } : kit, source, { build: "b", held: new Map(Object.entries(files)), csrf: () => "token", file, signal: stop.signal, load: (why: string, page: boolean, e?: Error) => (said.push(`load ${why} ${page}`), (one.error = e?.stack)), go: (at: string) => said.push("go " + at), ...more, shown });
  })();
  const ends = () => void (over = true);
  done.then(ends, ends);
  const one = {
    said,
    done,
    stop,
    cancelled: false,
    error: undefined as string | undefined,
    // (a line, or text as it is)
    feed: async (line: unknown) => {
      if (!one.cancelled) to.enqueue(new TextEncoder().encode(typeof line === "string" ? line : JSON.stringify(line) + "\n"));
      await new Promise((r) => setTimeout(r, 4));
      // (the page's own line: until the page is this one's, or is not to be. Who clicks before that clicks on the one before it)
      if (Array.isArray(line) && line[0] === "n") for (let i = 0; i < 600 && !drawn && !over && !said.length && !one.cancelled && !stop.signal.aborted; i++) await new Promise((r) => setTimeout(r, 5));
    },
    end: async () => {
      if (!one.cancelled) to.close();
      await done;
    },
  };
  return one;
}
// the client components of the cases, as an answer names them: file "app.js"
const { values } = await import("../ssr-string/navigation-components");
(self as any).__values = Object.fromEntries((values as { name: string }[]).map((v, i) => [String(i), v]));
export const app = URL.createObjectURL(new Blob(["export const nav = [self.__values];"], { type: "text/javascript" }));
export const T = "abcdefgh";
export const first = (more: object = {}, refs: number[] = values.map((_: unknown, i: number) => i)) => ["borgo", 1, T, "b", "p", { tpl: "t.json", code: refs.map((i) => [i, "app.js", String(i)]), ...more }];
import * as change from "./change";
Object.assign(window, { nc: { change, room, byLine, app, T, first, nodesOf, formatCase, thenCase, read, settle, load, answer, documentOf, compare, clickAll, here, React } });
