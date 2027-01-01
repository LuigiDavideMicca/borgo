// The server's half of the islands of other frameworks: what <Island> draws
// for one, from the file the build made of the adapters' server halves
// (adapter-build.ts). Loaded by a process whose build has any, and by no other.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { createElement as CreateElement, use as Use, useContext as UseContext, useId as UseId } from "react";
import { markerOf, refuseNotData, type DrawnIsland, type HeldIsland, type IslandWatch } from "./adapter-islands";
import { csrfRuntime } from "./internal";
import { IslandIds, oneRow, rowJson, type PageIslands } from "./island-server";

export const ADAPTERS_INDEX = "adapter-islands.json";
export const ADAPTERS_SERVER = "adapter-islands.server.js";

export type AdapterIndex = {
  // the loader's file under /assets/, and the chunks it imports
  js: string;
  preload: string[];
  islands: Record<string, { js: string[]; css: string[] }>;
};

export type AdapterRender = (props: unknown, options: { id: string; warn: (message: string) => void }) => { html: string; head?: string } | Promise<{ html: string; head?: string }>;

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
  // `page`: null on a page React hydrates, where each marker mounts itself
  constructor(
    private index: AdapterIndex,
    private base: string,
    private page: PageIslands | null,
  ) {
    if (page) page.others = index.islands;
  }
  get key(): string | null {
    return this.page?.key ?? null;
  }
  mine() {
    this.count++;
  }
  // (on a page React hydrates the marker is React's, and its id the one of its place)
  next(place: string): string {
    return this.page?.next(place) ?? place;
  }
  drawn({ css, js, head }: DrawnIsland): boolean {
    this.any = true;
    if (!this.early) return css.every((name) => this.css.has(name));
    for (const name of css) this.css.add(name);
    for (const name of js) this.js.add(name);
    this.head += head;
    return true;
  }
  // on a page that does not hydrate: what the table at its end says of an island
  row(id: string, name: string, client: string, props: string) {
    this.page?.row(id, name, client, props);
  }
  // what a page that is kept knows of them, beside their rows, and the same page when parts of it are drawn for a visitor (live-server.ts)
  state(): object | null {
    return this.any ? { css: [...this.css] } : null;
  }
  resume(kept: unknown) {
    this.early = false;
    if (!kept) return;
    this.any = true;
    for (const name of (kept as { css: string[] }).css) this.css.add(name);
  }
  // for <head>, which leaves now: what is drawn from here on brings its own
  headHtml(nonceAttr: string, redact: (text: string) => string): string {
    this.early = false;
    if (!this.any) return "";
    const url = (name: string) => escapeAttr(this.base + name);
    const js = this.js.size || this.page ? new Set([...(this.page ? [] : [this.index.js]), ...this.index.preload, ...this.js]) : [];
    return (
      [...this.css].map((name) => `<link rel="stylesheet" href="${url(name)}">`).join("") +
      [...js].map((name) => `<link rel="modulepreload" href="${url(name)}"${nonceAttr}>`).join("") +
      redact(this.head)
    );
  }
  // the loader's own tag, which says the key of the table (`tag`: PageIslands), at the end of a page that does not hydrate
  tail(nonceAttr: string, tag: string): string {
    return this.any && tag ? `<script type="module" src="${escapeAttr(this.base + this.index.js)}"${tag}${nonceAttr}></script>` : "";
  }
}

// The islands one answer to a navigation drew (navigation-server.ts). There is no document to end
// with a table: what is said of an island goes in the answer, in a line of its own before the one that draws it. A
// marker is known by its id, as in a document, and only an island that is in the line is told: one that was drawn and
// thrown away, or that waits, is not
export class AnswerIslands {
  private drawn = new Map<string, { name: string; row: string; react?: true } | null>();
  private ids = new IslandIds();
  private next = (place?: string) => this.ids.next(place);
  private keep = (react?: true) => (id: string, name: string, client: string, props: string) => oneRow(this.drawn, id, { name, row: rowJson(id, name, client, props), react });
  readonly watch: IslandWatch = Object.assign(() => {}, {
    react: { key: null, next: this.next, row: this.keep(true) },
    adapter: {
      key: null,
      next: this.next,
      mine: () => {},
      // (its stylesheets are the line's to say)
      drawn: () => true,
      row: this.keep(),
    },
  });
  // `index`: of an app that has islands of other frameworks
  constructor(private index: AdapterIndex | null) {}
  // (the names of a marker's attributes as JSON writes them: in a text of the page their quotes are escaped)
  // One list for those of React, which name no file and no stylesheet - their entry is the tab's to know - and one for the others
  rows = (line: string): string[] => {
    const react = new Set<string>();
    const rows = new Set<string>();
    const css = new Set<string>();
    for (const [, id] of line.matchAll(/"data-borgo-island":"[^"]*","data-borgo-iid":"([A-Za-z0-9]+)"/g)) {
      const one = this.drawn.get(id!);
      if (!one) continue;
      if (one.react) {
        react.add(one.row);
        continue;
      }
      rows.add(one.row);
      for (const name of this.index!.islands[one.name]!.css) css.add(name);
    }
    return [...(react.size ? [`"",[],{${[...react].join(",")}}`] : []), ...(rows.size ? [`${JSON.stringify(this.index!.js)},${JSON.stringify([...css])},{${[...rows].join(",")}}`] : [])];
  };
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
  // (and its id, which the html that is waited for has in it)
  const ids = new WeakMap<object, string>();
  // what a server half says of its props, in development: once each
  const said = new Set<string>();
  const warned = (name: string) => (message: string) => {
    const line = `borgo: <Island name="${name}">: ${message}`;
    if (said.has(line) || said.size > 500) return;
    said.add(line);
    console.warn(line);
  };

  function Marker(given: { marker: Record<string, string>; props: unknown }) {
    const { marker, props } = given;
    const place = useId();
    const name = marker["data-borgo-island"]!;
    const watch = useContext(csrfRuntime()!.island) as IslandWatch | null;
    const id = ids.get(given) ?? markerOf(marker, watch?.adapter?.next(place) ?? place)["data-borgo-iid"];
    ids.set(given, id);
    refuseNotData(name, props);
    const json = JSON.stringify(props ?? {});
    let drawn: { html: string; head?: string; failed?: true } = { html: "" };
    if (marker["data-borgo-client"] !== "only") {
      let asked = waiting.get(given);
      if (!asked) {
        try {
          // what the browser will read, and nothing the page still holds
          const made = renders[name]!(JSON.parse(json), { id, warn: warned(name) });
          if (typeof (made as Promise<unknown>).then !== "function") drawn = made as typeof drawn;
          else waiting.set(given, (asked = (made as Promise<typeof drawn>).catch((error) => (options.failed(name, error), { html: "", failed: true as const }))));
        } catch (error) {
          options.failed(name, error);
          drawn.failed = true;
        }
      }
      if (asked) drawn = use(asked);
    }
    const put: HeldIsland["put"] = (watch, text) => placed(watch, marker, name, text(id), text(json), { html: text(drawn.html), head: text(drawn.head ?? "") });
    if (watch?.held) return watch.held({ put, chars: drawn.html.length + (drawn.head?.length ?? 0) + json.length, failed: drawn.failed === true }) as never;
    return put(watch, (said) => said) as never;
  }

  // the island in its document, which is told what it brings
  function placed(watch: IslandWatch | null, marker: Record<string, string>, name: string, id: string, json: string, drawn: { html: string; head: string }) {
    const files = index.islands[name]!;
    watch?.adapter?.row(id, name, marker["data-borgo-client"]!, json);
    const early = watch?.adapter?.drawn({ css: files.css, js: marker["data-borgo-client"] === "load" || marker["data-borgo-client"] === "only" ? files.js : [], head: drawn.head }) ?? true;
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
