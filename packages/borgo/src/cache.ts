// `import { cache } from "borgo-framework/cache"`: one answer per request, on
// a page rendered as server components. Its own entry, not a name of
// `borgo-framework`: nothing a browser is sent imports it, so adding it left
// every bundle the bytes it was.

type Slot = { used: boolean; wrap: (<T extends (...args: any[]) => unknown>(fn: T) => T) | null };

// where the page renderer leaves its own cache() once it is loaded (ssr-string/index.ts)
const SERVER_CACHE = Symbol.for("borgo.ssr.cache");

/**
 * `cache(fn)` returns a function that, while borgo's renderer renders a page,
 * calls `fn` once for each set of arguments and gives every caller in that
 * request the same result: the same promise, when `fn` is async. It is a
 * saving and never a promise: where `react-dom/server` renders (`borgo dev`,
 * `BORGO_SSR=react`, a page the renderer handed back, the first pages of a
 * boot), in a loader and in the browser it calls `fn` each time. So `fn` must
 * be right when called twice. Arguments are told apart by value for one
 * primitive, and as JSON otherwise.
 */
export function cache<F extends (...args: any[]) => unknown>(fn: F): F {
  const g = globalThis as { [SERVER_CACHE]?: Slot };
  // said before the renderer is loaded, so that it can follow a request across an await from its first page
  (g[SERVER_CACHE] ??= { used: false, wrap: null }).used = true;
  let scoped: F | undefined;
  return function (this: unknown, ...args: unknown[]) {
    const wrap = g[SERVER_CACHE]?.wrap;
    if (!wrap) return fn.apply(this, args);
    return (scoped ??= wrap(fn)).apply(this, args);
  } as F;
}
