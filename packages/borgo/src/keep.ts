// `import { keep, live } from "borgo-framework/keep"`: a server component whose
// output is kept and used again, and one that is drawn for each visitor on a
// page that is kept (docs/design/component-cache.md). For the server pages of
// BORGO_ENGINE=2, and for nothing a browser is sent (BORGO_E4212). The server's
// half is keep-server.ts and live-server.ts, loaded when this is.
import type { AsyncLocalStorage } from "node:async_hooks";
import type { ReactNode } from "react";
import { ignoreStore } from "./keep-watch";
import { permissionSlot } from "./permission-scope";
import type { PermissionAction } from "./permission-types";
import type { LoaderContext } from "./router";
import type { TenantFact } from "./tenants";

/** What a kept component may read of a request besides its props. */
export type KeepPer = "visitor" | "language" | "theme";
type Question = PermissionAction | readonly [action: PermissionAction, resource: string | number];

export type KeepOptions<P, K extends KeepPer> = {
  /** Seconds a copy is good for, or `"manual"`: until it is purged. */
  revalidate: number | "manual";
  /** What the output is made from, for `borgo.RevalidateTag`. */
  tags?: readonly string[] | ((props: P) => readonly string[]);
  /** What it reads besides its props: all of it is in the key. */
  per?: readonly K[];
  /** The permissions it asks. Asked at every request, before a copy is looked for; the answers are in the key. */
  can?: readonly Question[] | ((props: P) => readonly Question[]);
};

type When<K, One extends KeepPer, Given> = One extends K ? Given : unknown;
/** What a kept component is given besides its props: what `per` names, and no more. */
export type KeepContext<K extends KeepPer = never> = Pick<LoaderContext, "api" | "once" | "site" | "can" | "canEach" | "denied"> &
  TenantFact &
  When<K, "visitor", Pick<LoaderContext, "session" | "locals">> &
  When<K, "language", Pick<LoaderContext, "lang" | "t">> &
  When<K, "theme", Pick<LoaderContext, "theme">>;

export type Kept = {
  name: string;
  // the module that made it, for the lines that name it
  file: string;
  options: KeepOptions<any, KeepPer>;
  per: ReadonlySet<KeepPer>;
  draw: (props: any, context: any) => ReactNode;
};
/** What a live component is given besides its props: all of its visitor's, but the page's own params and request. */
export type LiveContext = Pick<LoaderContext, "api" | "once" | "session" | "locals" | "country" | "lang" | "t" | "theme" | "site" | "can" | "canEach" | "denied"> & TenantFact;
export type Live = { name: string; file: string; fallback: ReactNode; draw: (props: any, context: any) => ReactNode | Promise<ReactNode> };
export type KeepSlot = {
  declared: Map<string, Kept>;
  lives: Map<string, Live>;
  host: { draw(kept: Kept, props: object): ReactNode; live(one: Live, props: object): ReactNode } | null;
};

const SLOT = Symbol.for("borgo.keep");
/** Null in an app where nothing imports this file: the server asks this and nothing else. */
const slot = ((globalThis as { [SLOT]?: KeepSlot })[SLOT] ??= { declared: new Map(), lives: new Map(), host: null });

const PER: readonly string[] = ["visitor", "language", "theme"];
const wrong = (name: string, what: string, by = "keep") => new Error(`${by}(${JSON.stringify(name)}): ${what} [BORGO_E4211]`);
function claimed(name: string, by: string): void {
  if (typeof name !== "string" || !/^[A-Za-z0-9][\w.\/-]{0,63}$/.test(name)) throw wrong(String(name).slice(0, 80), "a name is letters, digits, _ . / and -, 64 at most", by);
  if (slot.host) throw wrong(name, "called while requests are being answered: it could hold on to one of them. Call it at the top of a module the pages import", by);
  const other = slot.declared.get(name) ?? slot.lives.get(name);
  if (other) throw wrong(name, `the name is taken by another in ${other.file || "another module"}, and it is ${by === "keep" ? "in the key of" : "what is asked for by"} both`, by);
}

// the module that called keep, as the stack says it
function calledFrom(): string {
  const line = new Error().stack?.split("\n").find((at) => /[\\/:]/.test(at) && !/[\\/]keep\.ts/.test(at) && /\.[cm]?[jt]sx?/.test(at));
  const file = /\(?((?:[A-Za-z]:)?[^():]+\.[cm]?[jt]sx?)/.exec(line?.replace(/^\s*at\s+(?:.*\()?/, "") ?? "")?.[1]?.replaceAll("\\", "/");
  const root = process.cwd().replaceAll("\\", "/") + "/";
  return !file ? "" : file.toLowerCase().startsWith(root.toLowerCase()) ? file.slice(root.length) : file.slice(file.lastIndexOf("/") + 1);
}

/**
 * A server component whose output is kept, and used again for the same key:
 * its name, its props, the tenant and the site, and what `per` and `can`
 * declare. It is drawn as nobody, with only what is in the key. One that reads
 * something else of a request - the session, a cookie, a permission, a React
 * context of the page - is never kept, and the refusal names it (BORGO_E4210).
 *
 *     export const TopTasks = keep(
 *       "top-tasks",
 *       { revalidate: 60, tags: ["tasks"] },
 *       async ({ limit }: { limit: number }, { api }) => {
 *         const tasks = await api("GET /api/tasks/top", { query: { limit } });
 *         return <ol>{tasks.map((one) => <li key={one.id}>{one.title}</li>)}</ol>;
 *       },
 *     );
 *
 * Called at the top of a module. The props are written into the key: null,
 * booleans, numbers, strings, plain arrays and objects, 2 KiB at most.
 */
export function keep<P extends object, const K extends KeepPer = never>(
  name: string,
  options: KeepOptions<P, K>,
  component: (props: P, context: KeepContext<K>) => ReactNode | Promise<ReactNode>,
): (props: P) => ReactNode {
  claimed(name, "keep");
  const { revalidate, tags, per = [], can } = options;
  if (revalidate !== "manual" && !(typeof revalidate === "number" && Number.isFinite(revalidate) && revalidate > 0)) throw wrong(name, 'revalidate is a positive number of seconds, or "manual"');
  const unknown = per.find((one) => !PER.includes(one));
  if (unknown !== undefined) {
    throw wrong(name, `per: ${JSON.stringify(unknown)} is not one of ${PER.join(", ")}${/^(tenant|site)$/.test(unknown) ? " - the tenant and the site are in every key, and may be read without a word" : ""}`);
  }
  if (tags !== undefined && typeof tags !== "function" && !areTags(tags)) throw wrong(name, "tags is a list of names, or a function of the props that returns one");
  if (typeof component !== "function") throw wrong(name, "the third argument is the component");
  // the answers come from the scope the server makes for an app that asks
  if (can) permissionSlot().used = true;
  const kept: Kept = { name, file: calledFrom(), options: options as KeepOptions<any, KeepPer>, per: new Set<KeepPer>(per), draw: component as Kept["draw"] };
  slot.declared.set(name, kept);
  const drawn = (props: P): ReactNode => {
    if (!slot.host) throw wrong(name, "drawn outside borgo's server, where there is nobody to draw it for");
    return slot.host.draw(kept, props);
  };
  return Object.defineProperty(drawn, "name", { value: `keep(${name})` });
}

/**
 * A server component that is drawn for each visitor, also where the page it
 * stands on is kept (`export const revalidate`): the front sends the kept page
 * at once and asks for this alone. It may read the session, a permission, the
 * api as its visitor. On a page that is not kept it is a component like any
 * other.
 *
 *     export const UserMenu = live(
 *       "user-menu",
 *       { fallback: <a href="/login">Sign in</a> },
 *       (_: object, { session }) => (session ? <a href="/me">{session.name}</a> : <a href="/login">Sign in</a>),
 *     );
 *
 * `fallback` is part of the kept page: it is what a visitor sees when the
 * component is slow, for as long as it is, and when it failed. The answer has
 * begun by then, so the component cannot redirect or set a cookie: a guard can.
 */
export function live<P extends object>(name: string, options: { fallback: ReactNode }, component: (props: P, context: LiveContext) => ReactNode | Promise<ReactNode>): (props: P) => ReactNode {
  claimed(name, "live");
  if (!options || !("fallback" in options)) throw wrong(name, "says no fallback: what stands in its place when it is slow, or fails. null is nothing", "live");
  if (typeof component !== "function") throw wrong(name, "the third argument is the component", "live");
  const one: Live = { name, file: calledFrom(), fallback: options.fallback, draw: component as Live["draw"] };
  slot.lives.set(name, one);
  const drawn = (props: P): ReactNode => {
    if (!slot.host) throw wrong(name, "drawn outside borgo's server, where there is nobody to draw it for", "live");
    return slot.host.live(one, props);
  };
  return Object.defineProperty(drawn, "name", { value: `live(${name})` });
}

export const areTags = (tags: unknown): tags is string[] => Array.isArray(tags) && tags.every((tag) => typeof tag === "string" && tag.trim() !== "");

/**
 * An async context whose value says nothing of who the visitor is: a tracer's
 * span, a logger's. Without this a kept component that calls something which
 * reads it is refused, since its own could be a user as well.
 *
 *     ignoreContext(tracing);
 */
export function ignoreContext(storage: AsyncLocalStorage<any>): void {
  ignoreStore(storage);
}
