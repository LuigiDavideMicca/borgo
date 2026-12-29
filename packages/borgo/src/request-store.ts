// What borgo keeps for a request, found from wherever its page is drawn. An
// AsyncLocalStorage alone answers for whoever RUNS the code, and a part of a
// page that waited may be taken up by another visitor's request. So nothing
// of borgo's calls getStore(): it asks here(), which goes through the page
// that is being drawn, and says nothing when that cannot be known
// (test/request-store-source.test.ts holds the sources to it).
import { AsyncLocalStorage } from "node:async_hooks";

/** What a request's own async context is, whoever is running. */
export type Home = <R>(run: () => R) => R;

// as it was before keep-watch.ts watches it: what borgo asks is no read of the app's
const own = AsyncLocalStorage.prototype.getStore;
/** What a store that is not borgo's holds where the code runs. */
export const rawStore = <T>(store: AsyncLocalStorage<T>): T | undefined => own.call(store) as T | undefined;

// said by react-contexts.ts, of a page react-dom draws. `home`: undefined
// outside of one, and null in a part of one nobody can say the page of.
// `broken`: this React cannot be followed, and why
// `follow`: what is asked of such a page from here on is to be told apart
export const drawnByReact: { home: (() => Home | null | undefined) | null; broken: string | null; follow: (() => void) | null } = { home: null, broken: null, follow: null };

export class RequestStore<T> {
  readonly #store = new AsyncLocalStorage<T>();
  run<R, A extends unknown[]>(value: T, run: (...args: A) => R, ...args: A): R {
    return this.#store.run(value, run, ...args);
  }
  /** What it holds for the page that is being drawn, or the request that is answered. */
  here(): T | undefined {
    const home = drawnByReact.home?.();
    if (home === null) return undefined;
    return home ? home(() => rawStore(this.#store)) : rawStore(this.#store);
  }
  /** What it holds where the code runs, whoever's page it draws: to compare, never to answer with. */
  ambient(): T | undefined {
    return rawStore(this.#store);
  }
}

/** Why nobody can say whose request this is, where that is so. */
export const lost = (): string | null =>
  drawnByReact.home?.() === null
    ? "it cannot be told whose page this is: it is asked in a render the app started itself with react-dom/server, or in one React does not say the page of. Ask before that render, and pass it the answer [BORGO_E4213]"
    : null;
