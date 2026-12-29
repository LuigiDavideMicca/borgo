// The browser's half of the islands of other frameworks: the loader every
// page with one asks for, and the marker <Island> draws on a page React
// hydrates. No React here, and nothing of an app without adapters imports it: a
// subpath of its own (borgo-framework/adapter-islands, internal), since a module the pages' bundle
// reads and drops still moves the names its minifier gives.
import type { createElement as CreateElement, useEffect as UseEffect, useId as UseId, useRef as UseRef } from "react";

// an island as one render drew it, told to the document around it
export type DrawnIsland = { css: string[]; js: string[]; head: string };

// What the document hands to its islands, beside the count of them: the key
// of its markers, and whether <head> can still take what one brings
export type IslandWatch = (() => void) & { adapter?: { key: string | null; mine: () => void; drawn: (island: DrawnIsland) => boolean } };

// what an adapter's client half hands back
type Mounted = (() => unknown) | { unmount: () => unknown; update?: (props: unknown) => void };
export type AdapterClient = (
  el: Element,
  component: unknown,
  props: unknown,
  options: { id: string; hydrate: boolean; report: (error: unknown) => void },
) => Mounted;

// one row per island: its file, and the stylesheets beside the loader
export type AdapterTable = Record<string, { load: () => Promise<{ island: (el: Element, props: unknown, options: Parameters<AdapterClient>[3]) => Mounted }>; css: string[] }>;

export type AdapterIsland = { update: (props: string) => void; unmount: () => void };
export type AdapterLoader = {
  // one island, in the element that is its own
  mount: (el: Element, name: string, props: string, client: string, id: string) => AdapterIsland;
  // every island under `root` whose marker carries `key`, that is not mounted yet
  mountAll: (root: ParentNode, key: string) => void;
  // every mounted island under `root`, before what holds it is taken away
  unmountAll: (root: Node) => void;
};

const MARKER = "[data-borgo-island]";

// where the component stands: the marker, or the element after a stylesheet that came with it
const inside = (el: Element) => el.querySelector(":scope>[data-borgo-at]") ?? el;

// `at`: the loader's own address, which its stylesheets stand beside
export function adapterLoader(table: AdapterTable, at: string): AdapterLoader {
  const live = new Map<Element, AdapterIsland>();

  const sheets = (names: string[]) =>
    Promise.all(
      names.map((name) => {
        const href = new URL(name, at).href;
        if ([...document.styleSheets].some((sheet) => sheet.href === href)) return;
        let link = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find((one) => one.href === href);
        if (!link) {
          link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = href;
          document.head.append(link);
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
        mounted = module.island(target, JSON.parse(props), { id, hydrate, report });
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

  return {
    mount,
    mountAll(root, key) {
      if (!key) return;
      for (const el of root.querySelectorAll(MARKER)) {
        const name = el.getAttribute("data-borgo-island")!;
        // drawn by a React island: a part of that one's tree, which mounts it
        if (el.getAttribute("data-borgo-key") !== key || !Object.hasOwn(table, name) || live.has(el) || el.parentElement?.closest(MARKER)) continue;
        mount(el, name, el.getAttribute("data-borgo-props") || "{}", el.getAttribute("data-borgo-client") ?? "load", el.getAttribute("data-borgo-iid") ?? "");
      }
    },
    unmountAll(root) {
      for (const [el, island] of [...live]) if (root.contains(el)) island.unmount();
    },
  };
}

type AdapterWindow = { __bi?: () => void; __borgoIslands?: Pick<AdapterLoader, "mountAll" | "unmountAll"> };

// The document this loader was asked for by: borgo's own <script>, the last
// of its body, says the key of its markers. None on a page React hydrates,
// where each marker mounts itself
export function startAdapterIslands(table: AdapterTable, at: string): AdapterLoader {
  const loader = adapterLoader(table, at);
  const own = [...document.querySelectorAll<HTMLScriptElement>("script[data-borgo-islands]")].pop();
  const key = own?.src === at ? (own.getAttribute("data-borgo-islands") ?? "") : "";
  const all = () => loader.mountAll(document, key);
  all();
  const page = self as unknown as AdapterWindow;
  // a navigation that puts another document's body in place of this one's
  page.__borgoIslands = { mountAll: loader.mountAll, unmountAll: loader.unmountAll };
  // server children a client component shows later (boundaries.ts, islandsShownLater)
  // - which React's islands wait for by the same name, before this ran or after
  let theirs = page.__bi;
  const both = () => (theirs?.(), all());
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

// the marker's attributes, the same on both sides
export const markerOf = (props: Record<string, unknown>, id: string) => ({ ...props, "data-borgo-iid": id.replace(/[^A-Za-z0-9]/g, "") });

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
    refuseNotData(name, props);
    useEffect(() => {
      let gone = false;
      load().then(
        (loader) => {
          if (gone || !el.current) return;
          // read here and not above: the props may have moved while the loader came
          live.current = loader.mount(el.current, name, el.current.getAttribute("data-borgo-props") ?? json, marker["data-borgo-client"]!, el.current.getAttribute("data-borgo-iid") ?? "");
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
