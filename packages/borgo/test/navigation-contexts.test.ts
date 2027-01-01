import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { csrfRuntime, pageFrames, registerCsrf } from "../src/internal";
import { apiContexts, openApi } from "../src/api-context";
import { permissionSlot } from "../src/permission-scope";
import { withPermissions } from "../src/permission-context";
import { borgoContexts, navigationServer } from "../src/navigation-server";

// An answer to a navigation is no answer where a client component reads a context the server's half of the page provides
// (navigation-writer.ts): the browser has not its value. borgo's own are told apart by name of the thing itself, and the
// door says which they are. One made later and left out of that set would turn every page that has it into a document

test("the contexts the door calls borgo's own are all there are", () => {
  registerCsrf(React as never);
  const { react: _, ...made } = csrfRuntime()!;
  // (what usePermissions() reads is made in an app that asks, and there it is one of them)
  const slot = permissionSlot();
  const was = slot.used;
  slot.used = false;
  // (those of useApi() are made by a server, and there they are two of them)
  const api = Symbol.for("borgo.api"), open = (globalThis as any)[api];
  delete (globalThis as any)[api];
  const none = borgoContexts().size;
  openApi(React, () => false);
  expect(apiContexts()).toHaveLength(2);
  for (const context of apiContexts()) expect(borgoContexts().has(context)).toBe(true);
  if (open) (globalThis as any)[api] = open;
  else delete (globalThis as any)[api];
  slot.used = true;
  const all = borgoContexts();
  const { type } = withPermissions("a page", {} as never) as any;
  slot.used = was;
  // (React 19: a context is its own provider)
  expect(all.has(type)).toBe(true);
  expect(all.size).toBe(none + 1 + apiContexts().length);
  for (const context of [...Object.values(made), pageFrames()]) expect(all.has(context)).toBe(true);

  const src = join(import.meta.dir, "../src");
  const where: Record<string, number> = {};
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.(ts|tsx|js)$/.test(file)) continue;
    // (a call, and not the word in a comment)
    const calls = readFileSync(join(src, file), "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line) && /\.createContext\s*[<(]/.test(line)).length;
    if (calls) where[file.replaceAll("\\", "/")] = calls;
  }
  // those of boundaries-react.ts are of a page react-dom/server draws, which is never an answer, and those of
  // ssr-string/ and of react-contexts.ts are trials made at boot. A new one goes in the set (navigation-server.ts, borgoContexts), or here
  // with its reason
  expect(where).toEqual({ "internal.ts": none, "api-context.ts": 2, "permission-context.ts": 1, "react-contexts.ts": 1, "boundaries-react.ts": 5, "ssr-string/engine.js": 1, "ssr-string/index.ts": 1 });
});

// the front refuses these before it asks for a render (navigation_test.go): here is the render service by itself, which a
// second front or a mirror may ask
test("the render service refuses who may not ask, without the front", () => {
  const { refused } = navigationServer({ build: "", client: "", routes: {}, templates: {} } as never, { React: {} } as never);
  const ask = (headers: Record<string, string>, method = "GET") => refused(new Request("http://app.example/p?__borgo=nav", { method, headers }))?.status;
  const ours = { "X-Borgo-Nav": "1" };
  expect([ask(ours), ask(ours, "HEAD"), ask({ ...ours, "Sec-Fetch-Site": "same-origin" })]).toEqual([undefined, undefined, undefined]);
  expect([ask({}), ask({ "X-Borgo-Nav": "0" }), ask({ "Sec-Fetch-Site": "same-origin" })]).toEqual([400, 400, 400]);
  for (const site of ["cross-site", "same-site", "none"]) expect([site, ask({ ...ours, "Sec-Fetch-Site": site })]).toEqual([site, 400]);
  expect([ask(ours, "POST"), ask(ours, "PUT"), ask(ours, "OPTIONS")]).toEqual([405, 405, 405]);
});
