import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { csrfRuntime, pageFrames, registerCsrf } from "../src/internal";
import { borgoContexts, navigationServer } from "../src/navigation-server";

// An answer to a navigation is no answer where a client component reads a context the server's half of the page provides
// (navigation-writer.ts): the browser has not its value. borgo's own are told apart by name of the thing itself, and the
// door says which they are. One made later and left out of that set would turn every page that has it into a document

test("the contexts the door calls borgo's own are all there are", () => {
  registerCsrf(React as never);
  const { react: _, ...made } = csrfRuntime()!;
  for (const context of [...Object.values(made), pageFrames()]) expect(borgoContexts().has(context)).toBe(true);

  const src = join(import.meta.dir, "../src");
  const where: Record<string, number> = {};
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.(ts|tsx|js)$/.test(file)) continue;
    // (a call, and not the word in a comment)
    const calls = readFileSync(join(src, file), "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line) && /\.createContext\s*[<(]/.test(line)).length;
    if (calls) where[file.replaceAll("\\", "/")] = calls;
  }
  // those of boundaries-react.ts are of a page react-dom/server draws, which is never an answer, and the two of
  // ssr-string/ are trials the renderer makes at boot. A new one goes in the set (navigation-server.ts, borgoContexts), or here
  // with its reason
  expect(where).toEqual({ "internal.ts": borgoContexts().size, "boundaries-react.ts": 5, "ssr-string/engine.js": 1, "ssr-string/index.ts": 1 });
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
