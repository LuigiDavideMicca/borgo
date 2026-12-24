// Program of boot.test.ts: the three ways the renderer steps aside. One mode per process, because the
// static-segment transform installs itself once per process.
import { mkdirSync, writeFileSync } from "node:fs";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr, installStaticSegments } from "../../../src/ssr-string/index";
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
  const ours = await text(ssr(page(), silent, "a.tsx"));
  report({ state: await ssr.state(), same: ours === (await text(renderToReadableStream(page(), silent))), lines });
}
if (mode === "no-parser") {
  // the native parser is not there (a platform without a build of it, an install without optional dependencies)
  const lines: string[] = [];
  const load = () => {
    throw new Error("Cannot find native binding. npm has a bug related to optional dependencies");
  };
  const first = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load });
  const second = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load });
  mkdirSync(GEN, { recursive: true });
  writeFileSync(GEN + "no-parser.tsx", "export const El = () => <p>as written</p>;\n");
  const mod = await import(GEN + "no-parser.tsx");
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  report({ first, second, lines, html: await text(ssr(h(mod.El), silent)), state: await ssr.state() });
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
  const off = installStaticSegments(React, ReactDOM, { log: (l) => lines.push(l), load, root: GEN });
  mkdirSync(GEN, { recursive: true });
  writeFileSync(GEN + "bad-file-a.tsx", "export const El = () => <p>TRIPWIRE</p>;\n");
  writeFileSync(GEN + "bad-file-b.tsx", "export const El = () => <p>fine</p>;\n");
  const a = await import(GEN + "bad-file-a.tsx");
  const b = await import(GEN + "bad-file-b.tsx");
  const ssr = createStringSsr(React, ReactDOM, fizz, { log: (l) => lines.push(l) });
  report({
    off,
    lines,
    a: await text(ssr(h(a.El), silent)),
    b: await text(ssr(h(b.El), silent)),
    aIsElement: typeof a.El().type === "string",
    bIsSegment: typeof b.El().type === "function",
  });
}
