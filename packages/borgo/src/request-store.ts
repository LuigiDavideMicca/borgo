// What borgo keeps for a request, found from wherever its page is drawn. An
// AsyncLocalStorage alone answers for whoever RUNS the code, and a part of a
// page that waited may be taken up by another visitor's request. So nothing
// of borgo's calls getStore(): it asks here(), which goes through the page
// that is being drawn, and says nothing when that cannot be known
// (test/request-store-source.test.ts holds the sources to it).
//
// It answers in these places, and in no other. In the first two it is known:
//   - borgo's own renderer draws: it goes back to the page's context itself
//   - react-dom, the build borgo loads, draws a page borgo gave it: its tree
//     says whose, and so does what is awaited there (react-contexts.ts)
//   - no React render is in progress: a guard, a loader, an action, an api
//     route. The context is PRESUMED to be the request's, and is for whatever
//     is awaited. It is somebody else's in what another request calls back
//     with no await, and in the effects and lifecycle methods of a renderer
//     made with react-reconciler (react-pdf, ink): React gives no sign of them
// renderToString of that build is over before it returns, and is of whoever
// called it: one of the three.
// Whatever else draws - another build, another renderer, a stream the app
// starts - draws for nobody, and so does what is awaited in it.
import { AsyncLocalStorage } from "node:async_hooks";

/** What a request's own async context is, whoever is running. */
export type Home = <R>(run: () => R) => R;

// as it was before keep-watch.ts watches it: what borgo asks is no read of the app's
const own = AsyncLocalStorage.prototype.getStore;
// where no request is: this module is loaded before there is any
const nobody = AsyncLocalStorage.snapshot() as Home;
/** What a store that is not borgo's holds where the code runs. */
export const rawStore = <T>(store: AsyncLocalStorage<T>): T | undefined => own.call(store) as T | undefined;

// said by react-contexts.ts, of a page react-dom draws. `home`: undefined
// outside of one, and null in a part of one nobody can say the page of.
// `broken`: this React cannot be followed, and why
// `follow`: what is asked of such a page from here on is to be told apart
// `aside`: runs what is no part of what is being drawn, until it returns
// `began`: told of each part another than borgo's renderer begins, where it does
// `sees`: another React, or another copy of it, whose pages are nobody's from here on
// `queued`: whether what draws here may have been begun by anybody's turn, and not by its own starter's
type DrawnByReact = { home: (() => Home | null | undefined) | null; broken: string | null; follow: (() => void) | null; aside: Home; began: (() => void) | null; sees: ((internals: object) => void) | null; queued: () => boolean };
export const drawnByReact: DrawnByReact = { home: null, broken: null, follow: null, aside: (run) => run(), began: null, sees: null, queued: () => true };
/** Whether something draws that nobody can say the page of. */
export const nobodys = (): boolean => drawnByReact.broken === null && drawnByReact.home?.() === null;

export class RequestStore<T> {
  readonly #store = new AsyncLocalStorage<T>();
  /** Runs it with that value, which is what here() says in it, inside a part of a page as well. */
  run<R, A extends unknown[]>(value: T, run: (...args: A) => R, ...args: A): R {
    const home = drawnByReact.broken === null ? drawnByReact.home?.() : undefined;
    if (home === undefined) return this.#store.run(value, run, ...args);
    // from the page's own context: the rest of what is kept for it is asked there too
    return drawnByReact.aside(() => (home ?? nobody)(() => this.#store.run(value, run, ...args)));
  }
  /** What it holds for the page that is being drawn, or the request that is answered. */
  here(): T | undefined {
    if (drawnByReact.broken !== null) return undefined;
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
  drawnByReact.broken ??
  (nobodys()
    ? "it cannot be told whose page this is: it is asked in a render the app started itself, an e-mail or a fragment, and that may go on in another visitor's request. Ask before that render, and pass it the answer as a prop [BORGO_E4213]"
    : null);
