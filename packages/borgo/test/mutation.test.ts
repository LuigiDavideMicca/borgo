// useMutation and useShown under the real runtime and the real react: what is
// on screen while calls are on their way, whichever is answered first, and
// what is read again once they are. The server is this file's: a request waits
// until the test answers it, and a page is read as the data is at that moment.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientPageModule, ClientRoute, MountOptions } from "../src/runtime";

const native = {
  Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, FormData: globalThis.FormData, Blob: globalThis.Blob, File: globalThis.File,
  queueMicrotask: globalThis.queueMicrotask, URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, AbortSignal: globalThis.AbortSignal,
};
GlobalRegistrator.register({ url: "https://app.test/tasks" });
Object.assign(globalThis, native);
const React = await import("react");
const { flushSync } = await import("react-dom");
const { renderToString } = await import("react-dom/server");
const dom = await import("react-dom/client");
const mounted: Array<{ unmount(): void }> = [];
const hydrateRoot = ((...args: Parameters<typeof dom.hydrateRoot>) => {
  const root = dom.hydrateRoot(...args);
  mounted.push(root);
  return root;
}) as typeof dom.hydrateRoot;
const { mount } = await import("../src/runtime");
const { ApiError, navigate, revalidate } = await import("../src/index");
const { clientNavigator, registerNavigator } = await import("../src/internal");
const { useMutation, useShown } = await import("../src/mutation");
const h = React.createElement;

type Sent = { body?: unknown; params?: Record<string, string | number> };
type Said = { ok: boolean; error?: unknown; aborted?: boolean; data?: unknown };
type Handle = { run: (sent?: Sent & { signal?: AbortSignal }) => Promise<Said>; abort: () => void; pending: boolean; error: unknown; fields: Record<string, string>; data?: unknown };
let add: Handle, remove: Handle, bump: Handle, again: Handle;
// every state the visitor saw, in order
let seen: string[] = [];

function Tasks({ tasks, count }: { tasks: string[]; count: number }) {
  const list = useShown(tasks);
  const total = useShown(count);
  const title = (sent: Sent) => (sent.body as { title: string }).title;
  add = useMutation("POST /api/tasks", { on: list, optimistic: (now: string[], sent: Sent) => (now.includes(title(sent)) ? now : [...now, title(sent)]) }) as never;
  again = useMutation("POST /api/tasks", { repeat: true }) as never;
  remove = useMutation("DELETE /api/tasks/{title}", { on: list, optimistic: (now: string[], sent: Sent) => now.filter((one) => one !== sent.params!.title) }) as never;
  bump = useMutation("POST /api/bump", { on: total, optimistic: (now: number) => now + 1 }) as never;
  const text = `${list.value.join(",")}|${total.value}`;
  React.useEffect(() => void (seen.at(-1) !== text && seen.push(text)), [text]);
  return h("main", { "data-page": "tasks", "data-pending": String(list.pending) }, text);
}
const plain = (name: string) => ({ default: ({ n }: { n?: number }) => h("main", { "data-page": name }, `${name} ${n ?? ""}`) }) as unknown as ClientPageModule;
const route = (pattern: string, module: ClientPageModule): ClientRoute => ({ pattern, file: `${pattern.slice(1).replace(":", "")}.tsx`, hydrate: true, load: async () => module, layouts: [] });
const strict = { default: (props: { tasks: string[]; count: number }) => h(React.StrictMode, null, h(Tasks, props)) } as unknown as ClientPageModule;
const routes = [route("/tasks", { default: Tasks } as unknown as ClientPageModule), route("/strict", strict), route("/other", plain("other")), route("/notes/:id", plain("note")), route("/far", plain("far"))];

let db: string[] = [];
let count = 0;
let reads = 0;
type Read = { path: string; ahead: boolean; answer: () => void; down: () => void; signal?: AbortSignal | null };
let read: Read[] = [];
// reads are answered at once, unless a test holds them
let holdReads = false;
type Call = { method: string; path: string; headers: Headers; body: string; answer: (status: number, body?: unknown, stale?: string) => void; fail: () => void; signal: AbortSignal };
let calls: Call[] = [];
let went: string[] = [];

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};
const screen = () => document.querySelector("[data-page]")?.textContent;

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"><main data-page="tasks" data-pending="false">|0</main></div><div id="outside"></div>';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input instanceof Request) {
      const held = Promise.withResolvers<Response>();
      const one: Call = {
        method: input.method,
        path: new URL(input.url).pathname,
        headers: input.headers,
        body: await input.clone().text().catch(() => ""),
        signal: input.signal,
        fail: () => held.reject(new TypeError("Failed to fetch")),
        answer: (status, body = {}, stale) => held.resolve(Response.json(body, { status, headers: stale === undefined ? {} : { "X-Borgo-Stale": stale } })),
      };
      input.signal.addEventListener("abort", () => held.reject(input.signal.reason));
      calls.push(one);
      return held.promise;
    }
    const url = new URL(String(input), location.href);
    if (url.searchParams.get("__borgo") === "view") return new Response(null, { status: 204 });
    const held = Promise.withResolvers<Response>();
    reads++;
    const data = { props: { tasks: [...db], count, n: reads }, route: routes.find((r) => r.pattern === url.pathname.replace(/^\/notes\/.*/, "/notes/:id"))?.file };
    const one: Read = { path: url.pathname, ahead: Boolean((init?.headers as Record<string, string>)?.["X-Borgo-Prefetch"]), signal: init?.signal, answer: () => held.resolve(Response.json(data)), down: () => held.resolve(new Response(null, { status: 502 })) };
    init?.signal?.addEventListener("abort", () => held.reject(init.signal!.reason));
    read.push(one);
    if (!holdReads) one.answer();
    return held.promise;
  }) as typeof fetch;
  Object.assign(location, { assign: (to: string) => void went.push(`assign ${to}`), replace: (to: string) => void went.push(`replace ${to}`), reload: () => void went.push("reload") });
  (globalThis as { scrollTo: unknown }).scrollTo = () => {};
  (globalThis as { __PROPS__?: unknown }).__PROPS__ = { tasks: [], count: 0 };
  (globalThis as { __BORGO_ROUTE__?: string }).__BORGO_ROUTE__ = "tasks.tsx";
  const hydrated = Promise.withResolvers<void>();
  mount({
    createElement: h,
    hydrateRoot: ((...args: Parameters<typeof hydrateRoot>) => {
      hydrated.resolve();
      return hydrateRoot(...args);
    }) as MountOptions["hydrateRoot"],
    Component: React.Component,
    routes,
    notFound: null,
    flushSync,
  });
  await hydrated.promise;
  await settle();
});

afterAll(async () => {
  for (const root of mounted.splice(0)) root.unmount();
  delete (globalThis as { __BORGO_ROUTE__?: string }).__BORGO_ROUTE__;
  delete (globalThis as { __PROPS__?: unknown }).__PROPS__;
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

const at = async (path: string) => {
  await navigate(path);
  await settle();
  read = [];
  calls = [];
  went = [];
  seen = [screen()!];
};
beforeEach(async () => {
  for (const call of calls) call.fail();
  await settle();
  holdReads = false;
  db = ["one"];
  count = 0;
  await navigate("/other");
  await settle();
  await at("/tasks");
});

// the server stores it, and then answers
const stored = (title: string) => void (db = [...db, title]);
const position = (call: Call, pattern: string) => call.headers.get("X-Borgo-Held")!.split(" ").indexOf(pattern);

describe("two calls on the same data", () => {
  test("answered in the other order, both stay on screen, and neither is ever missing", async () => {
    void add.run({ body: { title: "a" } });
    void add.run({ body: { title: "b" } });
    await settle();
    expect(screen()).toBe("one,a,b|0");
    stored("b");
    calls[1]!.answer(201, {}, "0");
    await settle();
    // the page was read after b was stored and before a was: a is still a change on its way
    expect(read).toHaveLength(1);
    expect([...screen()!.split("|")[0]!.split(",")].sort()).toEqual(["a", "b", "one"]);
    stored("a");
    calls[0]!.answer(201, {}, "0");
    await settle();
    expect(screen()).toBe("one,b,a|0");
    expect(seen.slice(1).every((s) => s.includes("a"))).toBe(true);
    expect(seen.slice(seen.findIndex((s) => s.includes("b"))).every((s) => s.includes("b"))).toBe(true);
  });

  test("the first refused after the second succeeded: only the first goes", async () => {
    const first = add.run({ body: { title: "a" } });
    void add.run({ body: { title: "b" } });
    await settle();
    // the answer of b tells of no page to read: its change is all the screen has of it
    stored("b");
    calls[1]!.answer(201, {}, "-");
    await settle();
    calls[0]!.answer(409, { error: "taken" });
    expect((await first).ok).toBe(false);
    await settle();
    expect(screen()).toBe("one,b|0");
    expect(add.error).toBeInstanceOf(ApiError);
    expect((add.error as InstanceType<typeof ApiError>).status).toBe(409);
  });

  test("the second refused while the first is on its way: the first stays", async () => {
    void add.run({ body: { title: "a" } });
    void remove.run({ params: { title: "one" } });
    await settle();
    expect(screen()).toBe("a|0");
    calls[1]!.answer(403, "no");
    await settle();
    expect(screen()).toBe("one,a|0");
  });

  test("the reading of one overtaken by the reading of the other: nothing is shown old in between", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    void add.run({ body: { title: "b" } });
    await settle();
    stored("a");
    calls[0]!.answer(201, {}, "0");
    await settle();
    stored("b");
    calls[1]!.answer(201, {}, "0");
    await settle();
    expect(read).toHaveLength(2);
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a,b|0");
    read[1]!.answer();
    await settle();
    expect(screen()).toBe("one,a,b|0");
    expect(seen).toEqual(["one|0", "one,a|0", "one,a,b|0"].filter((s) => seen.includes(s)));
  });
});

describe("a change that was accepted", () => {
  test("stays until the page is read again, then the server's word replaces it, and it is not counted twice", async () => {
    holdReads = true;
    void bump.run();
    await settle();
    expect(screen()).toBe("one|1");
    count = 10;
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(screen()).toBe("one|1");
    expect(bump.pending).toBe(true);
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one|10");
    expect(seen).toEqual(["one|0", "one|1", "one|10"]);
    expect(bump.pending).toBe(false);
  });

  test("the server's word may be the very value it had", async () => {
    void bump.run();
    await settle();
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(screen()).toBe("one|0");
  });

  test("a page read before the answer does not take it away", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    // somebody else's event has the page read, before a is stored
    void revalidate();
    await settle();
    calls[0]!.answer(201, {}, "-");
    await settle();
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a|0");
  });

  test("of a page the server says is not concerned, nothing is read", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "-");
    await settle();
    expect(read).toHaveLength(0);
    expect(screen()).toBe("one,a|0");
    // the next reading, whatever it is for, is the server's word
    db = ["one", "a", "z"];
    await revalidate();
    await settle();
    expect(screen()).toBe("one,a,z|0");
  });

  test("where the handler says nothing of tags, the page is read again", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    stored("a");
    calls[0]!.answer(201);
    await settle();
    expect(read.map((r) => r.path)).toEqual(["/tasks"]);
  });

  test("and where the server cannot be reached for the reading, it stays", async () => {
    const warn = console.warn;
    console.warn = () => {};
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "0");
    await settle();
    // as a proxy whose server is restarting
    read[0]!.down();
    await settle();
    expect(screen()).toBe("one,a|0");
    expect(add.pending).toBe(false);
    expect(went).toEqual([]);
    console.warn = warn;
  });
});

describe("what is read again", () => {
  const hover = (href: string) => {
    document.getElementById("outside")!.innerHTML = `<a href="${href}">x</a>`;
    document.querySelector("#outside a")!.dispatchEvent(new Event("mouseover", { bubbles: true }));
  };

  test("the server is told the routes held, never an address, and the csrf header goes with it", async () => {
    hover("/notes/7?token=secret");
    await Bun.sleep(150);
    void add.run({ body: { title: "a" } });
    await settle();
    const held = calls[0]!.headers.get("X-Borgo-Held")!;
    expect(held.split(" ").sort()).toEqual(["/notes/:id", "/tasks"]);
    expect(calls[0]!.headers.get("X-CSRF-Token")).toBeTruthy();
  });

  test("a page fetched ahead is dropped when it is stale, and kept when it is not", async () => {
    hover("/notes/7");
    await Bun.sleep(150);
    hover("/far");
    await Bun.sleep(150);
    expect(read.map((r) => r.path)).toEqual(["/notes/7", "/far"]);
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, String(position(calls[0]!, "/notes/:id")));
    await settle();
    // the page on screen is not concerned
    expect(read).toHaveLength(2);
    await navigate("/far");
    await settle();
    expect(read).toHaveLength(2);
    await navigate("/notes/7");
    await settle();
    expect(read).toHaveLength(3);
  });

  test("a page reached while the call was on its way was read too early, and is read again", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    await navigate("/other");
    await settle();
    expect(read.map((r) => r.path)).toEqual(["/other"]);
    calls[0]!.answer(201, {}, "-");
    await settle();
    expect(read.map((r) => r.path)).toEqual(["/other", "/other"]);
    expect(screen()).toContain("other");
  });

  test("a navigation still loading when the answer comes is not thrown away, and its page is read after", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    void navigate("/other");
    await settle();
    calls[0]!.answer(201, {}, "0");
    await settle();
    expect(read).toHaveLength(1);
    expect(read[0]!.signal?.aborted).toBe(false);
    read[0]!.answer();
    await settle();
    expect(location.pathname).toBe("/other");
    expect(read.map((r) => r.path)).toEqual(["/other", "/other"]);
    read[1]!.answer();
    await settle();
  });

  test("a component that is gone leaves nothing behind, and coming back shows the server's data", async () => {
    const said = add.run({ body: { title: "a" } });
    await settle();
    await navigate("/other");
    await settle();
    calls[0]!.answer(422, { error: "no", fields: { title: "taken" } });
    expect((await said).ok).toBe(false);
    await navigate("/tasks");
    await settle();
    expect(screen()).toBe("one|0");
    expect(add.error).toBeNull();
  });

  test("a page without client navigation is reloaded only when the server says it is stale", async () => {
    const was = clientNavigator();
    const reload = async (stale?: string) => {
      went = [];
      calls = [];
      registerNavigator(null);
      void again.run({ body: { title: "x" } });
      await settle();
      const held = calls[0]!.headers.get("X-Borgo-Held");
      calls[0]!.answer(200, {}, stale);
      await settle();
      registerNavigator(was);
      return [held, ...went];
    };
    expect(await reload()).toEqual(["=/tasks"]);
    expect(await reload("-")).toEqual(["=/tasks"]);
    expect(await reload("0")).toEqual(["=/tasks", "reload"]);
  });
});

describe("a call that fails", () => {
  test("validation: the fields as a form has them, the change taken back, nothing read again", async () => {
    const said = add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(422, { error: "invalid", fields: { title: "too short" } });
    expect(await said).toMatchObject({ ok: false, aborted: false });
    await settle();
    expect(add.fields).toEqual({ title: "too short" });
    expect(screen()).toBe("one|0");
    expect(read).toHaveLength(0);
    // the next call starts clean
    void add.run({ body: { title: "ab" } });
    await settle();
    expect(add.error).toBeNull();
    expect(add.fields).toEqual({});
  });

  test.each([401, 403, 409])("%d is an ApiError with its status, sent once", async (status) => {
    const said = add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(status, { error: "x" });
    const { error } = await said;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(status);
    await settle();
    expect(calls).toHaveLength(1);
    expect(screen()).toBe("one|0");
  });

  test("no answer: sent once, taken back, and the page read, since the server may have stored it", async () => {
    const said = add.run({ body: { title: "a" } });
    await settle();
    stored("a");
    calls[0]!.fail();
    const { error } = await said;
    expect(error).toBeInstanceOf(TypeError);
    await settle();
    expect(calls).toHaveLength(1);
    expect(read).toHaveLength(1);
    expect(screen()).toBe("one,a|0");
  });

  test("a 5xx is no word on whether it was stored: the page is read; a 4xx is", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    stored("a");
    calls[0]!.answer(502, "bad gateway");
    await settle();
    expect(calls).toHaveLength(1);
    expect(screen()).toBe("one,a|0");
  });

  test("the failure of an earlier call is not hidden by the success of a later one", async () => {
    void add.run({ body: { title: "a" } });
    void add.run({ body: { title: "b" } });
    await settle();
    calls[0]!.answer(409, {});
    await settle();
    calls[1]!.answer(201, {}, "-");
    await settle();
    expect((add.error as InstanceType<typeof ApiError>).status).toBe(409);
  });

  test("a call that cannot be written is a failure like another, and nothing is sent", async () => {
    const { ok, error } = await remove.run({ params: { title: ".." } });
    expect(ok).toBe(false);
    expect(String(error)).toContain("dot segment");
    await settle();
    expect(calls).toHaveLength(0);
    expect(read).toHaveLength(0);
    expect(screen()).toBe("one|0");
  });
});

describe("abort", () => {
  test("takes the change back and reads the page, since the server may have it already", async () => {
    const said = add.run({ body: { title: "a" } });
    await settle();
    add.abort();
    expect(await said).toMatchObject({ ok: false, aborted: true });
    await settle();
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(add.error).toBeNull();
    expect(screen()).toBe("one|0");
    expect(read).toHaveLength(1);
  });

  test("by a signal of the caller's: that call alone", async () => {
    const stop = new AbortController();
    const said = add.run({ body: { title: "a" }, signal: stop.signal });
    void add.run({ body: { title: "b" } });
    await settle();
    stop.abort();
    expect((await said).aborted).toBe(true);
    await settle();
    expect(screen()).toBe("one,b|0");
  });

  test("before it was sent: nothing is sent", async () => {
    expect(await add.run({ body: { title: "a" }, signal: AbortSignal.abort() })).toMatchObject({ ok: false, aborted: true });
    await settle();
    expect(calls).toHaveLength(0);
    expect(read).toHaveLength(0);
    expect(screen()).toBe("one|0");
  });
});

describe("the same call twice", () => {
  test("is one call while it is on its way, and both are told its answer", async () => {
    const one = add.run({ body: { title: "a" } });
    const two = add.run({ body: { title: "a" } });
    await settle();
    expect(calls).toHaveLength(1);
    calls[0]!.answer(201, { id: 7 }, "-");
    expect(await one).toEqual({ ok: true, data: { id: 7 } });
    expect(await two).toEqual({ ok: true, data: { id: 7 } });
    void add.run({ body: { title: "a" } });
    await settle();
    expect(calls).toHaveLength(2);
  });

  test("two files are two calls, and { repeat: true } sends each", async () => {
    void add.run({ body: { title: "f", file: new Blob(["1"]) } });
    void add.run({ body: { title: "f", file: new Blob(["2"]) } });
    await settle();
    expect(calls).toHaveLength(2);
    void again.run({ body: { title: "x" } });
    void again.run({ body: { title: "x" } });
    await settle();
    expect(calls).toHaveLength(4);
  });
});

describe("react", () => {
  test("under StrictMode a call is sent once and applied once", async () => {
    await at("/strict");
    void bump.run();
    await settle();
    expect(calls).toHaveLength(1);
    expect(screen()).toBe("one|1");
    count = 1;
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(screen()).toBe("one|1");
    expect(seen).toEqual(["one|0", "one|1"]);
  });

  test("inside a transition the change is on screen at once", async () => {
    React.startTransition(() => void add.run({ body: { title: "a" } }));
    await settle();
    expect(screen()).toBe("one,a|0");
    calls[0]!.answer(500, "x");
    await settle();
    expect(screen()).toBe("one|0");
  });

  test("on the server it is the server's value, at rest", () => {
    const was = globalThis.document;
    delete (globalThis as { document?: unknown }).document;
    try {
      expect(renderToString(h(Tasks, { tasks: ["x"], count: 3 }))).toBe('<main data-page="tasks" data-pending="false">x|3</main>');
      expect(add.pending).toBe(false);
    } finally {
      (globalThis as { document?: unknown }).document = was;
    }
  });
});

describe("importsMutations", () => {
  test("finds the import in a source of the app, a page folder called tests included, and not in what is not one", async () => {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { importsMutations } = await import("../src/build");
    const dir = mkdtempSync(join(tmpdir(), "borgo-mutations-"));
    const put = (path: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), 'import { useMutation } from "borgo-framework/mutation";');
    };
    try {
      for (const path of ["node_modules/x/index.ts", "lib/node_modules/y.ts", ".borgo/client.tsx", "public/assets/a.js", "tests/page.tsx", "lib/list.test.tsx", "notes.md"]) put(path);
      expect(importsMutations(dir)).toBe(false);
      put("pages/tests/index.tsx");
      expect(importsMutations(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
