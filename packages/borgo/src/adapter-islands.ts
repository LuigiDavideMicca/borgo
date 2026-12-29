// The browser's half of the islands of other frameworks: the loader every
// page with one asks for, and the marker <Island> draws on a page React
// hydrates. No React here, and nothing of an app without adapters imports it: a
// subpath of its own (borgo-framework/adapter-islands, internal), since a module the pages' bundle
// reads and drops still moves the names its minifier gives.
import type { createElement as CreateElement, useEffect as UseEffect, useId as UseId, useRef as UseRef } from "react";

// an island as one render drew it, told to the document around it
export type DrawnIsland = { css: string[]; js: string[]; head: string };

// What the document hands to its islands, beside the count of them: the key
// of its markers, whether <head> can still take what one brings, and the row
// of its table each one is
// `held`: a drawing that is kept and stands in other documents (keep-server.ts)
// is not one of these: it is handed the island, to put in each of them
export type IslandWatch = (() => void) & {
  adapter?: { key: string | null; mine: () => void; drawn: (island: DrawnIsland) => boolean; row: (id: string, name: string, client: string, props: string) => void };
  held?: (island: HeldIsland) => unknown;
};
// the island in a document that has `watch`; `text`: what each text of it is there
export type HeldIsland = { put: (watch: IslandWatch | null, text: (said: string) => string) => unknown; chars: number; failed: boolean };

// What a page that does not hydrate says of its islands, in the last script
// of its body and nowhere else: by the id of each, its name, when it is taken
// over, and its props. A marker holds the id. So markup that something put in
// the page can at most name an island the server drew, with the props it was drawn with
type IslandRow = [name: string, client: string, props: unknown];
export type IslandTable = { key: string; rows: Record<string, IslandRow>; taken: Map<string, Element> };

// Asked of the prototype and not of the object: an <img name="querySelectorAll">
// is a property of the document, and an <input name="contains"> one of its form,
// that stand in front of the method
const find = <E extends Element = Element>(root: ParentNode, selector: string): E[] => {
  const kind = root instanceof Document ? Document : root instanceof DocumentFragment ? DocumentFragment : Element;
  return [...kind.prototype.querySelectorAll.call(root, selector)] as E[];
};
const ofDocument = <K extends "head" | "styleSheets">(name: K): Document[K] => Reflect.get(Document.prototype, name, document);

// The table of a document: the one with the key that the loader's own tag, the
// last of the page, says. Markup can hold a table, and an open <script> before
// the real one can swallow it, but it does not know the key. More than one tag,
// or more than one table of that key, is none: borgo writes one of each.
// `known`: the key as the answer that brought the document said it outside of
// it, in a header of borgo's. A document that is fetched runs nothing and asks no
// policy, so a tag in it proves nothing, and is not looked at
export function readIslandTable(from: ParentNode, known?: string): IslandTable | null {
  const tags = known === undefined ? find(from, "script[data-borgo-loader]") : [];
  if (!tags.length && !known) return null;
  try {
    const key = known ?? tags[0]!.getAttribute("data-borgo-loader")!;
    const found = find(from, 'script[type="application/json"][data-borgo-islands]').filter((one) => one.getAttribute("data-borgo-islands") === key);
    if (tags.length > 1 || found.length !== 1) throw new Error(`the page holds ${tags.length > 1 ? `${tags.length} tags of the loader` : `${found.length} tables of its islands`}, and borgo writes one`);
    const rows = JSON.parse(found[0]!.textContent!) as IslandTable["rows"];
    return { key, rows, taken: new Map() };
  } catch (error) {
    console.error("borgo: no island of another framework is mounted on this page", error);
    return null;
  }
}

// what an adapter's client half hands back
type Mounted = (() => unknown) | { unmount: () => unknown; update?: (props: unknown) => void };
export type AdapterClient = (
  el: Element,
  component: unknown,
  props: unknown,
  options: { id: string; hydrate: boolean; report: (error: unknown) => void; warn: (message: string) => void },
) => Mounted;

// one row per island: its file, and the stylesheets beside the loader
export type AdapterTable = Record<string, { load: () => Promise<{ island: (el: Element, props: unknown, options: Parameters<AdapterClient>[3]) => Mounted }>; css: string[] }>;

export type AdapterIsland = { update: (props: string) => void; unmount: () => void };
export type AdapterLoader = {
  // one island, in the element that is its own
  mount: (el: Element, name: string, props: string, client: string, id: string) => AdapterIsland;
  // every island of `table` whose marker is under `root`, that is not mounted yet
  mountAll: (root: ParentNode, table: IslandTable | null) => void;
  // every mounted island under `root`, before what holds it is taken away
  unmountAll: (root: Node) => void;
  // for a navigation by data (navigation-client.js): the stylesheets of what is drawn next, there before it is
  sheets: (names: string[]) => Promise<unknown>;
  // an element it drew, and what its answer says of it
  drawn: (el: Element, row: IslandRow) => void;
  // those of them that are in the document and not mounted yet
  mountDrawn: () => void;
  // those `goes` says are about to leave
  unmountWhere: (goes: (el: Element) => boolean | void) => void;
};

// (a <div>, whose properties no child can stand in front of)
const MARKER = "div[data-borgo-island]";

// where the component stands: the marker, or the element after a stylesheet that came with it
const inside = (el: Element) => find(el, ":scope>div[data-borgo-at]")[0] ?? el;

// `at`: the loader's own address, which its stylesheets stand beside
export function adapterLoader(table: AdapterTable, at: string): AdapterLoader {
  const live = new Map<Element, AdapterIsland>();
  // the elements navigations drew: known by themselves, and by nothing that is written on them
  const given = new WeakMap<Element, IslandRow>();

  const sheets = (names: string[]) =>
    Promise.all(
      names.map((name) => {
        const href = new URL(name, at).href;
        // by its name, which holds its hash: `at` is where a redirect of the files' origin led, the document's link is not
        const same = (one: { href: string | null }) => one.href === href || !!one.href?.endsWith(`/assets/${name}`);
        if ([...ofDocument("styleSheets")].some(same)) return;
        let link = find<HTMLLinkElement>(document, 'link[rel="stylesheet"]').find(same);
        if (!link) {
          link = Document.prototype.createElement.call(document, "link") as HTMLLinkElement;
          link.rel = "stylesheet";
          link.href = href;
          ofDocument("head").append(link);
        }
        // one that does not come is no reason to show nothing
        return new Promise((done) => (link!.addEventListener("load", done, { once: true }), link!.addEventListener("error", done, { once: true }), setTimeout(done, 3_000)));
      }),
    );

  const mount: AdapterLoader["mount"] = (el, name, json, client, id) => {
    live.get(el)?.unmount();
    let props = json;
    let gone = false;
    let mounted: Mounted | undefined;
    let forget = () => {};
    const report = (error: unknown) => {
      console.error(`borgo: the island ${name} failed in the browser`, error);
      // window's own: the overlay of borgo dev, and whatever the app listens with
      if (typeof reportError === "function") reportError(error);
    };
    const warn = (message: string) => console.warn(`borgo: <Island name="${name}">: ${message}`);
    const start = async () => {
      // what the server drew: a framework that gives up on it has taken it away by then
      let drawn: Node[] | undefined;
      try {
        const [module] = await Promise.all([table[name]!.load(), sheets(table[name]!.css)]);
        if (gone) return;
        const target = inside(el);
        const hydrate = client !== "only" && target.hasChildNodes();
        if (hydrate) drawn = [...target.childNodes];
        else target.textContent = "";
        mounted = module.island(target, JSON.parse(props), { id, hydrate, report, warn });
        if (gone) end();
      } catch (error) {
        if (drawn) inside(el).replaceChildren(...drawn);
        report(error);
      }
    };
    const end = () => {
      const was = mounted;
      mounted = undefined;
      try {
        if (typeof was === "function") was();
        else was?.unmount();
      } catch (error) {
        report(error);
      }
    };
    if (client === "visible") {
      const seen = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        void start();
      });
      seen.observe(el);
      forget = () => seen.disconnect();
    } else if (client === "idle") {
      // Safari has no requestIdleCallback
      if (typeof requestIdleCallback === "function") {
        const asked = requestIdleCallback(() => void start(), { timeout: 2_000 });
        forget = () => cancelIdleCallback(asked);
      } else {
        const asked = setTimeout(start, 200);
        forget = () => clearTimeout(asked);
      }
    } else void start();
    const island: AdapterIsland = {
      update(next) {
        if (next === props) return;
        props = next;
        if (!mounted) return;
        if (typeof mounted === "object" && mounted.update) return mounted.update(JSON.parse(next));
        end();
        inside(el).textContent = "";
        void start();
      },
      unmount() {
        if (gone) return;
        gone = true;
        forget();
        live.delete(el);
        end();
      },
    };
    live.set(el, island);
    return island;
  };

  // drawn by a React island: a part of that one's tree, which mounts it
  const theirs = (el: Element) => el.matches(`${MARKER} ${MARKER}`);

  return {
    mount,
    sheets,
    drawn: (el, row) => void given.set(el, row),
    mountDrawn() {
      for (const el of find(document, MARKER)) {
        const row = given.get(el);
        if (row && !live.has(el) && !theirs(el) && Object.hasOwn(table, row[0])) mount(el, row[0], JSON.stringify(row[2]), row[1], el.getAttribute("data-borgo-iid") ?? "");
      }
    },
    unmountWhere(goes) {
      for (const [el, island] of [...live]) if (goes(el)) island.unmount();
    },
    mountAll(root, page) {
      if (!page) return;
      const found = new Map<string, Element | null>();
      for (const el of find(root, MARKER)) {
        const id = el.getAttribute("data-borgo-iid") ?? "";
        if (el.getAttribute("data-borgo-key") !== page.key || !Object.hasOwn(page.rows, id)) continue;
        // two of one id: one of them is not the server's, and which is not known
        found.set(id, found.has(id) ? null : el);
      }
      for (const [id, el] of found) {
        const [name, client, props] = page.rows[id]!;
        // the marker an id was mounted in keeps it for as long as it is in the page
        const before = page.taken.get(id);
        if (!el || !Object.hasOwn(table, name) || live.has(el) || (before && before !== el && before.isConnected) || theirs(el)) continue;
        page.taken.set(id, el);
        mount(el, name, JSON.stringify(props), client, id);
      }
    },
    unmountAll(root) {
      for (const [el, island] of [...live]) if (Node.prototype.contains.call(root, el)) island.unmount();
    },
  };
}

// (as boundaries.ts has it, islandsShownLater: nothing, or an element a navigation drew, or which elements are about to
// leave; or a language)
type Asked = [el?: Element | ((at: Element) => boolean | void), language?: unknown];
type Ask = ((...asked: Asked) => void) & { bare?: boolean };
type AdapterWindow = { __bi?: Ask; __borgoIslands?: 0 | ({ read: typeof readIslandTable } & Pick<AdapterLoader, "mountAll" | "unmountAll" | "sheets" | "drawn">) };

// The islands of the document this loader was asked for by, from the table at
// its end. None on a page React hydrates, where each marker mounts itself: what
// says to be a table there is not borgo's, and is not read. (__BORGO_ROUTE__ is
// a variable of such a page's own script; an element with that id is not one)
// Nor where a navigation asked for it, which says so by a 0 in __borgoIslands
export function startAdapterIslands(table: AdapterTable, at: string): AdapterLoader {
  const loader = adapterLoader(table, at);
  const page = self as unknown as AdapterWindow;
  const own = (name: string) => Object.hasOwn(self, name);
  // a second copy of this file - the files' origin redirects, and two addresses lead to it - leaves the page to the first
  const read = own("__BORGO_ROUTE__") || own("__borgoIslands") ? null : readIslandTable(document);
  const all = () => (loader.mountAll(document, read), loader.mountDrawn());
  all();
  // what a navigation asks: of a document it fetched, or of an answer it draws
  if (!own("__borgoIslands") || !page.__borgoIslands) page.__borgoIslands = { read: readIslandTable, mountAll: loader.mountAll, unmountAll: loader.unmountAll, sheets: loader.sheets, drawn: loader.drawn };
  // server children a client component shows later (boundaries.ts, islandsShownLater)
  // - which React's islands wait for by the same name, before this ran or after
  // (an element with that id is not one)
  let theirs = own("__bi") ? page.__bi : undefined;
  const both: Ask = (...asked) => {
    theirs?.(...asked);
    const [el, language] = asked;
    if (typeof el === "function") loader.unmountWhere(el);
    else if (!el && !language) all();
  };
  // (whether React's islands have still to be asked for)
  Object.defineProperty(both, "bare", { get: () => !theirs || !!theirs.bare });
  Object.defineProperty(page, "__bi", { configurable: true, get: () => both, set: (next) => void (theirs = next) });
  return loader;
}

// What a prop of an island of an adapter may be: what JSON gives back as it
// was. The path of the first that is not, and what it is; or null
export function notData(value: unknown, path = "props"): string | null {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isFinite(value) ? null : `${path} is ${value}`;
  if (typeof value !== "object") return `${path} is a ${typeof value}`;
  if ("$$typeof" in value) return `${path} is a React element`;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const why = value[i] === undefined ? `${path}[${i}] is undefined, in a list` : notData(value[i], `${path}[${i}]`);
      if (why) return why;
    }
    return null;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return `${path} is a ${(value as object).constructor?.name || "class instance"}`;
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") return `${path} has a toJSON of its own`;
  for (const [key, one] of Object.entries(value)) {
    const why = notData(one, `${path}.${key}`);
    if (why) return why;
  }
  return null;
}

export function refuseNotData(name: string, props: unknown): void {
  const why = notData(props);
  if (why) {
    throw Object.assign(
      new Error(`<Island name="${name}">: ${why}. The props of an island of another framework are written into the document and read back: strings, finite numbers, booleans, null, lists and plain objects [BORGO_E4161]`),
      { code: "BORGO_E4161" },
    );
  }
}

type Hooks = { createElement: typeof CreateElement; useEffect: typeof UseEffect; useId: typeof UseId; useRef: typeof UseRef };

// The marker's attributes, the same on both sides: the id, and the name for
// who reads the page - nothing takes it from there, nor when it is mounted, nor its props
export const markerOf = (props: Record<string, unknown>, id: string) => ({ "data-borgo-island": props["data-borgo-island"] as string, "data-borgo-iid": id.replace(/[^A-Za-z0-9]/g, "") });

/**
 * The createElement <Island> is given in the browser, in an app with
 * adapters: a marker of one of `names` is an element React keeps and whose
 * inside it never looks at, mounted by an effect. `load`: the loader.
 */
export function adapterElement({ createElement, useEffect, useId, useRef }: Hooks, names: readonly string[], load: () => Promise<Pick<AdapterLoader, "mount">>): typeof CreateElement {
  const known = new Set(names);
  function Marker({ marker, props }: { marker: Record<string, string>; props: unknown }) {
    const el = useRef<HTMLDivElement>(null);
    const live = useRef<AdapterIsland | null>(null);
    const id = useId();
    const name = marker["data-borgo-island"]!;
    const json = marker["data-borgo-props"]!;
    const latest = useRef(json);
    latest.current = json;
    refuseNotData(name, props);
    useEffect(() => {
      let gone = false;
      load().then(
        (loader) => {
          if (gone || !el.current) return;
          // read here and not above: the props may have moved while the loader came
          live.current = loader.mount(el.current, name, latest.current, marker["data-borgo-client"]!, el.current.getAttribute("data-borgo-iid") ?? "");
        },
        (error) => console.error(`borgo: the islands of this page could not be loaded`, error),
      );
      return () => {
        gone = true;
        live.current?.unmount();
        live.current = null;
      };
    }, []);
    useEffect(() => live.current?.update(json), [json]);
    // the server's HTML stays: what is inside is not React's, on either side
    return createElement("div", { ...markerOf(marker, id), ref: el, suppressHydrationWarning: true, dangerouslySetInnerHTML: INSIDE });
  }
  return ((type: unknown, props: Record<string, any> | null, ...children: any[]) =>
    type === "div" && props && known.has(props["data-borgo-island"])
      ? createElement(Marker, { key: props["data-borgo-island"], marker: props as Record<string, string>, props: children[0]?.props })
      : (createElement as (...args: unknown[]) => unknown)(type, props, ...children)) as typeof CreateElement;
}
const INSIDE = { __html: "" };
