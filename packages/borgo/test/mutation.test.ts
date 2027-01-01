// useMutation and useShown under the real runtime and the real react: what is
// on screen while calls are on their way, whichever is answered first, and
// what is read again once they are. The server is this file's: a request waits
// until the test answers it, and a page is read as the data is at that moment.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientPageModule, ClientRoute, MountOptions } from "../src/runtime";
import { until } from "./patience";

const native = {
  Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, FormData: globalThis.FormData, Blob: globalThis.Blob, File: globalThis.File,
  queueMicrotask: globalThis.queueMicrotask, URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, AbortSignal: globalThis.AbortSignal,
};
GlobalRegistrator.register({ url: "https://app.test/tasks" });
const DomFormData = globalThis.FormData;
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
const { ApiError, navigate, resubscribe, revalidate } = await import("../src/index");
const { clientNavigator, heldPages, holdPages, onClientErrorFor, registerCsrf, registerNavigator } = await import("../src/internal").then((m) => ({ ...m, onClientErrorFor: m.setClientErrorHandler }));
const { useMutation, useShown } = await import("../src/mutation");
const h = React.createElement;

type Sent = { body?: unknown; params?: Record<string, string | number> };
type Said = { ok: boolean; error?: unknown; aborted?: boolean; data?: unknown };
type Handle = { run: (sent?: Sent & { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Said>; abort: () => void; pending: boolean; error: unknown; fields: Record<string, string>; data?: unknown };
let add: Handle, remove: Handle, bump: Handle, again: Handle, loose: Handle, unloose: Handle, twin: Handle, held: Handle;
let twins: Handle[] = [];
let edit: Handle, flag: Handle, boom: Handle, like: Handle, frame: Handle, inside: Handle;
let setHeld: (next: string[]) => void, setWord: (next: string) => void;
// every state the visitor saw, in order
let seen: string[] = [];

function Tasks({ tasks, count, actionData }: { tasks: string[]; count: number; actionData?: string }) {
  const list = useShown(tasks);
  const total = useShown(count);
  const title = (sent: Sent) => (sent.body as { title: string }).title;
  add = useMutation("POST /api/tasks", { on: list, optimistic: (now: string[], sent: Sent) => (now.includes(title(sent)) ? now : [...now, title(sent)]) }) as never;
  again = useMutation("POST /api/tasks", { repeat: true }) as never;
  remove = useMutation("DELETE /api/tasks/{title}", { on: list, optimistic: (now: string[], sent: Sent) => now.filter((one) => one !== sent.params!.title) }) as never;
  bump = useMutation("POST /api/bump", { on: total, optimistic: (now: number) => now + 1 }) as never;
  // the same data and the same route, from another component's hook
  twin = useMutation("POST /api/tasks", { on: list, optimistic: (now: string[], sent: Sent) => (now.includes(title(sent)) ? now : [...now, title(sent)]) }) as never;
  loose = useMutation("PUT /api/star") as never;
  unloose = useMutation("DELETE /api/star") as never;
  const text = `${list.value.join(",")}|${total.value}${actionData ? ` ${actionData}` : ""}`;
  React.useEffect(() => void (seen.at(-1) !== text && seen.push(text)), [text]);
  return h("main", { "data-page": "tasks", "data-pending": String(list.pending) }, text);
}
const plain = (name: string) => ({ default: ({ n }: { n?: number }) => h("main", { "data-page": name }, `${name} ${n ?? ""}`) }) as unknown as ClientPageModule;
const route = (pattern: string, module: ClientPageModule): ClientRoute => ({ pattern, file: `${pattern.slice(1).replace(":", "")}.tsx`, hydrate: true, load: async () => module, layouts: [] });
const page = (name: string, text: string, ...more: unknown[]) => h("main", { "data-page": name }, text, ...(more as []));
function Note({ title }: { title: string }) {
  const shown = useShown(title);
  edit = useMutation("PUT /api/notes/{id}", { on: shown, optimistic: (_: string, sent: Sent) => (sent.body as { title: string }).title }) as never;
  return page("note", `${shown.value}${shown.pending ? " saving" : ""}`);
}
function Flag({ count }: { count: number }) {
  const shown = useShown(count);
  flag = useMutation("PUT /api/flag", { on: shown, optimistic: (_: number, sent: Sent) => (sent.body as { v: number }).v }) as never;
  return page("flag", String(shown.value));
}
function Boom({ tasks }: { tasks: string[] }) {
  const shown = useShown(tasks);
  boom = useMutation("POST /api/boom", { on: shown, optimistic: () => { throw new Error("optimistic broke"); } }) as never;
  return page("boom", shown.value.join(","));
}
// a list held in state, as a page fed by a socket has it; and an update made of the state it was last rendered with
function Held({ tasks }: { tasks: string[] }) {
  const [now, set] = React.useState(tasks);
  const [word, say] = React.useState("a");
  setHeld = set;
  setWord = say;
  const shown = useShown(now);
  held = useMutation("POST /api/held", { on: shown, optimistic: (was: string[]) => [...was, word] }) as never;
  return page("held", shown.value.join(","));
}
// a page under a modal, and the modal; the frame of both holds data of its own
function Pics({ count, tasks }: { count: number; tasks: string[] }) {
  const shown = useShown(count);
  like = useMutation("POST /api/like", { on: shown, optimistic: (now: number) => now + 1 }) as never;
  const text = `${tasks.join(",")} ${shown.value}`;
  React.useEffect(() => void (seen.at(-1) !== text && seen.push(text)), [text]);
  return page("pics", text);
}
function Modal({ count }: { count: number }) {
  const shown = useShown(count);
  inside = useMutation("POST /api/inside", { on: shown, optimistic: (now: number) => now + 1 }) as never;
  return h("aside", { "data-modal": "" }, `modal ${shown.value}`);
}
// two components, each with a useShown of its own over the same data
function Star({ tasks, which }: { tasks: string[]; which: number }) {
  const shown = useShown(tasks);
  twins[which * 2] = useMutation("POST /api/tasks", { on: shown, optimistic: (now: string[]) => now }) as never;
  twins[which * 2 + 1] = useMutation("DELETE /api/tasks/{title}", { on: shown, optimistic: (now: string[]) => now }) as never;
  return null;
}
const Two = ({ tasks }: { tasks: string[] }) => page("two", tasks.join(","), h(Star, { tasks, which: 0 }), h(Star, { tasks, which: 1 }));
const inModal = { default: Modal } as unknown as ClientPageModule;
const Frame = ({ children, modal }: { children: unknown; modal: unknown }) => h("div", null, children as never, h("section", null, modal as never));
function Sitewide({ children, count }: { children: unknown; count?: number }) {
  const shown = useShown(count ?? 0);
  frame = useMutation("POST /api/frame", { on: shown, optimistic: (now: number) => now + 100 }) as never;
  return h("div", null, h("b", { id: "frame" }, String(shown.value)), children as never);
}
const strict = { default: (props: { tasks: string[]; count: number }) => h(React.StrictMode, null, h(Tasks, props)) } as unknown as ClientPageModule;
const routes = [route("/tasks", { default: Tasks } as unknown as ClientPageModule), route("/strict", strict), route("/other", plain("other")), route("/notes/:id", { default: Note } as unknown as ClientPageModule), route("/far", plain("far")),
  route("/flag", { default: Flag } as unknown as ClientPageModule), route("/boom", { default: Boom } as unknown as ClientPageModule), route("/two", { default: Two } as unknown as ClientPageModule), route("/held", { default: Held } as unknown as ClientPageModule),
  ...[route("/pics", { default: Pics } as unknown as ClientPageModule), route("/pics/:id", plain("pic"))].map((one) => ({
    ...one,
    layouts: [{ default: Frame }] as never,
    slots: [{ modal: { default: () => null } }],
    intercepts: [{ layout: 0, slot: "modal", target: "pics/id.tsx", module: inModal as never }],
  })),
  ...["/in/a", "/in/b"].map((at) => ({ ...route(at, plain(at.slice(1))), layouts: [{ default: Sitewide }] as never }))];

let db: string[] = [];
let count = 0;
let reads = 0;
type Read = { path: string; from: string | null; ahead: boolean; answer: () => void; down: (status?: number) => void; say: (more: Record<string, unknown> | string) => void; signal?: AbortSignal | null };
let read: Read[] = [];
// reads are answered at once, unless a test holds them
let holdReads = false;
// an answer that was already on its way in when it was given up
let deaf = false;
type Call = { method: string; path: string; headers: Headers; body: string; answer: (status: number, body?: unknown, stale?: string) => void; fail: () => void; signal: AbortSignal };
let calls: Call[] = [];
// and those a test no longer looks at: none is left without an answer
let everyCall: Call[] = [];
// forms posted to a page: each waits for the test
let posts: Array<(body: Record<string, unknown>, status?: number) => void> = [];
let went: string[] = [];

const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};
const screen = () => document.querySelector("[data-page]")?.textContent;

beforeAll(async () => {
  document.head.innerHTML = '<script type="text/plain" src="/assets/client-one.js"></script>';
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
      everyCall.push(one);
      return held.promise;
    }
    const url = new URL(String(input), location.href);
    if (url.searchParams.get("__borgo") === "view") return new Response(null, { status: 204 });
    const held = Promise.withResolvers<Response>();
    const file = routes.find((r) => r.pattern === url.pathname.replace(/^\/(notes|pics)\/.*/, "/$1/:id"))?.file;
    if (init?.method === "POST") {
      posts.push((body, status = 200) => held.resolve(Response.json({ route: file, ...body }, { status, headers: { "X-Borgo": "action" } })));
      return held.promise;
    }
    reads++;
    const from = url.searchParams.get("__borgo_from");
    const values = { tasks: [...db], count, n: reads, title: `title ${url.pathname}${url.searchParams.get("v") ?? ""}` };
    const layered = url.pathname.startsWith("/in/") ? { "borgo:layouts": [{ count }] } : {};
    const data = { props: { ...values, ...layered }, route: file, ...(from ? { intercept: { layout: 0, slot: "modal" } } : {}) };
    const say = (more: Record<string, unknown> | string) => held.resolve(typeof more === "string" ? new Response(more) : Response.json({ ...data, ...more }));
    const one: Read = { path: url.pathname, from, say, ahead: Boolean((init?.headers as Record<string, string>)?.["X-Borgo-Prefetch"]), signal: init?.signal, answer: () => held.resolve(Response.json(data)), down: (status = 502) => held.resolve(new Response(null, { status })) };
    init?.signal?.addEventListener("abort", () => deaf || held.reject(init.signal!.reason));
    read.push(one);
    if (!holdReads) one.answer();
    return held.promise;
  }) as typeof fetch;
  Object.assign(location, { assign: (to: string) => void went.push(`assign ${to}`), replace: (to: string) => void went.push(`replace ${to}`), reload: () => void went.push("reload") });
  (globalThis as { scrollTo: unknown }).scrollTo = () => {};
  (globalThis as { __PROPS__?: unknown }).__PROPS__ = { tasks: [], count: 0 };
  (globalThis as { __BORGO_ROUTE__?: string }).__BORGO_ROUTE__ = "tasks.tsx";
  registerCsrf(React as never);
  const hydrated = Promise.withResolvers<void>();
  mount({
    createElement: h,
    hydrateRoot: ((...args: Parameters<typeof hydrateRoot>) => {
      hydrated.resolve();
      return hydrateRoot(...args);
    }) as MountOptions["hydrateRoot"],
    Component: React.Component,
    Suspense: React.Suspense,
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
  posts = [];
  seen = [screen()!];
};
beforeEach(async () => {
  for (const call of everyCall.splice(0)) call.fail();
  await settle();
  holdReads = deaf = false;
  db = ["one"];
  count = 0;
  await navigate("/other");
  await settle();
  await at("/tasks");
});

// a form of the page is posted to /tasks, and waits for its answer (posts)
const submit = async () => {
  document.getElementById("outside")!.innerHTML = '<form method="post" action="/tasks"><button>x</button></form>';
  globalThis.FormData = DomFormData;
  document.querySelector("#outside form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  await settle();
  globalThis.FormData = native.FormData;
};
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
    calls[1]!.answer(201, {}, "none");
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

  test("both answered while the page is being read: it is read once more, and nothing is shown old in between", async () => {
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
    expect(read).toHaveLength(1);
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a,b|0");
    expect(read).toHaveLength(2);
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
    calls[0]!.answer(201, {}, "none");
    await settle();
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a|0");
  });

  test("where the handler says that nothing changed, nothing is read", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "none");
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
    void again.run({ body: { title: "a" } });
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
    const [was, pages] = [clientNavigator(), heldPages()];
    const reload = async (stale?: string) => {
      went = [];
      calls = [];
      registerNavigator(null);
      holdPages(null);
      void again.run({ body: { title: "x" } });
      await settle();
      const held = calls[0]!.headers.get("X-Borgo-Held");
      calls[0]!.answer(200, {}, stale);
      if (stale === "0") await until("the reload", () => went.length > 0);
      else await Bun.sleep(150);
      registerNavigator(was);
      holdPages(pages);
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
    calls[1]!.answer(201, {}, "none");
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
    calls[0]!.answer(201, { id: 7 }, "none");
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

// The review of the first version (docs/design/mutations.md): what it found, by its number there
describe("a change is of the page it was made on", () => {
  test("M1: another record of the same page shows its own title, whatever becomes of the call", async () => {
    await at("/notes/1");
    void edit.run({ params: { id: 1 }, body: { title: "EDITED" } });
    await settle();
    expect(screen()).toBe("EDITED saving");
    await navigate("/notes/2");
    await settle();
    expect(screen()).toBe("title /notes/2");
    expect(edit.pending).toBe(false);
    calls[0]!.answer(200, { id: 1 }, "none");
    await settle();
    expect(screen()).toBe("title /notes/2");
    expect(edit.data).toBeUndefined();
  });

  test("M1: an error is of its page too, and so is what abort() gives up", async () => {
    await at("/notes/1");
    void edit.run({ params: { id: 1 }, body: { title: "x" } });
    await settle();
    await navigate("/notes/2");
    await settle();
    edit.abort();
    expect(calls[0]!.signal.aborted).toBe(false);
    calls[0]!.answer(409, {});
    await settle();
    expect(edit.error).toBeNull();
  });

  test("M1: the query is part of the address", async () => {
    await at("/notes/1?v=1");
    void edit.run({ params: { id: 1 }, body: { title: "EDITED" } });
    await settle();
    await navigate("/notes/1?v=2");
    await settle();
    expect(screen()).toBe("title /notes/12");
  });

  test("M1: a layout's data too, which stays mounted: the page reached is read again at the answer", async () => {
    const above = () => document.getElementById("frame")!.textContent;
    await at("/in/a");
    void frame.run();
    await settle();
    expect(above()).toBe("100");
    await navigate("/in/b");
    await settle();
    expect(above()).toBe("0");
    count = 1;
    calls[0]!.answer(200, {}, "-");
    await settle();
    expect(above()).toBe("1");
  });

  test("a sign-out: a form that led back to the same address starts over", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    expect(screen()).toBe("one,a|0");
    await submit();
    posts[0]!({ redirect: "/tasks" });
    await settle();
    expect(screen()).toBe("one|0");
    // and the next visitor's call is a call of its own
    void add.run({ body: { title: "a" } });
    await settle();
    expect(calls).toHaveLength(2);
  });

  test("a sign-out without a page of its own: resubscribe() forgets every change and every call to join", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    resubscribe();
    await settle();
    expect(screen()).toBe("one|0");
    expect(add.pending).toBe(false);
    void add.run({ body: { title: "a" } });
    void loose.run();
    await settle();
    resubscribe();
    await settle();
    void loose.run();
    await settle();
    expect(calls).toHaveLength(4);
  });
});

describe("the same call, and one that is not", () => {
  const bodies = () => calls.map((call) => `${call.method} ${call.body}`);

  test("M2: on, off, on: the last word is sent", async () => {
    await at("/flag");
    for (const v of [1, 0, 1]) void flag.run({ body: { v } });
    await settle();
    expect(calls.map((call) => call.body)).toEqual(['{"v":1}', '{"v":0}', '{"v":1}']);
    expect(screen()).toBe("1");
  });

  test("M2: across the hooks that share the data, and across those that name none", async () => {
    void add.run({ body: { title: "a" } });
    void remove.run({ params: { title: "a" } });
    void add.run({ body: { title: "a" } });
    await settle();
    expect(bodies()).toHaveLength(3);
    calls = [];
    void loose.run();
    void unloose.run();
    void loose.run();
    await settle();
    expect(calls.map((call) => call.method)).toEqual(["PUT", "DELETE", "PUT"]);
    // one that names no data may have changed this data
    calls = [];
    void add.run({ body: { title: "b" } });
    void loose.run();
    void add.run({ body: { title: "b" } });
    await settle();
    expect(calls).toHaveLength(3);
  });

  test("D3: across two useShown of the same data", async () => {
    await at("/two");
    void twins[0]!.run({ body: { title: "a" } });
    void twins[3]!.run({ params: { title: "a" } });
    void twins[0]!.run({ body: { title: "a" } });
    await settle();
    expect(calls.map((call) => call.method)).toEqual(["POST", "DELETE", "POST"]);
  });

  test("M2: the call in between was answered already: still not the last one", async () => {
    await at("/flag");
    void flag.run({ body: { v: 1 } });
    void flag.run({ body: { v: 0 } });
    await settle();
    calls[1]!.answer(200, {}, "none");
    await settle();
    void flag.run({ body: { v: 1 } });
    await settle();
    expect(calls).toHaveLength(3);
  });

  test("the hook of another component joins the last call on the same data, and is told its answer", async () => {
    const one = add.run({ body: { title: "a" } });
    const two = twin.run({ body: { title: "a" } });
    await settle();
    expect(calls).toHaveLength(1);
    expect(twin.pending).toBe(true);
    calls[0]!.answer(409, {});
    expect([(await one).ok, (await two).ok]).toEqual([false, false]);
    await settle();
    expect([add.error, twin.error].every((error) => error instanceof ApiError)).toBe(true);
    expect(twin.pending).toBe(false);
  });

  test("M7: given up, then sent again", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    add.abort();
    const second = add.run({ body: { title: "a" } });
    await settle();
    expect(calls).toHaveLength(2);
    expect(screen()).toBe("one,a|0");
    calls[1]!.answer(201, { id: 1 }, "none");
    expect(await second).toEqual({ ok: true, data: { id: 1 } });
  });

  test("M12: other headers are another call, and so is what cannot be compared", async () => {
    for (const key of ["1", "2"]) void add.run({ body: { title: "a" }, headers: { "Idempotency-Key": key } });
    await settle();
    expect(calls).toHaveLength(2);
    const form = new FormData();
    form.set("title", "f");
    const file = new Blob(["1"]);
    for (const body of [new Uint8Array([1]).buffer, form, { title: "f", file }, new URLSearchParams("a=1"), { n: Number.NaN }]) {
      calls = [];
      void add.run({ body });
      void add.run({ body });
      await settle();
      expect(calls).toHaveLength(2);
    }
  });

  test("M12: the signal of one caller is that caller's alone, whichever it is; of the last one, the call's", async () => {
    for (const first of [0, 1]) {
      calls = [];
      const stops = [new AbortController(), new AbortController()];
      const said = stops.map((stop) => add.run({ body: { title: "a" }, signal: stop.signal }));
      await settle();
      expect(calls).toHaveLength(1);
      stops[first]!.abort();
      expect(await said[first]).toMatchObject({ ok: false, aborted: true });
      await settle();
      expect(calls[0]!.signal.aborted).toBe(false);
      expect(screen()).toBe("one,a|0");
      expect(add.pending).toBe(true);
      stops[1 - first]!.abort();
      expect(await said[1 - first]).toMatchObject({ ok: false, aborted: true });
      await settle();
      expect(calls[0]!.signal.aborted).toBe(true);
      expect(screen()).toBe("one|0");
      expect(add.pending).toBe(false);
    }
  });

  test("a signal is let go of once the call is over", async () => {
    const stop = new AbortController();
    let listening = 0;
    const { addEventListener: on, removeEventListener: off } = stop.signal;
    stop.signal.addEventListener = function (this: unknown, ...args: unknown[]) { listening++; return (on as Function).apply(this, args); } as never;
    stop.signal.removeEventListener = function (this: unknown, ...args: unknown[]) { listening--; return (off as Function).apply(this, args); } as never;
    const said = add.run({ body: { title: "a" }, signal: stop.signal });
    await settle();
    // what fetch and AbortSignal.any listen with is theirs: the hook's own is let go of
    const before = listening;
    calls[0]!.answer(201, {}, "none");
    await said;
    expect(before).toBeGreaterThan(0);
    expect(listening).toBe(before - 1);
  });
});

describe("a reading nobody asked for", () => {
  const quietly = async (work: () => Promise<void>) => {
    const { warn } = console;
    console.warn = () => {};
    try {
      await work();
    } finally {
      console.warn = warn;
    }
  };
  const failures: Array<[string, (one: Read) => void]> = [
    ["a 500", (one) => one.down(500)],
    ["a 404", (one) => one.down(404)],
    ["no connection", (one) => one.down(502)],
    ["a redirect, to the sign-in", (one) => one.say({ redirect: "/other" })],
    ["a redirect elsewhere", (one) => one.say({ redirect: "https://else.test/" })],
    ["a redirect, from another deploy", (one) => one.say({ redirect: "/other", build: "client-new.js", csp: "frame-src x" })],
    ["another page at the address", (one) => one.say({ route: "far.tsx" })],
    ["a page the browser has no entry for", (one) => one.say({ route: "_500.tsx" })],
    ["no json", (one) => one.say("<h1>proxy</h1>")],
  ];
  test.each(failures)("M3: %s: the page stays, with the error of the call, and is read at the next answer", async (_, fail) => {
    await quietly(async () => {
      holdReads = true;
      void add.run({ body: { title: "a" } });
      await settle();
      calls[0]!.answer(500, "db down");
      await settle();
      expect(read).toHaveLength(1);
      fail(read[0]!);
      await Bun.sleep(80);
      await settle();
      expect(read).toHaveLength(1);
      expect(went).toEqual([]);
      expect(location.pathname).toBe("/tasks");
      expect(screen()).toBe("one|0");
      expect((add.error as InstanceType<typeof ApiError>).status).toBe(500);
      expect(add.pending).toBe(false);
      // still marked: an answer that is not about this page has it read
      holdReads = false;
      db = ["one", "z"];
      void again.run({ body: { title: "x" } });
      await settle();
      calls[1]!.answer(200, {}, "-");
      await settle();
      expect(read).toHaveLength(2);
      expect(screen()).toBe("one,z|0");
    });
  });

  test("given up for a form that left the page where it was: it is read after it", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "0");
    await settle();
    await submit();
    expect([read.length, read[0]!.signal?.aborted]).toEqual([1, true]);
    posts[0]!({}, 413);
    await settle();
    expect(read).toHaveLength(2);
    read[1]!.answer();
    await settle();
    expect(add.pending).toBe(false);
    for (const one of document.querySelectorAll("body > :not(#root):not(#outside)")) one.remove();
  });

  test("what the page's action answered stays with it", async () => {
    await submit();
    posts[0]!({ props: { tasks: ["one"], count: 0 }, actionData: "too long" });
    await settle();
    expect(screen()).toBe("one|0 too long");
    db = ["one", "z"];
    void again.run({ body: { title: "x" } });
    await settle();
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(screen()).toBe("one,z|0 too long");
  });

  test("M3: revalidate(), which the app called, still goes where it went", async () => {
    holdReads = true;
    void revalidate();
    await settle();
    read[0]!.down(500);
    await settle();
    expect(went).toEqual(["assign https://app.test/tasks"]);
  });

  test("a link followed while the page is being read is not held up, and its page is the one shown", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "0");
    await settle();
    void navigate("/other");
    await settle();
    expect(read[0]!.signal?.aborted).toBe(true);
    read[1]!.answer();
    await settle();
    expect(screen()).toContain("other");
    expect(read).toHaveLength(2);
  });

  test("an app's revalidate() that began earlier and comes later does not put the older page back", async () => {
    holdReads = true;
    void revalidate();
    await settle();
    void add.run({ body: { title: "a" } });
    await settle();
    stored("a");
    calls[0]!.answer(201, {}, "0");
    await settle();
    read[1]!.answer();
    await settle();
    expect(screen()).toBe("one,a|0");
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a|0");
  });

  // the order of a page that listens to Push: the event of the write comes before the write's own answer
  test("D1: a revalidate() of before the answer lands while the page is read for it: the later reading is the one shown", async () => {
    holdReads = true;
    void bump.run();
    void loose.run();
    await settle();
    count = 1;
    db = ["one", "early"];
    void revalidate();
    await settle();
    db = ["one", "early", "mine"];
    calls[0]!.answer(200, {}, "0");
    calls[1]!.answer(200, {}, "0");
    await settle();
    expect(read).toHaveLength(2);
    read[0]!.answer();
    await settle();
    // now + 1 over a page that has it already: said in the guide, and over with the next reading
    expect(screen()).toBe("one,early|2");
    read[1]!.answer();
    await settle();
    expect([screen(), bump.pending, read.length]).toEqual(["one,early,mine|1", false, 2]);
    // and nothing is left marked
    void again.run({ body: { title: "x" } });
    await settle();
    calls[2]!.answer(200, {}, "none");
    await settle();
    expect(read).toHaveLength(2);
  });

  test("D1: one asked for after it, and landed first, is not put back", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "0");
    await settle();
    deaf = true;
    const asked = performance.now();
    while (performance.now() === asked);
    db = ["one", "newer"];
    void revalidate();
    await settle();
    read[1]!.answer();
    await settle();
    expect(screen()).toBe("one,newer|0");
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,newer|0");
  });

  test("D1: one that comes when another record is on screen is not put on it, though that one was asked for earlier", async () => {
    await at("/notes/1");
    deaf = true;
    for (let i = 0; i < 3; i++) void again.run({ body: { title: "x" } });
    void edit.run({ params: { id: "1" }, body: { title: "x" } });
    await settle();
    calls[0]!.answer(200, {}, "0");
    await settle();
    // this one's reading waits for the calls that are out, and the next record is fetched ahead meanwhile
    calls[1]!.answer(200, {}, "0");
    await settle();
    const link = document.createElement("a");
    link.href = "/notes/2";
    document.getElementById("outside")!.replaceChildren(link);
    link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await Bun.sleep(150);
    holdReads = true;
    calls[2]!.answer(200, {}, "none");
    calls[3]!.answer(200, {}, "none");
    await settle();
    expect(read.map((one) => one.path)).toEqual(["/notes/1", "/notes/2", "/notes/1"]);
    await navigate("/notes/2");
    await settle();
    expect(screen()).toBe("title /notes/2");
    read[2]!.answer();
    await settle();
    expect([screen(), went, read.length]).toEqual(["title /notes/2", [], 3]);
  });

  test("D5: a reading that never ends is given up, and the next answer has its own", async () => {
    await quietly(async () => {
      const timer = globalThis.setTimeout;
      globalThis.setTimeout = ((work: () => void, ms = 0, ...more: unknown[]) => timer(work, ms >= 10_000 ? 30 : ms, ...(more as []))) as typeof setTimeout;
      try {
        holdReads = true;
        void add.run({ body: { title: "a" } });
        await settle();
        calls[0]!.answer(201, {}, "0");
        await settle();
        expect(read).toHaveLength(1);
        await Bun.sleep(80);
        await settle();
        expect([read[0]!.signal?.aborted, add.pending, went]).toEqual([true, false, []]);
        holdReads = false;
        db = ["one", "a", "z"];
        void again.run({ body: { title: "x" } });
        await settle();
        calls[1]!.answer(200, {}, "0");
        await settle();
        expect(screen()).toBe("one,a,z|0");
      } finally {
        globalThis.setTimeout = timer;
      }
    });
  });

  const deployed: Array<[string, Record<string, unknown>]> = [["another build", { build: "client-new.js" }], ["another policy", { csp: "frame-src x" }]];
  test.each(deployed)("D4: %s answers: the page is loaded, once nothing is typed in it and no call is out", async (_, more) => {
    await quietly(async () => {
      const outside = document.getElementById("outside")!;
      outside.innerHTML = '<textarea id="t"></textarea>';
      const field = outside.querySelector("textarea")!;
      field.value = "typed";
      holdReads = true;
      const answerAll = () => read.forEach((one) => one.say(more));
      void again.run({ body: { title: "x" } });
      await settle();
      calls[0]!.answer(200, {}, "0");
      await settle();
      answerAll();
      await Bun.sleep(400);
      expect([went, again.pending, read.length]).toEqual([[], false, 1]);
      void loose.run();
      await settle();
      field.value = "";
      await Bun.sleep(400);
      expect(went).toEqual([]);
      calls[1]!.answer(200, {}, "none");
      await Bun.sleep(400);
      // one sent while the page was asked for once more
      void loose.run();
      await settle();
      expect(read).toHaveLength(2);
      const wait = async () => {
        for (let i = 0; i < 8; i++) {
          answerAll();
          await Bun.sleep(50);
        }
      };
      await wait();
      expect(went).toEqual([]);
      calls[2]!.answer(200, {}, "none");
      for (let i = 0; i < 100 && !went.length; i++) await wait();
      expect(went).toEqual(["reload"]);
      outside.innerHTML = "";
    });
  });

  test("D4: a page left meanwhile is not loaded for the one before it", async () => {
    await quietly(async () => {
      const outside = document.getElementById("outside")!;
      outside.innerHTML = '<input value="a">';
      outside.querySelector("input")!.value = "typed";
      holdReads = true;
      void again.run({ body: { title: "x" } });
      await settle();
      calls[0]!.answer(200, {}, "0");
      await settle();
      read[0]!.say({ build: "client-new.js" });
      await settle();
      holdReads = false;
      await navigate("/other");
      outside.innerHTML = "";
      await Bun.sleep(600);
      expect(went).toEqual([]);
    });
  });

  test("M8: a page asked for before the answer does not cover the change, whatever else it says", async () => {
    holdReads = true;
    void add.run({ body: { title: "a" } });
    await settle();
    db = ["one", "z"];
    void revalidate();
    await settle();
    calls[0]!.answer(201, {}, "none");
    await settle();
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,z,a|0");
    // and stays there, rendered again
    void bump.run();
    await settle();
    expect(screen()).toBe("one,z,a|1");
  });

  test("M9: a page whose tags forgot it is read again, and in development told once", async () => {
    const { warn } = console;
    const told: string[] = [];
    console.warn = (line: string) => void told.push(line);
    try {
      for (const now of [7, 8]) {
        calls = [];
        void bump.run();
        await settle();
        count = now;
        calls[0]!.answer(200, {}, "-");
        await settle();
        expect(screen()).toBe(`one|${now}`);
      }
      expect(told.filter((line) => line.includes("/tasks") && line.includes("tags"))).toHaveLength(1);
      // a call that showed no change says nothing of this page
      read = [];
      calls = [];
      void again.run({ body: { title: "x" } });
      await settle();
      calls[0]!.answer(200, {}, "-");
      await settle();
      expect(read).toHaveLength(0);
    } finally {
      console.warn = warn;
    }
  });

  test("M14: twenty answers are not twenty readings, in one burst or one after another", async () => {
    for (let i = 0; i < 20; i++) void add.run({ body: { title: `t${i}` } });
    await settle();
    for (const [i, call] of calls.entries()) {
      stored(`t${i}`);
      call.answer(201, {}, "0");
      await new Promise((r) => setTimeout(r, 5));
    }
    await Bun.sleep(150);
    await settle();
    expect(read.length).toBeLessThanOrEqual(3);
    expect(screen()).toBe(`${db.join(",")}|0`);
    expect(add.pending).toBe(false);
  });

  test("the page being opened when a call is sent is named too, and is read again only if it is stale", async () => {
    holdReads = true;
    void navigate("/other");
    await settle();
    void again.run({ body: { title: "x" } });
    await settle();
    const names = calls[0]!.headers.get("X-Borgo-Held")!.split(" ");
    expect(names.sort()).toEqual(["/other", "/tasks"]);
    calls[0]!.answer(200, {}, "-");
    await settle();
    read[0]!.answer();
    await settle();
    expect(read).toHaveLength(1);
    void navigate("/tasks");
    await settle();
    void again.run({ body: { title: "x" } });
    await settle();
    calls[1]!.answer(200, {}, String(position(calls[1]!, "/tasks")));
    await settle();
    read[1]!.answer();
    await settle();
    expect(read.map((one) => one.path)).toEqual(["/other", "/tasks", "/tasks"]);
    read[2]!.answer();
    await settle();
  });
});

describe("a page of islands, with no navigation", () => {
  const island = async (work: () => Promise<void>) => {
    const [was, pages] = [clientNavigator(), heldPages()];
    registerNavigator(null);
    holdPages(null);
    try {
      await work();
    } finally {
      registerNavigator(was);
      holdPages(pages);
    }
  };
  test("M4: the reload waits for the calls that are out, and for one started meanwhile", async () => {
    await island(async () => {
      const first = add.run({ body: { title: "a" } });
      void add.run({ body: { title: "b" } });
      await settle();
      // sent from the answer of the first, as an app chains them
      void first.then(() => loose.run());
      calls[0]!.answer(201, {}, "0");
      await Bun.sleep(150);
      expect(went).toEqual([]);
      calls[1]!.answer(201, {}, "0");
      await Bun.sleep(150);
      expect(went).toEqual([]);
      calls[2]!.answer(200, {}, "none");
      await until("the reload", () => went.length > 0);
      expect(went).toEqual(["reload"]);
    });
  });
  test("M9: a page of islands that forgot its tags is loaded again; one whose call showed no change is not", async () => {
    const { warn } = console;
    console.warn = () => {};
    await island(async () => {
      void again.run({ body: { title: "x" } });
      await settle();
      calls[0]!.answer(200, {}, "-");
      await Bun.sleep(150);
      expect(went).toEqual([]);
      void add.run({ body: { title: "a" } });
      await settle();
      calls[1]!.answer(201, {}, "-");
      await until("the reload", () => went.length > 0);
      expect(went).toEqual(["reload"]);
    });
    console.warn = warn;
  });
  const reloads = async (html: string, change: (field: HTMLInputElement) => void, back: (field: HTMLInputElement) => void) => {
    await island(async () => {
      const outside = document.getElementById("outside")!;
      outside.innerHTML = html;
      const field = outside.firstElementChild as HTMLInputElement;
      change(field);
      void add.run({ body: { title: "a" } });
      await settle();
      calls[0]!.answer(201, {}, "0");
      await Bun.sleep(400);
      expect([went, add.pending]).toEqual([[], false]);
      back(field);
      await until("the reload", () => went.length > 0);
      expect(went).toEqual(["reload"]);
      outside.innerHTML = "";
    });
  };
  const typed = (value: string) => (field: HTMLInputElement) => void (field.value = value);
  // as react leaves a field it controls: its default is what was typed
  const controlled = (value: string) => (field: HTMLInputElement) => {
    field.value = field.defaultValue = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const fields: Array<[string, string, (field: HTMLInputElement) => void, (field: HTMLInputElement) => void]> = [
    ["a field that is not as it came", '<input value="a">', typed("b"), typed("a")],
    ["a textarea", "<textarea>a</textarea>", typed("b"), typed("a")],
    ["a field react controls", "<input>", controlled("b"), controlled("")],
    ["a field that has the focus", "<input>", (field) => field.focus(), (field) => field.blur()],
    ["a box ticked", '<input type="checkbox">', (field) => void (field.checked = true), (field) => void (field.checked = false)],
    ["a choice made", "<select><option>a</option><option>b</option></select>", (field) => void ((field as never as HTMLSelectElement).selectedIndex = 1), (field) => void ((field as never as HTMLSelectElement).selectedIndex = 0)],
    ["a field taken away", "<input>", controlled("b"), (field) => field.remove()],
  ];
  test.each(fields)("%s holds the reload until it is over", async (_, html, change, back) => reloads(html, change, back));

  test("what nobody typed holds nothing: a hidden field, a button, a slider, a list at its first choice", async () => {
    await island(async () => {
      const outside = document.getElementById("outside")!;
      outside.innerHTML = '<input type="hidden"><input type="range"><input type="color"><input type="text" readonly><select><option disabled>pick</option><option>a</option></select><button>x</button>';
      const [hidden, slider, , readonly] = [...outside.querySelectorAll("input")];
      // as a browser gives it one
      slider!.value = "50";
      hidden!.value = "token";
      readonly!.value = "link";
      outside.querySelector("select")!.selectedIndex = 1;
      outside.querySelector("button")!.focus();
      void add.run({ body: { title: "a" } });
      await settle();
      calls[0]!.answer(201, {}, "0");
      await until("the reload", () => went.length > 0);
      expect(went).toEqual(["reload"]);
      outside.innerHTML = "";
    });
  });

  test("D5: a call that never ends does not hold the reload for ever, and one just sent does", async () => {
    const { now } = performance;
    let ahead = 0;
    performance.now = () => now.call(performance) + ahead;
    try {
      await island(async () => {
        void loose.run();
        void add.run({ body: { title: "a" } });
        await settle();
        calls[1]!.answer(201, {}, "0");
        await Bun.sleep(150);
        expect(went).toEqual([]);
        ahead = 50_000;
        void unloose.run();
        ahead = 100_000;
        await Bun.sleep(400);
        expect(went).toEqual([]);
        ahead = 111_000;
        await until("the reload", () => went.length > 0);
        expect(went).toEqual(["reload"]);
      });
    } finally {
      performance.now = now;
    }
  });

  test("M4: one chained to the last answer is not cut off", async () => {
    await island(async () => {
      void add.run({ body: { title: "a" } }).then(() => loose.run());
      await settle();
      calls[0]!.answer(201, {}, "0");
      await Bun.sleep(150);
      expect([calls.length, went]).toEqual([2, []]);
      calls[1]!.answer(200, {}, "none");
      await until("the reload", () => went.length > 0);
      expect(went).toEqual(["reload"]);
    });
  });
});

describe("a page under a modal", () => {
  const modal = () => document.querySelector("[data-modal]")?.textContent;
  const open = async () => {
    await at("/pics");
    await navigate("/pics/1");
    await settle();
    expect([screen(), modal()]).toEqual(["one 0", "modal 0"]);
    read = [];
  };
  const back = async () => {
    history.replaceState({}, "", "/pics");
    dispatchEvent(new PopStateEvent("popstate"));
    await settle();
  };

  test("M5: is read again with it, and the modal stays", async () => {
    await open();
    void again.run({ body: { title: "x" } });
    await settle();
    expect(calls[0]!.headers.get("X-Borgo-Held")).toBe("/pics /pics/:id");
    stored("a");
    count = 1;
    calls[0]!.answer(200, {}, "0 1");
    await settle();
    expect([screen(), modal()]).toEqual(["one,a 1", "modal 1"]);
    await back();
    expect([screen(), modal()]).toEqual(["one,a 1", undefined]);
    expect(read.map((one) => [one.path, one.from])).toEqual([["/pics", null], ["/pics/1", "/pics"]]);
  });

  test("M5: alone, when it alone is stale", async () => {
    await open();
    void again.run({ body: { title: "x" } });
    await settle();
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(read.map((one) => one.path)).toEqual(["/pics"]);
  });

  test("M3, M5: a modal that cannot be read again stays open; the page under it that could not is read when it closes", async () => {
    const { warn } = console;
    console.warn = () => {};
    await open();
    holdReads = true;
    void again.run({ body: { title: "x" } });
    await settle();
    count = 5;
    calls[0]!.answer(200, {}, "0 1");
    await settle();
    for (const one of read) one.down(500);
    await settle();
    expect([screen(), modal(), location.pathname, went]).toEqual(["one 0", "modal 0", "/pics/1", []]);
    holdReads = false;
    await back();
    expect(screen()).toBe("one 5");
    console.warn = warn;
  });

  test("the modal's data is of its own address: read again alone, it covers the change made in it", async () => {
    await open();
    void inside.run();
    await settle();
    expect(modal()).toBe("modal 1");
    count = 5;
    calls[0]!.answer(200, {}, "1");
    await settle();
    expect([read.map((one) => one.path), modal(), screen()]).toEqual([["/pics/1"], "modal 5", "one 0"]);
  });

  test("a reading that comes when the modal is closed is nobody's; an older one of the app's does not put the modal back", async () => {
    await open();
    holdReads = true;
    void revalidate();
    await settle();
    void inside.run();
    await settle();
    count = 5;
    calls[0]!.answer(200, {}, "1");
    await settle();
    expect(read.map((one) => one.path)).toEqual(["/pics/1", "/pics/1"]);
    read[1]!.answer();
    await settle();
    expect(modal()).toBe("modal 5");
    read[0]!.answer();
    await settle();
    expect(modal()).toBe("modal 5");
    void inside.run();
    await settle();
    calls[1]!.answer(200, {}, "1");
    await settle();
    await back();
    const { warn } = console;
    const told: unknown[] = [];
    console.warn = (...line: unknown[]) => void told.push(line);
    read[2]!.answer();
    await settle();
    console.warn = warn;
    expect([modal(), screen(), went, told]).toEqual([undefined, "one 0", [], []]);
  });

  test("M16: an accepted number does not flash its old value when a modal opens over it", async () => {
    await at("/pics");
    void like.run();
    await settle();
    calls[0]!.answer(200, {}, "none");
    await settle();
    expect(screen()).toBe("one 1");
    await navigate("/pics/1");
    await settle();
    expect([screen(), modal()]).toEqual(["one 1", "modal 0"]);
    expect(seen).toEqual(["one 0", "one 1"]);
  });

  test("a page fetched ahead is as old as its asking: the same page opened from it does not cover a later answer", async () => {
    await at("/pics");
    void like.run();
    await settle();
    await navigate("/pics/1");
    await settle();
    document.getElementById("outside")!.innerHTML = '<a href="/pics">x</a>';
    document.querySelector("#outside a")!.dispatchEvent(new Event("mouseover", { bubbles: true }));
    await Bun.sleep(150);
    read = [];
    calls[0]!.answer(200, {}, "none");
    await settle();
    await navigate("/pics");
    await settle();
    expect(read).toHaveLength(0);
    expect(screen()).toBe("one 1");
  });
});

describe("what useShown is given", () => {
  test("a value held in state, which the reading of the page does not replace, keeps an accepted change until it does", async () => {
    await at("/held");
    void held.run();
    await settle();
    calls[0]!.answer(200, {}, "0");
    await settle();
    expect(read).toHaveLength(1);
    expect(screen()).toBe("one,a");
    flushSync(() => setHeld(["one", "a", "z"]));
    await settle();
    expect(screen()).toBe("one,a,z");
  });

  test("and a value that comes with no reading replaces it, after an earlier page too", async () => {
    await at("/held");
    holdReads = true;
    void held.run();
    await settle();
    void revalidate();
    await settle();
    calls[0]!.answer(200, {}, "none");
    await settle();
    read[0]!.answer();
    await settle();
    expect(screen()).toBe("one,a");
    flushSync(() => setHeld(["one", "a", "z"]));
    await settle();
    expect(screen()).toBe("one,a,z");
  });

  test("optimistic is the one of the last render", async () => {
    await at("/held");
    flushSync(() => setWord("b"));
    await settle();
    void held.run();
    await settle();
    expect(screen()).toBe("one,b");
  });

  test("the page a form is answered with was read when the form was sent", async () => {
    void add.run({ body: { title: "a" } });
    await settle();
    calls[0]!.answer(201, {}, "none");
    await settle();
    expect(screen()).toBe("one,a|0");
    await submit();
    // the server took it away again
    posts[0]!({ props: { tasks: ["one", "form"], count: 0 }, actionData: null });
    await settle();
    expect(screen()).toBe("one,form|0");
    // and one sent before the answer of a call does not cover its change
    calls = [];
    void add.run({ body: { title: "b" } });
    await submit();
    calls[0]!.answer(201, {}, "none");
    await settle();
    posts[1]!({ props: { tasks: ["one", "later"], count: 0 }, actionData: null });
    await settle();
    expect(screen()).toBe("one,later,b|0");
  });

  test("M13: an optimistic that throws shows nothing, is told once, and its call goes on", async () => {
    await at("/boom");
    const told: unknown[] = [];
    onClientErrorFor((error) => void told.push(error));
    const { reportError: aloud } = globalThis;
    globalThis.reportError = () => {};
    try {
      const said = boom.run({});
      await settle();
      expect(screen()).toBe("one");
      expect(calls).toHaveLength(1);
      stored("a");
      calls[0]!.answer(200, { id: 1 }, "0");
      expect(await said).toEqual({ ok: true, data: { id: 1 } });
      await settle();
      expect(screen()).toBe("one,a");
      expect(told.map(String)).toEqual(["Error: optimistic broke"]);
    } finally {
      onClientErrorFor(null);
      globalThis.reportError = aloud;
    }
  });
});

describe("importsMutations", () => {
  test("finds the import in a source of the app, a page folder called tests included, and not in what is not one", async () => {
    const { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } = await import("node:fs");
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
      // a folder of another user's, which no build read before: a database's, in a container
      const denied = join(dir, "pgdata");
      mkdirSync(denied);
      const deny = (off = false) =>
        process.platform === "win32"
          ? Bun.spawnSync(["icacls", denied, ...(off ? ["/remove:d", process.env.USERNAME!] : ["/deny", `${process.env.USERNAME}:(RD)`])])
          : (chmodSync(denied, off ? 0o755 : 0), { exitCode: 0 });
      expect(deny().exitCode).toBe(0);
      try {
        // root reads everything
        if (process.platform === "win32") expect(() => readdirSync(denied)).toThrow();
        expect(importsMutations(dir)).toBe(false);
        expect(importsMutations(join(dir, "nowhere"))).toBe(false);
      } finally {
        deny(true);
      }
      put("pages/tests/index.tsx");
      expect(importsMutations(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
