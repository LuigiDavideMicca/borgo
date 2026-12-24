// Program of boot.test.ts: the three ways the renderer steps aside. One mode per process, because the
// static-segment transform installs itself once per process.
import { mkdirSync, writeFileSync } from "node:fs";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr, installStaticSegments, prewarmStaticSegments } from "../../../src/ssr-string/index";
import { GEN, report } from "../engine";

const h = React.createElement;
const page = () => h("main", null, h("h1", { className: "a" }, "Title ", 1), h("p", null, "text"));
const hoists = () => h("div", null, h("title", null, "hoisted"), "body");
const fizz = renderToReadableStream as never;
const text = async (r: Promise<ReadableStream<Uint8Array>>) => new Response(await r).text();
const silent = { onError: () => {} };
const mode = process.argv[2];

if (mode === "pinned") {
  const lines: string[] = [];
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  await ssr.state();
  const ours = await text(ssr(page(), silent, "a.tsx"));
  const theirs = await text(renderToReadableStream(page(), silent));
  const fellBack = await text(ssr(hoists(), silent, "b.tsx"));
  const fellBackTheirs = await text(renderToReadableStream(hoists(), silent));
  // @ts-ignore javascript
  const { createEngine } = await import("../../../src/ssr-string/engine.js");
  const pinned: string[] = createEngine(React, ReactDOM, "", "").PINNED_REACT;
  report({ react: React.version, pinned: pinned.includes(React.version), state: await ssr.state(), same: ours === theirs, fellBackSame: fellBack === fellBackTheirs, lines });
}
if (mode === "unpinned") {
  // the react of an app that moved ahead of the versions the renderer was compared on
  const lines: string[] = [];
  const ssr = createStringSsr({ ...React, version: "19.99.0" } as never, ReactDOM, fizz, { log: (l) => lines.push(l) });
  const outs: string[] = [];
  for (let i = 0; i < 3; i++) outs.push(await text(ssr(page(), silent, "a.tsx")));
  const theirs = await text(renderToReadableStream(page(), silent));
  report({ state: await ssr.state(), same: outs.every((o) => o === theirs), lines });
}
if (mode === "canary") {
  // a react-dom/server that writes something else for the canary page: the renderer must not be trusted
  const lines: string[] = [];
  let calls = 0;
  const other = (async (el: never, init: never) => {
    if (calls++ === 0) return new Response("<div>not what the renderer writes</div>").body!;
    return renderToReadableStream(el, init);
  }) as never;
  const ssr = createStringSsr(React, ReactDOM, other, { log: (l) => lines.push(l) });
  await ssr.state();
  const ours = await text(ssr(page(), silent, "a.tsx"));
  report({ state: await ssr.state(), same: ours === (await text(renderToReadableStream(page(), silent))), lines });
}
if (mode === "no-parser") {
  // the native parser is not there (a platform without a build of it, an install without optional dependencies)
  const lines: string[] = [];
  const load = () => {
    throw new Error("Cannot find native binding. npm has a bug related to optional dependencies");
  };
  // nothing is loaded, so nothing is known, until a file needs the parser
  const before = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load, root: GEN, cache: false, miss: "now" });
  mkdirSync(GEN, { recursive: true });
  writeFileSync(GEN + "no-parser.tsx", "export const El = () => <p>as written</p>;\n");
  writeFileSync(GEN + "no-parser-2.tsx", "export const El = () => <p>as written too</p>;\n");
  const mod = await import(GEN + "no-parser.tsx");
  const first = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load });
  const mod2 = await import(GEN + "no-parser-2.tsx");
  const second = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load });
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  const state = await ssr.state();
  report({ before, first, second, lines, html: await text(ssr(h(mod.El), silent)), html2: await text(ssr(h(mod2.El), silent)), state });
}
if (mode === "bad-file") {
  // the transform throws on one file: that file loads as written, the others are transformed
  const lines: string[] = [];
  // @ts-ignore javascript
  const real = await import("../../../src/ssr-string/transform.js");
  const load = () => ({
    createTransform: (react: unknown, engine: unknown) => {
      const t = real.createTransform(react, engine);
      return (source: string, path: string, runtime: string) => {
        if (source.includes("TRIPWIRE")) throw new Error("the transform gave way");
        return t(source, path, runtime);
      };
    },
  });
  const off = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load, root: GEN, cache: false, miss: "now" });
  mkdirSync(GEN, { recursive: true });
  writeFileSync(GEN + "bad-file-a.tsx", "export const El = () => <p>TRIPWIRE</p>;\n");
  writeFileSync(GEN + "bad-file-b.tsx", "export const El = () => <p>fine</p>;\n");
  const a = await import(GEN + "bad-file-a.tsx");
  const b = await import(GEN + "bad-file-b.tsx");
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  await ssr.state();
  report({
    off,
    lines,
    a: await text(ssr(h(a.El), silent)),
    b: await text(ssr(h(b.El), silent)),
    aIsElement: typeof a.El().type === "string",
    bIsSegment: typeof b.El().type === "function",
  });
}
if (mode === "warming") {
  // A boot does not wait for the renderer: the pages asked for before its boot check is done are
  // react-dom/server's, and the same bytes. `calls` counts what react-dom/server was asked for.
  const lines: string[] = [];
  let calls = 0;
  const counted = ((el: never, init: never) => (calls++, renderToReadableStream(el, init))) as never;
  const statsPrefix = GEN + "warming-stats";
  mkdirSync(GEN, { recursive: true });
  const ssr = createStringSsr(React, ReactDOM, counted, { log: (l) => lines.push(l), statsPrefix });
  const theirs = await text(renderToReadableStream(page(), silent));
  const t0 = performance.now();
  const first = await text(ssr(page(), silent, "a.tsx"));
  const firstMs = performance.now() - t0;
  const callsAfterFirst = calls;
  const second = await text(ssr(page(), silent, "a.tsx"));
  const callsWhileWarming = calls;
  await ssr.state(); // waits for the boot the first render started
  const callsAfterBoot = calls; // + the canary
  const third = await text(ssr(page(), silent, "a.tsx"));
  const { readFileSync } = await import("node:fs");
  const stats = JSON.parse(readFileSync(`${statsPrefix}.${process.pid}.json`, "utf8"));
  report({ firstMs, same: [first, second, third].every((x) => x === theirs), callsAfterFirst, callsWhileWarming, callsAfterBoot, callsAfterThird: calls, stats, lines });
}
if (mode === "cache-write" || mode === "cache-read") {
  // what the transform made of a file is kept: the second process parses nothing, and loads no parser
  const lines: string[] = [];
  const dir = GEN + "cache/";
  mkdirSync(dir, { recursive: true });
  if (mode === "cache-write") {
    writeFileSync(dir + "kept.tsx", "export const El = ({ n }: { n: number }) => <p className=\"k\">kept {n}<b>static</b></p>;\n");
    writeFileSync(dir + "edited.tsx", "export const El = () => <p>before the edit</p>;\n");
  } else writeFileSync(dir + "edited.tsx", "export const El = () => <p>after the edit</p>;\n");
  let loads = 0;
  // @ts-ignore javascript
  const real = await import("../../../src/ssr-string/transform.js");
  const load = () => (loads++, real);
  const off = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load, root: dir, cache: process.argv[3], miss: process.argv[4] === "later" ? "later" : "now", laterMs: 30 });
  const kept = await import(dir + "kept.tsx");
  const loadsAfterKept = loads;
  const edited = await import(dir + "edited.tsx");
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  await ssr.state();
  const loadsAtRender = loads;
  const keptAtRender = typeof kept.El({ n: 3 }).type;
  await (globalThis as any)[Symbol.for("borgo.ssr.static-segments")].filled(); // "later": the files loaded as written are transformed now
  await new Promise((r) => setTimeout(r, 150)); // the cache is written a moment after the last file
  const totals = (globalThis as any)[Symbol.for("borgo.ssr.static-segments")].totals;
  report({ off, lines, loadsAfterKept, loadsAtRender, keptAtRender, loads, totals, kept: await text(ssr(h(kept.El, { n: 3 }), silent)), edited: await text(ssr(h(edited.El), silent)), keptIsSegment: typeof kept.El({ n: 3 }).type === "function" });
}
if (mode === "prewarm") {
  // what `borgo build` does: the cache is full before any boot, and the boot after it parses nothing
  const dir = GEN + "prewarm/";
  mkdirSync(dir + "app/deep", { recursive: true });
  mkdirSync(dir + "node_modules/x", { recursive: true });
  writeFileSync(dir + "app/page.tsx", "export const El = () => <main><h1>built</h1></main>;\n");
  writeFileSync(dir + "app/deep/other.jsx", "export const El = () => <p>other</p>;\n");
  writeFileSync(dir + "node_modules/x/not-ours.tsx", "export const El = () => <p>theirs</p>;\n");
  const env = { BORGO_SSR: "string", BORGO_SSR_STATIC: "1" };
  const off = await prewarmStaticSegments(require, dir, { BORGO_SSR: "react" });
  const first = await prewarmStaticSegments(require, dir, env);
  const again = await prewarmStaticSegments(require, dir, env);
  let loads = 0;
  // @ts-ignore javascript
  const real = await import("../../../src/ssr-string/transform.js");
  installStaticSegments(React, ReactDOM, { load: () => (loads++, real), root: dir });
  const page = await import(dir + "app/page.tsx");
  const totals = (globalThis as any)[Symbol.for("borgo.ssr.static-segments")].totals;
  report({ off, first: first && { files: first.files, parsed: first.parsed }, again: again && { files: again.files, parsed: again.parsed }, loads, totals, isSegment: typeof page.El().type === "function" });
}
