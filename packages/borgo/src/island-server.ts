// What a document that does not hydrate says of its islands (island-table.ts
// reads it): the key, the rows, and what <Island> draws for one of React's.
import type { createElement as CreateElement, ReactNode } from "react";
import type { IslandWatch } from "./adapter-islands";
import { csrfRuntime } from "./internal";

// JSON as the text of a <script>: nothing in it ends the element (util.ts, scriptJson, whose text is not made yet)
const inScript = (json: string) => json.replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

// a row, as JSON: `props` is the text of them already
export const rowJson = (id: string, name: string, client: string, props: string): string => `${JSON.stringify(id)}:[${JSON.stringify(name)},${JSON.stringify(client)},${props}]`;

// The islands of one document, of every framework: one key and one table
export class PageIslands {
  private made = "";
  private count = 0;
  private rows = new Map<string, string>();
  private sent = new Set<string>();
  private rest = "";
  constructor(private mint: () => string) {}
  // (made by the first island: a page with none has none)
  get key(): string {
    return (this.made ||= this.mint());
  }
  // the id of an island that has no id scope to be known by. Not useId: it would move the ids React counts after it,
  // which the browser's root counts from the start. No useId's begins so
  next(): string {
    return `i${this.count++}`;
  }
  row(id: string, name: string, client: string, props: string): void {
    this.rows.set(id, rowJson(id, name, client, props));
  }
  // What is sent, piece by piece. A row is written for a marker that was in it: an island that was drawn and thrown
  // away - a part that failed after it, a drawing that was begun again - is told to nobody
  see(bytes: Uint8Array): void {
    if (!this.made) return;
    const text = this.rest + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    // (as markup writes it, or as data does: the children a client component has not shown are in the page's script)
    for (const [, id] of text.matchAll(new RegExp(`data-borgo-iid\\W+(\\w+)\\W+data-borgo-key\\W+${this.made}\\b`, "g"))) this.sent.add(id!);
    // (a marker may be cut between two pieces: an id is short)
    this.rest = text.slice(-300);
  }
  // the table, and what the tag of an entry that reads it carries; nothing on a page without an island
  tail(redact: (text: string) => string): { table: string; tag: string } {
    const rows = [...this.rows].filter(([id]) => this.sent.has(id)).map(([, row]) => row);
    if (!rows.length) return { table: "", tag: "" };
    return {
      table: `<script type="application/json" data-borgo-islands="${this.key}">${redact(inScript(`{${rows.join(",")}}`))}</script>`,
      tag: ` data-borgo-loader="${this.key}"`,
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
    if (!made) inside.set(watch, (made = Object.assign(() => watch(), watch.adapter ? { adapter: watch.adapter } : {})));
    return made;
  };
  return ((type: unknown, props: Record<string, unknown> | null, ...children: { props?: unknown }[]) => {
    const name = type === "div" ? props?.["data-borgo-island"] : undefined;
    if (typeof name !== "string") return h(type, props, ...children);
    const context = csrfRuntime()?.island;
    const watch = context ? (React.useContext(context as never) as IslandWatch | null) : null;
    const scoped = scoping();
    if (!watch?.react && !scoped) return h(type, props, ...children);
    const iid = scoped ? React.useId().replace(/[^A-Za-z0-9]/g, "") : watch!.react!.next();
    const key = watch?.react?.key;
    watch?.react?.row(iid, name, props!["data-borgo-client"] as string, JSON.stringify(children[0]?.props ?? {}));
    let inner: unknown[] = children;
    if (watch) inner = [h(context!.Provider, { value: within(watch) }, ...inner)];
    if (scoped) inner = [h(Scope, { prefix: iid }, ...inner)];
    return h("div", { "data-borgo-island": name, "data-borgo-iid": iid, ...(key ? { "data-borgo-key": key } : {}) }, ...inner);
  }) as never;
}
