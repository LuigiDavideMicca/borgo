// The process of the second drawing (second-drawing.ts): a child of borgo dev's render service that loads the same
// app from the same build, listens to nothing, and draws a page it is handed twice - by react-dom, whose warnings it
// hears, and by Intarsio - to see whether the two are the same. Both are made here, so what is the process's own, a
// counter of a module or the time it began, is no difference.
//
// It answers a page's calls with the answers the page had, and nothing leaves it (drawing-seal.ts). A page that asks
// for something else is not drawn to its end: this process says so and is stopped, with whatever that page left in
// it. A drawing starts when the one before it is over, so what is being drawn is known without asking whose it is.
import { Worker } from "node:worker_threads";
import { format } from "node:util";
import type { CacheSlot } from "./cache";
import { parseStack, resolveFrame } from "./dev-errors";
import { compareDrawings } from "./drawing-compare";
import { callName, callOf, unpack, type Answered, type Drawing, type HandedPage, type Said } from "./drawing-handover";
import { seal } from "./drawing-seal";
import { parentGone, readParent } from "./parent-watch";
import type { Drawn, SecondDrawings } from "./second-drawing";

type Kept = Map<unknown, Kept> & { said?: { value: unknown } | { error: unknown } };
type Now = { page: HandedPage; nth: Map<string, number>; cached: Kept; heard: boolean };

const never = new Promise<never>(() => {});
const LONGEST = 4_000;

// `ends`: this page will not be drawn to its end, and why
export function drawingsHere(ends: (why: string) => void, options: { owners?: () => string | null; place?: (stack: string) => string | undefined; sure?: number } = {}) {
  let now: Now | null = null;
  let page: HandedPage | null = null;
  let warnings: Drawing["warnings"] = [];
  let difference: Drawing["difference"] = null;
  const lost = (why: string): Promise<never> => (ends(why), never);

  const again = (answer: Answered): Response => {
    if (!("status" in answer)) throw answer.name === "AbortError" || answer.name === "TimeoutError" ? new DOMException(answer.message, answer.name) : Object.assign(new Error(answer.message), { name: answer.name });
    const { body, status, statusText, headers, url, redirected } = answer;
    const unread = () => new ReadableStream({ pull: () => lost("it reads an answer the page had not read") }, { highWaterMark: 0 });
    const res = new Response(status === 204 || status === 205 || status === 304 ? null : (body ?? unread()) as BodyInit, { status, statusText, headers });
    return Object.defineProperties(res, { url: { value: url }, redirected: { value: redirected } });
  };
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      // (what the app asks for as it loads, or by a clock of its own)
      if (!now) throw new TypeError("fetch sends nothing from the second drawing of borgo dev");
      const key = callOf(input, init);
      const known = key === null ? undefined : now.page.calls.get(key);
      if (!known) return lost(`it asks for something the page had not asked for (${callName(input, init)})`);
      const n = now.nth.get(key!) ?? 0;
      now.nth.set(key!, n + 1);
      return again(known[Math.min(n, known.length - 1)]!);
    },
    { preconnect: () => {} },
  ) as typeof fetch;

  // what react-dom says of the page, and no word of the app's
  for (const [name, print] of Object.entries(console)) {
    if (typeof print !== "function" || name === "Console") continue;
    (console as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      if (!now?.heard || warnings.length > 50 || (name !== "error" && name !== "warn")) return;
      // (the one that called: a frame below this one)
      if (!/react-dom[\\/]cjs[\\/]|react-dom-server/.test(new Error().stack?.split("\n")[2] ?? "")) return;
      const stack = options.owners?.();
      const place = stack ? options.place?.(stack) : undefined;
      warnings.push({ name, text: format(...args).slice(0, LONGEST), ...(place ? { place } : {}) });
    };
  }

  // cache() (cache.ts) answers once for each drawing, as it does once for the page Intarsio draws
  const slot = ((globalThis as { [key: symbol]: CacheSlot | undefined })[Symbol.for("borgo.ssr.cache")] ??= { used: false, wrap: null });
  slot.again = () => {
    const at = now?.cached;
    if (!at) return undefined;
    return (fn, self, args) => {
      let kept = at;
      for (const part of [fn, self, args.length, ...args]) kept.set(part, (kept = kept.get(part) ?? (new Map() as Kept)));
      if (!kept.said) {
        try {
          kept.said = { value: fn.apply(self, args) };
        } catch (error) {
          kept.said = { error };
        }
      }
      if ("error" in kept.said) throw kept.said.error;
      return kept.said.value;
    };
  };

  const once = async (draw: () => Promise<string>, heard = false): Promise<string> => {
    now = { page: page!, nth: new Map(), cached: new Map() as Kept, heard };
    try {
      return await draw();
    } catch (error) {
      // (what it had begun may go on)
      return await lost(`it throws there (${String(error).slice(0, 200)})`);
    } finally {
      now = null;
    }
  };

  const drawings: SecondDrawings = {
    thrownAway: true,
    async page(given) {
      const react = await once(given.react, true);
      const ours = await once(given.ours);
      let found = compareDrawings(ours, react, given);
      if (found && page!.said.includes(found.at)) found = null;
      // Only what each says the same way every time, and the two differently, is a difference: a component that is not
      // pure (the time, a random number, a counter) is right in both. (The last to draw draws again first, so that
      // what changes at every other drawing is seen to)
      for (let i = 0; found && i < (options.sure ?? 5); i++) {
        const [mine, theirs] = [await once(given.ours), await once(given.react)];
        if (compareDrawings(theirs, react, given) || compareDrawings(mine, ours, given)) found = null;
      }
      difference = found;
      return Object.assign(new Response("").body!, { allReady: Promise.resolve() }) as unknown as Drawn;
    },
    asks: (scope) => ({
      ...scope,
      ask(action, resources) {
        const answer = now?.page.asked.get(JSON.stringify([action, resources]));
        return answer ? Promise.resolve(answer) : lost("it asks for a permission the page had not asked for");
      },
    }),
    loads: (() => async () => page!.loaded) as never,
  };
  return {
    drawings,
    /** What came of a page, which `render` hands to drawings.page. */
    async draw(given: HandedPage, render: () => Promise<unknown>): Promise<Drawing> {
      [page, warnings, difference] = [given, [], null];
      await render();
      return { warnings, difference, memory: process.memoryUsage.rss() };
    },
    drawing: () => now !== null,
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

// a component that never gives the thread back must not outlive the session: whether its parent is there is asked
// from another thread
export function endWith(parent: number): void {
  if (!(parent > 1)) return;
  new Worker(new URL("./drawing-watch.ts", import.meta.url), { workerData: { parent, direct: process.ppid === parent } }).unref();
}

if (import.meta.main) {
  const say = process.send!.bind(process) as (word: Said) => void;
  process.on("disconnect", () => process.exit(0));
  const parent = Number(process.env.BORGO_PARENT_PID || 0);
  if (parentGone(parent, readParent(parent, process.ppid === parent))) process.exit(0);
  endWith(parent);
  // (a promise a component leaves to fail was reported when the page was drawn)
  process.on("unhandledRejection", () => {});
  let over = false;
  const here = drawingsHere(
    (why) => {
      if (!over && here.drawing()) say({ ended: why });
      over ||= here.drawing();
    },
    { owners: () => elementStack(react), place: (stack) => {
      const frame = parseStack(stack).map((one) => resolveFrame(process.cwd(), one)).find((one) => one.app);
      return frame && `${frame.file}:${frame.line}:${frame.column}${frame.fn ? ` (${frame.fn})` : ""}`;
    } },
  );
  let react: object = {};
  seal((what) => {
    if (!here.drawing() || over) return;
    over = true;
    say({ ended: `it uses ${what}` });
  });
  try {
    const { words, boot } = JSON.parse(process.argv[2]!);
    (await import("./ssr-string/switches")).holdEngine(words);
    const { serve } = await import("./server");
    react = await import("react");
    await serve({
      dev: true,
      boot,
      quiet: true,
      draws: {
        second: here.drawings,
        begin(render) {
          process.on("message", async (bytes: Uint8Array) => {
            const page = unpack(bytes);
            const drawn = await here.draw(page, () => render(page)).catch((error) => (say({ ended: `it cannot be drawn there (${String(error).slice(0, 200)})` }), null));
            if (drawn && !over) say({ drawn });
          });
          say({ ready: true });
        },
      },
    });
  } catch (error) {
    say({ off: `the app does not load in a process of its own (${String(error instanceof Error ? error.message : error).slice(0, 300)})` });
  }
}
