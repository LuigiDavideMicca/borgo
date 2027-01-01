// From one answer to another (docs/design/navigation-format.md, 2.3 and step 6), at random: chains of pages whose
// answers share most of what they say, drawn one over another in this page and each anew in a frame. After each the two
// say the same, what is the same place holds the same nodes - every element says its own place in `data-i`, worked out
// here by the words of 2.3 and not by the applier's - and whatever goes has cleaned up once. Run in the page by
// e2e/navigation-client.e2e.ts
import * as React from "react";
import { byLine, here, settle, T } from "./page";
import { read } from "./read";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const h = React.createElement;

// ---- the client components: each says when it comes and when it goes
export const life = { up: new Set<number>(), wrong: [] as string[], opens: false };
let born = 0;
const useLife = () => {
  const [id] = React.useState(() => ++born);
  const el = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    if (life.up.has(id)) life.wrong.push("came twice");
    life.up.add(id);
    // (the server children a component shows in a drawing are filled in a second commit, in a document too: what stands in
    // them comes a moment later)
    if (!el.current!.isConnected && !/h:(svg|math).* c:.* c:|c:4:.* c:/.test(el.current!.getAttribute("data-i")!)) life.wrong.push("a layout effect outside the page: " + el.current!.getAttribute("data-i"));
    (el.current as any).lives = id;
    return () => void (life.up.delete(id) || life.wrong.push("went twice"));
  }, []);
  return el;
};
type Given = { i: string; say?: Json; children?: React.ReactNode; more?: React.ReactNode };
const Shows = ({ i, say, children, more }: Given) => {
  const [open, set] = React.useState(true);
  return h("div", { ref: useLife() as never, "data-i": i, title: JSON.stringify(say) }, h("button", { "data-open": String(open), onClick: () => set(!open) }), open && children, "|", open && h("em", null, more));
};
const Twice = ({ i, children }: Given) => h("div", { ref: useLife() as never, "data-i": i, "data-twice": "" }, children, h("hr"), h("p", null, children));
const Reads = ({ i, children }: Given) => h("ul", { ref: useLife() as never, "data-i": i }, React.Children.map(children, (one) => h("li", null, one)));
const Bare = ({ children }: Given) => children;
const Drawing = ({ i, children }: Given) => h("svg", { ref: useLife() as never, "data-i": i }, children);
const components = [Shows, Twice, Reads, Bare, Drawing, Shows];
(self as any).__change = Object.fromEntries(components.map((c, i) => [String(i), c]));
const file = URL.createObjectURL(new Blob(["export const nav = [self.__change];"], { type: "text/javascript" }));

const templates: Record<string, Json> = {
  "a-1": [3, ["div", { "data-i": 0, title: 1 }, "in ", 2]],
  "b-1": [5, ["p", { "data-i": 0 }, 1, " and ", ["b", { class: ["x-", 2, " y"] }, 3]], "text", 4],
  "c-1": [2, 1, ["i", { "data-i": 0, hidden: "" }]],
};
const travels: Json = [3, ["section", { "data-i": 0 }, 1, ["u", {}, 2]]];

// ---- an answer, by a seed. What is at a place is chosen by the place: most of it as in the first answer of the chain,
// some of it by the number of this one
const hash = (s: string) => {
  let n = 2166136261;
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 16777619);
  n ^= n >>> 15;
  n = Math.imul(n, 2246822519);
  return ((n ^ (n >>> 13)) >>> 0) / 2 ** 32;
};
export type Answer = { of: Record<number, number>; text: string };
export function answer(seed: number, step: number, change: number): Answer {
  const at = (path: string, what: string) => hash(`${seed}|${path}|${what}|${hash(`${seed}|${step}|${path}|${what}`) < change ? step : 0}`);
  const pick = <V>(path: string, what: string, from: V[]) => from[Math.floor(at(path, what) * from.length)]!;
  let left = 70;
  let slots = 0;
  let waits = 0;
  // (which part it stands in: that one comes first)
  let part = 0;
  const of: Record<number, number> = {};
  const late: Json[][] = [];
  // what is said of its islands, before the page
  const rows: Record<string, Json> = {};
  // `path`: where it stands, with the kind and the name of all that it stands in
  const node = (path: string, depth: number, space: string, waiting: boolean, clients: number): Json => {
    if (--left < 0) return null;
    const svg = space === "svg";
    const flat = ["null", "text", "text", "number"];
    const kind = pick(path, "kind", depth > 5 ? flat : [...flat, "a-1", "b-1", "c-1", "d-1", "h", "h", "f", "l", "k", "k", "w", "w", "c", "c", "c", "r", "island", ...(depth < 2 ? ["h", "f", "k", "c", "l"] : [])]);
    const kid = (name: string | number, on = space) => node(`${path}/${name}`, depth + 1, on, waiting, clients);
    const words = () => pick(path, "words", ["one", "two", "three & <b>", "", "\u00e8"]);
    const keys = () => {
      const all: Json[] = ["a", "b", "c", 1, "2", "d", null, null, "e/f", '"'];
      const some = all.map((key, i) => [at(path, "row" + i), key] as const).filter(([n]) => n < 0.6).sort(([a], [b]) => a - b).map(([, key]) => key);
      return some.map((key, i) => [key, key === null ? "#" + some.slice(0, i).filter((k) => k === null).length : "k" + key] as const);
    };
    const template = (name: string, path: string): Json[] => {
      const on = `${path} t:${name}`;
      const inner = (i: number) => node(`${on}/${i}`, depth + 1, space, waiting, clients);
      if (name === "a-1") return [on, pick(on, "title", ["x", "y", null, 7]), inner(2)];
      if (name === "b-1") return [on, inner(1), pick(on, "class", ["p", "q"]), inner(3), inner(4)];
      if (name === "c-1") return [on, inner(1)];
      return [on, inner(1), inner(2)];
    };
    switch (kind) {
      case "null": return null;
      case "text": return words() || null;
      case "number": return pick(path, "number", [0, 1, -5, 2 ** 40]);
      case "a-1": case "b-1": case "c-1": case "d-1": return ["t", kind, ...template(kind, path)];
      case "h": {
        const name = pick(path, "name", svg ? ["g", "a", "foreignObject"] : ["div", "span", "svg", "math", "article"]);
        const on = `${path} h:${name}`;
        const attributes: Record<string, Json> = { "data-i": on };
        for (const [as, all] of [["class", ["k", "l"]], ["style", ["color: red", "top: 0"]], ["xml:lang", ["it", "en"]], ["aria-label", ["", "z"]]] as const) if (at(on, "has " + as) < 0.4) attributes[as] = pick(on, as, [...all]);
        const inner = name === "svg" || (svg && name !== "foreignObject") ? "svg" : "";
        return ["h", name, attributes, ...Array.from({ length: Math.floor(at(on, "many") * 4) }, (_, i) => node(`${on}/${i}`, depth + 1, inner, waiting, clients))];
      }
      case "f": return ["f", ...Array.from({ length: Math.floor(at(path, "many") * 4) }, (_, i) => kid(i))];
      case "l": {
        const name = pick(path, "of", ["a-1", "b-1", "c-1"]);
        return ["l", name, ...keys().map(([key, by]) => [key, ...template(name, `${path}/${by}`)])];
      }
      case "k": return ["k", ...keys().map(([key, by]) => [key, kid(by)])];
      case "r": return ["r", "code", { "data-i": `${path} r` }, pick(path, "html", ["<b>x</b>y", "z", ""])];
      case "island": {
        const marker = pick(path, "island", ["A", "B"]);
        const iid = `i${Object.keys(rows).length}`;
        rows[iid] = [marker, "load", {}];
        return ["h", "aside", { "data-i": `${path} island ${marker}`, "data-borgo-island": marker, "data-borgo-iid": iid }, "drawn by it"];
      }
      case "w": {
        const how = waiting ? "there" : pick(path, "how", ["there", "late", "late", "fails"]);
        if (how === "there") return ["w", 0, kid("w")];
        const number = ++waits;
        const place: Json[] = ["w", number, node(`${path}/w~`, depth + 1, space, true, clients)];
        of[number] = part;
        part = number;
        late.push(how === "late" ? ["w", T, number, node(`${path}/w`, depth + 1, space, false, clients)] : ["x", T, number, "d"]);
        part = of[number]!;
        return place;
      }
      default: {
        const ref = pick(path, "component", [0, 0, 1, 2, 3, 4, 5]);
        const key = pick(path, "key", [null, null, "k", 1]);
        // (5 is 0 under another number, as in the table of another page)
        const on = `${path} c:${ref % 5}:${key}`;
        const child = (name: string) => node(`${on}/${name}`, depth + 1, "?", waiting, clients + 1);
        const given: Json[] = [];
        if (at(on, "children") < 0.85)
          given.push([++slots, ["children"], ...(ref === 2 && at(on, "read") < 0.8
            ? [1, ["a", ...keys().filter(([key]) => key !== null).map(([key, by], i): Json => (i % 2 ? ["s", ++slots, child("read " + by), key] : ["e", "b", key, { title: "t" }, ["s", ++slots, child("in " + by)]]))]]
            : [0, child("s")])]);
        if (ref % 5 === 0 && at(on, "more") < 0.4) given.push([++slots, ["more"], 0, child("more")]);
        return ["c", ref, key, { i: on, say: pick(on, "say", [1, [2], { v: "3" }]) }, given];
      }
    }
  };
  const address = pick("", "address", ["/p", "/p", "/p", "/q"]);
  const around = `h:main/0/g|${address}`;
  const inside = node(around, 0, "", false, 0);
  const page: Json = ["g", "layout", "", ["h", "main", { "data-i": "main" }, ["g", "page", address, inside, null], node("aside", 1, "", false, 0)]];
  const lines = [["borgo", 1, T, "b", "p", { tpl: "t.json", code: components.map((_, i) => [i, "app.js", String(i)]) }], ["d", T, "d-1", travels], ["i", T, "", [], rows], ["n", T, page], ...late];
  return { of, text: JSON.stringify(lines) };
}

// ---- what stands where
const all = () => {
  const by = new Map<string, HTMLElement[]>();
  for (const el of here().querySelectorAll<HTMLElement>("[data-i]")) by.set(el.getAttribute("data-i")!, [...(by.get(el.getAttribute("data-i")!) ?? []), el]);
  return by;
};
// the islands as their entry keeps them
const islands = new Set<Element>();
const drawn = new WeakSet<Element>();
const door = (el?: Element | ((el: Element) => boolean), _?: unknown, row?: unknown) => {
  if (typeof el === "function") for (const one of islands) el(one) && islands.delete(one);
  else if (el) !row || drawn.has(el) ? life.wrong.push("an island drawn twice, or with no row") : drawn.add(el);
  else for (const one of document.querySelectorAll("[data-borgo-island]")) drawn.has(one) ? islands.add(one) : life.wrong.push("an island nobody drew");
};
const mix = (left: Json[][], of: Record<number, number>, seed: number) => {
  const out: Json[][] = [];
  while (left.length) {
    const ready = left.filter((line) => !left.some((l) => l[2] === of[line[2] as number]));
    const next = ready[Math.floor(hash(`${seed} ${left.length}`) * ready.length)]!;
    out.push(next);
    left = left.filter((l) => l !== next);
  }
  return out;
};
const press = async (of: string) => {
  life.opens = true;
  for (let i = 0; i < 400; i++) {
    const at = here().querySelector<HTMLElement>(`[data-open="${of}"]`);
    if (!at) return void (life.opens = false);
    at.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await 0;
  }
  life.wrong.push("a component that does not open");
};

type Frame = { nc: { byLine: typeof byLine; here: typeof here; change: { life: typeof life } }; __bi?: unknown };
const say = (a: Answer) => JSON.parse(a.text) as Json[][];
export async function chain(seed: number, steps: number, change: number, frame: Frame): Promise<string | null> {
  const files = { "t.json": templates, "app.js": file };
  (self as any).__bi = door;
  // (anew, in the frame: with a file of its own components)
  frame.__bi = () => {};
  const theirs = { "t.json": templates, "app.js": (frame.nc.change as any).file };
  const wrong = (step: number, what: string, ...more: unknown[]) => `seed ${seed}, step ${step}: ${what} ${more.map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join("\n")}`.slice(0, 2500);
  let was = new Map<string, HTMLElement[]>();
  for (let step = 0; step < steps; step++) {
    const one = answer(seed, step, change);
    const [first, d, isles, page, ...late] = say(one) as [Json[], Json[], Json[], Json[], ...Json[][]];
    const roll = hash(`${seed} ${step} roll`);
    const closed = step > 0 && roll < 0.25;
    if (closed) for (const at of here().querySelectorAll<HTMLElement>('[data-open="true"]')) if (at.isConnected && hash(`${seed}${step}${at.parentElement!.getAttribute("data-i")}`) < 0.5) at.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    if (closed) await settle(here);
    const half = step > 0 && roll > 0.8;
    if (half) {
      // an answer that is overtaken: before it is drawn, or before its last parts are there
      const other = answer(seed, step + 100, change);
      const lines = say(other);
      const o = [...lines.slice(0, 4), ...mix(lines.slice(4), other.of, seed)];
      const a = byLine({ files });
      for (const line of o.slice(0, 3 + Math.floor(hash(`${seed} ${step} cut`) * o.length))) await a.feed(line);
      a.stop.abort();
      // (as a fetch that is given up does)
      await a.end();
      if (a.said.length) return wrong(step, "the one overtaken said", a.said, a.error);
      await press("false");
      was = all();
      // (its parts that never came are of nobody)
    }
    if (step > 0 && !half && roll > 0.7) {
      // one that is refused, or that cannot be made half way: nothing of the page has changed
      const nodes = [...here().querySelectorAll("*")];
      const text = read(here());
      // (what is made before the page is touched, and not what React makes)
      let left = Math.floor(hash(`${seed} ${step} breaks`) * 12);
      let drawn = false;
      const a = byLine({
        files,
        shown: () => (drawn = true),
        ...(roll <= 0.75 ? { of: (kit: any) => ({ ...kit, fragment: () => { if (!left--) throw new TypeError("no more"); return kit.fragment(); }, flushSync: (f: () => void) => void ((left = -1), kit.flushSync(f)) }) } : {}),
      });
      if (roll > 0.75) await (a.feed(first), a.feed(d), a.feed(isles)), await a.feed(["n", T, ["f", (page as Json[])[2]!, ["t", "nobody"]]]);
      else {
        await (a.feed(first), a.feed(d), a.feed(isles));
        await a.feed(page as Json[]);
      }
      while (!drawn && !a.said.length) await new Promise((done) => setTimeout(done, 1));
      if (a.said.length) {
        if (!/^load (template|error) false$/.test(a.said.join())) return wrong(step, "refused with", a.said);
        const now = [...here().querySelectorAll("*")];
        if (read(here()) !== text || now.length !== nodes.length || now.some((n, i) => n !== nodes[i])) return wrong(step, "a refusal touched the page", text, read(here()));
        if (roll <= 0.75) was = new Map();
      } else {
        // (it made fewer: it is the page now)
        for (const line of mix(late, one.of, 1)) await a.feed(line);
        await a.end();
        await press("false");
        was = all();
      }
    }
    const [a, b] = [byLine({ files }), frame.nc.byLine({ files: theirs, who: String(seed * 1000 + step) })];
    for (const line of [first, d, isles, page, ...mix(late, one.of, seed + step), ["z", T, late.length + 4]]) {
      void a.feed(line);
      await b.feed(line);
    }
    await a.end();
    await b.end();
    if (a.said.length || b.said.length) return wrong(step, "said", a.said, a.error, b.said, b.error, one.text);
    if (closed) await press("false");
    const [mine, anew] = [read(here()), read(frame.nc.here())];
    if (mine !== anew) return wrong(step, "another page", mine, anew);
    const now = all();
    const old = new Map([...was].flatMap(([id, els]) => els.map((el) => [el, id] as const)));
    for (const [id, els] of now) {
      const before = was.get(id);
      // (a component that was not shown for a while is another one; so are the copies of one shown twice)
      const loose = closed && (/ c:|c:1:/.test(id) || els.length !== before?.length);
      for (let i = 0; i < els.length; i++) {
        if (before?.[i] && before[i] !== els[i] && !loose && before.length === els.length) return wrong(step, "a node that should have stayed", id, one.text);
        const of = old.get(els[i]!);
        if (of !== undefined && of !== id) return wrong(step, "a node kept for another place", of, id);
      }
    }
    const lives = [...here().querySelectorAll("[data-i]")].filter((el) => (el as any).lives).length;
    if (life.up.size !== lives || life.wrong.length) return wrong(step, "components", life.up.size, lives, life.wrong.splice(0), one.text);
    const there = here().querySelectorAll("[data-borgo-island]");
    if (islands.size !== there.length || [...there].some((el) => !islands.has(el))) return wrong(step, "islands", islands.size, there.length, [...islands].map((el) => el.getAttribute("data-i")), one.text);
    was = now;
  }
  const last = byLine({ files });
  await last.feed(["borgo", 1, T, "b", "p", { tpl: "t.json" }]);
  await last.feed(["n", T, null]);
  await last.feed(["z", T, 2]);
  await last.end();
  const slots = Object.keys(await kitSlots());
  if (last.said.length || here().childNodes.length || life.up.size || islands.size || slots.length) return wrong(steps, "left behind", last.said, here().innerHTML, life.up.size, islands.size, slots);
  return null;
}
const kitSlots = async () => ((await import(/* @vite-ignore */ new URL("/file/entry.js", location.href).href)) as { nav: [unknown, unknown, () => { slots: object }] }).nav[2]().slots;
export { file };
