// What a kept component can reach while it is drawn for its copy (a fill),
// besides what it is given: async contexts and fetch. Loaded only by an app
// that imports borgo-framework/keep, and nothing here is touched in another.
import { AsyncLocalStorage } from "node:async_hooks";

// one fill, as the two doors below see it (keep-server.ts makes it)
export type Watching = {
  // a store of somebody's was asked in the fill and holds nothing there, but
  // what it holds for nobody
  store(store: AsyncLocalStorage<unknown>, nothing: unknown): void;
  // one was asked by code of the fill that runs in another async context
  escaped(store: AsyncLocalStorage<unknown>): void;
  // the fill is about to call fetch; what it returns is what is told of the answer
  sends(input: unknown, init: RequestInit | undefined): ((res: Response) => void) | null;
};

const own = AsyncLocalStorage.prototype.getStore;
/** What a store holds here, asked past the watch. */
export const storeOf = <T>(store: AsyncLocalStorage<T>): T | undefined => own.call(store) as T | undefined;

// the async context of a process that is answering nobody, taken as the app's
// modules load: a fill runs in it, whoever's request began it
const nobody = AsyncLocalStorage.snapshot();
const filling = new AsyncLocalStorage<Watching>();

/** Runs a fill in a context where nothing of any request is left. */
export const inFill = <T>(fill: Watching, run: () => T): T => nobody(() => filling.run(fill, run));
export const fillHere = (): Watching | undefined => own.call(filling) as Watching | undefined;
/** What it holds for nobody: undefined, or the default it was made with. */
export const nothingIn = (store: AsyncLocalStorage<unknown>): unknown => nobody(() => own.call(store));
// the fill the renderer is drawing now, whatever context that runs in (keep-server.ts)
export const drawing: { fill: (() => Watching | undefined) | null } = { fill: null };

// what stands in stores an author, or borgo, knows to say nothing of a visitor
const ignored = new WeakSet<object>([filling]);
export function ignoreStore(store: object): void {
  ignored.add(store);
}

AsyncLocalStorage.prototype.getStore = function getStore(this: AsyncLocalStorage<unknown>) {
  const value = own.call(this);
  if (ignored.has(this)) return value;
  const fill = fillHere();
  if (!fill) {
    // a callback bound to a request (AsyncLocalStorage.snapshot, AsyncResource.bind), called by the fill
    if (value !== undefined) drawing.fill?.()?.escaped(this);
    return value;
  }
  const nothing = value === undefined ? undefined : nothingIn(this);
  if (value === nothing) fill.store(this, nothing);
  return value;
};

// told of every answer: the api says on its own what it purged (keep-server.ts)
export const answers: { heard: ((res: Response) => void) | null } = { heard: null };

// (the global, and not one a module kept before this one loaded: that one sends
// no cookie of the visitor's either, and is not named)
const send = globalThis.fetch;
globalThis.fetch = Object.assign(function fetch(input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) {
  const told = fillHere()?.sends(input, init);
  return send(input, init).then((res) => {
    answers.heard?.(res);
    told?.(res);
    return res;
  });
}, send) as typeof globalThis.fetch;
