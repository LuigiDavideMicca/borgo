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
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
// @ts-ignore javascript, checked by test/ssr-string
import { createEngine } from "./engine.js";
// @ts-ignore javascript, written by scripts/extract-ssr-instructions.ts
import { RC_FN, RX_FN } from "./instructions.generated.js";
import { rendererSwitches } from "./switches";

type Init = { nonce?: string; onError: (error: unknown) => void };
export type Rendered = ReadableStream<Uint8Array> & { allReady?: Promise<unknown> };
type Render = (element: unknown, init: Init) => Promise<Rendered>;
export type StringSsr = ((element: unknown, init: Init, routeKey?: string) => Promise<Rendered>) & {
  // why the renderer is off for this process, null when it is on; decided by the first render
  state(): Promise<{ off: string | null; denied: Record<string, string> }>;
};

const encoder = new TextEncoder();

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
  options: { statsPrefix?: string; log?: (line: string) => void } = {},
): StringSsr {
  const log = options.log ?? ((line: string) => console.error(line));
  const denied = new Map<string, string>();
  const routes = new Map<string, { string: number; react: number }>();
  let off: string | null = null;
  let engine: any = null;
  let booted: Promise<void> | null = null;
  // one file per render process
  const statsFile = options.statsPrefix ? `${options.statsPrefix}.${process.pid}.json` : undefined;
  const writeStats = () => {
    if (!statsFile) return;
    try {
      writeFileSync(
        statsFile,
        JSON.stringify({ off, denied: Object.fromEntries(denied), segments: segmentTotals(), routes: Object.fromEntries(routes) }, null, 1),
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
    let why: string | null = null;
    try {
      engine = createEngine(React, ReactDOM, RC_FN, RX_FN);
      why = engine.internalsShapeOk();
    } catch (e) {
      why = "the renderer could not start: " + ((e as Error)?.message ?? String(e));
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
              // a boundary that fails: react's development build writes its message here, the production build does not
              h(React.Suspense, { fallback: "e" }, h(Fails)),
            ),
          );
        const silent = { onError: () => {} };
        const ours = engine.renderToHtml(tree(), silent);
        const theirs = await new Response(await renderToReadableStream(tree(), silent)).text();
        if (ours !== theirs) why = "its canary page differs from react-dom/server's";
      } catch (e) {
        why = "its canary page threw: " + ((e as Error)?.message ?? String(e));
      }
    }
    off = why;
    if (why && !quiet) log(`borgo: the string renderer is off for this process (${why}); pages render with react-dom/server`);
    writeStats();
  };
  const ready = () => (booted ??= boot());

  async function render(element: unknown, init: Init, routeKey?: string): Promise<Rendered> {
    await ready();
    if (off === null && !(routeKey !== undefined && denied.has(routeKey))) {
      try {
        const r = engine.renderToHtml(element, init);
        if (typeof r === "string") {
          count(routeKey, "string");
          const bytes = encoder.encode(r);
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(bytes);
              c.close();
            },
          });
          return Object.assign(body, { allReady: Promise.resolve() });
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
              done();
              c.close();
            } else c.enqueue(encoder.encode(step.value));
          },
          cancel() {
            rest.return();
            done();
          },
        });
        return Object.assign(body, { allReady });
      } catch (e) {
        if (!(e instanceof engine.Unsupported)) throw e;
        if (routeKey !== undefined) denied.set(routeKey, (e as { reason: string }).reason);
        if (statsFile) writeStats();
      }
    }
    count(routeKey, "react");
    return renderToReadableStream(element, init);
  }
  return Object.assign(render, {
    state: async () => {
      await ready();
      return { off, denied: Object.fromEntries(denied) };
    },
  });
}

// what server.ts renders a page with: the renderer the switches name, in front
// of react-dom/server
export function pageRenderer(React: typeof import("react"), ReactDOM: unknown, renderToReadableStream: Render): StringSsr | Render {
  const switches = rendererSwitches();
  if (switches.renderer !== "string") return renderToReadableStream;
  return createStringSsr(React, ReactDOM, renderToReadableStream, { statsPrefix: switches.statsPrefix });
}

type Segments = { files: number; changed: number; failed: number; ms: number; hostElements: number; staticElements: number; templatedElements: number };
const INSTALLED = Symbol.for("borgo.ssr.static-segments");
const segmentTotals = (): Segments | null => ((globalThis as any)[INSTALLED]?.totals as Segments | undefined) ?? null;

// The app's own .tsx/.jsx are loaded through the static-segment transform IN
// THE RENDER PROCESS ONLY: it imports pages from source, and the browser
// bundles are built elsewhere, from the untouched sources. Static host JSX
// becomes a string, partially static JSX a template; the original JSX stays in
// the module as what react-dom/server renders on a fallback. It must run before
// any page is imported: a module is loaded once. Returns why it is off, or null.
export function installStaticSegments(
  React: typeof import("react"),
  ReactDOM: unknown,
  options: { root?: string; log?: (line: string) => void; load?: () => { createTransform: (react: unknown, engine: unknown) => any } } = {},
): string | null {
  const g = globalThis as any;
  if (g[INSTALLED]) return g[INSTALLED].off as string | null;
  const log = options.log ?? ((line: string) => console.error(line));
  const totals: Segments = { files: 0, changed: 0, failed: 0, ms: 0, hostElements: 0, staticElements: 0, templatedElements: 0 };
  const state = (g[INSTALLED] = { totals, off: null as string | null });
  const giveUp = (why: string) => {
    state.off = why;
    if (!quiet) log(`borgo: the static-segment transform is off for this process (${why}); pages load as written`);
    return why;
  };
  let transform: (source: string, path: string, runtime: string) => { code: string; changed: boolean; stats: Segments };
  try {
    const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);
    const why = engine.internalsShapeOk() as string | null;
    if (why) return giveUp(why);
    // the parser is a native module (oxc-parser): a platform it has no build
    // for, or an install without optional dependencies, must not stop the server
    const load = options.load ?? (() => createRequire(import.meta.url)("./transform.js"));
    transform = load().createTransform(React, engine);
    transform("export const probe = () => <p>ok</p>;", "probe.tsx", "probe");
  } catch (e) {
    return giveUp("its parser could not be loaded: " + ((e as Error)?.message ?? String(e)).split("\n")[0]);
  }
  const runtime = join(import.meta.dir, "static-runtime.js").replace(/\\/g, "/");
  const root = (options.root ?? process.cwd()).replace(/\\/g, "/").toLowerCase().replace(/\/?$/, "/");
  Bun.plugin({
    name: "borgo-static-segments",
    setup(build) {
      build.onLoad({ filter: /\.(tsx|jsx)$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".tsx") ? "tsx" : "jsx";
        const path = args.path.replace(/\\/g, "/");
        if (!path.toLowerCase().startsWith(root) || path.includes("/node_modules/")) return { contents: source, loader };
        const t0 = performance.now();
        totals.files++;
        try {
          const r = transform(source, args.path, runtime);
          if (r.changed) totals.changed++;
          totals.hostElements += r.stats.hostElements;
          totals.staticElements += r.stats.staticElements;
          totals.templatedElements += r.stats.templatedElements;
          totals.ms += performance.now() - t0;
          return { contents: r.code, loader };
        } catch {
          // a file the transform cannot take is a file loaded as written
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
export function installRendererBeforePages(appRequire: (id: string) => any): void {
  if (!rendererSwitches().staticSegments) return;
  installStaticSegments(appRequire("react"), appRequire("react-dom"));
}
