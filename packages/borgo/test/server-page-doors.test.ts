// What a loader of a server page (hydrate = false) returns and the page does not
// draw is in no answer of the server: not in its document, not where the answer
// is json, not in a navigation's, a live part's, an error's, an export's. Every
// field nobody draws holds a word that begins with undrawn; what is drawn holds
// one that does not, so an answer that is empty by mistake is seen as well.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readNavigation } from "../src/navigation-build";
import { builtApp, servable, type Served } from "./built-app";

setDefaultTimeout(60_000);

// (put together as it runs: a line of source, which a log or the developer's overlay shows, has no such word)
const row = (where: string) => `{ id: "${where}-id", password: ["undrawn", "${where}"].join("-") }`;
const SERVER = "export const hydrate = false;\n";
const EXPORTED = "export const prerender = true;\n";

const app = builtApp("server-page-doors", {
  "index.html": `<!DOCTYPE html><html lang="en"><head><title>doors</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>`,
  "main.go": `package main\n\nimport (\n\t"github.com/LuigiDavideMicca/borgo/v2"\n\n\t_ "serverpagedoors/api"\n)\n\nfunc main() { borgo.Serve() }\n`,
  "api/api.go": `package api\n\nimport (\n\t"net/http"\n\n\t"github.com/LuigiDavideMicca/borgo/v2"\n)\n\n//borgo:route GET /api/x\nfunc x(w http.ResponseWriter, r *http.Request) { borgo.JSON(w, http.StatusOK, true) }\n`,
  "components/Client.tsx": `"use client";\nexport const Client = ({ label }: { label: string }) => <button>{label}</button>;\n`,
  "islands/box.tsx": `export default ({ label }: { label: string }) => <i>{label}</i>;\n`,
  "lib/parts.tsx": `import { keep, live } from "borgo-framework/keep";
export const Live = live("live", { fallback: <em>wait</em> }, ({ id }: { id: string }) => <b>live {id}</b>);
export const Kept = keep("kept", { revalidate: 60 }, ({ id }: { id: string }) => <b>kept {id}</b>);
export const LiveFails = live("live-fails", { fallback: <em>wait</em> }, ({ id }: { id: string }): any => { throw new Error("a part fell"); });
`,
  "pages/_layout.tsx": `export const loader = () => ({ root: ${row("root")} });\nexport default ({ children, root }: any) => <div data-root={root?.id}>{children}</div>;\n`,
  "pages/index.tsx": `${SERVER}${EXPORTED}export default () => <main>home</main>;\n`,
  // a server page with all it can stand among: a layout and a slot with loaders, a client component, an island
  "pages/area/_layout.tsx": `export const loader = () => ({ area: ${row("area")} });\nexport default ({ children, side, modal, area }: any) => <section data-area={area.id}>{children}{side}{modal}</section>;\n`,
  "pages/area/(@side)/default.tsx": `export const loader = () => ({ side: ${row("slot")} });\nexport default ({ side }: any) => <aside>{side.id}</aside>;\n`,
  "pages/area/(@modal)/default.tsx": `export default () => null;\n`,
  // (.)item draws the page's own props, (.)small has a loader of its own
  "pages/area/(@modal)/(.)item.tsx": `export default ({ item }: any) => <dialog open>{item.id}</dialog>;\n`,
  "pages/area/(@modal)/(.)small.tsx": `export const loader = () => ({ small: ${row("interceptor")} });\nexport default ({ small }: any) => <dialog open>{small.id}</dialog>;\n`,
  "pages/area/index.tsx": `import { Island } from "borgo-framework";
import { Client } from "../../components/Client";
${SERVER}${EXPORTED}export const loader = () => ({ page: ${row("page")} });
export default ({ page }: any) => <main>{page.id}<Client label={"client " + page.id} /><Island name="box" props={{ label: "island " + page.id }} /></main>;
`,
  "pages/area/item.tsx": `${SERVER}export const loader = () => ({ item: ${row("item")} });
export const action = async ({ request }: any) => {
  const say = new URL(request.url).searchParams.get("say");
  if (say === "throw") throw new Error("the action fell");
  return { said: "what the action returned" };
};
export default ({ item, actionData }: any) => <main>{item.id}<p>{actionData?.said}</p></main>;
`,
  "pages/area/small.tsx": `${SERVER}${EXPORTED}export const loader = () => ({ item: ${row("behind")} });\nexport default ({ item }: any) => <main>{item.id}</main>;\n`,
  "pages/area/broken.tsx": `${SERVER}export const loader = () => ({ item: ${row("broken")} });\nexport default ({ item }: any) => { throw new Error("the page fell with " + item.id); };\n`,
  "pages/kept.tsx": `import { Live, Kept, LiveFails } from "../lib/parts";\n${SERVER}export const revalidate = 60;\nexport const loader = () => ({ row: ${row("kept")} });\nexport default ({ row }: any) => <main>{row.id}<Kept id={row.id} /><Live id={row.id} /><LiveFails id={row.id} /></main>;\n`,
  // pages React hydrates, under a layout with an interceptor that has a loader of its own
  "pages/live/_layout.tsx": `export const loader = () => ({ frame: "the hydrated layout's" });\nexport default ({ children, modal }: any) => <section>{children}{modal}</section>;\n`,
  "pages/live/(@modal)/default.tsx": `export default () => null;\n`,
  "pages/live/(@modal)/(.)photo.tsx": `export const loader = () => ({ small: "the interceptor's own" });\nexport default ({ small }: any) => <dialog open>{small}</dialog>;\n`,
  // a server page under the same layout
  "pages/live/server.tsx": `${SERVER}export const loader = () => ({ page: ${row("beside")} });\nexport default ({ page }: any) => <main>{page.id}</main>;\n`,
  "pages/live/index.tsx": `export const loader = () => ({ word: "the hydrated page's" });\nexport default ({ word }: any) => <main>{word}</main>;\n`,
  "pages/live/photo.tsx": `export const loader = () => ({ big: ["undrawn", "target"].join("-") });\nexport default ({ big }: any) => <main>{big.length}</main>;\n`,
  "pages/_404.tsx": `${SERVER}${EXPORTED}export const loader = () => ({ item: ${row("404")} });\nexport default ({ item }: any) => <main>{item?.id} not here</main>;\n`,
  "pages/_500.tsx": `${SERVER}export const loader = () => ({ item: ${row("500")} });\nexport default ({ item }: any) => <main>{item?.id} it failed</main>;\n`,
}, { BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_CSRF: "0" });

const leaks = (text: string) => [...new Set(text.match(/undrawn-[\w-]+/g) ?? [])];

describe.skipIf(!servable)("a server page's loader data that it does not draw", () => {
  let at: Served;
  let build = "";
  beforeAll(async () => {
    await app.make();
    at = await app.serve();
    build = readNavigation(join(app.dir, ".borgo"))!.build;
  }, 300_000);
  afterAll(() => app.clean(), 60_000);

  const SERVED = ["/", "/area", "/area/item", "/area/small", "/area/broken", "/kept", "/live/server", "/nowhere"];
  const drawn: Record<string, string> = { "/area": "page-id", "/area/item": "item-id", "/area/small": "behind-id", "/kept": "kept-id", "/live/server": "beside-id", "/nowhere": "not here" };
  const props = async (path: string, init: RequestInit = {}) => {
    const res = await at.get(`${path}${path.includes("?") ? "&" : "?"}__borgo=props`, "", init);
    return { ...res, json: res.headers.get("content-type")?.includes("json") ? JSON.parse(res.text) : null };
  };
  const nav = (path: string) => at.get(`${path}${path.includes("?") ? "&" : "?"}__borgo=nav&__borgo_build=${build}`, "", { headers: { "X-Borgo-Nav": "1" } });

  test("is not in its document, drawn once or served from the front's cache", async () => {
    for (const path of [...SERVED, "/kept", "/kept"]) {
      const { text } = await at.get(path);
      expect({ path, leaks: leaks(text), drawn: text.includes(drawn[path] ?? "") }).toEqual({ path, leaks: [], drawn: true });
    }
    await at.kept("/kept");
    const { text, cache } = await at.get("/kept");
    expect({ cache, leaks: leaks(text), kept: text.includes("kept kept-id"), live: text.includes("live kept-id") }).toEqual({ cache: "hit", leaks: [], kept: true, live: true });
  });

  test("is not in the props a navigation asks for: none is sent, of the page, of its layouts or of its slots", async () => {
    for (const path of SERVED) {
      const { status, text, json } = await props(path);
      expect({ path, leaks: leaks(text) }).toEqual({ path, leaks: [] });
      if (status === 200) expect({ path, props: json?.props }).toEqual({ path, props: {} });
    }
    // and a page that hydrates is sent what it is mounted with, its layouts' beside it
    expect((await props("/live")).json.props).toMatchObject({ word: "the hydrated page's" });
    expect((await props("/live")).text).toContain("the hydrated layout's");
  });

  test("is not in them where the page being left has an interceptor for it, with a loader of its own or without", async () => {
    for (const [to, from] of [["/area/item", "/area"], ["/area/small", "/area"], ["/area/small", "/live"], ["/live/server", "/live"], ["/area/item", "/area/item"]]) {
      const { json, text } = await props(`${to}?__borgo_from=${encodeURIComponent(from!)}`);
      expect({ to, from, props: json.props, leaks: leaks(text) }).toEqual({ to, from, props: {}, leaks: [] });
    }
  });

  test("an interceptor between pages that hydrate is sent its own props, and nothing of the page behind it or of a layout above it", async () => {
    const { json, text } = await props("/live/photo?__borgo_from=%2Flive");
    expect({ intercept: json.intercept, props: json.props, leaks: leaks(text) }).toEqual({ intercept: { layout: 1, slot: "modal" }, props: { small: "the interceptor's own" }, leaks: [] });
  });

  test("is not in the answer to a form sent by script; what the action returned is", async () => {
    const post = (path: string, headers: Record<string, string>) => at.get(path, "", { method: "POST", body: new URLSearchParams({ a: "b" }), headers });
    const said = await post("/area/item", { "X-Borgo-Action": "1", Accept: "application/json" });
    expect(leaks(said.text)).toEqual([]);
    expect(JSON.parse(said.text)).toMatchObject({ props: {}, actionData: { said: "what the action returned" }, route: "area/item.tsx" });
    for (const [path, headers] of [["/area/item", {}], ["/area/item?say=throw", {}], ["/area/item?say=throw", { "X-Borgo-Action": "1" }], ["/area", { "X-Borgo-Action": "1" }], ["/nowhere", { "X-Borgo-Action": "1" }]] as const) {
      const { text } = await post(path, headers);
      expect({ path, headers, leaks: leaks(text) }).toEqual({ path, headers, leaks: [] });
    }
  });

  test("is not in the lines of a navigation by data, kept or not, nor in those of a page shown over another", async () => {
    for (const path of [...SERVED, "/kept"]) {
      const { text } = await nav(path);
      expect({ path, leaks: leaks(text) }).toEqual({ path, leaks: [] });
    }
    expect((await nav("/area/item")).text).toContain("item-id");
    for (const [to, shown] of [["/area/item", "item-id"], ["/area/small", "interceptor-id"]]) {
      const { text } = await nav(`${to}?__borgo_from=%2Farea`);
      expect({ to, leaks: leaks(text), over: text.includes('"over"'), shown: text.includes(shown!) }).toEqual({ to, leaks: [], over: true, shown: true });
    }
  });

  test("is not in the log of the server either, and no file a browser may fetch has the loaders", () => {
    expect(leaks(at.said)).toEqual([]);
    const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)])) : []);
    const served = files(join(app.dir, "public"));
    expect(served.length).toBeGreaterThan(3);
    expect(served.filter((file) => leaks(readFileSync(file, "latin1")).length)).toEqual([]);
  });

  test("is not in what borgo dev answers: the pages, their props, the error overlay, the record of a render", async () => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/doors-render-dev.ts")], { cwd: app.dir, env: { ...process.env, BORGO_HOST: "127.0.0.1", BORGO_ENGINE: "2", BORGO_NAVIGATION: "1", BORGO_CSRF: "0" }, stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 120_000 });
    try {
      let said = "";
      let ready: { port: number; key: string } | null = null;
      const decoder = new TextDecoder();
      for await (const chunk of proc.stdout) {
        said += decoder.decode(chunk, { stream: true });
        const found = /DOORS-READY (\{.*\})/.exec(said);
        if (found && (ready = JSON.parse(found[1]!))) break;
      }
      if (!ready) throw new Error(`the dev render service said:\n${said}`);
      const ask = async (path: string, init: RequestInit = {}) => {
        const res = await fetch(`http://127.0.0.1:${ready.port}${path}`, { redirect: "manual", ...init, headers: { "X-Borgo-Internal": ready.key, "X-Borgo-Dev-Caller": "1", Host: "localhost:3000", ...(init.headers as Record<string, string>) } });
        return res.text();
      };
      let token = "";
      for (const path of SERVED) {
        const text = await ask(path);
        token ||= /__BORGO_DEV__="([0-9a-f]{32})"/.exec(text)?.[1] ?? "";
        expect({ path, leaks: leaks(text) }).toEqual({ path, leaks: [] });
        for (const door of [`${path}?__borgo=props`, `${path}?__borgo=props&__borgo_from=%2Farea`]) expect({ door, leaks: leaks(await ask(door)) }).toEqual({ door, leaks: [] });
        const record = await ask(`/__borgo/dev/inspect.json?path=${encodeURIComponent(path)}`, { headers: { "X-Borgo-Dev-Token": token } });
        expect({ record: path, leaks: leaks(record) }).toEqual({ record: path, leaks: [] });
      }
      expect(token).not.toBe("");
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 150_000);

  test("is in no file borgo export writes", async () => {
    // (an export has no page with an action, no interceptor to go to, and no page that fails)
    await at.stop();
    for (const gone of ["pages/area/item.tsx", "pages/area/broken.tsx", "pages/area/(@modal)/(.)item.tsx"]) rmSync(join(app.dir, gone));
    await app.borgo("export");
    const out = join(app.dir, "dist/site");
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
    const written = files(out).filter((file) => /\.(html|js|json|xml|txt|map)$/.test(file));
    expect(readFileSync(join(out, "area/index.html"), "utf8")).toContain("page-id");
    expect(written.filter((file) => leaks(readFileSync(file, "utf8")).length)).toEqual([]);
  }, 240_000);
});
