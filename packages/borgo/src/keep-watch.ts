// What a kept component can reach while it is drawn for its copy (a fill),
// besides what it is given: async contexts and fetch. Loaded only by an app
// that imports borgo-framework/keep, and nothing here is touched in another.
import { AsyncLocalStorage } from "node:async_hooks";
import { RequestStore, drawnByReact, nobodys, rawStore } from "./request-store";

// one fill, as the two doors below see it (keep-server.ts makes it)
export type Watching = {
  // a render of its own was begun in it
  renders: boolean;
  // a store of somebody's was asked in the fill and holds nothing there, but
  // what it holds for nobody
  store(store: AsyncLocalStorage<unknown>, nothing: unknown): void;
  // one was asked by code of the fill that runs in another async context
  escaped(): void;
  // one was asked, or a call made, in a render the component started itself
  apart(): void;
  // the fill is about to call fetch; what it returns is what is told of the answer
  sends(input: unknown, init: RequestInit | undefined): ((res: Response) => void) | null;
};

// the async context of a process that is answering nobody, taken as the app's
// modules load: a fill runs in it, whoever's request began it
const nobody = AsyncLocalStorage.snapshot();
const filling = new RequestStore<Watching>();

/** Runs a fill in a context where nothing of any request is left. */
export const inFill = <T>(fill: Watching, run: () => T): T => nobody(() => filling.run(fill, run));
/** What a fill runs and is another request's: nothing of the fill is in it, and what it calls is not judged as the fill's. */
export const outOfFill = <T>(run: () => T): T => nobody(run);
/** The fill that is being drawn: a page another's fill goes on with is not in it. */
export const fillHere = (): Watching | undefined => filling.here();
/** The fill the code runs in, whatever it draws: to compare. */
export const fillAmbient = (): Watching | undefined => filling.ambient();
/** What it holds for nobody: undefined, or the default it was made with. */
export const nothingIn = (store: AsyncLocalStorage<unknown>): unknown => nobody(() => rawStore(store));
// the fill the renderer is drawing now, whatever context that runs in (keep-server.ts)
// `beside`: a value was read where it may be a fill's, of those being drawn: of
// one that began a render, or of any (`queued`: that cannot be told)
export const drawing: { fill: (() => Watching | undefined) | null; beside: ((queued: boolean) => void) | null } = { fill: null, beside: null };
drawnByReact.began = () => {
  const fill = fillAmbient();
  if (fill) fill.renders = true;
};

// what stands in stores an author knows to say nothing of a visitor
const ignored = new WeakSet<object>();
export function ignoreStore(store: object): void {
  ignored.add(store);
}

AsyncLocalStorage.prototype.getStore = function getStore(this: AsyncLocalStorage<unknown>) {
  const value = rawStore(this);
  if (ignored.has(this)) return value;
  const fill = fillHere();
  if (!fill) {
    // a render the app started itself: a fill's, if it goes on where it began;
    // and maybe a fill's that somebody else's request goes on with
    if (nobodys()) {
      const inside = fillAmbient();
      if (inside) inside.apart();
      else if (value !== undefined && value !== nothingIn(this)) drawing.beside?.(drawnByReact.queued());
      return value;
    }
    // a callback bound to a request (AsyncLocalStorage.snapshot, AsyncResource.bind), called by the fill
    if (value !== undefined) drawing.fill?.()?.escaped();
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
  if (nobodys()) fillAmbient()?.apart();
  return send(input, init).then((res) => {
    answers.heard?.(res);
    told?.(res);
    return res;
  });
}, send) as typeof globalThis.fetch;
