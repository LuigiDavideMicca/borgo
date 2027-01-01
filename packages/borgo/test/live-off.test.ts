// An app that uses neither keep nor live is what it was: the same documents,
// the same files for the browser, and nothing asked of a request. Built and
// served twice, the second time with one page more, that uses both.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtApp, servable } from "./built-app";

setDefaultTimeout(120_000);

const KEY = "a-key-of-this-test-".repeat(3);
const PAGES = ["/", "/kept", "/island", "/form", "/hydrated", "/own", "/nowhere"];
const app = builtApp("live-off", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>off</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "liveoff/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api\n\nimport (\n\t"net/http"\n\n\t"github.com/LuigiDavideMicca/borgo/v2"\n)\n\n//borgo:route GET /api/number\nfunc number(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, 7) }\n`,
  "islands/Counter.tsx": `import { useState } from "react";\nexport default function Counter() { const [n, set] = useState(0); return <button onClick={() => set(n + 1)}>{n}</button>; }\n`,
  "pages/index.tsx": `export const hydrate = false;\nexport const loader = async (ctx: any) => ({ n: await ctx.api("GET /api/number") });\nexport default ({ n }: any) => <main><p>n {n}</p></main>;\n`,
  "pages/kept.tsx": `export const hydrate = false;\nexport const revalidate = "manual";\nexport const loader = async (ctx: any) => ({ n: await ctx.api("GET /api/number") });\nexport default ({ n }: any) => <main><p>kept {n}</p></main>;\n`,
  "pages/island.tsx": `import { Island } from "borgo-framework";\nimport Counter from "../islands/Counter";\nexport const hydrate = false;\nexport default () => <main><Island name="Counter" component={Counter} props={{}} /></main>;\n`,
  "pages/form.tsx": `import { CsrfField } from "borgo-framework";\nexport const hydrate = false;\nexport default () => <main><form method="post"><CsrfField /></form></main>;\n`,
  // a loader does as it likes with the context it is given, in the copy everybody is given too
  "pages/own.tsx": `export const hydrate = false;\nexport const revalidate = "manual";\nexport const loader = (ctx: any) => { ctx.session = ctx.session ?? { name: "guest" }; ctx.locals = { a: 1 }; return { x: ctx.session.name + ctx.locals.a }; };\nexport default ({ x }: any) => <main><p>own {x}</p></main>;\n`,
  "pages/hydrated.tsx": `import { useState } from "react";\nexport default () => { const [n] = useState(3); return <main><p>{n}</p></main>; };\n`,
}, { BORGO_ENGINE: "2" });

describe.skipIf(!servable)("an app that uses neither", () => {
  afterAll(app.clean, 60_000);

  // what a browser is given of each page, without what is new at each answer
  async function look() {
    const web = await app.serve({ BORGO_INTERNAL_KEY: KEY });
    try {
      const pages: Record<string, unknown> = {};
      for (const path of PAGES) {
        for (let i = 0; i < 3; i++) await web.get(path);
        await Bun.sleep(100);
        const { status, headers, text } = await web.get(path);
        const once = [/'nonce-([^']+)'/.exec(headers.get("content-security-policy") ?? "")?.[1], /name="__borgo_csrf"[^>]*value="([^"]+)"/.exec(text)?.[1], /data-borgo-key="(\w+)"/.exec(text)?.[1]];
        const same = (body: string) => once.reduce<string>((out, one) => (one ? out.replaceAll(one, "~") : out), body).replace(/(<!--~\/?\w+)\.\w+(?=-->)/g, "$1").replace(/__borgo_csrf=[\w.-]+/g, "").replace(/(data-borgo-\w+=")[a-z0-9]{8}\./g, "$1");
        const kept = Object.fromEntries([...headers].filter(([name]) => !/^(date|x-request-id|set-cookie|etag|content-length)$/.test(name)).map(([name, value]) => [name, same(value)]));
        pages[path] = { status, headers: kept, text: same(text) };
      }
      // what a front that keeps a copy of another build asks: no page here is posted to
      for (const [path, build] of [["/", "b"], ["/form", "b"], ["/nowhere", "b"], ["/", ""]] as const) {
        const res = await fetch(`http://127.0.0.1:${web.renderPort}${path}`, { method: "POST", body: JSON.stringify({ build, nonce: "", parts: [], page: {} }), headers: { "X-Borgo-Live": "1", "X-Borgo-Internal": KEY } });
        expect([path, res.status, res.headers.get("x-borgo-live"), await res.text()]).toEqual([path, 409, "old", ""]);
      }
      return { pages, metrics: (await web.get("/metrics")).text };
    } finally {
      await web.stop();
    }
  }
  const assets = () => {
    const dir = join(app.dir, "public/assets");
    const out: Record<string, string> = {};
    for (const file of readdirSync(dir, { recursive: true }) as string[]) if (/\.(js|css)$/.test(file)) out[file.replaceAll("\\", "/")] = Bun.hash(readFileSync(join(dir, file))).toString(36);
    return out;
  };

  test("is the same with a page that uses both beside it, to the byte", async () => {
    await app.make();
    const [before, files] = [await look(), assets()];
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(before.pages["/own"]).toMatchObject({ status: 200, headers: { "x-borgo-cache": "hit" }, text: expect.stringContaining("guest1") });
    expect(JSON.stringify(before.pages)).not.toMatch(/x-borgo-live|<!--l|bl:/i);
    expect(before.metrics).not.toContain("borgo_live");
    mkdirSync(join(app.dir, "lib"), { recursive: true });
    writeFileSync(join(app.dir, "lib/both.tsx"), `import { keep, live } from "borgo-framework/keep";\nexport const K = keep("k", { revalidate: 60 }, () => <i>k</i>);\nexport const L = live("l", { fallback: null }, () => <b>l</b>);\n`);
    writeFileSync(join(app.dir, "pages/both.tsx"), `import { K, L } from "../lib/both";\nexport const hydrate = false;\nexport const revalidate = "manual";\nexport default () => <main><K /><L /></main>;\n`);
    await app.borgo("build");
    const after = await look();
    expect(after.pages).toEqual(before.pages);
    // the one that names every page says the new one: the rest is what it was
    const now = assets();
    const changed = Object.keys(files).filter((file) => now[file] !== files[file]);
    expect(changed.filter((file) => !/^client-|manifest|routes/.test(file))).toEqual([]);
    for (const file of Object.keys(now)) expect(readFileSync(join(app.dir, "public/assets", file), "utf8")).not.toContain("borgo.keep");
  }, 300_000);
});
