// The server's half of the islands of other frameworks: what <Island> draws
// for one, from the file the build made of the adapters' server halves
// (adapter-build.ts). Loaded by a process whose build has any, and by no other.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { createElement as CreateElement, use as Use, useContext as UseContext, useId as UseId } from "react";
import { markerOf, refuseNotData } from "./adapter-islands";
import { csrfRuntime } from "./internal";

export const ADAPTERS_INDEX = "adapter-islands.json";
export const ADAPTERS_SERVER = "adapter-islands.server.js";

export type AdapterIndex = {
  // the loader's file under /assets/, and the chunks it imports
  js: string;
  preload: string[];
  islands: Record<string, { js: string[]; css: string[] }>;
};

export type AdapterRender = (props: unknown, options: { id: string }) => { html: string; head?: string } | Promise<{ html: string; head?: string }>;

// an island as one render drew it, told to the document around it
export type DrawnIsland = { css: string[]; js: string[]; head: string };

// What the document hands to its islands, beside the count of them: the key
// of its markers, and whether <head> can still take what one brings
export type IslandWatch = (() => void) & { adapter?: { key: string | null; mine: () => void; drawn: (island: DrawnIsland) => boolean } };

export function readAdapterIndex(dir: string): AdapterIndex | null {
  const file = join(dir, ADAPTERS_INDEX);
  if (!existsSync(file)) return null;
  const read = JSON.parse(readFileSync(file, "utf8")) as Partial<AdapterIndex>;
  const plain = (name: unknown) => typeof name === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:js|css)$/.test(name);
  if (!plain(read.js) || !Array.isArray(read.preload) || !read.preload.every(plain) || !read.islands || !Object.values(read.islands).every((one) => [...one.js, ...one.css].every(plain))) {
    throw new Error(`borgo: .borgo/${ADAPTERS_INDEX} is not what a build of borgo writes - run borgo build`);
  }
  return read as AdapterIndex;
}

export async function loadAdapters(dir: string): Promise<{ index: AdapterIndex; renders: Record<string, AdapterRender> } | null> {
  const index = readAdapterIndex(dir);
  if (!index) return null;
  const { islands } = (await import(pathToFileURL(join(dir, ADAPTERS_SERVER)).href)) as { islands: Record<string, AdapterRender> };
  return { index, renders: islands };
}

type Hooks = { createElement: typeof CreateElement; use: typeof Use; useContext: typeof UseContext; useId: typeof UseId };

// the islands of other frameworks one document drew, and what it says of them
export class DocumentIslands {
  count = 0;
  private any = false;
  private early = true;
  private css = new Set<string>();
  private js = new Set<string>();
  private head = "";
  // `key`: null on a page React hydrates, where each marker mounts itself
  constructor(
    private index: AdapterIndex,
    private base: string,
    readonly key: string | null,
  ) {}
  mine() {
    this.count++;
  }
  drawn({ css, js, head }: DrawnIsland): boolean {
    this.any = true;
    if (!this.early) return css.every((name) => this.css.has(name));
    for (const name of css) this.css.add(name);
    for (const name of js) this.js.add(name);
    this.head += head;
    return true;
  }
  // for <head>, which leaves now: what is drawn from here on brings its own
  headHtml(nonceAttr: string, redact: (text: string) => string): string {
    this.early = false;
    if (!this.any) return "";
    const url = (name: string) => escapeAttr(this.base + name);
    const js = this.js.size || this.key ? new Set([...(this.key ? [] : [this.index.js]), ...this.index.preload, ...this.js]) : [];
    return (
      [...this.css].map((name) => `<link rel="stylesheet" href="${url(name)}">`).join("") +
      [...js].map((name) => `<link rel="modulepreload" href="${url(name)}"${nonceAttr}>`).join("") +
      redact(this.head)
    );
  }
  // the loader's own tag, at the end of a page that does not hydrate
  tail(nonceAttr: string): string {
    return this.any && this.key ? `<script type="module" src="${escapeAttr(this.base + this.index.js)}" data-borgo-islands="${this.key}"${nonceAttr}></script>` : "";
  }
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * The createElement <Island> is given on the server, around the one it would
 * have. `base`: where the build's files are served from. `failed`: told of a
 * server half that threw - the island is left empty, and the browser mounts it.
 */
export function adapterServerElement(
  { createElement, use, useContext, useId }: Hooks,
  { index, renders }: { index: AdapterIndex; renders: Record<string, AdapterRender> },
  options: { base: string; failed: (name: string, error: unknown) => void },
  otherwise: typeof CreateElement = createElement,
): typeof CreateElement {
  // a render that waits is taken up again from its element: what it waits for is the element's
  const waiting = new WeakMap<object, Promise<{ html: string; head?: string }>>();

  function Marker(given: { marker: Record<string, string>; props: unknown }) {
    const { marker, props } = given;
    const id = markerOf(marker, useId())["data-borgo-iid"];
    const name = marker["data-borgo-island"]!;
    const watch = useContext(csrfRuntime()!.island) as IslandWatch | null;
    refuseNotData(name, props);
    let drawn: { html: string; head?: string } = { html: "" };
    if (marker["data-borgo-client"] !== "only") {
      let asked = waiting.get(given);
      if (!asked) {
        try {
          // what the browser will read, and nothing the page still holds
          const made = renders[name]!(JSON.parse(marker["data-borgo-props"]!), { id });
          if (typeof (made as Promise<unknown>).then !== "function") drawn = made as typeof drawn;
          else waiting.set(given, (asked = (made as Promise<typeof drawn>).catch((error) => (options.failed(name, error), { html: "" }))));
        } catch (error) {
          options.failed(name, error);
        }
      }
      if (asked) drawn = use(asked);
    }
    const files = index.islands[name]!;
    const early = watch?.adapter?.drawn({ css: files.css, js: marker["data-borgo-client"] === "load" || marker["data-borgo-client"] === "only" ? files.js : [], head: drawn.head ?? "" }) ?? true;
    // the head has left: the sheet comes in front of what it styles, and holds back the script that shows this part
    const html =
      early || !files.css.length
        ? drawn.html
        : `${files.css.map((name) => `<link rel="stylesheet" href="${escapeAttr(options.base + name)}">`).join("")}<div data-borgo-at>${drawn.html}</div>`;
    const key = watch?.adapter?.key;
    return createElement("div", { ...markerOf(marker, id), ...(key ? { "data-borgo-key": key } : {}), dangerouslySetInnerHTML: { __html: html } });
  }

  // called by <Island> while it renders, which has just told the watch of an island: of this kind
  return ((type: unknown, props: Record<string, any> | null, ...children: any[]) => {
    if (type !== "div" || !props || !Object.hasOwn(renders, props["data-borgo-island"])) return (otherwise as (...args: unknown[]) => unknown)(type, props, ...children);
    (useContext(csrfRuntime()!.island) as IslandWatch | null)?.adapter?.mine();
    return createElement(Marker, { key: props["data-borgo-island"], marker: props as Record<string, string>, props: children[0]?.props });
  }) as typeof CreateElement;
}
