// what a server-rendered document costs the render service's one thread,
// from the render to the last byte of the response, in-process: the bench
// app's ssr page (twenty rows, about 2.2 kB), through renderPage and the
// same wrapping server.ts gives react's stream. Not a test: run it by hand,
//
//   cd packages/borgo && NODE_ENV=production bun test/bench/document.bench.ts
//
// (from packages/borgo: server.ts resolves react from the working directory)
// on a machine doing nothing else, and read the ratios rather than the
// microseconds. "frames" is how many pieces the response body arrives in,
// which is how many reads and flushes the go front makes of it.
import { createElement as h, Suspense, use } from "react";
import { renderToReadableStream } from "react-dom/server";
import { gunzipSync } from "node:zlib";
import type { PageModule, Route } from "../../src/router";
import { localPathNeedles, pageStream } from "../../src/server";
import { createSecurity, prepareShell, renderPage, type RenderPageOptions } from "../../src/util";

const SHELL =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shell</title>' +
  '<link rel="stylesheet" href="/assets/style.css"></head>' +
  '<body><div id="root"><!--app--></div><!--props-->' +
  '<script type="module" src="/assets/client.js"></script></body></html>';

const NAV = ["overview", "items", "docs", "about", "status"];
const rows = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: `item number ${i + 1}`, tag: ["a", "b", "c"][i % 3], done: i % 2 === 0 }));

function BenchPage() {
  return h(
    "main",
    { "data-bench-page": "ssr" },
    h("h1", null, "bench"),
    h("nav", null, ...NAV.map((entry) => h("a", { key: entry, href: `/page#${entry}` }, entry))),
    h("p", null, "Twenty rows, server-rendered, plus one component that hydrates on the client."),
    h("button", { className: "counter" }, "hydrated counter: ", 0),
    h(
      "table",
      null,
      h("thead", null, h("tr", null, h("th", null, "id"), h("th", null, "title"), h("th", null, "tag"), h("th", null, "done"))),
      h(
        "tbody",
        null,
        ...rows.map((item) =>
          h("tr", { key: item.id }, h("td", null, item.id), h("td", null, item.title), h("td", null, item.tag), h("td", null, item.done ? "yes" : "no")),
        ),
      ),
    ),
  );
}

// the same page with one boundary still pending when the shell is ready
let pending: Promise<string> | null = null;
function Late() {
  return h("p", null, use(pending!));
}
function StreamedPage() {
  return h("div", null, h(BenchPage), h(Suspense, { fallback: h("p", null, "loading") }, h(Late)));
}

const route = (component: () => unknown): Route => ({
  pattern: "/page",
  file: "page.tsx",
  module: { default: component, head: { title: "bench ssr page" } } as unknown as PageModule,
  layouts: [],
});

const needles = localPathNeedles(process.cwd());
const options: RenderPageOptions = {
  dev: false,
  shell: prepareShell(SHELL, false),
  security: createSecurity(false, {}),
  csrfCookieAttrs: "Path=/; SameSite=Lax",
  runLoader: async () => ({}),
  compose: (r, props) => h(r.module.default as never, props),
  renderToStream: async (element, init) => pageStream(await renderToReadableStream(element, init), needles, () => {}),
};

async function once(component: () => unknown, encoding: string) {
  const req = new Request("http://bench.test/page", { headers: encoding ? { "accept-encoding": encoding } : {} });
  const res = await renderPage(req, route(component), {}, 200, options);
  let frames = 0;
  let bytes = 0;
  const parts: Uint8Array[] = [];
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    frames++;
    bytes += chunk.byteLength;
    parts.push(chunk);
  }
  const body = Buffer.concat(parts);
  const text = encoding ? gunzipSync(body).toString() : body.toString();
  return { frames, bytes, text };
}

async function measure(name: string, component: () => unknown, encoding: string, streamed = false) {
  const run = async () => {
    if (streamed) pending = new Promise((resolve) => setTimeout(() => resolve("late"), 0));
    return once(component, encoding);
  };
  for (let i = 0; i < 300; i++) await run();
  const n = streamed ? 500 : 3000;
  const t0 = Bun.nanoseconds();
  let last = await run();
  for (let i = 1; i < n; i++) last = await run();
  const us = (Bun.nanoseconds() - t0) / n / 1000;
  console.log(`${name.padEnd(34)} ${us.toFixed(1).padStart(7)} us   ${String(last.frames).padStart(2)} frames   ${last.bytes} bytes on the wire, ${last.text.length} of html`);
}

await measure("complete document, identity", BenchPage, "");
await measure("complete document, gzip", BenchPage, "gzip");
await measure("pending boundary, identity", StreamedPage, "", true);
await measure("pending boundary, gzip", StreamedPage, "gzip", true);
