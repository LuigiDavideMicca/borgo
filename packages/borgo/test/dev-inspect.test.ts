import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInspector, DEV_INSPECT_PATH, type InspectedRoute } from "../src/dev-inspect";

const TOKEN = "t".repeat(32);
const DEV = { "x-borgo-dev-caller": "1", "x-borgo-dev": TOKEN };
const route = (over: Partial<InspectedRoute> = {}): InspectedRoute => ({ pattern: "/tasks/:id", file: "tasks/[id].tsx", layouts: ["_layout.tsx"], module: {}, ...over });

const upstream = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new Response("x", { status: new URL(req.url).pathname.endsWith("/none") ? 404 : 200 }) });
const api = `http://127.0.0.1:${upstream.port}`;
const inspector = createInspector({ api, routes: () => ["GET /api/tasks/{id}", "GET /api/tasks/done", "GET /api/files/{path...}", "POST /api/{kind}/all"], policyFor: (one, why) => (one.pattern === "/news" ? { seconds: 60, tags: ["news"] } : (why(`${one.pattern}: exports revalidate but it is guarded`), null)) });
afterAll(() => {
  inspector.restore();
  upstream.stop(true);
});

const ask = (path: string, headers: Record<string, string> = {}, options: { behindFront?: boolean; method?: string } = {}) => {
  const url = new URL(`http://127.0.0.1:3000${path}`);
  return inspector.answer(new Request(url, { method: options.method ?? "GET", headers: { host: "127.0.0.1:3000", ...headers } }), url, { behindFront: options.behindFront ?? true, token: TOKEN });
};
const read = async (path: string) => (await ask(`${DEV_INSPECT_PATH}?path=${encodeURIComponent(path)}`, DEV))!.json();
const render = (path: string, one: InspectedRoute, body: () => Promise<unknown> = async () => {}, status = 200) =>
  inspector.watch(new URL(`http://127.0.0.1:3000${path}`), async () => {
    inspector.rendering(one);
    await body();
    return new Response("page", { status });
  });

describe("what the inspector says of a page", () => {
  test("its route, its layouts, how it was made, and the api calls of that render and of no other", async () => {
    await Promise.all([
      render("/tasks/7", route(), async () => {
        await fetch(`${api}/api/tasks/7?key=SECRET-1&page=2`, { headers: { authorization: "SECRET-2", cookie: "SECRET-3" } });
        await fetch(`${api}/api/none`, { method: "POST", body: "SECRET-4" });
      }),
      render("/news", route({ pattern: "/news", file: "news.tsx" }), () => fetch(`${api}/api/news`)),
    ]);
    const seen = await read("/tasks/7");
    expect(seen).toMatchObject({ version: 1, path: "/tasks/7", route: { pattern: "/tasks/:id", file: "tasks/[id].tsx", layouts: ["_layout.tsx"] }, render: { by: "document", status: 200, hydrate: "full" } });
    expect(seen.api.map((call: Record<string, unknown>) => [call.method, call.path, call.query, call.status])).toEqual([
      ["GET", "/api/tasks/{id}", ["key", "page"], 200],
      ["POST", "/api/none", [], 404],
    ]);
    expect((await read("/news")).api).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain("SECRET");
  });

  test("why it is not kept, and what is kept of one that is", async () => {
    await render("/tasks/7", route());
    expect((await read("/tasks/7")).cache).toEqual({ kept: false, why: "exports revalidate but it is guarded" });
    await render("/news", route({ pattern: "/news", file: "news.tsx" }));
    expect((await read("/news")).cache).toEqual({ kept: true, seconds: 60, tags: ["news"] });
  });

  test("a navigation is the same address, without borgo's own parameters, and is said to be one", async () => {
    await render("/tasks/7?a=1&__borgo=props&__borgo_from=%2F", route({ module: { hydrate: "visible" } }));
    expect(await read("/tasks/7?a=1")).toMatchObject({ path: "/tasks/7?a=1", render: { by: "navigation", hydrate: "visible" } });
  });

  test("a call that was refused, one to another origin by its origin alone, and a long secret in a path", async () => {
    await render("/x", route(), async () => {
      await fetch("http://127.0.0.1:1/bot123:SECRET/send").catch(() => {});
      await fetch(`${api}/api/reset/abcdef0123456789abcdef0123456789`);
    });
    const { api: calls } = await read("/x");
    expect(calls[0]).toMatchObject({ origin: "http://127.0.0.1:1", path: "", status: null });
    expect(calls[1].path).toBe("/api/reset/(hidden)");
  });

  test("a call the app has a route for is said by the route, and of any other only what reads as a word", async () => {
    await render("/y", route(), async () => {
      for (const path of ["/api/tasks/K7Q2", "/api/tasks/done", "/api/files/a/b/secret", "/api/invite/QX7P", "/api/invite/483920", "/api/invite/12", "/api/user/jo@example.com", "/api/user/jo%40x", "/api/open/averylongsecret", "/api/open/sesame"]) await fetch(api + path);
      await fetch(`${api}/api/tasks/9`, { method: "DELETE" });
      await fetch(`${api}/api/list?page=1&pageSize=2&sort_by=x&QX7P=1&averyveryverylongsecretname=1&jo%40x.io=1&%3Cb%3E=1`);
    });
    const { api: calls } = await read("/y");
    expect(calls.map((call: { path: string }) => call.path)).toEqual([
      "/api/tasks/{id}",
      "/api/tasks/done",
      "/api/files/{path...}",
      "/api/invite/(hidden)",
      "/api/invite/(hidden)",
      "/api/invite/12",
      "/api/user/(hidden)",
      "/api/user/(hidden)",
      "/api/open/(hidden)",
      "/api/open/sesame",
      // not a route: no DELETE there
      "/api/tasks/9",
      "/api/list",
    ]);
    expect(calls.at(-1).query).toEqual(["page", "pageSize", "sort_by", "(hidden)"]);
  });

  test("an address nothing rendered, and a memory with an end", async () => {
    expect(await read("/never")).toEqual({ version: 1, path: "/never", route: null });
    for (let i = 0; i < 300; i++) await render(`/many/${i}`, route());
    expect((await read("/many/0")).route).toBeNull();
    expect((await read("/many/299")).route).not.toBeNull();
    await render("/loop", route(), async () => {
      for (let i = 0; i < 120; i++) await fetch(`${api}/api/${i}`);
    });
    const { api: calls, more } = await read("/loop");
    expect([calls.length, more]).toEqual([100, 20]);
  });

  test("an answer with no page of the app in it leaves no record", async () => {
    await inspector.watch(new URL("http://127.0.0.1:3000/robots.txt"), async () => new Response("x"));
    expect((await read("/robots.txt")).route).toBeNull();
  });
});

describe("who is told", () => {
  const at = `${DEV_INSPECT_PATH}?path=/`;
  test("the developer's page, by its token", async () => {
    expect(ask("/__borgo/dev/errors.json", DEV)).toBeNull();
    expect(ask(at, DEV)!.status).toBe(200);
    expect(ask(at, DEV)!.headers.get("cache-control")).toBe("no-store");
    expect(ask(at, { "x-borgo-dev-caller": "1" })!.status).toBe(403);
    expect(ask(at, { ...DEV, "x-borgo-dev": "u".repeat(32) })!.status).toBe(403);
    expect(ask(at, DEV, { method: "POST" })!.status).toBe(405);
  });

  test("and nobody else: another machine, another origin, a name pointed here, a script of another site, a proxy", () => {
    const refused: Record<string, string>[] = [
      { "x-borgo-dev": TOKEN },
      { ...DEV, origin: "https://evil.test" },
      { ...DEV, host: "evil.test:3000" },
      { ...DEV, host: "127.0.0.1.nip.io:3000" },
      { ...DEV, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "script" },
      { ...DEV, "sec-fetch-site": "same-site" },
    ];
    for (const headers of refused) expect(ask(at, headers)!.status).toBe(403);
    expect(ask(at, { "x-borgo-dev": TOKEN, "x-forwarded-for": "203.0.113.9" }, { behindFront: false })!.status).toBe(403);
  });
});

describe("a production build", () => {
  const app = join(import.meta.dir, "../../../examples/tasks");
  test.skipIf(!existsSync(join(app, "node_modules/react")))(
    "holds no word of the inspector, of the bar or of the dev frames",
    async () => {
      const dir = mkdtempSync(join(app, "borgo-no-inspector-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages"));
        writeFileSync(join(dir, "pages/index.tsx"), 'import { useState } from "react";\nexport default () => <h1>{useState(1)[0]}</h1>;\n');
        writeFileSync(join(dir, "pages/_layout.tsx"), "export default ({ children }: { children: unknown }) => <div>{children as never}</div>;\n");
        process.chdir(dir);
        const { buildAssets } = await import("../src/build");
        const built = await buildAssets(false);
        expect("graph" in built).toBe(false);
        for (const name of readdirSync(join(dir, "public/assets"))) {
          expect(name).not.toStartWith("dev-");
          if (!/\.(js|css|html)$/.test(name)) continue;
          expect(readFileSync(join(dir, "public/assets", name), "utf8")).not.toMatch(/__borgo\/dev|borgo-dev-tools|X-Borgo-Dev|__BORGO_BUILD__|dev-frames/);
        }
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
