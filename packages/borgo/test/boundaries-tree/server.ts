// The server half of e2e/boundaries-tree.e2e.ts, started by the spec with NODE_ENV=production: one page of
// pages.ts per request, rendered by react-dom/server as one tree (r=react) or by borgo's renderer with the page's
// client components as boundaries (r=borgo), exactly as server.ts hands a server page to it. The browser bundle
// is built twice, with React's production and development builds. Prints its port and serves until it is killed.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { reactBoundaries } from "../../src/boundaries-react";
import { makeRouteBoundary } from "../../src/router";
import { PageHolder, boundaryLayers, referenceTable, type BoundaryRecord } from "../../src/boundaries";
import { recordsLiteral, scriptJson } from "../../src/util";
// @ts-ignore javascript
import { createEngine } from "../../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../../src/ssr-string/instructions.generated.js";
import { table } from "./client";
import { scenarios } from "./pages";
import { made as pageOf } from "./waits";

// the pages that need a real library (libraries/): there where that folder is installed, with React the
// workspace's own - one copy on the page
const libraries = existsSync(fileURLToPath(new URL("./libraries/node_modules/@radix-ui/react-slot/package.json", import.meta.url)));
if (libraries) {
  if (existsSync(fileURLToPath(new URL("./libraries/node_modules/react/package.json", import.meta.url)))) throw new Error("libraries/ was installed with a react of its own: install it with bun install --omit=peer");
  await import("./libraries/radix");
}
const bundles: Record<string, string> = {};
for (const env of ["production", "development"]) {
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL(libraries ? "./libraries/entry.ts" : "./browser.ts", import.meta.url))],
    define: { "process.env.NODE_ENV": JSON.stringify(env) },
    // (minified where an app's bundle is: what the runtime reads of an element by name must outlive it)
    minify: env === "production",
    target: "browser",
  });
  if (!build.success) throw new Error("the browser bundle did not build: " + build.logs.join("\n"));
  bundles[env] = await build.outputs[0]!.text();
}
const engine = createEngine(React, ReactDOM, RC_FN, RX_FN);
const refs = referenceTable(table);
const h = React.createElement;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 30,
  async fetch(req) {
    const u = new URL(req.url);
    const bundle = /^\/bundle-(production|development)\.js$/.exec(u.pathname);
    if (bundle) return new Response(bundles[bundle[1]!], { headers: { "content-type": "text/javascript" } });
    if (u.pathname === "/pages") return Response.json(scenarios.map((s: { id: string; title: string }) => ({ id: s.id, title: s.title })));
    if (u.pathname === "/ran.js") return new Response("window.__ran = (window.__ran || 0) + 1;", { headers: { "content-type": "text/javascript" } });
    if (u.pathname !== "/page") return new Response("", { status: 404 });
    const id = u.searchParams.get("page") ?? "";
    // (ns-<seed>, thread-<depth>: a page made of its name - waits.ts, made)
    const scenario = scenarios.find((s: { id: string }) => s.id === id) ?? pageOf(id);
    const streamed = (scenario as { streamed?: boolean } | undefined)?.streamed === true;
    if (!scenario) return new Response("no such page", { status: 404 });
    const mode = u.searchParams.get("r") === "react" ? "react" : "borgo";
    const env = u.searchParams.get("env") === "development" ? "development" : "production";
    let body: string;
    // (what a page that is sent in parts is made of: its text as it comes, and what follows it when it is whole)
    let parts: AsyncIterable<string | Uint8Array> | undefined;
    let after = () => "";
    // (a page with a layout: the layout around the boundary, as a hydrated page of the app has it - router.ts, compose)
    const layout = (scenario as { Layout?: unknown }).Layout;
    const fallback = (scenario as { ErrorBoundary?: unknown }).ErrorBoundary;
    const inBoundary = h(makeRouteBoundary(React.Component as never, h), { fallback } as never, h(scenario.Page));
    if (mode === "react") body = `<div id="root">${renderToString(layout ? h(layout as never, null, inBoundary) : inBoundary)}</div>`;
    else {
      const records: (string | BoundaryRecord | 0)[] = [];
      // server children cross as elements, as server.ts has it: one level deep, or as deep as the page says
      // (BOUNDARY_ELEMENTS=0: as one slot each, which is what a page was before)
      const said = (scenario as { elements?: boolean | number }).elements;
      const elements: boolean | number = process.env.BOUNDARY_ELEMENTS === "0" ? false : typeof said === "number" ? said : true;
      // what the server renders, where it is not what plain React is given (a component that waits)
      // (...and under borgo the page in its holder, as server.ts composes a server page)
      const drawn = (scenario as { Server?: () => unknown }).Server ?? scenario.Page;
      const tree = layout ? () => h(layout as never, null, h(PageHolder as never, null, h(drawn as never))) : drawn;
      // (what a development server says of the page while it writes it: nesting.ts)
      const nested: string[] = [];
      const nest = env === "development" ? (message: string) => void nested.push(message) : undefined;
      const layers = () => boundaryLayers(refs, records, layout ? { page: { fallback }, nest } : { nest }, elements ? { React, why: env === "development", depth: Number(process.env.BOUNDARY_DEPTH) || (elements === true ? 1 : elements) } : undefined);
      // the page as react-dom/server writes it, with the same records and markers (boundaries-react.ts): what
      // server.ts hands a page to when the renderer does not take it - a part still waited for after the first -
      // and every page of `borgo dev` with BORGO_SSR=react (via=react asks for it)
      const byReact = async () => {
        records.length = 0;
        const quiet = { onError() {} };
        const apart = async (element: unknown, identifierPrefix: string) => {
          const stream = await renderToReadableStream(element as React.ReactNode, { identifierPrefix, progressiveChunkSize: Infinity, ...quiet });
          await stream.allReady;
          return new Response(stream).text();
        };
        const made = reactBoundaries(React, h(tree as never), layers() as never, records, apart);
        const stream = await renderToReadableStream(made.element as React.ReactNode, { ...quiet, identifierPrefix: "b" });
        if (streamed) return void (parts = made.body(stream) as never);
        await stream.allReady;
        return new Response(made.body(stream)).text();
      };
      let html: unknown;
      if (u.searchParams.get("via") === "react") html = await byReact();
      else {
        try {
          html = await engine.renderToHtml(h(tree as never), { onError() {}, noClient: !streamed, layers: { plain: true, ...layers() } });
          // (a page whose first part waited - a server component that waits under no Suspense - is whole by then)
          if (html !== null && typeof html === "object") {
            const { shell, rest } = html as { shell: string; rest: AsyncIterable<string> };
            if (streamed) {
              parts = (async function* () {
                yield shell;
                yield* rest;
              })();
              html = "";
            }
            html = shell;
            if (!parts) for await (const chunk of rest) html += chunk;
          }
        } catch (e) {
          if (!(e instanceof engine.Unsupported)) throw e;
          html = await byReact();
        }
      }
      if (typeof html !== "string" && !parts) return new Response("the page streamed", { status: 500 });
      // (in the element a page of the app is the content of, as index.html has it)
      after = () => `</div><script>self.__b=${recordsLiteral(records)}${nested.length ? ";self.__bn=" + scriptJson(nested) : ""}</script>`;
      body = parts ? '<div id="root">' : `<div id="root">${html}${after()}`;
    }
    const start = `<script>window.__PAGE=${JSON.stringify(scenario.id)};window.__MODE=${JSON.stringify(mode)}</script><script type="module" src="/bundle-${env}.js"></script>`;
    const head = `<!doctype html><html><head><meta charset="utf-8"><title>${scenario.id}</title></head><body>${body}`;
    const headers = { "content-type": "text/html; charset=utf-8" };
    if (!parts) return new Response(`${head}${start}</body></html>`, { headers });
    const from = parts;
    const bytes = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(bytes.encode(head));
          for await (const chunk of from) controller.enqueue(typeof chunk === "string" ? bytes.encode(chunk) : chunk);
          controller.enqueue(bytes.encode(`${after()}${start}</body></html>`));
          controller.close();
        },
      }),
      { headers },
    );
  },
});
console.log("PORT " + server.port);
