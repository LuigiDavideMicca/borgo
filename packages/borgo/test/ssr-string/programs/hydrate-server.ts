// The server half of e2e/ssr-string-hydrate.e2e.ts, started by the spec with NODE_ENV=production: one case
// of the corpus per request, rendered by react-dom/server (r=react), by borgo's renderer (r=string) or by the
// renderer from the module as the static-segment transform writes it (r=static). The browser bundle is
// always the module as written, with development React. Prints its port and serves until it is killed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import * as ReactDOM from "react-dom";
import { renderToReadableStream } from "react-dom/server";
import { createStringSsr } from "../../../src/ssr-string/index";
import { cases, resetCache, type Case } from "../corpus";
import { GEN, RUNTIME, transformAll } from "../engine";

mkdirSync(GEN, { recursive: true });
const from = fileURLToPath(new URL("../corpus.tsx", import.meta.url));
const t = transformAll(readFileSync(from, "utf8"), from, RUNTIME);
if (t.error || !t.changed) throw new Error("the corpus was not transformed: " + t.error);
writeFileSync(GEN + "corpus.hydrate.tsx", t.code);
const transformed: { cases: Case[]; resetCache: () => void } = await import(GEN + "corpus.hydrate.tsx");

const build = await Bun.build({
  entrypoints: [fileURLToPath(new URL("../hydrate-client.tsx", import.meta.url))],
  define: { "process.env.NODE_ENV": '"development"' },
  minify: false,
  target: "browser",
});
if (!build.success) throw new Error("the browser bundle did not build: " + build.logs.join("\n"));
const bundle = await build.outputs[0]!.text();
const ssr = createStringSsr(React, ReactDOM, renderToReadableStream as never);
await ssr.state();
const enc = new TextEncoder();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 30,
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
    if (u.pathname === "/cases") return Response.json(cases.map((c) => ({ name: c.name, async: !!c.async, expect: c.expect ?? null })));
    if (u.pathname === "/state") return Response.json(await ssr.state());
    if (u.pathname !== "/page") return new Response("", { status: 404 });
    const c = cases.find((x) => x.name === u.searchParams.get("case"));
    if (!c) return new Response("no such case", { status: 404 });
    const which = u.searchParams.get("r");
    const mode = u.searchParams.get("mode");
    const early = u.searchParams.get("early") === "1";
    // early hydration: the server's promises are slowed down so that boundaries are still pending at hydrateRoot
    (globalThis as any).__DELAY_SCALE = early ? 14 : 1;
    const opts = { onError: () => "dg" };
    resetCache();
    transformed.resetCache();
    const it: AsyncIterable<Uint8Array> = (
      which === "react"
        ? await renderToReadableStream(c.el() as never, opts)
        : which === "static"
          ? await ssr(transformed.cases.find((x) => x.name === c.name)!.el(), opts, "t:" + c.name)
          : await ssr(c.el(), opts, c.name)
    ) as never;
    const boot = `<script>window.__CASE=${JSON.stringify(c.name)};window.__MODE=${JSON.stringify(mode)};window.__EARLY=${early}</script><script type="module" ${early ? "async " : ""}src="/bundle.js"></script>`;
    const body = new ReadableStream({
      async start(ctrl) {
        ctrl.enqueue(enc.encode(`<!doctype html><html><head><meta charset="utf-8">${early ? boot : ""}</head><body><div id="root">`));
        for await (const chunk of it) ctrl.enqueue(chunk);
        ctrl.enqueue(enc.encode(`</div>${early ? "" : boot}</body></html>`));
        ctrl.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
console.log("PORT " + server.port);
