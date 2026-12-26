// The server half of e2e/boundaries-tree.e2e.ts, started by the spec with NODE_ENV=production: one page of
// pages.ts per request, rendered by react-dom/server as one tree (r=react) or by borgo's renderer with the page's
// client components as boundaries (r=borgo), exactly as server.ts hands a server page to it. The browser bundle
// is built twice, with React's production and development builds. Prints its port and serves until it is killed.
import { fileURLToPath } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToString } from "react-dom/server";
import { boundaryLayers, referenceTable, type BoundaryRecord } from "../../src/boundaries";
import { scriptJson } from "../../src/util";
// @ts-ignore javascript
import { createEngine } from "../../src/ssr-string/engine.js";
// @ts-ignore javascript
import { RC_FN, RX_FN } from "../../src/ssr-string/instructions.generated.js";
import { table } from "./client";
import { scenarios } from "./pages";

const bundles: Record<string, string> = {};
for (const env of ["production", "development"]) {
  const build = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./browser.ts", import.meta.url))],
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
  fetch(req) {
    const u = new URL(req.url);
    const bundle = /^\/bundle-(production|development)\.js$/.exec(u.pathname);
    if (bundle) return new Response(bundles[bundle[1]!], { headers: { "content-type": "text/javascript" } });
    if (u.pathname === "/pages") return Response.json(scenarios.map((s: { id: string; title: string }) => ({ id: s.id, title: s.title })));
    if (u.pathname !== "/page") return new Response("", { status: 404 });
    const scenario = scenarios.find((s: { id: string }) => s.id === u.searchParams.get("page"));
    if (!scenario) return new Response("no such page", { status: 404 });
    const mode = u.searchParams.get("r") === "react" ? "react" : "borgo";
    const env = u.searchParams.get("env") === "development" ? "development" : "production";
    let body: string;
    if (mode === "react") body = `<div id="root">${renderToString(h(scenario.Page))}</div>`;
    else {
      const records: (string | BoundaryRecord | 0)[] = [];
      // server children cross as elements, as server.ts has it: one level deep, or as deep as the page says
      // (BOUNDARY_ELEMENTS=0: as one slot each, which is what a page was before)
      const said = (scenario as { elements?: boolean | number }).elements;
      const elements: boolean | number = process.env.BOUNDARY_ELEMENTS === "0" ? false : typeof said === "number" ? said : true;
      const html = engine.renderToHtml(h(scenario.Page), { onError(e: unknown) { throw e; }, noClient: true, layers: { plain: true, ...boundaryLayers(refs, records, {}, elements ? { React, depth: elements === true ? 1 : elements } : undefined) } });
      if (typeof html !== "string") return new Response("the page streamed", { status: 500 });
      body = `${html}<script>self.__b=${scriptJson(records)}</script>`;
    }
    const start = `<script>window.__PAGE=${JSON.stringify(scenario.id)};window.__MODE=${JSON.stringify(mode)}</script><script type="module" src="/bundle-${env}.js"></script>`;
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><title>${scenario.id}</title></head><body>${body}${start}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
console.log("PORT " + server.port);
