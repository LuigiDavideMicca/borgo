// The runtime mounted against a dom, navigating: which navigations it runs
// inside document.startViewTransition, with which direction, and that the new
// page is rendered inside the transition's callback rather than before it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientPageModule, ClientRoute, MountOptions } from "../src/runtime";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, URLSearchParams: globalThis.URLSearchParams };
GlobalRegistrator.register({ url: "https://app.test/a" });
Object.assign(globalThis, native);
const { mount } = await import("../src/runtime");
const { navigate, revalidate } = await import("../src/index");
const { registerCsrf } = await import("../src/internal");

const page = (name: string, extra: Partial<ClientPageModule> = {}): ClientPageModule => ({ default: () => name, ...extra }) as ClientPageModule;
const route = (pattern: string, module: ClientPageModule, layouts: ClientRoute["layouts"] = []): ClientRoute => ({
  pattern,
  file: pattern.slice(1).replaceAll("/", "_") + ".tsx",
  hydrate: true,
  load: async () => module,
  layouts,
});

// pages/_layout.tsx asks for transitions for the whole app
const root = { default: () => null, viewTransition: true } as never;
const routes: ClientRoute[] = [
  route("/a", page("a"), [root]),
  route("/b", page("b"), [root]),
  route("/c", page("c"), [root]),
  // the page opts out
  route("/still", page("still", { viewTransition: false }), [root]),
  // its inner layout opts out for it
  route("/framed", page("framed"), [root, { default: () => null, viewTransition: false } as never]),
  // the inner layout opts out, the page opts back in
  route("/framed-loud", page("framed-loud", { viewTransition: true }), [root, { default: () => null, viewTransition: false } as never]),
  // under no layout that asks: an app that never said, navigating as before
  route("/quiet", page("quiet")),
  route("/quiet-too", page("quiet-too")),
];

// what happened, in order: transitions started (with their types), renders,
// flushSync calls, and whether a render ran inside an update callback
type Event = { kind: "transition"; types: string[] | null } | { kind: "render"; page: string; inside: boolean } | { kind: "flushSync" };
let events: Event[] = [];
let insideUpdate = false;
let reduceMotion = false;
let withTransitions = true;

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 30; i++) await tick();
};

beforeAll(async () => {
  // the react a file before this one registered put providers around the page,
  // which the root below does not walk through (the files run in any order)
  registerCsrf(null);
  document.body.innerHTML = '<div id="root"></div>';
  // the server's props answer for any page, naming the page it rendered
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.searchParams.get("__borgo") === "view") return new Response(null, { status: 204 });
    const found = routes.find((r) => r.pattern === url.pathname);
    // an enhanced form's post: the action's answer, as runAction writes it
    if (init?.method === "POST") {
      return Response.json({ props: {}, actionData: { saved: true }, route: found?.file }, { headers: { "X-Borgo": "action" } });
    }
    return Response.json({ props: {}, route: found?.file });
  }) as typeof fetch;
  (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: reduceMotion && query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  // a browser's: the old page is captured, then the update runs in a task of
  // its own, as it does after a frame
  (document as unknown as { startViewTransition?: unknown }).startViewTransition = function (arg: unknown) {
    if (!withTransitions) throw new Error("the test turned them off, and the runtime asked anyway");
    const update = typeof arg === "function" ? (arg as () => void) : (arg as { update: () => void }).update;
    const types = typeof arg === "function" ? null : ((arg as { types?: string[] }).types ?? null);
    events.push({ kind: "transition", types });
    const done = new Promise<void>((resolve) =>
      setTimeout(() => {
        insideUpdate = true;
        try {
          update();
        } finally {
          insideUpdate = false;
        }
        resolve();
      }, 0),
    );
    return { ready: done, finished: done, updateCallbackDone: done };
  };
  // a browser that takes types
  (globalThis as { ViewTransition?: unknown }).ViewTransition = class {
    get types() {
      return new Set();
    }
  };

  const hydrated = Promise.withResolvers<void>();
  const options: MountOptions = {
    createElement: ((type: unknown, props: unknown, child: unknown) => ({ type, props, child })) as unknown as MountOptions["createElement"],
    hydrateRoot: (() => {
      hydrated.resolve();
      return {
        render: (tree: unknown) => {
          // the page the tree renders: the innermost component's type, under
          // the layouts and the boundary around it
          let node = tree as { type?: unknown; child?: unknown };
          let name = "?";
          while (node) {
            if (typeof node.type === "function") {
              const said = (node.type as () => unknown)();
              if (typeof said === "string") name = said;
            }
            node = node.child as typeof node;
          }
          events.push({ kind: "render", page: name, inside: insideUpdate });
        },
        unmount: () => {},
      };
    }) as unknown as MountOptions["hydrateRoot"],
    routes,
    notFound: null,
    flushSync: (fn: () => void) => {
      events.push({ kind: "flushSync" });
      fn();
    },
  };
  (window as unknown as { __BORGO_ROUTE__: string }).__BORGO_ROUTE__ = "a.tsx";
  mount(options);
  await hydrated.promise;
  await settle();
});

afterAll(async () => {
  // window is globalThis here, and unregister takes back only what happy-dom
  // put there: the route this file named for its document stayed for the next
  // file to mount under, which then hydrated nothing - action-413-dom, where
  // the files run in this order, timed out in its beforeAll
  delete (globalThis as { __BORGO_ROUTE__?: string }).__BORGO_ROUTE__;
  delete (globalThis as { ViewTransition?: unknown }).ViewTransition;
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

beforeEach(async () => {
  reduceMotion = false;
  withTransitions = true;
  await settle();
  events = [];
});

const transitions = () => events.filter((e) => e.kind === "transition");
const renders = () => events.filter((e) => e.kind === "render") as Array<{ kind: "render"; page: string; inside: boolean }>;

describe("a client navigation runs inside a view transition", () => {
  test("a link followed: one transition, forward, the new page rendered inside its callback under flushSync", async () => {
    await navigate("/b");
    await settle();
    expect(transitions()).toEqual([{ kind: "transition", types: ["forward"] }]);
    expect(events.map((e) => e.kind)).toEqual(["transition", "flushSync", "render"]);
    expect(renders()).toEqual([{ kind: "render", page: "b", inside: true }]);
    expect(location.pathname).toBe("/b");
  });

  test("a step back is a transition typed back, and the step forward again forward", async () => {
    await navigate("/c");
    await settle();
    events = [];
    history.back();
    await settle();
    expect(location.pathname).toBe("/b");
    expect(transitions()).toEqual([{ kind: "transition", types: ["back"] }]);
    expect(renders()).toEqual([{ kind: "render", page: "b", inside: true }]);
    events = [];
    history.forward();
    await settle();
    expect(location.pathname).toBe("/c");
    expect(transitions()).toEqual([{ kind: "transition", types: ["forward"] }]);
  });

  test("an address replaced is typed replace", async () => {
    await navigate("/a", { replace: true });
    await settle();
    expect(transitions()).toEqual([{ kind: "transition", types: ["replace"] }]);
  });
});

describe("a named action and a view transition", () => {
  const post = (action: string) => {
    const form = document.createElement("form");
    form.setAttribute("method", "post");
    form.setAttribute("action", action);
    form.innerHTML = '<input name="title" value="x"><button type="submit">save</button>';
    document.body.appendChild(form);
    (form.querySelector("button") as HTMLButtonElement).click();
    // set as the post leaves, before anything is awaited
    const busy = form.getAttribute("aria-busy") === "true" && form.hasAttribute("data-borgo-pending");
    return { form, busy, stop: () => {} };
  };

  test("an action that answers with another page is a navigation to it, in a transition, at the page's own address", async () => {
    await navigate("/a");
    await settle();
    events = [];
    const sent = post("/c?/save");
    await settle();
    sent.stop();
    expect(transitions()).toEqual([{ kind: "transition", types: ["forward"] }]);
    expect(renders()).toEqual([{ kind: "render", page: "c", inside: true }]);
    // the page's address, not the action's
    expect(location.pathname + location.search).toBe("/c");
    // the form was busy while it was sent, and is not once it is answered
    expect(sent.busy).toBe(true);
    expect(sent.form.hasAttribute("aria-busy")).toBe(false);
    sent.form.remove();
  });

  test("an action answering on the page it was sent from is rendered in place, no transition", async () => {
    await navigate("/b");
    await settle();
    events = [];
    const sent = post("/b?/save");
    await settle();
    sent.stop();
    expect(transitions()).toEqual([]);
    expect(renders()).toEqual([{ kind: "render", page: "b", inside: false }]);
    expect(location.pathname + location.search).toBe("/b");
    sent.form.remove();
  });
});

describe("and not where it should not", () => {
  test("the same page asked again - revalidate - is rendered in place, no transition", async () => {
    await revalidate();
    await settle();
    expect(transitions()).toEqual([]);
    expect(renders()).toHaveLength(1);
    expect(renders()[0]!.inside).toBe(false);
  });

  test("a visitor who asked for less motion gets none", async () => {
    reduceMotion = true;
    await navigate("/b");
    await settle();
    expect(transitions()).toEqual([]);
    expect(renders()).toEqual([{ kind: "render", page: "b", inside: false }]);
  });

  test("a page that says viewTransition = false: none into it, and none out of it", async () => {
    await navigate("/still");
    await settle();
    expect(transitions()).toEqual([]);
    expect(renders().map((r) => r.page)).toEqual(["still"]);
    events = [];
    await navigate("/a");
    await settle();
    expect(transitions()).toEqual([]);
    expect(renders().map((r) => r.page)).toEqual(["a"]);
  });

  test("a layout that says false speaks for its pages; a page under it may say true", async () => {
    await navigate("/framed");
    await settle();
    expect(transitions()).toEqual([]);
    await navigate("/b");
    await settle();
    expect(transitions()).toEqual([]);
    events = [];
    await navigate("/framed-loud");
    await settle();
    expect(transitions()).toHaveLength(1);
  });

  // opt-in: the upgrade changes nothing for an app that does not ask
  test("between pages under no layout that asks for one, none", async () => {
    await navigate("/quiet");
    await settle();
    await navigate("/quiet-too");
    await settle();
    await navigate("/a");
    await settle();
    expect(transitions()).toEqual([]);
    expect(renders().map((r) => r.page)).toEqual(["quiet", "quiet-too", "a"]);
    expect(events.some((e) => e.kind === "flushSync")).toBe(false);
  });

  test("a browser without startViewTransition renders as before", async () => {
    withTransitions = false;
    const doc = document as unknown as { startViewTransition?: unknown };
    const start = doc.startViewTransition;
    delete doc.startViewTransition;
    try {
      await navigate("/c");
      await settle();
      expect(renders()).toEqual([{ kind: "render", page: "c", inside: false }]);
      expect(events.some((e) => e.kind === "flushSync")).toBe(false);
    } finally {
      doc.startViewTransition = start;
    }
  });
});
