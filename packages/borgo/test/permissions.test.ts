// borgo-framework/permissions on its own, against an api of this test's: what
// is a yes, what an answer is remembered for, whom Go is asked about, and what
// tsc refuses. Every door of an app asking it is test/authz-doors.test.ts.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PRIVATE_RENDER_HEADER, permissionScope, permissionSlot } from "../src/permission-scope";
import { can, canEach, denied, requires } from "../src/permissions";

type Turn = { questions: Array<{ action: string; resources: string[] }>; changes: number; moving?: true; cookies?: string[] };
type Question = { action: string; resources: string[]; changes: number; moving?: true; cookies?: string[] };
const each = (turn: Turn, allowed: (id: string, action: string) => unknown, session = true) =>
  Response.json({ answers: turn.questions.map((q) => ({ allowed: q.resources.map((id) => allowed(id, q.action)) })), session });
const yes = (turn: Turn, session = true) => each(turn, () => true, session);
const no = (turn: Turn, session = true) => each(turn, () => false, session);
let answer: (turn: Turn) => Response | Promise<Response> = yes;
// each question with what its turn said, and each turn
const asked: Array<Question> = [];
const turns: Array<Turn> = [];
let last: Request | undefined;
const go = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    last = req;
    const { questions, ...said } = (await req.json()) as Turn;
    turns.push({ questions, ...said });
    asked.push(...questions.map((q) => ({ ...q, ...said })));
    return answer(turns.at(-1)!);
  },
});
afterAll(() => go.stop(true));

let warned: string[] = [];
let failed: string[] = [];
beforeEach(() => {
  warned = [];
  failed = [];
  asked.length = turns.length = 0;
  answer = yes;
});

const scope = (init: { method?: string; cookie?: string; kept?: boolean; api?: string; signal?: AbortSignal } = {}) =>
  permissionScope({
    req: new Request("http://localhost/", { method: init.method ?? "GET", headers: init.cookie ? { cookie: init.cookie } : {}, ...(init.signal ? { signal: init.signal } : {}) }),
    api: init.api ?? `http://127.0.0.1:${go.port}`,
    headers: { "X-Borgo-Internal": "key", "X-Borgo-Page": "p1" },
    retries: 0,
    kept: init.kept ?? false,
    jars: (set) => [[init.cookie, ...set.map((c) => c.split(";")[0])].filter(Boolean).join("; ")],
    warn: (line) => warned.push(line),
    failed: (error) => failed.push(error.message),
  });
const html = (headers: Record<string, string> = {}, status = 200) => new Response(status === 204 ? null : "x", { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public", ...headers } });
const sealed = (s: ReturnType<typeof scope>, res: Response) => {
  s.seal(res);
  return [res.headers.get("cache-control"), res.headers.get(PRIVATE_RENDER_HEADER)];
};
const first = async (s: ReturnType<typeof scope>, action: string, id?: unknown) => (await s.ask(action, [id])).allowed[0];

describe("a question", () => {
  test("goes to Go with the page's name and the boot key, and says nothing of who asks", async () => {
    expect(await scope({ cookie: "borgo_session=eve" }).ask("doc.read", [7])).toEqual({ allowed: [true], session: true });
    expect(asked).toEqual([{ action: "doc.read", resources: ["7"], changes: 0 }]);
    const h = last!.headers;
    expect([last!.method, new URL(last!.url).pathname, h.get("x-borgo-page"), h.get("x-borgo-internal"), h.get("cookie"), h.get("x-borgo-session")]).toEqual(["POST", "/__borgo/permit", "p1", "key", null, null]);
  });

  test("a yes is the word true, and everything else a no", async () => {
    const answers: Array<() => Response> = [
      () => Response.json({ answers: [{ allowed: ["true"] }], session: true }),
      () => Response.json({ answers: [{ allowed: [1] }] }),
      () => Response.json({ answers: [{ allowed: true }] }),
      () => Response.json({ answers: [{ allowed: [true, true] }] }),
      () => Response.json({ answers: [{ allowed: [] }] }),
      () => Response.json({ answers: [{ allowed: [true] }, { allowed: [true] }] }),
      () => Response.json({ answers: [null] }),
      () => Response.json({ answers: [true] }),
      () => Response.json({ allowed: [true], session: true }),
      () => Response.json({}),
      () => Response.json(null),
      () => Response.json(true),
      () => new Response("true"),
      () => new Response(null, { status: 204 }),
      () => Response.json({ answers: [{ allowed: [true] }], session: true }, { status: 500 }),
      () => Response.json({ answers: [{ allowed: [true] }], session: true }, { status: 404 }),
      () => new Response("<h1>", { headers: { "Content-Type": "application/json" } }),
    ];
    for (const [i, one] of answers.entries()) {
      answer = one;
      expect([i, await first(scope(), "a")]).toEqual([i, false]);
    }
    expect(asked).toHaveLength(answers.length);
  });

  test("Go out of reach is a no, said in the log and in the overlay", async () => {
    const gone = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const api = `http://127.0.0.1:${gone.port}`;
    await gone.stop(true);
    expect(await scope({ api }).ask("a", ["1", "2"])).toEqual({ allowed: [false, false], session: false });
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('permission "a" was denied, not decided');
    expect(failed).toEqual(warned);
  });

  test("what was asked writes no line of the log", async () => {
    answer = () => new Response("x\nborgo: forged", { status: 500 });
    await first(scope(), "a\nborgo: forged \u001b[31m", 1);
    expect(warned).toHaveLength(1);
    expect(warned[0]).not.toMatch(/[\n\r\u001b]/);
  });

  test("why borgo dev's Go denied is shown in the overlay", async () => {
    answer = () => Response.json({ answers: [{ allowed: [false], why: "the store is down" }], session: true });
    await first(scope(), "a");
    expect(failed).toEqual(['permission "a" was denied, not decided: the store is down']);
  });

  test("an id that is no id is a no, and Go is asked only whether anybody is signed in", async () => {
    for (const id of [["7"], {}, { toString: () => "7" }, null, true, () => "7", NaN, 1.5, 2 ** 53, 9007199254740993]) expect(await scope().ask("doc.read", [id])).toEqual({ allowed: [false], session: true });
    expect(asked.every((q) => q.action === "" && q.resources[0] === "")).toBe(true);
    expect(warned).toHaveLength(10);
    // one wrong in a list is the whole list
    expect((await scope().ask("doc.read", [1, null, 3])).allowed).toEqual([false, false, false]);
  });

  test("is remembered for one GET, by action and ids, and never past a change", async () => {
    const one = scope({ cookie: "borgo_session=old" });
    await one.ask("a", [undefined]);
    await one.ask("a", [undefined]);
    await one.ask("a", [1]);
    await one.ask("a", ["1"]);
    await one.ask("a", [1, 2]);
    expect(asked.map((q) => q.resources)).toEqual([[""], ["1"], ["1", "2"]]);
    await scope().ask("a", [1]);
    expect(asked).toHaveLength(4);
    const over = one.sending();
    answer = no;
    // sent, and nothing has answered: it may have been carried out
    expect(await first(one, "a", 1)).toBe(false);
    expect(asked[4]).toEqual({ action: "a", resources: ["1"], changes: 1, moving: true });
    over();
    over();
    await one.ask("a", [1]);
    expect(asked[5]).toEqual({ action: "a", resources: ["1"], changes: 2 });
    one.changed(["borgo_session=new; Path=/"]);
    await one.ask("a", [1]);
    expect(asked[6]).toEqual({ action: "a", resources: ["1"], changes: 3, cookies: ["borgo_session=old; borgo_session=new"] });
  });

  test("of a request that may change something is asked every time", async () => {
    const post = scope({ method: "POST" });
    await post.ask("a", [1]);
    await post.ask("a", [1]);
    post.exported()();
    await post.ask("a", [1]);
    scope().exported()();
    expect(asked.map((q) => q.changes)).toEqual([0, 0, 2]);
  });

  test("goes with the others of its turn, each answered as if alone", async () => {
    answer = (turn) => each(turn, (id, action) => (action === "a" ? id !== "2" : id === ""));
    const one = scope();
    const got = await Promise.all([one.ask("a", [1]), one.ask("a", ["2"]), one.ask("b", [undefined]), one.ask("a", [undefined]), one.ask("a", [3, 2, 3]), one.ask("b", [9])]);
    expect(got.map((a) => a.allowed)).toEqual([[true], [false], [true], [true], [true, false, true], [false]]);
    expect(turns).toEqual([
      {
        questions: [
          { action: "a", resources: ["1", "2", "3"] },
          { action: "b", resources: [""] },
          // Go refuses a question about no id whole, so it goes alone
          { action: "a", resources: [""] },
          { action: "b", resources: ["9"] },
        ],
        changes: 0,
      },
    ]);
  });

  test("a thousand of them are a call, and no more than four wait at a time", async () => {
    const one = scope();
    await Promise.all(Array.from({ length: 1000 }, (_, i) => one.ask("a", [i])));
    expect(turns).toHaveLength(1);
    // and one that takes a few steps to come to its question is of the turn
    const slower = async (id: number) => {
      for (let i = 0; i < 20; i++) await null;
      return one.ask("a", [id]);
    };
    await Promise.all([one.ask("a", [1000]), slower(1001), slower(1002)]);
    expect(turns).toHaveLength(2);
    turns.length = 0;
    let open = 0;
    let most = 0;
    answer = async (turn) => {
      most = Math.max(most, ++open);
      await Bun.sleep(5);
      open--;
      return yes(turn);
    };
    const many = scope();
    const got = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        await Bun.sleep(i % 40);
        return first(many, "b", i);
      }),
    );
    expect([got.every((may) => may === true), most <= 4, turns.length < 41]).toEqual([true, true, true]);
  });

  test("ends with the visitor, and nothing is said of it", async () => {
    const left = new AbortController();
    answer = () => new Promise(() => {});
    const waiting = first(scope({ signal: left.signal }), "a");
    await Bun.sleep(30);
    left.abort();
    expect(await waiting).toBe(false);
    expect(warned).toEqual([]);
  });

  test("of a render that is kept is a no, and nobody is asked", async () => {
    const kept = scope({ kept: true });
    expect(await kept.ask("a", [1])).toEqual({ allowed: [false], session: false });
    expect(asked).toEqual([]);
    expect(sealed(kept, html())).toEqual(["private, no-store", "1"]);
  });
});

test("an answer is private when it asked, and when it may still ask", async () => {
  // a page that hydrates has nothing that could ask once its headers are gone
  expect(sealed(scope(), html())).toEqual(["public", null]);
  const late = scope();
  late.late();
  expect(sealed(late, html({ "Content-Length": "1" }))).toEqual(["public", null]);
  expect(sealed(late, html({}, 302))).toEqual(["public", null]);
  expect(sealed(late, html({}, 204))).toEqual(["public", null]);
  expect(sealed(late, html())).toEqual(["private, no-store", "1"]);
  // whatever it is made of
  expect(sealed(late, html({ "Content-Type": "text/csv" }))).toEqual(["private, no-store", "1"]);
  const kept = scope({ kept: true });
  kept.late();
  expect(sealed(kept, html())).toEqual(["public", null]);
  const heard = scope();
  heard.heard();
  expect(sealed(heard, html({ "Content-Length": "1" }))).toEqual(["private, no-store", "1"]);
  // for having asked, whatever came of it
  for (const id of [undefined, {}]) {
    const one = scope();
    await one.ask("a", [id]);
    expect(sealed(one, html({ "Content-Length": "1" }))).toEqual(["private, no-store", "1"]);
  }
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
    answer = no;
    const res = (await within({}, () => refuse("a")))!;
    expect([res.status, res.headers.get("cache-control"), await res.text()]).toEqual([403, "private, no-store", "forbidden"]);
    answer = (turn) => no(turn, false);
    expect((await within({}, () => refuse("a")))!.status).toBe(401);
  });

  test("canEach is one question, and an answer for each", async () => {
    answer = (turn) => each(turn, (id) => id !== "2");
    const list = canEach as (action: string, ids: Array<string | number>) => Promise<boolean[]>;
    expect(await within({}, () => list("a", [1, 2, "3"]))).toEqual([true, false, true]);
    expect(asked).toEqual([{ action: "a", resources: ["1", "2", "3"], changes: 0 }]);
    expect(await within({}, () => list("a", []))).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  test("a guard asks about the thing its function names, and one that throws lets nobody in", async () => {
    const guard = (requires as (action: string, of?: (ctx: { params: Record<string, string> }) => string) => (ctx: unknown) => Promise<unknown>)("doc.read", ({ params }) => params.id!);
    expect(await within({}, () => guard({ params: { id: "7" } }))).toBeUndefined();
    expect(asked[0]).toEqual({ action: "doc.read", resources: ["7"], changes: 0 });
    answer = no;
    expect(((await within({}, () => guard({ params: { id: "7" } }))) as Response).status).toBe(403);
    await expect(within({}, () => guard({}))).rejects.toThrow();
  });
});

const probe = `
import { can, canEach, denied, requires, type PermissionAction } from "borgo-framework/permissions";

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
  const each: boolean[] = await canEach("tasks.delete", [7, "8"]);
  // @ts-expect-error a list of nothing in particular
  await canEach("tasks.list", [7]);
  // @ts-expect-error no such action
  await canEach("tasks.lst", [7]);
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
  return [may, no, action, each];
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
