// "borgo-framework/mutation": useMutation and useShown. Its own entry, not a
// name of the root: a page that does not import it is sent nothing of it, and
// the few lines it needs in the runtime (mount.ts, __BORGO_MUTATIONS__) are in
// the bundle of an app that uses it and in no other. The model, and what the
// browser is told of tags, is docs/design/mutations.md.
import { useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ApiError, makeApiClient, type ApiArgs, type ApiOptions, type ApiResponse, type ApiRouteKey } from "./api";
import { apiFetch, live } from "./client-api";
import { heldPages, pageFrames, reportClientError, type HeldPages } from "./internal";

declare const process: { env: { NODE_ENV?: string } };

// A change on its way, or accepted and not yet in a page read since
type Layer = {
  update: (now: any) => unknown;
  // when the server accepted it; absent while there is no answer
  accepted?: number;
  // the server's value on screen then - or in a page that came since and was
  // asked for before - and when the page it came with was asked for
  base?: unknown;
  readAt?: number;
  // the update threw: it is never tried again
  failed?: boolean;
};

// something components read with useSyncExternalStore: replaced, never changed
type Cell<S> = { state: S; get: () => S; set: (next: S) => void; listen: (listener: () => void) => () => void };
function cell<S>(state: S): Cell<S> {
  const listeners = new Set<() => void>();
  const own: Cell<S> = {
    state,
    get: () => own.state,
    set(next) {
      own.state = next;
      for (const listener of [...listeners]) listener();
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return own;
}

type Store = { layers: Cell<readonly Layer[]>; base: unknown; readAt?: number };
const STORE = Symbol("borgo.shown");

/** What the server said, with the changes still on their way: `useShown`'s answer, and what `useMutation`'s `on` takes. */
export type Shown<T> = {
  readonly value: T;
  /** A change of it has no answer yet. */
  readonly pending: boolean;
  /** @internal */
  readonly [STORE]: { store: Store; type?: T };
};

const onServer = () => typeof document === "undefined";
const none: readonly Layer[] = [];

// the same data given another name: a list filtered while rendering is a new
// array every time, of the very items it had
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Object.is((a as any)[key], (b as any)[key]));
}

// Whether the server's value already answers for an accepted change: it came
// with a page asked for after the answer. A page asked for before it says
// nothing of the change, whatever else is new in it. A value that no reading
// of the page brought - a socket's - is taken for newer as soon as it is
// another one. The identity is for a value the page holds in state: a reading
// it did not take is none. readAt is undefined where there is no runtime
function covered(layer: Layer, server: unknown, readAt: number | undefined): boolean {
  if (layer.accepted === undefined) return false;
  if (readAt! >= layer.accepted) return layer.base !== server || server === null || typeof server !== "object";
  return readAt === layer.readAt && !same(server, layer.base);
}

// an update that throws shows nothing, and is told once: while rendering, so
// not here and now
function apply(layer: Layer, now: unknown): unknown {
  if (layer.failed) return now;
  try {
    return layer.update(now);
  } catch (error) {
    layer.failed = true;
    setTimeout(() => {
      reportClientError(error, {});
      typeof reportError === "function" ? reportError(error) : console.error(error);
    });
    return now;
  }
}

// one more whenever the app says that its reader is another one (resubscribe())
const reader = cell(0);
live.add(() => reader.set(reader.state + 1));

// The page a component is rendered in, and what the component holds of it:
// made anew for another address, another visit, another reader. A change, a
// call and its error are of the page's data and not of the component, which
// react keeps from one record to the next
function useOfPage<H>(make: () => H): { held: H; key: string | undefined; readAt: number | undefined } {
  const context = pageFrames();
  // the same answer for the life of the document
  const frame = context ? useContext(context) : null;
  const turn = `${useSyncExternalStore(reader.listen, reader.get, reader.get)} ${frame?.key}`;
  const ref = useRef<{ turn: string; held: H } | null>(null);
  if (ref.current?.turn !== turn) ref.current = { turn, held: make() };
  return { held: ref.current.held, key: frame?.key, readAt: frame?.readAt };
}

/**
 * A value of the page's data as the visitor should see it: what the server
 * last said, with every change still on its way applied over it, in the order
 * the visitor made them. Give it the loader's own value, and derive from
 * `.value`; hand the result to each `useMutation` that changes it.
 */
export function useShown<T>(server: T): Shown<T> {
  if (onServer()) return { value: server, pending: false, [STORE]: { store: { layers: cell(none), base: server } } };
  const { held: store, readAt } = useOfPage<Store>(() => ({ layers: cell(none), base: server }));
  const layers = useSyncExternalStore(store.layers.listen, store.layers.get, store.layers.get);
  useEffect(() => {
    for (const layer of store.layers.state) {
      // a page asked for before the answer: what comes after it is compared with it
      if (readAt! < layer.accepted!) Object.assign(layer, { base: server, readAt });
    }
    Object.assign(store, { base: server, readAt });
    const left = store.layers.state.filter((layer) => !covered(layer, server, readAt));
    if (left.length !== store.layers.state.length) store.layers.set(left);
  });
  return useMemo(() => {
    let value = server;
    let pending = false;
    for (const layer of layers) {
      if (covered(layer, server, readAt)) continue;
      value = apply(layer, value) as T;
      pending ||= layer.accepted === undefined;
    }
    return { value, pending, [STORE]: { store } };
  }, [server, layers, readAt, store]);
}

/** The routes a mutation may call: every one of the app's that is not a GET. */
export type MutationRoute = string extends ApiRouteKey ? string : Exclude<ApiRouteKey, `GET ${string}` | `HEAD ${string}`>;

/** What `run` takes: the options `api()` takes for the route, and a signal. */
export type MutationArgs<K extends string> = { [I in keyof ApiArgs<K>]: ApiArgs<K>[I] & { signal?: AbortSignal } };

/** Why a call failed: an `ApiError` when the server answered - `ApiError.is` narrows it to the route's own refusals - and any other `Error` when it did not. */
export type MutationError = ApiError | Error;

export type MutationResult<K extends string> =
  | { ok: true; data: ApiResponse<K> }
  | { ok: false; error: MutationError; aborted: boolean };

export type MutationOptions<K extends string, T> = {
  /**
   * Sends a call that is the same as the last one, still on its way - the
   * same params, query, body and headers - as a call of its own. Without it
   * the second is the first: a button clicked twice.
   */
  repeat?: boolean;
} & (
  | { on?: undefined; optimistic?: undefined }
  | {
      /** The data the mutation changes. */
      on: Shown<T>;
      /**
       * The data as it will be once the server has accepted the call. Pure,
       * and run again over each newer value of the server's until then: say
       * what is so (set it, take it out by its id), not what is different.
       */
      optimistic: (now: T, sent: ApiOptions<K>) => T;
    }
);

export type Mutation<K extends string> = {
  /** Sends it. Never rejects: what happened is the answer. */
  run: (...sent: MutationArgs<K>) => Promise<MutationResult<K>>;
  /** Gives up every call of this hook, on this page, still without an answer. The server may have acted on one: the page is read again. */
  abort: () => void;
  /** A call is on its way, or the page is being read again after one. */
  pending: boolean;
  /** Why the last call that failed did, until the next `run`. */
  error: MutationError | null;
  /** The fields that call was refused for, as a form has them: `ApiError.fields()`. */
  fields: Record<string, string>;
  /** What the last accepted call was answered. */
  data: ApiResponse<K> | undefined;
};

type Sent = ApiOptions<string> & { signal?: AbortSignal };
type Settings = { route: string; on?: Shown<unknown>; optimistic?: (now: any, sent: any) => unknown; repeat?: boolean };
type Result = { ok: true; data: unknown } | { ok: false; error: Error; aborted: boolean };
type State = { busy: number; error: Error | null; data: unknown };
// one run() of a call, which other runs may have joined. until: when the page
// has been read again after it
type Caller = (result: Result, until?: Promise<void>) => void;
// key: what the call is, null once it cannot be joined
type Call = { key: string | null; stop: AbortController; callers: Set<Caller> };
type Owner = { settings: Settings; page: string | undefined; state: Cell<State>; leave: Set<() => void>; run: (sent?: Sent) => Promise<Result>; abort: () => void };

const idle: State = { busy: 0, error: null, data: undefined };
const noFields: Record<string, string> = {};

/**
 * A call to the api that changes something: `run` sends it, with the change
 * already on screen; a refusal takes that change back and no other; and the
 * pages this browser holds whose `tags` the handler invalidated
 * (`borgo.InvalidateTags`) are read again.
 *
 *     const tasks = useShown(props.tasks);
 *     const remove = useMutation("DELETE /api/tasks/{id}", {
 *       on: tasks,
 *       optimistic: (now, { params }) => now.filter((task) => String(task.id) !== params.id),
 *     });
 *     remove.run({ params: { id: String(task.id) } });
 */
export function useMutation<K extends MutationRoute, T = unknown>(route: K, options: MutationOptions<K, T> = {}): Mutation<K> {
  const settings: Settings = { route, ...options };
  if (onServer()) {
    const refuse = () => {
      throw new Error("useMutation(): run() and abort() are the browser's to call");
    };
    return { run: refuse, abort: refuse, pending: false, error: null, fields: noFields, data: undefined };
  }
  const { held: owner, key } = useOfPage(() => makeOwner(settings));
  owner.page = key;
  useEffect(() => void (owner.settings = settings));
  const { busy, error, data } = useSyncExternalStore(owner.state.listen, owner.state.get, owner.state.get);
  return {
    run: owner.run as unknown as Mutation<K>["run"],
    abort: owner.abort,
    pending: busy > 0,
    error,
    fields: error instanceof ApiError ? error.fields() : noFields,
    data: data as ApiResponse<K> | undefined,
  };
}

function makeOwner(settings: Settings): Owner {
  const owner: Owner = {
    settings,
    page: undefined,
    state: cell(idle),
    leave: new Set(),
    run: (sent = {}) => run(owner, sent),
    abort() {
      for (const leave of [...owner.leave]) leave();
    },
  };
  return owner;
}

// What reaches the server, by value; null for what cannot be told by value -
// a file, a form, a stream, an instance of anything: never taken for another
function callKey(owner: Owner, sent: ApiOptions<string>): string | null {
  let plain = true;
  try {
    const key = JSON.stringify([reader.state, owner.page, owner.settings.route, sent], function (this: Record<string, unknown>, name, said) {
      // as it is and not as its toJSON says it: a form has one in some browsers
      const value = this[name];
      const kind = value && typeof value === "object" && !Array.isArray(value) ? Object.getPrototypeOf(value) : null;
      if ((kind && kind !== Object.prototype && kind !== Date.prototype) || Number.isNaN(value)) plain = false;
      return said;
    });
    return plain ? key : null;
  } catch {
    // what json cannot say, the call itself will refuse
    return null;
  }
}

// the calls without an answer, over the whole page; the last one sent, by any
// hook, and when
let out = 0;
let last: Call | undefined;
let lastSent = 0;

function run(owner: Owner, sent: Sent): Promise<Result> {
  const { route, on, optimistic, repeat } = owner.settings;
  const { signal, ...options } = sent;
  const { state, leave } = owner;
  const store = on?.[STORE].store;
  const key = repeat ? null : callKey(owner, options);
  // the last one sent, if it is the same and still on its way. Not one before
  // it: on, off, on is three calls, and which data two calls share is not
  // always known here
  const joined = key !== null && last?.key === key ? last : undefined;
  const call: Call = joined ?? { key, stop: new AbortController(), callers: new Set() };

  let layer: Layer | null = null;
  if (!joined && store && optimistic) {
    layer = { update: (now) => optimistic(now, options) };
    // the state of the hook and the data it changes move in one event, and react renders them as one
    store.layers.set([...store.layers.state, layer]);
  }
  state.set({ ...state.state, busy: state.state.busy + 1, error: null });

  const said = new Promise<Result>((resolve) => {
    const caller: Caller = (result, until) => {
      call.callers.delete(caller);
      leave.delete(give);
      signal?.removeEventListener("abort", give);
      const { busy, error, data } = state.state;
      state.set(result.ok ? { busy, error, data: result.data } : { busy, error: result.aborted ? error : result.error, data });
      const done = () => state.set({ ...state.state, busy: state.state.busy - 1 });
      until ? void until.then(done) : done();
      resolve(result);
    };
    // Giving up is one caller's. The call is given up with the last of them
    const give = () => {
      const error = signal?.aborted ? signal.reason : new DOMException("the call was given up", "AbortError");
      if (call.callers.size > 1) return caller({ ok: false, error, aborted: true });
      call.key = null;
      call.stop.abort(error);
    };
    call.callers.add(caller);
    leave.add(give);
    if (signal?.aborted) give();
    else signal?.addEventListener("abort", give, { once: true });
  });
  if (joined) return said;

  last = call;
  lastSent = performance.now();
  out++;
  void send(route, options, call.stop.signal, layer ? (owner.page ?? "") : undefined).then(({ result, stale }) => {
    if (!--out) {
      readLast = -Infinity;
      quiet?.();
    }
    call.key = null;
    if (layer) {
      if (result.ok) Object.assign(layer, { accepted: performance.now(), base: store!.base, readAt: store!.readAt });
      // the layers of the other calls stay as they are: this one's change alone is taken back
      store!.layers.set(store!.layers.state.filter((l) => result.ok || l !== layer));
    }
    const until = stale() ? again() : undefined;
    for (const caller of [...call.callers]) caller(result, until);
  });
  return said;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let next: Promise<void> | null = null;
let reading: Promise<boolean> | undefined;
const readIn = (pages: HeldPages, idle?: boolean) => (reading = Promise.resolve(reading).then(() => pages.read(idle)));
// when, among the answers of calls that were out together
let readLast = -Infinity;
let quiet: (() => void) | null = null;

// The page read again, asked for after now. One reading at a time, and one
// for all who ask before it starts: the first answer is followed by one at
// once, and while other calls are out the next waits for them, up to a
// second - their answers would have the page read again anyway. A page with no
// runtime is loaded again, and so is one that the server has deployed since
function again(): Promise<void> {
  return (next ??= (async () => {
    await reading;
    const pages = heldPages();
    for (let left; pages &&  out && (left = readLast + 1000 - performance.now()) > 0; ) await Promise.race([sleep(left), new Promise<void>((resolve) => (quiet = resolve))]);
    next = null;
    if (globalThis.__BORGO_OVERS__ === true && pages) pages.again = again;
    if (out) readLast = performance.now();
    if (!pages || (await readIn(pages))) void load();
  })());
}

// The page loaded, for nobody who asked for it: once that costs the visitor
// nothing. It would end the calls that are out, so it waits until there is
// none, nor one sent from the answer of the last - but not for one that has
// hung for a minute; and it would empty what is typed, so it waits for that to
// be sent, taken back or left behind with the page. The page is marked all the while
const CALL_LIMIT = 60_000;
let loading = false;
async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  const pages = heldPages();
  const busy = () => (out > 0 && performance.now() < lastSent + CALL_LIMIT) || typing();
  await sleep(50);
  do {
    while (busy()) await sleep(out ? 50 : 250);
    // the page may have been left meanwhile, or the deploy taken back
    if (pages && !(await readIn(pages, true))) return void (loading = false);
  } while (busy());
  loading = false;
  location.reload();
}

// Whether the visitor is writing in the page, or has: in a field, a borgo
// form's or the app's own. One that react controls says of its value that it is
// the default, so what was written is remembered too
const FIELDS = "input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image],[readonly],:disabled),textarea:not([readonly],:disabled),select:not(:disabled)";
type Field = HTMLInputElement & HTMLTextAreaElement;
const written = new Set<Field>();
if (!onServer()) {
  document.addEventListener(
    "input",
    ({ target }) => {
      const field = target as Field & { options?: unknown };
      if (!field.options && !/^(?:checkbox|radio)$/.test(field.type)) written.add(field);
    },
    true,
  );
}
function typing(): boolean {
  const at = document.activeElement as HTMLElement | null;
  if (at?.isContentEditable || at?.matches(FIELDS)) return true;
  for (const field of written) {
    if (!field.isConnected) written.delete(field);
    else if (field.value ?? field.textContent) return true;
  }
  return [...document.querySelectorAll<Field & HTMLSelectElement>(FIELDS)].some((field) => {
    if (field.options) {
      const options = [...field.options];
      const chosen = options.some((option) => option.defaultSelected);
      return chosen || field.multiple ? options.some((option) => option.selected !== option.defaultSelected) : field.selectedIndex > Math.max(0, options.findIndex((option) => !option.disabled));
    }
    if (/^(?:checkbox|radio)$/.test(field.type)) return field.checked !== field.defaultChecked;
    // a slider and a colour have a value nobody gave them
    return !(/^(?:range|color)$/.test(field.type) && !field.defaultValue) && field.value !== field.defaultValue.replace(/\r\n?/g, "\n");
  });
}

// The two headers of borgo.InvalidateTags (invalidate.go)
const HELD = "X-Borgo-Held";
const STALE = "X-Borgo-Stale";
const MOST_HELD = 32;

// the pages already told of, in development
const told = new Set<string>();
function warnUntagged(route: string, page: string) {
  if (process.env.NODE_ENV === "production" || told.has(page)) return;
  told.add(page);
  console.warn(
    `borgo: ${route} changed what useShown() shows on ${page}, and its handler invalidated tags of which this page's \`tags\` lists none. ` +
      `The page is read again all the same, but a kept copy of it would not be, nor the page when it was fetched ahead: add the tag to its \`export const tags\``,
  );
}

// Sends the call once, whatever becomes of it. `stale` says whether a page on
// screen is to be read again, and drops what was fetched ahead of others that
// are: asked after the answer, about what the browser holds by then.
// changed: the page on screen that shows a change of this call
async function send(route: string, options: ApiOptions<string>, signal: AbortSignal, changed: string | undefined): Promise<{ result: Result; stale: () => boolean }> {
  let asked: string[] = [];
  let held: string[] = [];
  let left = false;
  let answer: Response | undefined;
  let result: Result;
  try {
    signal.throwIfAborted();
    asked = [...new Set(heldPages()?.patterns())].slice(0, MOST_HELD);
    // a page with no runtime to say its route is known by its address, without the query
    held = heldPages() ? asked.map(encodeURI) : [`=${location.pathname}`];
    // the client of api(), with the answer's headers read on the way
    const client = makeApiClient(location.origin, {}, undefined, 0, async (url, init) => {
      left = true;
      return (answer = await apiFetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal }));
    }) as (route: string, options: ApiOptions<string>) => Promise<unknown>;
    result = { ok: true, data: await client(route, { ...options, headers: { ...options.headers, [HELD]: held.join(" ") || "-" } }) };
  } catch (error) {
    result = { ok: false, error: error as Error, aborted: signal.aborted };
  }
  return {
    result,
    stale() {
      const said = answer?.headers.get(STALE);
      const pages = heldPages();
      if (said == null) {
        // Not told: the handler names no tag. What it accepted has changed
        // something of this page's or nothing, and a call without an answer,
        // or with a 5xx for one, may have been accepted. The page is read again, where that costs
        // the visitor nothing they typed
        return (answer ? answer.ok || answer.status >= 500 : left) && pages !== null && pages.drop(() => true);
      }
      const nothing = said === "none";
      // tags were invalidated, and none of them is one of the page's that shows the change: it has forgotten one
      const forgot = (page: string) => (warnUntagged(route, page), true);
      if (!pages) return !nothing && (said !== "-" || (result.ok && changed !== undefined && forgot(location.pathname)));
      const old = new Set(said.split(" ").map((at) => held[Number(at)]));
      return pages.drop(
        (pattern, page) =>
          // a page that came after the call was sent was read before the server
          // had finished with it, for all that is known here
          !nothing && (said === "*" || !asked.includes(pattern) || old.has(encodeURI(pattern)) || (result.ok && page !== undefined && page === changed && forgot(pattern))),
      );
    },
  };
}
