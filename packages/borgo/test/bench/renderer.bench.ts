// What a page costs each renderer, in-process and with nothing around it: the
// page modules of examples/tasks that take no props, rendered to a string by react-dom/server, by borgo's renderer, and by
// borgo's renderer from the module as the static-segment transform writes it.
// Not a test: run it by hand,
//
//   cd examples/tasks && NODE_ENV=production bun ../../packages/borgo/test/bench/renderer.bench.ts
//
// (from the app: its pages resolve react and borgo-framework from there) on a
// machine doing nothing else. Nine rounds, the three renderers interleaved in
// each; the median of the rounds is printed with their range, and the ratios
// are of medians. `--json` prints the rows as JSON.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-ignore javascript
import { createEngine } from "../../src/ssr-string/engine.js";
import { installStaticSegments } from "../../src/ssr-string/index";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../../src/ssr-string/instructions.generated.js";

if (process.env.NODE_ENV !== "production") throw new Error("NODE_ENV=production: the renderers are compared on react's production build");
const appRequire = createRequire(join(process.cwd(), "package.json"));
const React = appRequire("react") as typeof import("react");
const ReactDOM = appRequire("react-dom");
const { renderToReadableStream } = appRequire("react-dom/server") as typeof import("react-dom/server");
const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);

const repo = join(import.meta.dir, "..", "..", "..", "..");
const FILES = ["about", "attach", "booking", "gallery", "hydration", "islands", "live", "walk", "_404", "_500"].map((n) => join(repo, "examples", "tasks", "pages", n + ".tsx"));
const ROUNDS = 9;
const SLICE_MS = Number(process.env.BORGO_BENCH_SLICE_MS || 150);

type Page = { name: string; plain: React.ComponentType; transformed: React.ComponentType };
const h = React.createElement;
const silent = { onError: () => {} };
const viaReact = async (C: React.ComponentType) => new Response(await renderToReadableStream(h(C), silent)).text();
const viaEngine = async (C: React.ComponentType) => {
  const r = engine.renderToHtml(h(C), silent);
  if (typeof r === "string") return r;
  const { shell, rest } = await r;
  let out = shell;
  for await (const c of rest) out += c;
  return out;
};

// the modules as written first, then again through the transform: a query on the specifier is a module of its own
const plain: Record<string, React.ComponentType> = {};
for (const f of FILES) plain[f] = (await import(pathToFileURL(f).href)).default;
const off = installStaticSegments(React, ReactDOM, { root: repo, cache: false, miss: "now" });
if (off) throw new Error("the transform is off: " + off);
const pages: Page[] = [];
const left: string[] = [];
for (const f of FILES) {
  const name = f.slice(repo.length + 1).replace(/\\/g, "/");
  try {
    const transformed = (await import(pathToFileURL(f).href + "?static")).default as React.ComponentType;
    if (transformed === plain[f]) throw new Error("the module was not loaded a second time");
    const a = await viaReact(plain[f]!);
    const b = await viaEngine(plain[f]!);
    const c = await viaEngine(transformed);
    if (a !== b || a !== c) throw new Error("the three renderers do not write the same bytes");
    pages.push({ name, plain: plain[f]!, transformed });
  } catch (e) {
    left.push(`${name}: ${(e as Error).message.split("\n")[0]}`);
  }
}

async function rate(fn: () => Promise<string>): Promise<number> {
  let n = 0;
  const t0 = performance.now();
  let t = t0;
  while (t - t0 < SLICE_MS) {
    for (let i = 0; i < 20; i++) await fn();
    n += 20;
    t = performance.now();
  }
  return (n * 1000) / (t - t0);
}
const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { median: s[s.length >> 1]!, min: s[0]!, max: s[s.length - 1]! };
};

const rows: Array<{ page: string; bytes: number; react: ReturnType<typeof stat>; string: ReturnType<typeof stat>; static: ReturnType<typeof stat>; xString: number; xStatic: number }> = [];
for (const p of pages) {
  const fns = { react: () => viaReact(p.plain), string: () => viaEngine(p.plain), static: () => viaEngine(p.transformed) };
  for (const fn of Object.values(fns)) await rate(fn); // warm-up
  const got = { react: [] as number[], string: [] as number[], static: [] as number[] };
  for (let r = 0; r < ROUNDS; r++) for (const k of ["react", "string", "static"] as const) got[k].push(await rate(fns[k]));
  const s = { react: stat(got.react), string: stat(got.string), static: stat(got.static) };
  rows.push({ page: p.name, bytes: (await viaReact(p.plain)).length, ...s, xString: s.string.median / s.react.median, xStatic: s.static.median / s.react.median });
}
const med = (xs: number[]) => stat(xs).median;
const summary = { pages: rows.length, left, medianXString: med(rows.map((r) => r.xString)), medianXStatic: med(rows.map((r) => r.xStatic)), minXString: Math.min(...rows.map((r) => r.xString)), minXStatic: Math.min(...rows.map((r) => r.xStatic)) };
if (process.argv.includes("--json")) console.log(JSON.stringify({ rows, summary }));
else {
  const f = (s: ReturnType<typeof stat>) => `${Math.round(s.median)} (${Math.round(s.min)}-${Math.round(s.max)})`;
  console.log("renders per second, one thread: median of 9 rounds (min-max)");
  for (const r of rows) console.log(`${r.page.padEnd(36)} ${String(r.bytes).padStart(6)} B  react-dom ${f(r.react)}  string ${f(r.string)} x${r.xString.toFixed(2)}  +transform ${f(r.static)} x${r.xStatic.toFixed(2)}`);
  for (const l of left) console.log("left out: " + l);
  console.log(`median of the ratios over ${rows.length} pages: string x${summary.medianXString.toFixed(2)}, +transform x${summary.medianXStatic.toFixed(2)}; lowest x${summary.minXString.toFixed(2)} and x${summary.minXStatic.toFixed(2)}`);
}
process.exit(0);
