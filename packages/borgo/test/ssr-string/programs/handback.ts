// Program of boundaries-react.test.ts: a page with "use client" boundaries through the renderer in front of
// react-dom/server, in the four states that make the page react-dom/server's. Its own process: React's
// production build, which is the one the renderer is on for.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { boundaryLayers, referenceTable, type BoundaryRecord } from "../../../src/boundaries";
import { reactBoundaries } from "../../../src/boundaries-react";
import { createStringSsr } from "../../../src/ssr-string/index";
import { report } from "../engine";

const h = React.createElement;
function Counter({ label }: { label: string }) {
  const id = React.useId();
  const [n] = React.useState(0);
  return h("p", null, h("label", { htmlFor: id }, label), h("output", { id }, n));
}
const refs = referenceTable([Counter]);
const Lazy = React.lazy(async () => ({ default: ({ children }: { children?: React.ReactNode }) => h("blockquote", null, children) }));
const plain = () => h("main", null, h(Counter, { label: "a" }), h("div", null, h(Counter, { label: "b" })));
const waits = () => h("main", null, h(Counter, { label: "before" }), h(React.Suspense, { fallback: h("i", null, "…") }, h(Lazy, null, h(Counter, { label: "in a lazy" }))));

const dir = mkdtempSync(join(tmpdir(), "borgo-handback-"));
const lines: string[] = [];
const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never, { statsPrefix: join(dir, "stats"), log: (l) => lines.push(l) });
const serve = async (page: () => unknown, key: string) => {
  const records: (string | BoundaryRecord | 0)[] = [];
  const why: string[] = [];
  const layers = () => boundaryLayers(refs, records, {});
  const apart = async (element: unknown, identifierPrefix: string) => {
    const stream = await renderToReadableStream(element as React.ReactNode, { identifierPrefix });
    await stream.allReady;
    return new Response(stream).text();
  };
  const init = { onError: () => {}, noClient: true, layers: { plain: true as const, ref: () => undefined, ...layers() }, handBack: (reason: string) => (why.push(reason), reactBoundaries(React, page(), layers(), records, apart)) };
  const html = await new Response(await ssr(page(), init as never, key)).text();
  return { markers: [...html.matchAll(/<!--~([bc])\d+\.[0-9a-z]{8}-->/g)].map((m) => m[1]).join(""), props: records.slice(1).filter(Array.isArray).map((r) => (r as BoundaryRecord)[1]), why };
};
// the first page of a process, while the renderer loads; then the renderer's own; then a page it does not take,
// when it refuses it and while the route is denied
const loading = await serve(plain, "plain.tsx");
const state = await ssr.state();
const own = await serve(plain, "plain.tsx");
const refused = await serve(waits, "waits.tsx");
const denied = await serve(waits, "waits.tsx");
const stats = JSON.parse(readFileSync(join(dir, `stats.${process.pid}.json`), "utf8"));
rmSync(dir, { recursive: true, force: true });
report({ off: state.off, loading, own, refused, denied, routes: stats.routes, lines });
