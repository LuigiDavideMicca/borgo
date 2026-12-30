// The second drawing of borgo dev --intarsio: when a page has been sent, react-dom draws it once more beside
// Intarsio, for two things that only it can say - its own warnings (a missing key, `class`, a NaN in a style) - and
// whether the two documents are the same. What it draws is thrown away.
//
// What must never come of it:
//   - a page that waits: it begins when the page has left and the server has been quiet for a moment;
//   - a second write: nothing it asks for leaves the process. A call the page made while Intarsio drew it is given the
//     answer it had then, whatever its method; one the page had not made ends the drawing, and nothing is said of it;
//   - an answer that never comes to a page somebody waits for: a batch the whole app shares may be flushed here, and
//     what it does then is another request's. While one is answered, a read nobody knows is sent, and a write refused;
//   - a second word: what the app's own components print is not printed again, and no error of it is anybody's;
//   - a false alarm: a component that is not pure (the time, a random number, a counter) makes two drawings differ
//     that are both right. Where the two part, each is drawn again, several times: only what each says the same way
//     every time, and the two differently, is a difference. Of the rest nothing is said.
// What it cannot see: a component that writes by itself while it renders (a file, a database of its own) writes twice.
// React asks that no component does. BORGO_DEV_COMPARE=0 turns all of this off.
import { AsyncLocalStorage } from "node:async_hooks";
import type { CacheSlot } from "./cache";
import { wireOverlay } from "./client-overlay";
import { agentText, devCaller, devToken, parseStack, recordError, resolveFrame, sameSecret, type DevError } from "./dev-errors";
import { compareDrawings, type Difference } from "./drawing-compare";
import type { PermissionAnswer, PermissionScope } from "./permission-scope";
import { RequestStore } from "./request-store";
import { c, g } from "./colors";

export type Drawn = ReadableStream<Uint8Array> & { allReady?: Promise<unknown>; own?: () => boolean };
export type Again = {
  // the same page again, as one text each
  ours: () => Promise<string>;
  react: (signal: AbortSignal) => Promise<string>;
};
export type SecondPage = Again & {
  // "pages/x.tsx"
  file: string;
  // the address the browser has it under, path and query, and the name of the site or the tenant
  address: string;
  host?: string | null;
  hydrated: boolean;
  // the scope of the request that asked for it, once it has one: asks()
  scope?: () => PermissionScope | undefined;
};

type Answer = { res: Response } | { error: unknown };
type Remembered = { calls: Map<string, Promise<Answer>[]>; asked: Map<string, Promise<PermissionAnswer>>; over: boolean; scope?: SecondPage["scope"] };
type Mark = { of: Remembered; second: null | { nth: Map<string, number>; give: () => void; over: boolean; heard: boolean; cached: Kept } };
type Kept = Map<unknown, Kept> & { said?: { value: unknown } | { error: unknown } };

export type SecondDrawings = {
  /** The page as Intarsio draws it, watched: the second drawing follows it. */
  page(page: SecondPage, draw: () => Promise<Drawn>): Promise<Drawn>;
  /** A request's questions of permission: the second drawing is given the answers the first had. */
  asks(scope: PermissionScope): PermissionScope;
  /** A request that is being answered: what is asked meanwhile may be its own. */
  serving<R>(answer: Promise<R>): Promise<R>;
  /** Whether what runs is a drawing after the first. */
  again(): boolean;
  /** What was found of the page last drawn for an address, once it is known. */
  found<T>(address: string, host?: string | null): Promise<T | null>;
  close(): void;
};
export type SecondOptions = {
  // a difference that was not said yet; what it gives is what `found` tells
  differs: (page: SecondPage, difference: Difference) => unknown;
  // where the element react-dom is at was written, for a warning of its own: a stack (elementStack)
  owners?: () => string | null;
  // ...and the line of the app's in it
  place?: (stack: string) => string | undefined;
  quiet?: number;
  limit?: number;
  // how many times each is drawn again before a difference is one
  sure?: number;
};

const LONGEST = 4 * 1024 * 1024;
const decoder = new TextDecoder();
const never = new Promise<never>(() => {});

const keyed = (host: string | null | undefined, address: string) => `${host ?? ""} ${address}`;

// which call it is, and of whom; null: one whose body cannot be told
function callOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string | null {
  const from = input instanceof Request ? input : null;
  const body = init?.body;
  if (body != null && typeof body !== "string" && !(body instanceof URLSearchParams)) return null;
  if (from?.body && body == null) return null;
  const headers = new Headers(init?.headers ?? from?.headers);
  return JSON.stringify([headers.get("cookie"), headers.get("authorization"), (init?.method ?? from?.method ?? "GET").toUpperCase(), from ? from.url : String(input), body == null ? "" : String(body)]);
}

export function secondDrawings(options: SecondOptions): SecondDrawings {
  const { quiet = 60, limit = 5_000, sure = 5 } = options;
  const marks = new RequestStore<Mark | undefined>();
  // (in a render the page starts by itself nobody can say whose it is, and it is still no page a visitor sees)
  const mark = (): Mark | undefined => {
    const here = marks.here() ?? marks.ambient();
    // (a second drawing that was given up may still run: it is one to its end)
    return here && (here.second || !here.of.over) ? here : undefined;
  };
  let answering = 0;

  // what the page asks of others: remembered as Intarsio draws, told again to every later drawing
  const send = globalThis.fetch;
  const fetches = ((input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const at = mark();
    if (!at) return send(input, init);
    const key = callOf(input, init);
    const known = key === null ? undefined : at.of.calls.get(key);
    if (at.second) {
      if (!known) {
        at.second.give();
        if (!answering) return never;
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (method === "GET" || method === "HEAD") return send(input, init);
        return Promise.reject(new Error(`${method} ${input instanceof Request ? input.url : input} was not sent: it was asked for in the second drawing of a page of borgo dev, which writes nothing. If a request of yours was waiting for it, two requests share what asks: BORGO_DEV_COMPARE=0 turns the second drawing off`));
      }
      const n = at.second.nth.get(key!) ?? 0;
      at.second.nth.set(key!, n + 1);
      return known[Math.min(n, known.length - 1)]!.then((answer) => {
        if ("error" in answer) throw answer.error;
        return answer.res.clone();
      });
    }
    const sent = send(input, init);
    if (key === null) return sent;
    let tell!: (answer: Answer) => void;
    const answer = new Promise<Answer>((resolve) => (tell = resolve));
    if (known) known.push(answer);
    else at.of.calls.set(key, [answer]);
    return sent.then(
      (res) => (tell({ res: res.clone() }), res),
      (error) => {
        tell({ error });
        throw error;
      },
    );
  }) as typeof fetch;
  Object.assign(fetches, send);
  globalThis.fetch = fetches;

  // what is printed while react-dom draws: its own warnings, and no word of the app's a second time
  const printed = console as unknown as Record<string, unknown>;
  const told = new Set<string>();
  const spoken = new Map<string, (...args: unknown[]) => void>();
  for (const [name, print] of Object.entries(printed)) {
    if (typeof print !== "function" || name === "Console") continue;
    const real = print as (...args: unknown[]) => void;
    const says = function (this: unknown, ...args: unknown[]) {
      const at = mark();
      if (!at?.second) return real.apply(this, args);
      if (!at.second.heard || (name !== "error" && name !== "warn")) return;
      // (the one that called: a frame below this one)
      if (!/react-dom[\\/]cjs[\\/]|react-dom-server/.test(new Error().stack?.split("\n")[2] ?? "")) return;
      const stack = options.owners?.();
      const place = stack && options.place?.(stack);
      // (React says some of them of each page anew)
      const one = args.map(String).join("\n") + place;
      if (told.has(one)) return;
      if (told.size < 2048) told.add(one);
      real.apply(this, args);
      if (place) real.call(this, `    at ${place}`);
    };
    spoken.set(name, real);
    printed[name] = says;
  }

  // cache() (cache.ts) answers once for each drawing, as it does once for the page Intarsio draws
  const slot = ((globalThis as { [key: symbol]: CacheSlot | undefined })[Symbol.for("borgo.ssr.cache")] ??= { used: false, wrap: null });
  const once = (kept: Kept, fn: (...args: any[]) => unknown, self: unknown, args: unknown[]): unknown => {
    let at = kept;
    for (const part of [fn, self, args.length, ...args]) at.set(part, (at = at.get(part) ?? (new Map() as Kept)));
    if (!at.said) {
      try {
        at.said = { value: fn.apply(self, args) };
      } catch (error) {
        at.said = { error };
      }
    }
    if ("error" in at.said) throw at.said.error;
    return at.said.value;
  };
  slot.again = () => {
    const at = mark();
    return at?.second ? (fn, self, args) => once(at.second!.cached, fn, self, args) : undefined;
  };

  const pages = new Map<string, { told: Promise<unknown>; tell: (found: unknown) => void }>();
  const said = new Set<string>();
  let queue: { key: string; run: () => Promise<void> }[] = [];
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const next = () => {
    if (timer || running || !queue.length) return;
    timer = setTimeout(async () => {
      timer = null;
      if (performance.now() - last < quiet) return next();
      running = true;
      try {
        await queue.shift()!.run();
      } finally {
        running = false;
        next();
      }
    }, quiet);
    timer.unref?.();
  };

  const second = async (page: SecondPage, first: string, of: Remembered): Promise<unknown> => {
    const until = performance.now() + limit;
    // one more drawing; null: it did not come to an end, asked for something new, or threw
    const drawn = async (draw: (signal: AbortSignal) => Promise<string>, heard = false): Promise<string | null> => {
      const stop = new AbortController();
      const own = { nth: new Map<string, number>(), give: () => stop.abort(new Error("the second drawing was given up")), over: false, heard, cached: new Map() as Kept };
      const wait = setTimeout(own.give, Math.max(1, until - performance.now()));
      const ends = new Promise<null>((resolve) => stop.signal.addEventListener("abort", () => resolve(null)));
      try {
        return await Promise.race([marks.run({ of, second: own }, () => draw(stop.signal)), ends]);
      } finally {
        clearTimeout(wait);
        own.over = true;
      }
    };
    const react = await drawn(page.react, true);
    if (react === null) return null;
    const difference = compareDrawings(first, react, page);
    if (!difference || said.has(`${page.file}\n${difference.at}`)) return null;
    // (react-dom's first again, so that what changes at every other drawing is seen to)
    for (let i = 0; i < sure; i++) {
      const [theirs, ours] = [await drawn(page.react), await drawn(page.ours)];
      if (theirs === null || ours === null || compareDrawings(theirs, react, page) || compareDrawings(ours, first, page)) return null;
    }
    said.add(`${page.file}\n${difference.at}`);
    return options.differs(page, difference);
  };

  return {
    async page(page, draw) {
      last = performance.now();
      const of: Remembered = { calls: new Map(), asked: new Map(), over: false, scope: page.scope };
      answering++;
      const stream = await marks.run({ of, second: null }, draw).finally(() => void answering--);
      // (drawn by react-dom already: it has said what it had to)
      if (!stream.own) return stream;
      const inside = AsyncLocalStorage.snapshot();
      let tell!: (found: unknown) => void;
      const told = new Promise<unknown>((resolve) => (tell = resolve));
      const key = keyed(page.host, page.address);
      pages.get(key)?.tell(null);
      pages.delete(key);
      pages.set(key, { told, tell });
      if (pages.size > 32) {
        const [oldest] = pages.keys();
        pages.get(oldest!)!.tell(null);
        pages.delete(oldest!);
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      const watched = async function* () {
        let whole = false;
        answering++;
        try {
          for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
            last = performance.now();
            if ((size += chunk.byteLength) <= LONGEST) parts.push(chunk);
            yield chunk;
          }
          whole = size <= LONGEST && stream.own!();
        } finally {
          answering--;
          of.over = true;
          last = performance.now();
          if (!whole) tell(null);
        }
        if (!whole) return;
        const first = decoder.decode(Buffer.concat(parts));
        queue = queue.filter((one) => one.key !== key);
        queue.push({ key, run: () => inside(() => second(page, first, of)).catch(() => null).then(tell) });
        next();
      };
      return Object.assign(watched(), { allReady: stream.allReady }) as unknown as Drawn;
    },
    asks(scope) {
      const mine: PermissionScope = {
        ...scope,
        ask(action, resources) {
          const at = mark();
          if (!at) return scope.ask(action, resources);
          // another request's question, in what it shares with this page: it is answered, and what it sends is its own
          if (at.of.scope?.() !== mine) return marks.run(undefined, () => scope.ask(action, resources));
          const key = JSON.stringify([action, resources]);
          const known = at.of.asked.get(key);
          if (known) return at.second ? known : scope.ask(action, resources);
          if (at.second) return at.second.give(), never;
          const answer = scope.ask(action, resources);
          at.of.asked.set(key, answer);
          return answer;
        },
      };
      return mine;
    },
    serving(answer) {
      answering++;
      return answer.finally(() => void answering--);
    },
    again: () => Boolean(mark()?.second),
    found: async (address, host) => (await pages.get(keyed(host, address))?.told) as never ?? null,
    close() {
      delete slot.again;
      if (globalThis.fetch === fetches) globalThis.fetch = send;
      for (const [name, real] of spoken) printed[name] = real;
      if (timer) clearTimeout(timer);
      queue = [];
    },
  };
}

// The stack of the element react-dom is drawing, which its development build keeps with it. (captureOwnerStack() is
// for this, and says nothing on Bun: React looks in the stack for a function of its own that a tail call has replaced)
export function elementStack(React: object): string | null {
  type At = { stack?: { stack?: unknown } | null; parent?: At | null };
  try {
    let at: At | null | undefined = (React as Record<string, { A?: { getOwner?: () => At | null } }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?.A?.getOwner?.();
    while (at && !at.stack) at = at.parent;
    return at ? String(at.stack!.stack) : null;
  } catch {
    return null;
  }
}

export const COMPARE_PATH = "/__borgo/dev/compare.json";

// How the drawings of a dev session say what they find: one line of the terminal for each place of each page, and
// the record the overlay shows, which is also at /__borgo/dev/errors.json
export function devDrawings(React: object, root = process.cwd()): SecondDrawings {
  return secondDrawings({
    owners: () => elementStack(React),
    place: (stack) => {
      const frame = parseStack(stack).map((one) => resolveFrame(root, one)).find((one) => one.app);
      return frame && `${frame.file}:${frame.line}:${frame.column}${frame.fn ? ` (${frame.fn})` : ""}`;
    },
    differs: ({ file, address }, { at, ours, react }) => {
      const error = new Error(`${file}: Intarsio does not draw ${at} as react-dom does. This is a fault of borgo's and not of the page: please report it. With BORGO_SSR=react, react-dom draws the app's pages. [BORGO_E4220]`);
      error.stack = "";
      console.error(`  ${c.red(g.err)} ${error.message}\n      + Intarsio   ${line(ours)}\n      - react-dom  ${line(react)}`);
      return recordError(error, { kind: "difference", route: `GET ${address}`, diff: [`  in ${at}`, `+ ${line(ours)}`, `- ${line(react)}`] }, root);
    },
  });
}
// (what a page holds is a visitor's as well: no control character reaches the terminal)
const line = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");

// GET /__borgo/dev/compare.json?page=<path and query>: asked once by each page of the developer's, and answered when
// its second drawing is over: 204, or what is different. For whom the other dev tools are (dev-errors.ts), with the
// token of the session's pages
export async function compareAnswer(req: Request, url: URL, second: SecondDrawings, options: { behindFront?: boolean; token?: string; patience?: number } = {}): Promise<Response | null> {
  if (url.pathname !== COMPARE_PATH) return null;
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!devCaller(req, options.behindFront === true)) return Response.json({ error: "the dev tools answer this machine only, by a loopback name, from the app's own pages - and through no proxy" }, { status: 403, headers });
  if (req.method !== "GET") return Response.json({ error: "GET" }, { status: 405, headers });
  if (!sameSecret(req.headers.get("x-borgo-dev"), options.token ?? devToken)) return Response.json({ error: "what was compared is told to a page of the running dev session: its token in the X-Borgo-Dev header" }, { status: 403, headers });
  let wait: ReturnType<typeof setTimeout> | undefined;
  const found = await Promise.race([second.found<DevError>(url.searchParams.get("page") ?? "", req.headers.get("host")), new Promise<null>((resolve) => (wait = setTimeout(() => resolve(null), options.patience ?? 8_000)))]);
  clearTimeout(wait);
  if (!found) return new Response(null, { status: 204, headers });
  const { overlayPanel } = await import("./overlay");
  return Response.json({ html: overlayPanel(found), text: agentText(found) }, { headers });
}

// Runs in the browser, written out as text: nothing outside of it is there
async function showCompared(wire: typeof wireOverlay, path: string): Promise<void> {
  const token = (window as { __BORGO_DEV__?: unknown }).__BORGO_DEV__;
  if (typeof token !== "string") return;
  const answer = await fetch(`${path}?page=${encodeURIComponent(location.pathname + location.search)}`, { headers: { "X-Borgo-Dev": token } }).catch(() => null);
  if (answer?.status !== 200 || document.getElementById("borgo-overlay")) return;
  const { html, text } = (await answer.json()) as { html: string; text: string };
  const host = document.createElement("div");
  host.id = "borgo-overlay";
  host.style.cssText = "position:fixed;inset:0;z-index:99999;overflow:auto;background:#221b16";
  // (a root of its own, and its style by a sheet made here: a policy of nonces has nothing to say about either)
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = html;
  const style = root.querySelector("style")!;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(style.textContent ?? "");
  style.remove();
  root.adoptedStyleSheets = [sheet];
  document.documentElement.append(host);
  wire(root, token, text, () => host.remove());
}
export const COMPARE_CLIENT = `(${showCompared.toString()})(${wireOverlay.toString()}, ${JSON.stringify(COMPARE_PATH)});\n`;
