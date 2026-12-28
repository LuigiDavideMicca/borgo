// "borgo-framework/mutation": useMutation and useShown. Its own entry, not a
// name of the root: a page that does not import it is sent nothing of it, and
// the few lines it needs in the runtime (mount.ts, __BORGO_MUTATIONS__) are in
// the bundle of an app that uses it and in no other. The model, and what the
// browser is told of tags, is docs/design/mutations.md.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ApiError, makeApiClient, type ApiArgs, type ApiOptions, type ApiResponse, type ApiRouteKey } from "./api";
import { apiFetch } from "./client-api";
import { clientNavigator, heldPages } from "./internal";

// A change on its way, or accepted and not yet in a page read since
type Layer = {
  update: (now: any) => unknown;
  // when the server accepted it; absent while there is no answer
  accepted?: number;
  // the server's value that was on screen then
  base?: unknown;
  // the page is being read again for it
  reading?: boolean;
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

type Store = { layers: Cell<readonly Layer[]>; base: unknown };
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

// Whether the server's value already answers for an accepted change: it was
// read after the server had accepted it. A value that no reading of the page
// brought - a socket's - is taken for newer as soon as it is another one,
// unless the page is being read again just now. `readAt` is undefined, and
// compares false, where the runtime does not say when its page was read
function covered(layer: Layer, server: unknown, readAt: number | undefined): boolean {
  if (layer.accepted === undefined) return false;
  if (readAt! >= layer.accepted) return layer.base !== server || server === null || typeof server !== "object";
  return !layer.reading && !same(server, layer.base);
}

/**
 * A value of the page's data as the visitor should see it: what the server
 * last said, with every change still on its way applied over it, in the order
 * the visitor made them. Give it the loader's own value, and derive from
 * `.value`; hand the result to each `useMutation` that changes it.
 */
export function useShown<T>(server: T): Shown<T> {
  if (onServer()) return { value: server, pending: false, [STORE]: { store: { layers: cell(none), base: server } } };
  const held = useRef<Store | null>(null);
  const store = (held.current ??= { layers: cell(none), base: server });
  const layers = useSyncExternalStore(store.layers.listen, store.layers.get, store.layers.get);
  const readAt = heldPages()?.readAt();
  useEffect(() => {
    store.base = server;
    const left = store.layers.state.filter((layer) => !covered(layer, server, readAt));
    if (left.length !== store.layers.state.length) store.layers.set(left);
  });
  return useMemo(() => {
    let value = server;
    let pending = false;
    for (const layer of layers) {
      if (covered(layer, server, readAt)) continue;
      value = layer.update(value) as T;
      pending ||= layer.accepted === undefined;
    }
    return { value, pending, [STORE]: { store } };
  }, [server, layers, readAt]);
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
   * Sends a call that is the same as one still on its way - the same params,
   * query and body - as a call of its own. Without it the second is the
   * first: a button clicked twice.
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
  /** Gives up every call still without an answer. The server may have acted on one: the page is read again. */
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
type Running = { key: string; stop: AbortController; answer: Promise<Result> };
type Owner = { settings: Settings; state: Cell<State>; running: Set<Running>; run: (sent?: Sent) => Promise<Result>; abort: () => void };

const idle: State = { busy: 0, error: null, data: undefined };
const noFields: Record<string, string> = {};

/**
 * A call to the api that changes something: `run` sends it, with the change
 * already on screen; a refusal takes that change back and no other; and the
 * pages this browser holds whose `tags` the handler invalidated
 * (`borgo.InvalidateTags`) are read again.
 *
 *     const tasks = useShown(props.tasks);
 *     const add = useMutation("POST /api/tasks", {
 *       on: tasks,
 *       optimistic: (now, { body }) => [...now, { id: 0, title: body.title }],
 *     });
 *     add.run({ body: { title } });
 */
export function useMutation<K extends MutationRoute, T = unknown>(route: K, options: MutationOptions<K, T> = {}): Mutation<K> {
  const settings: Settings = { route, ...options };
  if (onServer()) {
    const refuse = () => {
      throw new Error("useMutation(): run() and abort() are the browser's to call");
    };
    return { run: refuse, abort: refuse, pending: false, error: null, fields: noFields, data: undefined };
  }
  const held = useRef<Owner | null>(null);
  const owner = (held.current ??= makeOwner(settings));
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
    state: cell(idle),
    running: new Set(),
    run: (sent = {}) => run(owner, sent),
    abort() {
      for (const { stop } of [...owner.running]) stop.abort();
    },
  };
  return owner;
}

// what tells two calls apart, by value; a file, by which file it is
const files = new WeakMap<Blob, number>();
let filed = 0;
const callKey = (route: string, { params, query, body }: Sent): string => {
  try {
    return JSON.stringify([route, params, query, body], (_, value) => {
      if (value instanceof FormData) return [...value];
      if (!(value instanceof Blob)) return value;
      if (!files.has(value)) files.set(value, ++filed);
      return ["file", files.get(value)];
    });
  } catch {
    // what json cannot say, the call itself will refuse
    return `call ${++filed}`;
  }
};

function run(owner: Owner, sent: Sent): Promise<Result> {
  const { route, on, optimistic, repeat } = owner.settings;
  const key = callKey(route, sent);
  if (!repeat) for (const one of owner.running) if (one.key === key) return one.answer;

  const { signal, ...options } = sent;
  const stop = new AbortController();
  const given = () => stop.abort(signal!.reason);
  if (signal?.aborted) given();
  else signal?.addEventListener("abort", given, { once: true });

  const store = on?.[STORE].store;
  const layer: Layer | null = store && optimistic ? { update: (now) => optimistic(now, options) } : null;
  // the state of the hook and the data it changes move in one event, and react renders them as one
  if (layer) store!.layers.set([...store!.layers.state, layer]);
  const { state } = owner;
  state.set({ ...state.state, busy: state.state.busy + 1, error: null });

  const one: Running = { key, stop, answer: null! };
  owner.running.add(one);
  return (one.answer = send(route, options, stop.signal).then(({ result, stale }) => {
    owner.running.delete(one);
    signal?.removeEventListener("abort", given);
    if (layer) {
      if (result.ok) Object.assign(layer, { accepted: performance.now(), base: store!.base, reading: true });
      // the layers of the other calls stay as they are: this one's change alone is taken back
      store!.layers.set(store!.layers.state.filter((l) => result.ok || l !== layer));
    }
    const { busy, error, data } = state.state;
    state.set(result.ok ? { busy, error, data: result.data } : { busy, error: result.aborted ? error : result.error, data });
    const done = () => {
      if (layer) {
        layer.reading = false;
        store!.layers.set([...store!.layers.state]);
      }
      state.set({ ...state.state, busy: state.state.busy - 1 });
    };
    if (stale()) readAgain().then(done, done);
    else done();
    return result;
  }));
}

function readAgain(): Promise<void> {
  const navigator = clientNavigator();
  if (navigator) return navigator.revalidate();
  location.reload();
  return Promise.resolve();
}

// The two headers of borgo.InvalidateTags (invalidate.go)
const HELD = "X-Borgo-Held";
const STALE = "X-Borgo-Stale";
const MOST_HELD = 32;

// Sends the call once, whatever becomes of it. `stale` says whether the page
// on screen is to be read again, and drops what was fetched ahead of others
// that are: asked after the answer, about what the browser holds by then
async function send(route: string, options: ApiOptions<string>, signal: AbortSignal): Promise<{ result: Result; stale: () => boolean }> {
  const asked = clientNavigator() ? [...new Set(heldPages()?.patterns())].slice(0, MOST_HELD) : null;
  // a page with no runtime to say its route is known by its address, without the query
  const held = asked ? asked.map(encodeURI) : [`=${location.pathname}`];
  let left = false;
  let answer: Response | undefined;
  let result: Result;
  try {
    signal.throwIfAborted();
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
      if (said == null) {
        // Not told: the handler names no tag. What it accepted has changed
        // something of this page's or nothing, and a call without an answer,
        // or with a 5xx for one, may have been accepted. The page is read again, where that costs
        // the visitor nothing they typed
        return (answer ? answer.ok || answer.status >= 500 : left) && clientNavigator() !== null;
      }
      const old = new Set(said.split(" ").map((at) => held[Number(at)]));
      const pages = clientNavigator() && heldPages();
      if (!pages || !asked) return said !== "-";
      // a page that came after the call was sent was read before the server
      // had finished with it, for all that is known here
      return pages.drop((pattern) => said === "*" || !asked.includes(pattern) || old.has(encodeURI(pattern)));
    },
  };
}
