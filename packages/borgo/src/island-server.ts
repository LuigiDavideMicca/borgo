// What a document that does not hydrate says of its islands (island-table.ts
// reads it): the key, the rows, and what <Island> draws for one of React's.
import type { createElement as CreateElement, ReactNode } from "react";
import type { IslandText, IslandWatch } from "./adapter-islands";
import { createHash } from "node:crypto";
import { clientSide } from "./api-context";
import { csrfRuntime } from "./internal";

// A page that is written to a file (borgo export): the same page is the same bytes at every export, so the two random
// words of a document - the key of its islands, and the token of its boundaries' comments (BORGO_ENGINE=2) - are made of
// them, with the words themselves left blank. It is drawn with random ones all the same, which is what is replaced: with a
// word known before, text of a stranger's could hold it, and be given the key
export function fileKeys(html: string): string {
  // (borgo's own tags are the last)
  const last = (tags: RegExp) => [...html.matchAll(tags)].at(-1)?.[1];
  const key = last(/<script type="module"[^>]* data-borgo-loader="([0-9a-f]{32})"/g);
  const token = last(/<script>self\.__b=(?:\[|JSON\.parse\("\[\\)"([0-9a-z]{8})\\?"/g);
  const words = [
    ...(key && html.includes(`<script type="application/json" data-borgo-islands="${key}">`) ? [key] : []),
    ...(token && html.includes(`.${token}-->`) ? [token] : []),
  ];
  if (!words.length) return html;
  const blank = words.reduce((text, word, n) => text.replaceAll(word, `\0${n}`), html);
  return words.reduce((text, word, n) => text.replaceAll(word, createHash("sha256").update(`${n}${blank}`).digest("hex").slice(0, 32)), html);
}

// A word everybody can read, taken out of what is drawn for one: `-` where it was, for with nothing there what is around one
// could be another. As it is written, and with character references for its letters, which a parser of html reads as them:
// every zero before a number, and no semicolon after it. The text may be JSON, where the letter that ends an escape is
// no letter of a word: an escape is passed over (and in markup, a word after a `\` is another word)
export function unsaid(word: string): (text: string) => string {
  const letters = [...word].map((c) => `(?:${c}|&#(?:0*${c.charCodeAt(0)}(?![0-9])|[xX]0*${c.charCodeAt(0).toString(16).replace(/[a-f]/, (hex) => `[${hex}${hex.toUpperCase()}]`)}(?![0-9a-fA-F]));?)`).join("");
  const said = new RegExp(`\\\\(?:u[0-9a-f]{4}|[^u])|${letters}`, "g");
  return (text) => text.replace(said, (met) => (met[0] === "\\" ? met : "-"));
}

// JSON as the text of a <script>: nothing in it ends the element (util.ts, scriptJson, whose text is not made yet)
const inScript = (json: string) => json.replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

// a row, as JSON: `props` is the text of them already. (`client` is what a page wrote: what is no text is no word of ours)
export const rowJson = (id: string, name: string, client: unknown, props: string): string => `${JSON.stringify(id)}:[${JSON.stringify(name)},${JSON.stringify(typeof client === "string" ? client : "load")},${props}]`;

// The ids of the islands of one document, or of one answer to a navigation: where an island stands (React's useId, or
// "" where none is asked for) and the number of the drawing there. The place is not enough: the skeleton of a part and
// the content it stands for have one, and so have the children two client components show later; one of them may be
// thrown away, and its props are nobody's to read. ("N" is in no useId, whose digits are 0-9 and a-v)
export class IslandIds {
  private drawn = new Map<string, number>();
  next(place = ""): string {
    const at = place.replace(/[^A-Za-z0-9]/g, "");
    const n = this.drawn.get(at) ?? 0;
    this.drawn.set(at, n + 1);
    return at ? (n ? `${at}N${n}` : at) : `i${n}`;
  }
}

// (a row for an id that has one would be the wrong props in one of two markers: neither has any)
export const oneRow = <T>(rows: Map<string, T | null>, id: string, row: T): void => {
  if (rows.has(id)) console.error(`borgo: two islands were drawn with the id ${id}, and neither is mounted. This is a fault of borgo's: please report it`);
  rows.set(id, rows.has(id) ? null : row);
};

// (what is kept of the last piece, for a marker cut in two)
const LONGEST = 4_096;
const IID = "data-borgo-iid";

export type KeptIslands = { key: string; rows: IslandText[] };

// The islands of one document, of every framework: one key and one table
export class PageIslands extends IslandIds {
  private made = "";
  private rows = new Map<string, string | null>();
  private sent = new Set<string>();
  private rest = "";
  private own: ReturnType<typeof unsaid>;
  // the islands of other frameworks, by name (adapter-server.ts): theirs are rows of the table too
  others: object = {};
  // `kept`: the page is a copy, and this is a part of it that is drawn for one visitor (live-server.ts). The copy has its
  // key and its rows, and the part is drawn with a key of its own, which `settled` replaces: everybody can read the
  // copy's, and a text in the part that says it must not pass for the marker of an island that was thrown away.
  // `token`: that of the markers of the copy's client components (boundaries.ts, boundaryToken), taken out in the same way
  constructor(
    private mint: () => string,
    private kept: KeptIslands | null = null,
    token?: string,
  ) {
    super();
    const words = [kept?.key, token].flatMap((word) => (word ? [unsaid(word)] : []));
    this.own = (text) => words.reduce((said, out) => out(said), text);
    for (const [id, row] of kept?.rows ?? []) {
      this.rows.set(id, row);
      this.sent.add(id);
    }
  }
  // (made by the first island: a page with none has none)
  get key(): string {
    return (this.made ||= this.mint());
  }
  row(id: string, name: string, client: string, props: string): void {
    if (id.length > LONGEST / 2) console.error(`borgo: the island "${name}" stands too deep in the page to be mounted: its id has ${id.length} characters`);
    oneRow(this.rows, id, this.own(rowJson(id, name, client, props)));
  }
  copied(rows: readonly IslandText[], text: (said: string) => string): void {
    for (const [id, row] of rows) oneRow(this.rows, text(id), this.own(text(row)));
  }
  // What is sent, piece by piece. A row is written for a marker that was in it: an island that was drawn and thrown
  // away - a part that failed after it, a drawing that was begun again - is told to nobody
  see(bytes: Uint8Array): void {
    if (!this.made) return;
    const text = this.rest + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    // (as markup writes it, or as data does: the children a client component has not shown are in the page's script)
    let read = 0;
    for (const met of text.matchAll(new RegExp(`${IID}\\W+(\\w+)\\W+data-borgo-key\\W+${this.made}\\b`, "g"))) {
      this.sent.add(met[1]!);
      read = met.index + met[0].length;
    }
    // a marker may be cut between two pieces: from where the last one begins, or in its first word
    const begins = text.lastIndexOf(IID);
    this.rest = text.slice(Math.max(read, text.length - LONGEST, begins < read ? text.length - IID.length : begins));
  }
  // the html of a part that is whole, as it goes in the page it is a part of. The page's key is taken out of what it
  // says itself, and out of the props of its rows, which an island may write as markup: a stored text that has it, from
  // somebody who read the page, would be one more marker
  settled(html: string): string {
    this.rest = "";
    this.see(Buffer.from(html));
    this.rest = "";
    const own = this.own(html);
    return this.made && this.kept ? own.replaceAll(this.made, this.kept.key) : own;
  }
  // the rows of what was sent
  told(): IslandText[] {
    return [...this.rows].flatMap(([id, row]) => (row !== null && this.sent.has(id) ? [[id, row] as const] : []));
  }
  // what the front keeps of them with a page it keeps
  state(): KeptIslands | null {
    const rows = this.told();
    return rows.length ? { key: this.key, rows } : null;
  }
  // the table, and what the tag of an entry that reads it carries; nothing on a page without an island. `eager`: one of
  // React's is to live as the page is there, so what it needs is asked for with the page
  tail(redact: (text: string) => string): { table: string; tag: string; eager: boolean } {
    const rows = this.told().map(([, row]) => row);
    if (!rows.length) return { table: "", tag: "", eager: false };
    const key = this.kept?.key ?? this.key;
    return {
      table: `<script type="application/json" data-borgo-islands="${key}">${redact(inScript(`{${rows.join(",")}}`))}</script>`,
      tag: ` data-borgo-loader="${key}"`,
      eager: rows.some((row) => {
        const [name, client] = Object.values(JSON.parse(`{${row}}`) as Record<string, [string, unknown]>)[0]!;
        return client !== "visible" && client !== "idle" && !Object.hasOwn(this.others, name);
      }),
    };
  }
}

/**
 * The createElement <Island> is given on the server. <Island> itself is in
 * every bundle and is not touched: it calls this once for its marker while it
 * renders, which is where a hook may be called. On a page React hydrates whole
 * it is createElement. `Scope`: where the renderer starts an island's own id
 * scope (server.ts, IslandScope), while it is in the server layer of a page
 * whose islands are roots of their own (`scoping`); useId is unique there.
 */
export function islandServerElement(React: { createElement: typeof CreateElement; useContext: (context: never) => unknown; useId: () => string }, scoping: () => boolean, Scope: (props: { prefix: string; children?: unknown }) => unknown): typeof CreateElement {
  const h = React.createElement as (...args: unknown[]) => ReactNode;
  // the watch of what stands in an island: a part of that one's tree in the browser, which has no row
  const inside = new WeakMap<IslandWatch, IslandWatch>();
  const within = (watch: IslandWatch) => {
    let made = inside.get(watch);
    if (!made) inside.set(watch, (made = Object.assign(() => watch(), watch, { react: undefined })));
    return made;
  };
  return ((type: unknown, props: Record<string, unknown> | null, ...children: { props?: unknown }[]) => {
    const name = type === "div" ? props?.["data-borgo-island"] : undefined;
    if (typeof name !== "string") return h(type, props, ...children);
    const context = csrfRuntime()?.island;
    const watch = context ? (React.useContext(context as never) as IslandWatch | null) : null;
    const scoped = scoping();
    if (!watch?.react && !scoped) return h(type, props, ...children);
    // (not useId where there is no scope: it would move the ids React counts after it, which the browser's root counts from
    // the start)
    const place = scoped ? React.useId() : "";
    const iid = watch?.react ? watch.react.next(place) : place.replace(/[^A-Za-z0-9]/g, "");
    const key = watch?.react?.key;
    watch?.react?.row(iid, name, props!["data-borgo-client"] as string, JSON.stringify(children[0]?.props ?? {}));
    let inner: unknown[] = [clientSide(React, children[0], true)];
    if (watch) inner = [h(context!.Provider, { value: within(watch) }, ...inner)];
    if (scoped) inner = [h(Scope, { prefix: iid }, ...inner)];
    return h("div", { "data-borgo-island": name, "data-borgo-iid": iid, ...(key ? { "data-borgo-key": key } : {}) }, ...inner);
  }) as never;
}
