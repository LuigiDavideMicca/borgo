// What a kept component can reach while it is drawn for its copy (a fill),
// besides what it is given: async contexts and fetch. Loaded only by an app
// that imports borgo-framework/keep, and nothing here is touched in another.
import { AsyncLocalStorage } from "node:async_hooks";

// one fill, as the two doors below see it (keep-server.ts makes it)
export type Watching = {
  // a store of somebody's was asked in the fill and holds nothing there
  store(store: AsyncLocalStorage<unknown>): void;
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

// what stands in stores an author, or borgo, knows to say nothing of a visitor
const ignored = new WeakSet<object>([filling]);
export function ignoreStore(store: object): void {
  ignored.add(store);
}

AsyncLocalStorage.prototype.getStore = function getStore(this: AsyncLocalStorage<unknown>) {
  const value = own.call(this);
  if (value !== undefined || ignored.has(this)) return value;
  fillHere()?.store(this);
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
