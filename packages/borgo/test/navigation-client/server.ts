// The server half of e2e/navigation-client.e2e.ts, started by the spec with NODE_ENV=production: each case of the
// renderer's corpus and of navigation-cases.tsx as a document and as the answer of a navigation, with the entry of a
// server page and the reader of answers as `borgo build` makes them. Prints its port and serves until it is killed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { boundaryEntrySource, boundaryLayers, ISLANDS_DOOR, PageHolder, referenceTable, type BoundaryRecord } from "../../src/boundaries";
import { navigationDefine } from "../../src/navigation-build";
import { navigationAnswer, pageComponents, registerTemplates, Segment } from "../../src/navigation-writer";
import { recordsLiteral } from "../../src/util";
import { engine, GEN, RUNTIME, transform } from "../ssr-string/engine";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replace(/\\/g, "/");
const DIR = GEN + "navigation-client/";
mkdirSync(DIR, { recursive: true });
const h = React.createElement;
// (what the server has of an answer's failure is the server's: a page's own errors are cases here)
(globalThis as any).__DELAY_SCALE = 0.5;

// ---- what the browser is given
const page = { modules: [], borgo: false } as never;
const source = boundaryEntrySource(page, readFileSync(at("../../src/boundary-runtime.js"), "utf8").replaceAll("\r\n", "\n"), (f) => f, { elements: true, stopped: at("../../src/route-boundary.ts"), navigation: true });
if (!source.includes("export const nav = [[],")) throw new Error("the entry of a page no longer says its components as this test reads it");
writeFileSync(DIR + "entry.tsx", source.replace("export const nav = [[],", () => `import { values as VALUES } from ${JSON.stringify(at("../ssr-string/navigation-components.tsx"))};\nexport const nav = [VALUES,`));
const files = new Map<string, string>();
const bundled = async (entrypoints: string[], options: object = {}) => {
  const built = await Bun.build({ entrypoints, target: "browser", minify: true, splitting: true, define: { "process.env.NODE_ENV": '"production"' }, ...options });
  if (!built.success) throw new Error("the browser bundle did not build: " + built.logs.join("\n"));
  for (const o of built.outputs) files.set(o.path.replaceAll("\\", "/").split("/").pop()!, await o.text());
};
// (in one build: one React in the page)
await bundled([DIR + "entry.tsx", at("./page.ts")], { naming: { entry: "[name].[ext]", chunk: "b-[hash].[ext]" } });
// (the islands' entry of an app, as the build ends it, with one island: it says when it comes and when it goes)
writeFileSync(
  DIR + "islands.tsx",
  [
    'import { createElement, useEffect, useState } from "react";',
    'import { createRoot, hydrateRoot } from "react-dom/client";',
    `import { islandsReact, mountIslands } from ${JSON.stringify(at("../../src/runtime.ts"))};`,
    "const Clock = ({ label }) => { const [n, set] = useState(0); useEffect(() => (self.log.push('up ' + label), () => self.log.push('down ' + label)), []); return <button id={label} onClick={() => set(n + 1)}>{label} {n}</button>; };",
    "const islands = { Clock };",
    `${ISLANDS_DOOR}mountIslands({ names: islands, load: async () => ({ react: islandsReact({ createElement, hydrateRoot, createRoot, islands }) }) });`,
  ].join("\n"),
);
await bundled([DIR + "islands.tsx"], { naming: "[name].[ext]", splitting: false, define: { "process.env.NODE_ENV": '"production"', ...navigationDefine(true) } });
await bundled([at("../../src/navigation-client.js")], { naming: "nav.[ext]" });

// ---- the cases: as written, and compiled with their templates
type Case = { name: string; el: () => unknown };
type Module = { cases: Case[]; resetCache: () => void; values?: unknown[] };
const modules: Record<string, Module> = {};
const all: Record<string, unknown> = {};
for (const name of ["corpus", "navigation-cases"]) {
  const from = at(`../ssr-string/${name}.tsx`);
  modules[name] = (await import(from)) as Module;
  for (const every of [true, false]) {
    const t = transform(readFileSync(from, "utf8"), from, RUNTIME, null, null, { nav: true, everyFunctionRenders: every } as never);
    if (t.error || !t.changed) throw new Error("the cases were not transformed: " + t.error);
    registerTemplates(t.nav.templates);
    const file = `${GEN}${name}.client-${every}.tsx`;
    writeFileSync(file, t.code.replaceAll('"../../src/', '"../../../src/').replaceAll('"./navigation-components"', '"../navigation-components"'));
    modules[`${name}-${every}`] = (await import(file)) as Module;
  }
}
const values = modules["navigation-cases"]!.values!;
const list = Object.entries(modules).flatMap(([module, { cases }]) => cases.map(({ name }, i) => ({ module, i, name })));
const components = pageComponents(values, "entry.js");

// ---- a page as a document, and as an answer
const wholeDocument = (html: string, records: unknown[]) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>case</title><script>self.said=[];addEventListener("error",e=>said.push("error "+e.message));for(const k of ["error","warn"])console[k]=(...a)=>void said.push(k+" "+a.join(" "))</script></head><body><div id="root">${html}</div><script>self.__b=${recordsLiteral(records as never)}</script><script type="module" src="/file/entry.js"></script></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
async function documentOf(element: unknown, fallback?: unknown): Promise<Response> {
  const records: (string | BoundaryRecord | 0)[] = [];
  const made = engine.renderToHtml(element, { onError: () => "d", noClient: false, layers: { plain: true, ...boundaryLayers(referenceTable(values), records, { page: { fallback } }, { React: React as never }) } });
  let html = made as string;
  if (typeof made !== "string") {
    const { shell, rest } = await made;
    html = shell;
    for await (const chunk of rest) html += chunk;
  }
  return wholeDocument(html, records);
}
const answerOf = (element: unknown, more: object = {}) => {
  const { lines } = navigationAnswer(engine, React as never, element, { build: "b", route: "p", tpl: "t-0.json", file: new Set<string>(), components, ...more }, { onError: () => "d" });
  const bytes = new TextEncoder();
  return new Response(
    new ReadableStream({
      async pull(c) {
        const { value, done } = await lines.next();
        if (done) c.close();
        else c.enqueue(bytes.encode(value));
      },
      cancel: () => void lines.return!(),
    }),
    { headers: { "content-type": "application/x-borgo-nav; charset=utf-8" } },
  );
};
// a page in a layout, one of whose components fails: by a click, or while it is drawn
const { Counter, Fails } = (await import("../ssr-string/navigation-components")) as unknown as Record<string, React.ComponentType<any>>;
const failing = (as: "doc" | "nav", now: boolean, own: boolean) => {
  const inside = h("section", null, h("p", null, "the page"), h(Fails, { now }), h(Counter, { label: "page" }));
  const fallback = own ? Counter : null;
  const held = as === "doc" ? h(PageHolder, null, inside) : h(Segment, { name: "p", address: "/p", fallback, children: inside });
  return h("main", null, h(Counter, { label: "layout" }), held, h("footer", null, "foot"));
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(req) {
    const u = new URL(req.url);
    const file = /^\/file\/(.+)$/.exec(u.pathname)?.[1];
    if (file) {
      return files.has(file) ? new Response(files.get(file), { headers: { "content-type": "text/javascript" } }) : new Response("", { status: 404 });
    }
    if (u.pathname === "/cases") return Response.json(list);
    if (u.pathname === "/fixtures") return new Response(readFileSync(at("../fixtures/navigation-format.json")));
    if (u.pathname === "/start") return documentOf(h("main", null, h("h1", null, "start"), h(Counter, { label: "start" })));
    const as = u.pathname === "/doc" ? "doc" : "nav";
    if (u.searchParams.has("fails")) {
      const own = u.searchParams.has("own");
      const element = failing(as, u.searchParams.get("fails") === "now", own);
      return as === "doc" ? documentOf(element, own ? Counter : undefined) : answerOf(element);
    }
    const module = modules[u.searchParams.get("module") ?? ""];
    const one = module?.cases[Number(u.searchParams.get("i"))];
    if (!one) return new Response("", { status: 404 });
    module!.resetCache();
    try {
      return as === "doc" ? await documentOf(one.el()) : answerOf(one.el());
    } catch (error) {
      return new Response("the document has an error: " + (error as Error).message, { status: 500 });
    }
  },
});
console.log("PORT " + server.port);
