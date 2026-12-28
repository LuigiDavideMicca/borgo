// borgo-framework/permissions on its own, against an api of this test's: what
// is a yes, what an answer is remembered for, whom Go is asked about, and what
// tsc refuses. Every door of an app asking it is test/authz-doors.test.ts.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PRIVATE_RENDER_HEADER, permissionScope, permissionSlot } from "../src/permission-scope";
import { can, denied, requires } from "../src/permissions";

let answer: () => Response | Promise<Response> = () => Response.json({ allowed: true, session: true });
const asked: Array<{ path: string; method: string; body: Record<string, unknown>; session: string | null; cookie: string | null; key: string | null }> = [];
const go = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    asked.push({
      path: new URL(req.url).pathname,
      method: req.method,
      body: (await req.json()) as Record<string, unknown>,
      session: req.headers.get("x-borgo-session"),
      cookie: req.headers.get("cookie"),
      key: req.headers.get("x-borgo-internal"),
    });
    return answer();
  },
});
afterAll(() => go.stop(true));

let warned: string[] = [];
beforeEach(() => {
  warned = [];
  asked.length = 0;
  answer = () => Response.json({ allowed: true, session: true });
});

const scope = (init: { method?: string; cookie?: string; stated?: string | null; kept?: boolean; api?: string } = {}) =>
  permissionScope({
    req: new Request("http://localhost/", { method: init.method ?? "GET", headers: init.cookie ? { cookie: init.cookie } : {} }),
    api: init.api ?? `http://127.0.0.1:${go.port}`,
    headers: { "X-Borgo-Internal": "key" },
    retries: 0,
    stated: init.stated === undefined ? "ada" : init.stated,
    kept: init.kept ?? false,
    freshCookies: (cookie, set) => [cookie, ...set.map((c) => c.split(";")[0])].filter(Boolean).join("; "),
    warn: (line) => warned.push(line),
  });
const html = (headers: Record<string, string> = {}) => new Response("x", { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public", ...headers } });
const sealed = (s: ReturnType<typeof scope>, res: Response) => {
  s.seal(res);
  return [res.headers.get("cache-control"), res.headers.get(PRIVATE_RENDER_HEADER)];
};

describe("a question", () => {
  test("goes to Go with the session the front stated and the boot key, and never the browser's cookie", async () => {
    expect(await scope({ cookie: "borgo_session=eve" }).ask("doc.read", 7)).toEqual({ allowed: true, session: true });
    expect(asked).toEqual([{ path: "/__borgo/permit", method: "POST", body: { action: "doc.read", resource: "7" }, session: "ada", cookie: null, key: "key" }]);
  });

  test("a yes is the word true, and everything else a no", async () => {
    const answers: Array<() => Response> = [
      () => Response.json({ allowed: "true", session: true }),
      () => Response.json({ allowed: 1 }),
      () => Response.json({}),
      () => Response.json(null),
      () => Response.json(true),
      () => new Response("true"),
      () => new Response(null, { status: 204 }),
      () => Response.json({ allowed: true, session: true }, { status: 500 }),
      () => Response.json({ allowed: true, session: true }, { status: 404 }),
      () => new Response("<h1>", { headers: { "Content-Type": "application/json" } }),
    ];
    for (const [i, one] of answers.entries()) {
      answer = one;
      expect([i, (await scope().ask("a", undefined)).allowed]).toEqual([i, false]);
    }
    expect(asked).toHaveLength(answers.length);
  });

  test("Go out of reach is a no, said in the log", async () => {
    const gone = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const api = `http://127.0.0.1:${gone.port}`;
    await gone.stop(true);
    expect(await scope({ api }).ask("a", undefined)).toEqual({ allowed: false, session: true });
    expect(await scope({ api, stated: null }).ask("a", undefined)).toEqual({ allowed: false, session: false });
    expect(warned).toHaveLength(2);
    expect(warned[0]).toContain("permission a was denied, not decided");
  });

  test("an id that is no id is a no, without asking", async () => {
    for (const id of [["7"], {}, { toString: () => "7" }, null, true, () => "7"]) expect((await scope().ask("doc.read", id)).allowed).toBe(false);
    expect(asked).toEqual([]);
    expect(warned).toHaveLength(6);
  });

  test("is remembered for one GET, by action and id, and never past a session that was written", async () => {
    const one = scope({ cookie: "borgo_session=old" });
    await Promise.all([one.ask("a", undefined), one.ask("a", undefined), one.ask("a", 1), one.ask("a", "1"), one.ask("a", 2)]);
    expect(asked.map((q) => q.body.resource)).toEqual(["", "1", "2"]);
    await scope().ask("a", 1);
    expect(asked).toHaveLength(4);
    one.wrote(["theme=dark; Path=/"]);
    await one.ask("a", 1);
    expect(asked).toHaveLength(4);
    one.wrote(["borgo_session=new; Path=/"]);
    answer = () => Response.json({ allowed: false, session: true });
    expect((await one.ask("a", 1)).allowed).toBe(false);
    expect(asked[4]).toEqual({ path: "/__borgo/permit", method: "POST", body: { action: "a", resource: "1", before: "borgo_session=old" }, session: "ada", cookie: "borgo_session=old; theme=dark; borgo_session=new", key: "key" });
  });

  test("of a request that may change something is asked every time", async () => {
    const post = scope({ method: "POST" });
    await post.ask("a", 1);
    await post.ask("a", 1);
    expect(asked).toHaveLength(2);
  });

  test("of a render that is kept is a no, and nobody is asked", async () => {
    const kept = scope({ kept: true });
    expect(await kept.ask("a", 1)).toEqual({ allowed: false, session: false });
    expect(asked).toEqual([]);
    expect(sealed(kept, html())).toEqual(["private, no-store", "1"]);
  });
});

test("an answer is private when it asked, and when it may still ask", async () => {
  const one = scope();
  expect(sealed(one, html({ "Content-Length": "1" }))).toEqual(["public", null]);
  expect(sealed(one, Response.json({}, { headers: { "Cache-Control": "public" } }))).toEqual(["public", null]);
  expect(sealed(one, html())).toEqual(["private, no-store", "1"]);
  expect(sealed(scope({ kept: true }), html())).toEqual(["public", null]);
  await one.ask("a", undefined);
  expect(sealed(one, html({ "Content-Length": "1" }))).toEqual(["private, no-store", "1"]);
  // for having asked, whatever came of it
  const wrong = scope();
  await wrong.ask("a", {});
  expect(sealed(wrong, html({ "Content-Length": "1" }))).toEqual(["private, no-store", "1"]);
});

describe("can, denied and requires", () => {
  const slot = permissionSlot();
  const within = async <T>(init: Parameters<typeof scope>[0], run: () => Promise<T>) => {
    const was = slot.current;
    const one = scope(init);
    slot.current = () => one;
    try {
      return await run();
    } finally {
      slot.current = was;
    }
  };
  const ask = can as (action: string, resource?: string | number) => Promise<boolean>;
  const refuse = denied as (action: string, resource?: string | number) => Promise<Response | null>;

  test("outside a request there is nobody to ask about", async () => {
    const was = slot.current;
    slot.current = null;
    try {
      await expect(ask("a")).rejects.toThrow("outside a request");
      await expect(refuse("a")).rejects.toThrow("outside a request");
    } finally {
      slot.current = was;
    }
  });

  test("401 for nobody, 403 for somebody, null for who may", async () => {
    expect(await within({}, () => ask("a"))).toBe(true);
    expect(await within({}, () => refuse("a"))).toBeNull();
    answer = () => Response.json({ allowed: false, session: true });
    const no = (await within({}, () => refuse("a")))!;
    expect([no.status, no.headers.get("cache-control"), await no.text()]).toEqual([403, "private, no-store", "forbidden"]);
    answer = () => Response.json({ allowed: false, session: false });
    expect((await within({ stated: null }, () => refuse("a")))!.status).toBe(401);
  });

  test("a guard asks about the thing its function names, and one that throws lets nobody in", async () => {
    const guard = (requires as (action: string, of?: (ctx: { params: Record<string, string> }) => string) => (ctx: unknown) => Promise<unknown>)("doc.read", ({ params }) => params.id!);
    expect(await within({}, () => guard({ params: { id: "7" } }))).toBeUndefined();
    expect(asked[0]!.body).toEqual({ action: "doc.read", resource: "7" });
    answer = () => Response.json({ allowed: false, session: true });
    expect(((await within({}, () => guard({ params: { id: "7" } }))) as Response).status).toBe(403);
    await expect(within({}, () => guard({}))).rejects.toThrow();
  });
});

const probe = `
import { can, denied, requires, type PermissionAction } from "borgo-framework/permissions";

declare module "borgo-framework" {
  interface Permissions {
    "tasks.list": false;
    "tasks.delete": true;
  }
}

export async function typed() {
  const may: boolean = await can("tasks.list");
  await can("tasks.delete", 7);
  const no: Response | null = await denied("tasks.delete", "7");
  const action: PermissionAction = "tasks.list";
  // @ts-expect-error no such action
  await can("tasks.lst");
  // @ts-expect-error no such action
  await denied("tasks.delte", 7);
  // @ts-expect-error which task?
  await can("tasks.delete");
  // @ts-expect-error a list is of nothing in particular
  await can("tasks.list", 7);
  // @ts-expect-error an id is a string or a number
  await can("tasks.delete", undefined);
  return [may, no, action];
}
export const guards = [requires("tasks.list"), requires("tasks.delete", ({ params }) => params.id!)];
// @ts-expect-error no such action
requires("tasks.lst");
// @ts-expect-error which task?
requires("tasks.delete");
`;

test("tsc refuses an action that is not declared, and one asked about nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-permission-types-"));
  try {
    writeFileSync(join(dir, "probe.ts"), probe);
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ESNext", "DOM", "DOM.Iterable"],
          jsx: "react-jsx",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
          types: ["bun"],
          typeRoots: [resolve(import.meta.dir, "../../../node_modules/@types")],
          paths: {
            "borgo-framework": [resolve(import.meta.dir, "../src/index.ts")],
            "borgo-framework/permissions": [resolve(import.meta.dir, "../src/permissions.ts")],
            react: [resolve(import.meta.dir, "../../../node_modules/@types/react")],
            "react/*": [resolve(import.meta.dir, "../../../node_modules/@types/react/*")],
          },
        },
        files: ["probe.ts"],
      }),
    );
    const { stdout, exitCode } = Bun.spawnSync([process.execPath, "x", "tsc", "-p", dir], { cwd: resolve(import.meta.dir, "../../..") });
    expect([stdout.toString().split("\n").filter((line) => line.startsWith("probe") || line.includes("probe.ts")), exitCode]).toEqual([[], 0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
