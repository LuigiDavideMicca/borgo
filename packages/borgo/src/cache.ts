// `import { cache } from "borgo-framework/cache"`: one answer per request, on
// a page rendered as server components. Its own entry, not a name of
// `borgo-framework`: nothing a browser is sent imports it, so adding it left
// every bundle the bytes it was.

type Call = (fn: (...args: any[]) => unknown, self: unknown, args: unknown[]) => unknown;
// again: set in the process where borgo dev draws a page a second time, by react-dom too, which then answers as this
// renderer does (drawing-process.ts)
export type CacheSlot = { used: boolean; again?: () => Call | undefined; wrap: (<T extends (...args: any[]) => unknown>(fn: T) => T) | null };

// where the page renderer leaves its own cache() once it is loaded (ssr-string/index.ts)
const SERVER_CACHE = Symbol.for("borgo.ssr.cache");

/**
 * `cache(fn)` returns a function that, while borgo's renderer renders a page,
 * calls `fn` once for each set of arguments and gives every caller in that
 * request the same result: the same promise, when `fn` is async. It is a
 * saving and never a promise: where `react-dom/server` renders (`borgo dev`,
 * `BORGO_SSR=react`, a page the renderer handed back, the first pages of a
 * boot), in a loader and in the browser it calls `fn` each time. So `fn` must
 * be right when called twice. Arguments are told apart as React's `cache`
 * tells them: an object or a function by identity, anything else by value
 * (`1` is not `"1"`, `NaN` is `NaN`, `0` is `-0`). Two objects that hold the
 * same data are two calls: pass the id, not a new object, to share a result.
 * A throw is remembered like a result. A method keeps its `this`, which is
 * part of what tells two calls apart.
 */
export function cache<F extends (...args: any[]) => unknown>(fn: F): F {
  const g = globalThis as { [SERVER_CACHE]?: CacheSlot };
  // said before the renderer is loaded, so that it can follow a request across an await from its first page
  (g[SERVER_CACHE] ??= { used: false, wrap: null }).used = true;
  let scoped: F | undefined;
  return function (this: unknown, ...args: unknown[]) {
    const slot = g[SERVER_CACHE];
    const again = slot?.again?.();
    if (again) return again(fn, this, args);
    const wrap = slot?.wrap;
    if (!wrap) return fn.apply(this, args);
    return (scoped ??= wrap(fn)).apply(this, args);
  } as F;
}
