// borgo's own renderer in front of react-dom/server. Three rules, in this order:
//
// 1. A boot check decides once per process whether the renderer is used at
//    all: the react of the app must be one of the versions the renderer was
//    compared with react-dom/server on, react's internals must have the shape
//    it reads, and a canary tree must come out the same bytes from both (which
//    also tells react's development build apart: it is not the one compared). Any
//    "no" leaves the renderer OFF for the process, says so once, and every page
//    renders with react-dom/server, as before.
// 2. A page that meets something the renderer does not implement is rendered
//    by react-dom/server, and its route is not tried again in this process.
// 3. The static-segment transform is optional on top: when its parser cannot
//    be loaded, or it throws on a file, that file is loaded as written.
//
// Nothing here can make a page fail that react-dom/server would have rendered.
//
// And nothing here is paid by a boot: this module is small, and the renderer
// (./engine.js), its boot check and the transform's parser are loaded when they
// are first needed. The server listens and answers at once; the first pages are
// rendered by react-dom/server - the same bytes, which is what the boot check
// is there to establish - while the renderer loads behind them, in steps that
// let requests through. What the transform made of a file is kept in
// .borgo/ssr-segments.json, so that a restart parses nothing.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
// @ts-ignore javascript
import { pinReason } from "./pinned.js";
import { rendererSwitches } from "./switches";

// the renderer, when somebody needs it: ./engine.js is the one large module here
type Engine = any;
const loadEngine = async (React: unknown, ReactDOM: unknown): Promise<Engine> => {
  // @ts-ignore javascript, checked by test/ssr-string
  const { createEngine } = await import("./engine.js");
  // @ts-ignore javascript, written by scripts/extract-ssr-instructions.ts
  const { RC_FN, RX_FN } = await import("./instructions.generated.js");
  return createEngine(React, ReactDOM, RC_FN, RX_FN);
};
// lets what is waiting (a request, a response being written) go first
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// layers: how the renderer is told that a page is server components with client roots in it (engine.js)
// noClient: the page sends no client code that could render a part of it (hydrate = false)
// complete: nothing of it is sent before it is all there, so a part that waits is waited for
// onRefused: the renderer met something it does not take after the shell had been sent, and says so at that moment
// handBack: asked when the page is react-dom/server's and not the renderer's - it is still loading, it is off, the
//   route is denied, or it has just refused this page. What it returns is rendered in place of the element, and
//   the bytes go through its `body`: how a page whose layers are more than a way of writing the same bytes (the
//   "use client" boundaries of a server page, boundaries-react.ts) is the same page under react-dom/server
export type HandBack = "loading" | "off" | "denied" | "refused";
type Init = {
  nonce?: string;
  onError: (error: unknown) => void;
  layers?: { ref: (type: unknown) => string | undefined; plain: true };
  noClient?: boolean;
  complete?: boolean;
  identifierPrefix?: string;
  onRefused?: (reason: string) => void;
  handBack?: (why: HandBack) => { element: unknown; body: (rendered: Rendered) => Rendered } | undefined;
};
// A route the renderer handed back. Not for ever: what it refused may have come from the data of one request, so
// the route is react-dom/server's for a while and is then tried again - 30 seconds after a first refusal, twice
// as long after each one that follows, an hour at most. A refusal met after the shell cost a visitor a part
// rendered by the browser, and waits ten minutes before its first new try. The wait grows with the refusals that
// follow one another (streak; slow: one of them was after the shell): once the route is tried again and the
// renderer renders it, they start over - or one request an hour with the data that is refused would keep a
// healthy route with react-dom/server for good. times and late count for the life of the process.
export type Refusal = { reason: string; code: string; times: number; late: number; streak: number; slow: boolean; retryAt: number };
const RETRY_FIRST = 30_000;
const RETRY_LATE = 600_000;
const RETRY_MOST = 3_600_000;
export type Rendered = ReadableStream<Uint8Array> & { allReady?: Promise<unknown> };
type Render = (element: unknown, init: Init) => Promise<Rendered>;
export type StringSsr = ((element: unknown, init: Init, routeKey?: string) => Promise<Rendered>) & {
  // why the renderer is off for this process, null when it is on. Loads the renderer and runs its boot check
  // when the first render has not started them yet, and waits for both
  // denied: the routes that are react-dom/server's right now, and why; refusals: every route that was ever handed
  // back by this process, how often, and when it is tried again
  state(): Promise<{ off: string | null; denied: Record<string, string>; refusals: Record<string, Refusal> }>;
  // the renderer itself once it is loaded, for what is not a document (navigation-server.ts): null where it is off for this process
  loaded(): Promise<Engine | null>;
  // true while the renderer is in the server layer of a page whose islands are roots of their own: <Island> asks
  scoping(): boolean;
  inClient(): boolean;
  // the renderer itself, for what is drawn apart from a page (keep-server.ts); null while it loads and where it is off
  engine(): Engine | null;
  // something the framework saw on a route, counted for BORGO_SSR_STATS
  note(routeKey: string, what: "undrawn" | "handedBack"): void;
};

const encoder = new TextEncoder();
const SERVER_CACHE = Symbol.for("borgo.ssr.cache");

// the render processes beside the first (BORGO_RENDER_PROCESSES above 1) say
// nothing of their own: what a boot prints is the first's to print
let quiet = false;
export function quietRenderer(): void {
  quiet = true;
}

export function createStringSsr(
  React: typeof import("react"),
  ReactDOM: unknown,
  renderToReadableStream: Render,
  options: { statsPrefix?: string; waits?: () => boolean; log?: (line: string) => void; now?: () => number } = {},
): StringSsr {
  const log = options.log ?? ((line: string) => console.error(line));
  const now = options.now ?? Date.now;
  const refusals = new Map<string, Refusal>();
  const said = new Set<string>();
  const isDenied = (key: string): boolean => {
    const r = refusals.get(key);
    return r !== undefined && now() < r.retryAt;
  };
  const deniedNow = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [key, r] of refusals) if (now() < r.retryAt) out[key] = r.reason;
    return out;
  };
  // late: met after the shell of a response had been sent
  const refuse = (key: string | undefined, reason: string, late: boolean) => {
    if (key === undefined) return;
    const code = late ? "BORGO_E4203" : "BORGO_E4202";
    let r = refusals.get(key);
    // The route is handed back already: this is a request that was on its way when it was. The requests of one
    // moment meet the same thing together, and counted one by one a single burst would reach the longest wait.
    if (r !== undefined && now() < r.retryAt) return;
    if (!r) refusals.set(key, (r = { reason, code, times: 0, late: 0, streak: 0, slow: false, retryAt: 0 }));
    r.reason = reason;
    r.code = code;
    r.times++;
    r.streak++;
    if (late) r.late++, (r.slow = true);
    const wait = Math.min((r.slow ? RETRY_LATE : RETRY_FIRST) * 2 ** Math.min(r.streak - 1, 12), RETRY_MOST);
    r.retryAt = now() + wait;
    // once per route and cause, however often it comes back
    const line = key + "\n" + reason;
    if (!said.has(line) && said.size < 2048) {
      said.add(line);
      if (!quiet) {
        log(
          late
            ? `borgo: pages/${key}: the renderer met ${reason} after the first bytes were sent; the browser renders that part, and the page is react-dom/server's for the next ${Math.round(wait / 60_000)} min [BORGO_E4203]`
            : `borgo: pages/${key} is rendered by react-dom/server: the renderer does not take ${reason} (tried again in ${Math.round(wait / 1000)} s) [BORGO_E4202]`,
        );
      }
    }
    if (statsFile) writeStats();
  };
  // the renderer rendered a page of the route, whole. If the route had been handed back and this was its new try,
  // the refusals in a row start over. (A page that was already on its way when the route was handed back says
  // nothing about what was refused: while the route is denied, nothing changes.)
  const rendered = (key: string | undefined) => {
    if (key === undefined || refusals.size === 0) return;
    const r = refusals.get(key);
    if (r === undefined || r.streak === 0 || now() < r.retryAt) return;
    r.streak = 0;
    r.slow = false;
    if (statsFile) writeStats();
  };
  // undrawn: boundaries of the route that left server children undrawn (they were sent hidden)
  // handedBack: renders of the route react-dom/server made through handBack (a page with boundaries)
  const routes = new Map<string, { string: number; react: number; undrawn?: number; handedBack?: number }>();
  let off: string | null = null;
  let engine: Engine = null;
  let booted: Promise<void> | null = null;
  // the boot check is done, and `off` says what it found
  let decided = false;
  // pages react-dom/server rendered while the renderer was loading
  let warming = 0;
  let ready: { at: number; ms: number } | null = null;
  // one file per render process
  const statsFile = options.statsPrefix ? `${options.statsPrefix}.${process.pid}.json` : undefined;
  const writeStats = () => {
    if (!statsFile) return;
    try {
      writeFileSync(
        statsFile,
        JSON.stringify({ off, ready, warming, denied: deniedNow(), refusals: Object.fromEntries(refusals), segments: segmentTotals(), routes: Object.fromEntries(routes) }, null, 1),
      );
    } catch {}
  };
  const count = (key: string | undefined, which: "string" | "react") => {
    if (!statsFile) return;
    const k = key ?? "(no route)";
    let r = routes.get(k);
    const fresh = !r;
    if (!r) routes.set(k, (r = { string: 0, react: 0 }));
    r[which]++;
    // the first time, every fallback, and at powers of two
    if (fresh || which === "react" || (r[which] & (r[which] - 1)) === 0) writeStats();
  };
  const boot = async () => {
    const t0 = performance.now();
    // the cheap "no" first: a react it was not compared on does not load the renderer at all
    let why: string | null = pinReason(React.version);
    if (!why) {
      try {
        engine = await loadEngine(React, ReactDOM);
        await breathe();
        why = engine.internalsShapeOk();
      } catch (e) {
        why = "the renderer could not start: " + ((e as Error)?.message ?? String(e));
      }
    }
    if (!why) {
      try {
        const h = React.createElement;
        const Ctx = React.createContext("d");
        const Canary = () => {
          const id = React.useId();
          const [s] = React.useState(() => 2);
          const m = React.useMemo(() => s * 2, [s]);
          const c = React.useContext(Ctx);
          const x = React.useSyncExternalStore(
            () => () => {},
            () => 1,
            () => 1,
          );
          React.useEffect(() => {}, []);
          return h("p", { id, className: "a&b", style: { marginTop: 2 } }, "t", s, m, c, x);
        };
        const Fails = (): never => {
          throw new Error("canary");
        };
        const tree = () =>
          h(
            Ctx,
            { value: "v<" },
            h(
              "div",
              null,
              [h(Canary, { key: 1 }), h(Canary, { key: 2 })],
              h(React.Suspense, { fallback: "f" }, h("input", { defaultValue: '"', disabled: true })),
              // a boundary that fails: react's development build writes its message here, the production build does not, and the renderer as they do
              h(React.Suspense, { fallback: "e" }, h(Fails)),
            ),
          );
        const silent = { onError: () => {} };
        const ours = engine.renderToHtml(tree(), silent);
        const theirs = await new Response(await renderToReadableStream(tree(), silent)).text();
        // (React's development build writes the stacks of the error too, which are of whoever called the component)
        const said = (html: string) => html.replace(/ data-c?stck="[^"]*"/g, "");
        if (said(ours) !== said(theirs)) why = "its canary page differs from react-dom/server's";
      } catch (e) {
        why = "its canary page threw: " + ((e as Error)?.message ?? String(e));
      }
    }
    off = why;
    decided = true;
    if (!why) {
      // borgo's cache() (index.ts) answers once per request from here on. If a module already made a cached
      // function, the renderer is told now, so that it follows a request across an await from its first page
      const g = globalThis as { [SERVER_CACHE]?: { used: boolean; wrap: unknown } };
      const slot = (g[SERVER_CACHE] ??= { used: false, wrap: null });
      slot.wrap = engine.cache;
      if (slot.used) engine.cache(() => {});
    }
    ready = { at: Date.now(), ms: Math.round((performance.now() - t0) * 10) / 10 };
    if (why && !quiet) log(`borgo: the string renderer is off for this process (${why}); pages render with react-dom/server [BORGO_E4201]`);
    writeStats();
  };
  // The first render starts the boot and does not wait for it: that page, and the ones that arrive while the
  // renderer loads, are react-dom/server's. A timer, so that the page being answered goes out first.
  // (options.waits: where a page is not one of many, it waits, and none is another renderer's than the rest)
  const warm = () => {
    booted ??= new Promise<void>((resolve) => setTimeout(() => void boot().then(resolve), 1));
  };

  const note = (key: string, what: "undrawn" | "handedBack") => {
    if (!statsFile) return;
    let r = routes.get(key);
    if (!r) routes.set(key, (r = { string: 0, react: 0 }));
    const n = (r[what] = (r[what] ?? 0) + 1);
    if ((n & (n - 1)) === 0) writeStats();
  };
  const byReact = async (element: unknown, init: Init, why: HandBack, routeKey: string | undefined): Promise<Rendered> => {
    const made = init.handBack?.(why);
    if (!made) return renderToReadableStream(element, init);
    note(routeKey ?? "(no route)", "handedBack");
    // (identifierPrefix "b": the prefix the browser hydrates a page with boundaries under, boundary-runtime.js)
    return made.body(await renderToReadableStream(made.element, { ...init, identifierPrefix: "b" }));
  };
  async function render(element: unknown, init: Init, routeKey?: string): Promise<Rendered> {
    if (!decided && options.waits?.()) await (booted ??= boot());
    if (!decided) {
      warm();
      warming++;
      return byReact(element, init, "loading", routeKey);
    }
    let why: HandBack = off === null ? "denied" : "off";
    if (off === null && !(routeKey !== undefined && refusals.size !== 0 && isDenied(routeKey))) {
      try {
        // a refusal after the shell hands the route back when it happens: the response it happened in may stay
        // open for seconds, and every request of the route until then would lose the same part to the browser
        const r = engine.renderToHtml(element, routeKey === undefined ? init : { ...init, onRefused: (reason: string) => refuse(routeKey, reason, true) });
        if (typeof r === "string") {
          count(routeKey, "string");
          rendered(routeKey);
          const bytes = encoder.encode(r);
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(bytes);
              c.close();
            },
          });
          return Object.assign(body, { allReady: Promise.resolve(), own: () => true });
        }
        const { shell, rest } = await r;
        count(routeKey, "string");
        let done!: () => void;
        const allReady = new Promise<void>((res) => (done = res));
        let first = true;
        const body = new ReadableStream<Uint8Array>({
          async pull(c) {
            if (first) {
              first = false;
              c.enqueue(encoder.encode(shell));
              return;
            }
            const step = await rest.next();
            if (step.done) {
              // (when something was refused after the shell, this response left that part to the browser, and
              // onRefused has handed the route back)
              if (rest.refused === undefined) rendered(routeKey);
              done();
              c.close();
            } else c.enqueue(encoder.encode(step.value));
          },
          cancel() {
            rest.return();
            done();
          },
        });
        // (own: drawn here from its first part to its last. borgo dev draws such a page a second time: second-drawing.ts)
        return Object.assign(body, { allReady, own: () => rest.refused === undefined });
      } catch (e) {
        if (!(e instanceof engine.Unsupported)) throw e;
        refuse(routeKey, (e as { reason: string }).reason, false);
        why = "refused";
      }
    }
    count(routeKey, "react");
    return byReact(element, init, why, routeKey);
  }
  return Object.assign(render, {
    state: async () => {
      await (booted ??= boot());
      return { off, denied: deniedNow(), refusals: Object.fromEntries(refusals) };
    },
    loaded: async () => {
      await (booted ??= boot());
      return off === null ? engine : null;
    },
    scoping: () => decided && off === null && engine.scoping() === true,
    inClient: () => decided && off === null && engine.inClient() === true,
    engine: () => (decided && off === null ? engine : null),
    note,
  });
}

// what server.ts renders a page with: the renderer the switches name, in front
// of react-dom/server
export function pageRenderer(React: typeof import("react"), ReactDOM: unknown, renderToReadableStream: Render): StringSsr | Render {
  const switches = rendererSwitches();
  if (switches.renderer !== "string") return renderToReadableStream;
  return createStringSsr(React, ReactDOM, renderToReadableStream, { statsPrefix: switches.statsPrefix, waits: () => rendererSwitches().waits });
}

// later: files loaded as written because their transform was not in the cache yet
type Segments = { files: number; changed: number; cached: number; later: number; failed: number; ms: number; hostElements: number; staticElements: number; templatedElements: number };
type Transformed = { code: string; changed: boolean; stats: { hostElements: number; staticElements: number; templatedElements: number } };
// (the last three: ssr-string/transform.js, and navigation-build.ts for the last)
type Transform = (source: string, path: string, runtime: string, ...more: [] | [null, null, { nav: true }]) => Transformed & { nav?: unknown };
const INSTALLED = Symbol.for("borgo.ssr.static-segments");
const segmentTotals = (): Segments | null => ((globalThis as any)[INSTALLED]?.totals as Segments | undefined) ?? null;

// What the transform made of each file, kept from one boot to the next: <root>/.borgo/ssr-segments.json. An entry is
// used when the file's content has the hash it was made from, and the whole file when it was written by this
// transform, this renderer (the strings in it are the renderer's), this react and this install path - anything else
// and the file is parsed again. It is code the render process runs, in the directory that already holds the code
// the render process runs (the build's output).
type SegmentCache = { key: string; files: Record<string, [hash: string, changed: 0 | 1, host: number, st: number, tp: number, code: string]> };
const here = import.meta.dir;
// The parser's version, read from its package.json without loading it (it is a native module, and a warm boot never
// needs it). A parser that cannot be found is a key of its own.
function parserVersion(): string {
  try {
    return String((JSON.parse(readFileSync(Bun.resolveSync("oxc-parser/package.json", here), "utf8")) as { version?: unknown }).version);
  } catch {
    return "none";
  }
}
// exported for its test
export function segmentCacheKey(React: { version: string }, runtime: string): string {
  let made = "";
  for (const file of ["transform.js", "engine.js", "drawing.js", "static-runtime.js"]) made += Bun.hash(readFileSync(join(here, file))).toString(36) + ".";
  // what a file's transform depends on besides the file: the code above, react, the parser that read it (another
  // version may read the same source into another tree), and the runtime that will run what was written
  return `2.${made}${React.version}.oxc-${parserVersion()}.bun-${Bun.version}.${runtime}`;
}

const segmentCachePath = (root: string) => join(root, ".borgo", "ssr-segments.json");
type Entry = SegmentCache["files"][string];
function openSegmentCache(React: { version: string }, runtime: string, file: string | null) {
  let cache: SegmentCache = { key: "", files: {} };
  if (file) {
    try {
      cache.key = segmentCacheKey(React, runtime);
      const read = JSON.parse(readFileSync(file, "utf8")) as SegmentCache;
      if (read.key === cache.key && read.files && typeof read.files === "object") cache = read;
    } catch {}
  }
  // windows names a file in more than one case
  const name = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
  let writing: ReturnType<typeof setTimeout> | null = null;
  const write = () => {
    if (writing !== null) clearTimeout(writing);
    writing = null;
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(cache));
      renameSync(tmp, file);
    } catch {
      // a directory that cannot be written (a read-only image): the next boot parses again
    }
  };
  return {
    get(path: string, hash: string): Entry | null {
      const hit = cache.files[name(path)];
      return hit && hit[0] === hash ? hit : null;
    },
    set(path: string, hash: string, r: Transformed) {
      if (!file) return;
      cache.files[name(path)] = [hash, r.changed ? 1 : 0, r.stats.hostElements, r.stats.staticElements, r.stats.templatedElements, r.code];
      // a moment after the last file of a burst, and never what keeps a process alive
      if (writing === null) (writing = setTimeout(write, 50)).unref?.();
    },
    write,
  };
}
// the transform over the app's react, or why there is none; throws when the parser cannot be loaded
export async function makeTransform(React: unknown, ReactDOM: unknown, load?: () => { createTransform: (react: unknown, engine: unknown) => any }): Promise<Transform | string> {
  const engine = await loadEngine(React, ReactDOM);
  const why = engine.internalsShapeOk() as string | null;
  if (why) return why;
  // @ts-ignore javascript, checked by test/ssr-string
  const mod = load ? load() : await import("./transform.js");
  const t = mod.createTransform(React, engine) as Transform;
  t("export const probe = () => <p>ok</p>;", "probe.tsx", "probe");
  return t;
}

// `borgo build` leaves the cache full, so that the first boot of what it built - in an image, where no boot
// before it has written one - parses nothing either. The files are the ones a boot would be asked for: the
// .tsx/.jsx under the app's root, outside node_modules, dist and dot directories other than .borgo. Never fails a build.
export async function prewarmStaticSegments(appRequire: (id: string) => any, root = process.cwd(), env: Record<string, string | undefined> = process.env): Promise<{ files: number; parsed: number; ms: number } | null> {
  if (!rendererSwitches(env).prewarm) return null;
  const t0 = performance.now();
  try {
    const React = appRequire("react");
    if (pinReason(React.version)) return null;
    const runtime = join(here, "static-runtime.js").replace(/\\/g, "/");
    const cache = openSegmentCache(React, runtime, segmentCachePath(root));
    const { readdirSync } = await import("node:fs");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        // .borgo holds the route manifest, a .tsx a boot loads; no other dot directory is the app's
        if (e.name === "node_modules" || e.name === "dist" || (e.name.startsWith(".") && e.name !== ".borgo") || (dir.endsWith(".borgo") && e.name === "cache")) continue;
        const path = join(dir, e.name);
        if (e.isDirectory()) walk(path);
        else if (/\.(tsx|jsx)$/.test(e.name)) files.push(path);
      }
    };
    walk(root);
    let transform: Transform | string | null = null;
    let parsed = 0;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const hash = Bun.hash(source).toString(36);
      const path = file.replace(/\\/g, "/");
      if (cache.get(path, hash)) continue;
      transform ??= await makeTransform(React, appRequire("react-dom"));
      if (typeof transform === "string") return null;
      try {
        cache.set(path, hash, transform(source, file, runtime));
        parsed++;
      } catch {}
    }
    cache.write();
    return { files: files.length, parsed, ms: Math.round(performance.now() - t0) };
  } catch {
    return null;
  }
}

// The app's own .tsx/.jsx are loaded through the static-segment transform IN
// THE RENDER PROCESS ONLY: it imports pages from source, and the browser
// bundles are built elsewhere, from the untouched sources. Static host JSX
// becomes a string, partially static JSX a template; the original JSX stays in
// the module as what react-dom/server renders on a fallback. It must run before
// any page is imported: a module is loaded once. Returns why it is off, or null.
// A boot pays for none of it. A file whose transform is in the cache
// (.borgo/ssr-segments.json, which `borgo build` leaves full) is loaded from
// there; one that is not is loaded AS WRITTEN - the renderer renders it all the
// same, without the segments - and transformed a moment after the boot, so that
// the next boot finds it. The parser is loaded by that first transform: when it
// cannot be, that is said then, once, and files keep loading as written.
export function installStaticSegments(
  React: typeof import("react"),
  ReactDOM: unknown,
  options: {
    root?: string;
    log?: (line: string) => void;
    load?: () => { createTransform: (react: unknown, engine: unknown) => any };
    cache?: string | false;
    // a file that is not in the cache: "later" (borgo start) loads it as written and transforms it after the
    // boot, for the next one; "now" transforms it in the load, which is what a boot must not pay for
    miss?: "later" | "now";
    // how long after the first such file the transform runs; the boot is over by then
    laterMs?: number;
  } = {},
): string | null {
  const g = globalThis as any;
  if (g[INSTALLED]) return g[INSTALLED].off as string | null;
  const log = options.log ?? ((line: string) => console.error(line));
  const totals: Segments = { files: 0, changed: 0, cached: 0, later: 0, failed: 0, ms: 0, hostElements: 0, staticElements: 0, templatedElements: 0 };
  const state = (g[INSTALLED] = { totals, off: null as string | null, filled: () => Promise.resolve() });
  const giveUp = (why: string) => {
    state.off = why;
    if (!quiet) log(`borgo: the static-segment transform is off for this process (${why}); pages load as written [BORGO_E4204]`);
    return why;
  };
  // a react the renderer was not compared on: its pages are react-dom/server's, which has no use for segments
  const unpinned = pinReason(React.version) as string | null;
  if (unpinned) return giveUp(unpinned);
  const runtime = join(here, "static-runtime.js").replace(/\\/g, "/");
  const rootDir = options.root ?? process.cwd();
  const root = rootDir.replace(/\\/g, "/").toLowerCase().replace(/\/?$/, "/");

  const cache = openSegmentCache(React, runtime, options.cache === false ? null : (options.cache ?? segmentCachePath(rootDir)));

  // the parser is a native module (oxc-parser): a platform it has no build
  // for, or an install without optional dependencies, must not stop the server
  let transform: Promise<Transform | null> | null = null;
  const loadTransform = async (): Promise<Transform | null> => {
    try {
      const made = await makeTransform(React, ReactDOM, options.load);
      return typeof made === "string" ? (giveUp(made), null) : made;
    } catch (e) {
      return giveUp("its parser could not be loaded: " + ((e as Error)?.message ?? String(e)).split("\n")[0]), null;
    }
  };
  const later = (options.miss ?? "later") === "later";
  const missed: { file: string; path: string; source: string; hash: string }[] = [];
  let filling: ReturnType<typeof setTimeout> | null = null;
  // after the boot: the files that were loaded as written, into the cache, a few at a time
  const fill = async () => {
    const t = await (transform ??= loadTransform());
    while (t !== null && missed.length) {
      for (const m of missed.splice(0, 8)) {
        try {
          cache.set(m.path, m.hash, t(m.source, m.file, runtime));
        } catch {
          totals.failed++;
        }
      }
      await breathe();
    }
    missed.length = 0;
    filling = null;
  };
  state.filled = () => (filling === null ? Promise.resolve() : new Promise<void>((resolve) => { const again = () => (filling === null && missed.length === 0 ? resolve() : setTimeout(again, 20)); again(); }));
  Bun.plugin({
    name: "borgo-static-segments",
    setup(build) {
      build.onLoad({ filter: /\.(tsx|jsx)$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".tsx") ? "tsx" : "jsx";
        const path = args.path.replace(/\\/g, "/");
        if (state.off !== null || !path.toLowerCase().startsWith(root) || path.includes("/node_modules/")) return { contents: source, loader };
        const t0 = performance.now();
        const hash = Bun.hash(source).toString(36);
        const add = (changed: unknown, host: number, st: number, tp: number) => {
          totals.files++;
          if (changed) totals.changed++;
          totals.hostElements += host;
          totals.staticElements += st;
          totals.templatedElements += tp;
          totals.ms += performance.now() - t0;
        };
        const hit = cache.get(path, hash);
        if (hit) {
          totals.cached++;
          add(hit[1], hit[2], hit[3], hit[4]);
          return { contents: hit[5], loader };
        }
        if (later) {
          totals.files++;
          totals.later++;
          missed.push({ file: args.path, path, source, hash });
          if (filling === null) (filling = setTimeout(fill, options.laterMs ?? 1500)).unref?.();
          return { contents: source, loader };
        }
        const t = await (transform ??= loadTransform());
        if (t === null) return { contents: source, loader };
        try {
          const r = t(source, args.path, runtime);
          add(r.changed, r.stats.hostElements, r.stats.staticElements, r.stats.templatedElements);
          cache.set(path, hash, r);
          return { contents: r.code, loader };
        } catch {
          // a file the transform cannot take is a file loaded as written
          totals.files++;
          totals.failed++;
          return { contents: source, loader };
        }
      });
    },
  });
  return null;
}

// for `borgo start` and its render processes, before the route manifest (and
// with it every page) is imported
export async function installRendererBeforePages(appRequire: (id: string) => any): Promise<void> {
  // (first: what it does not know goes on to the next)
  if (rendererSwitches().navigation) (await import("../navigation-modules")).installNavigationModules(appRequire);
  if (!rendererSwitches().staticSegments) return;
  installStaticSegments(appRequire("react"), appRequire("react-dom"));
}
