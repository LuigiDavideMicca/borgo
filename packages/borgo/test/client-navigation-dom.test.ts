// The runtime mounted with the real react against a dom, and moved around as
// a visitor and an app move it: what overtakes what, where the page scrolls,
// what a form's answer does, and what is left to the browser.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientPageModule, ClientRoute, MountOptions } from "../src/runtime";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, URLSearchParams: globalThis.URLSearchParams };
GlobalRegistrator.register({ url: "https://app.test/a" });
Object.assign(globalThis, native);
const React = await import("react");
const { flushSync } = await import("react-dom");
const dom = await import("react-dom/client");
// every root is kept, and taken down with the document it was drawn in: one
// left mounted is drawn again, in the document of a file after this one, when
// something the files share changes
const mounted: Array<{ unmount(): void }> = [];
const hydrateRoot = ((...args: Parameters<typeof dom.hydrateRoot>) => {
  const root = dom.hydrateRoot(...args);
  mounted.push(root);
  return root;
}) as typeof dom.hydrateRoot;
const { mount } = await import("../src/runtime");
const { navigate, revalidate } = await import("../src/index");
const h = React.createElement;

let crash = false;
const page = (name: string, extra: Partial<ClientPageModule> = {}): ClientPageModule =>
  ({
    default: (props: { n?: number; actionData?: { said?: string } }) =>
      h("main", { "data-page": name }, `${name} ${props.n ?? ""} ${props.actionData?.said ?? ""}`, h("h2", { id: "città" }, "City"), h("h2", { id: "team" }, "Team")),
    ...extra,
  }) as ClientPageModule;
const route = (pattern: string, module: ClientPageModule, layouts: ClientRoute["layouts"] = []): ClientRoute => ({
  pattern,
  file: pattern.slice(1) + ".tsx",
  hydrate: true,
  load: async () => module,
  layouts,
});
const moving = { default: ({ children }: { children?: unknown }) => children, viewTransition: true } as never;
const routes: ClientRoute[] = [
  route("/a", page("a")),
  route("/b", page("b")),
  route("/c", page("c")),
  route("/moving", page("moving"), [moving]),
  route("/moved", page("moved"), [moving]),
  route("/headless", page("headless", { head: () => { throw new Error("no title for this"); } })),
  route("/crash", { default: () => { if (crash) throw new Error("crashed"); return h("main", { "data-page": "crash" }, "up"); } } as ClientPageModule),
];

type Asked = { url: URL; method: string; ahead: boolean; body?: unknown; signal?: AbortSignal | null; fail: () => void; answer: (value?: unknown, init?: ResponseInit) => void };
let asked: Asked[] = [];
// answered at once unless a test holds them
let hold = false;
let went: string[] = [];
let scrolled: string[] = [];
let served = 0;

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 40; i++) await tick();
};
const shown = () => document.querySelector("[data-page]")?.getAttribute("data-page");
const text = () => document.querySelector("[data-page]")?.firstChild?.textContent;
const props = (url: URL) => ({ props: { n: ++served }, route: routes.find((r) => r.pattern === url.pathname)?.file });

beforeAll(async () => {
  // the build this tab runs, by the name of its entry
  document.head.innerHTML = '<script type="text/plain" src="/assets/client-one.js"></script>';
  document.body.innerHTML = '<div id="root"><main data-page="a">a  <h2 id="città">City</h2><h2 id="team">Team</h2></main></div><div id="outside"></div>';
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.searchParams.get("__borgo") === "view") return Promise.resolve(new Response(null, { status: 204 }));
    const held = Promise.withResolvers<Response>();
    const method = init?.method ?? "GET";
    const one: Asked = {
      url,
      method,
      body: init?.body,
      signal: init?.signal,
      fail: () => held.reject(new TypeError("Failed to fetch")),
      ahead: Boolean((init?.headers as Record<string, string> | undefined)?.["X-Borgo-Prefetch"]),
      answer: (value = props(url), more) => held.resolve(Response.json(value, more ?? (method === "POST" ? { headers: { "X-Borgo": "action" } } : undefined))),
    };
    init?.signal?.addEventListener("abort", () => held.reject(init.signal!.reason));
    asked.push(one);
    if (!hold) one.answer();
    return held.promise;
  }) as typeof fetch;
  Object.assign(location, {
    assign: (to: string) => void went.push(`assign ${to}`),
    replace: (to: string) => void went.push(`replace ${to}`),
    reload: () => void went.push("reload"),
  });
  // (at once, whatever the page says of its scrolling)
  (globalThis as { scrollTo: unknown }).scrollTo = ({ left, top, behavior }: ScrollToOptions) => void scrolled.push(`${Number(left)},${Number(top)}${behavior === "instant" ? "" : " slowly"} on ${shown()}`);
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(`#${this.id} on ${shown()}`);
  };
  delete (globalThis as { __PROPS__?: unknown }).__PROPS__;
  (globalThis as { __BORGO_ROUTE__?: string }).__BORGO_ROUTE__ = "a.tsx";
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
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

beforeEach(async () => {
  hold = false;
  crash = false;
  await navigate("/a");
  await settle();
  asked = [];
  went = [];
  scrolled = [];
});

const outside = (html: string) => {
  const el = document.getElementById("outside")!;
  el.innerHTML = html;
  return el.firstElementChild as HTMLElement;
};
const click = (el: Element) => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(event);
  return event.defaultPrevented;
};
const submit = (action: string, attrs = "") => {
  const el = outside(`<form method="post" action="${action}"><button type="submit" ${attrs}>go</button></form>`);
  const event = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: el.querySelector("button") });
  el.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("revalidate() beside what the visitor asked for", () => {
  test("does not take a link's navigation away", async () => {
    hold = true;
    const going = navigate("/b");
    const again = revalidate();
    await tick();
    hold = false;
    for (const one of asked) one.answer();
    await Promise.all([going, again]);
    await settle();
    expect(location.pathname).toBe("/b");
    expect(shown()).toBe("b");
  });

  test("does not take a form's answer away", async () => {
    hold = true;
    expect(submit("/a?/save")).toBe(true);
    await tick();
    const again = revalidate();
    await tick();
    hold = false;
    for (const one of asked) one.answer(one.method === "POST" ? { redirect: "/c" } : undefined);
    await again;
    await settle();
    expect(shown()).toBe("c");
  });

  test("sent to another page by the loader, it is read from its top", async () => {
    hold = true;
    const again = revalidate();
    await tick();
    hold = false;
    asked.shift()!.answer({ redirect: "/b" });
    await again;
    await settle();
    expect(shown()).toBe("b");
    expect(scrolled).toEqual(["0,0 on b"]);
  });
});

describe("navigate()", () => {
  test("is done when the page a loader redirected to is asked for and shown, not before", async () => {
    hold = true;
    let done = false;
    const going = navigate("/b").then(() => (done = true));
    await tick();
    asked.shift()!.answer({ redirect: "/c" });
    await settle();
    expect(done).toBe(false);
    asked.shift()!.answer();
    await going;
    await settle();
    expect(shown()).toBe("c");
  });

  test("a fragment is found as the browser finds it, percent-encoded or not", async () => {
    await navigate("/b#citt%C3%A0");
    await settle();
    expect(scrolled).toEqual(["#città on b"]);
  });

  test("a loader's redirect keeps the fragment of the address asked for, as a browser does", async () => {
    hold = true;
    const going = navigate("/b#team");
    await tick();
    hold = false;
    asked.shift()!.answer({ redirect: "/c" });
    await going;
    await settle();
    expect(location.pathname + location.hash).toBe("/c#team");
    expect(scrolled).toEqual(["#team on c"]);
  });

  test("a page whose head cannot be computed is the server's to answer for", async () => {
    await navigate("/headless").catch(() => {});
    await settle();
    expect(went).toEqual(["assign https://app.test/headless"]);
    expect(shown()).toBe("a");
  });
});

describe("a full load where only the fragment would change", () => {
  test("is a reload: an assignment to the same address would load nothing", async () => {
    await navigate("/b#team");
    await settle();
    went = [];
    hold = true;
    const again = revalidate();
    await tick();
    asked.pop()!.answer({ error: true }, { status: 500 });
    await again;
    expect(went).toEqual(["reload"]);
  });
});

describe("a fragment the browser moved to", () => {
  test("that names nothing on the page does not send it to the top", async () => {
    history.pushState(null, "", "/a#tab=2");
    dispatchEvent(new PopStateEvent("popstate", { state: null }));
    await settle();
    expect(scrolled).toEqual([]);
    expect(asked).toEqual([]);
  });
});

// Back and Forward as the browser does them: the address first, then the event
const step = (path: string, state: unknown) => {
  history.replaceState(state, "", path);
  dispatchEvent(new PopStateEvent("popstate", { state }));
};
const at = () => location.pathname + location.search;

describe("a step through history while a page is on its way", () => {
  // on /b, a step back to /a that has not arrived
  const backing = async () => {
    const a = history.state;
    await navigate("/b");
    await settle();
    const b = history.state;
    asked = [];
    hold = true;
    step("/a", a);
    await tick();
    expect(asked.map((x) => x.url.pathname)).toEqual(["/a"]);
    return b;
  };

  test("Back, then Forward before it came: the page of the address stays", async () => {
    const b = await backing();
    step("/b", b);
    expect(asked[0]!.signal?.aborted).toBe(true);
    asked[0]!.answer();
    await settle();
    expect([at(), shown()]).toEqual(["/b", "b"]);
    expect(went).toEqual([]);
    // and the next step back works as ever
    hold = false;
    await navigate("/c");
    await settle();
    expect([at(), shown()]).toEqual(["/c", "c"]);
  });

  test("a form sent meanwhile is the form of the page on screen", async () => {
    await backing();
    expect(submit("?/save")).toBe(true);
    await tick();
    const post = asked.find((x) => x.method === "POST")!;
    expect(post.url.pathname + post.url.search).toBe("/b?/save");
    expect(asked[0]!.signal?.aborted).toBe(true);
    post.answer({ props: { n: 9 }, route: "b.tsx", actionData: { said: "done" } });
    await settle();
    expect([at(), shown()]).toEqual(["/b", "b"]);
    expect(text()).toContain("done");
  });

  test("a link followed meanwhile is read from the page on screen", async () => {
    await backing();
    hold = false;
    expect(click(outside('<a href="?page=2">more</a>'))).toBe(true);
    await settle();
    expect([at(), shown()]).toEqual(["/b?page=2", "b"]);
  });
});

describe("revalidate()", () => {
  test("asks the server, whatever was fetched ahead", async () => {
    const link = outside('<a href="/b">b</a>');
    link.dispatchEvent(new Event("focusin", { bubbles: true }));
    await settle();
    asked = [];
    await revalidate();
    expect(asked.map((x) => [x.url.pathname, x.ahead])).toEqual([["/a", false]]);
    // what was fetched ahead of the change is not shown after it
    click(link);
    await settle();
    expect(asked.map((x) => [x.url.pathname, x.ahead])).toEqual([["/a", false], ["/b", false]]);
  });

  test("a hover does not ask again for the page being opened", async () => {
    hold = true;
    const going = navigate("/b");
    await tick();
    outside('<a href="/b">b</a>').dispatchEvent(new Event("focusin", { bubbles: true }));
    await tick();
    expect(asked).toHaveLength(1);
    asked[0]!.answer();
    await going;
  });

  test("that cannot reach the server leaves the page as it is; a server that failed is the browser's", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const before = text();
      for (const status of [0, 502, 503, 504, 500]) {
        hold = true;
        asked = [];
        const again = revalidate();
        await tick();
        if (status) asked[0]!.answer({}, { status });
        else asked[0]!.fail();
        await again;
        expect([status, went.length, text()]).toEqual([status, status === 500 ? 1 : 0, before]);
      }
    } finally {
      console.warn = warn;
    }
  });

  test("a link followed with no server is still the browser's to say", async () => {
    hold = true;
    const going = navigate("/b");
    await tick();
    asked[0]!.fail();
    await going;
    expect(went).toEqual(["assign https://app.test/b"]);
  });
});

describe("a view transition", () => {
  test("scrolls the new page, not the one being left", async () => {
    await navigate("/moving");
    await settle();
    scrolled = [];
    (document as unknown as { startViewTransition?: unknown }).startViewTransition = (update: () => void) => {
      const done = tick().then(update);
      return { ready: done, finished: done, updateCallbackDone: done };
    };
    try {
      await navigate("/moved#team");
      await settle();
      await navigate("/moving");
      await settle();
    } finally {
      delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    }
    expect(scrolled).toEqual(["#team on moved", "0,0 on moving"]);
  });
});

describe("what is not a link of the page is left alone", () => {
  test("an anchor without href, a control, asks for nothing", async () => {
    expect(click(outside('<a role="button">menu</a>'))).toBe(false);
    await settle();
    expect(asked).toEqual([]);
  });

  test("a button whose formtarget is another window submits there", async () => {
    expect(submit("/a?/print", 'formtarget="_blank"')).toBe(false);
    await settle();
    expect(asked).toEqual([]);
  });
});

describe("an action's answer", () => {
  test("a page fetched ahead while the action ran is asked for again after it", async () => {
    hold = true;
    submit("/a?/save");
    await tick();
    const link = document.createElement("a");
    link.href = "/b";
    document.getElementById("outside")!.append(link);
    link.dispatchEvent(new Event("touchstart", { bubbles: true }));
    await tick();
    // what the loader said before the action had finished
    asked.find((one) => one.ahead)!.answer({ props: { n: "stale" }, route: "b.tsx" });
    hold = false;
    asked.find((one) => one.method === "POST")!.answer({ redirect: "/b" });
    await settle();
    expect(shown()).toBe("b");
    expect(text()).not.toContain("stale");
  });

  test("a redirect to a fragment of the same page goes to it", async () => {
    hold = true;
    submit("/a?/save");
    await tick();
    hold = false;
    asked.shift()!.answer({ redirect: "/a#team" });
    await settle();
    expect(location.hash).toBe("#team");
    expect(scrolled).toEqual(["#team on a"]);
  });

  test("that is a redirect: the form is on its way until the page it leads to is shown", async () => {
    hold = true;
    submit("/a?/save");
    const form = document.querySelector("#outside form")!;
    await tick();
    asked.shift()!.answer({ redirect: "/b" });
    await settle();
    expect(shown()).toBe("a");
    expect(form.getAttribute("aria-busy")).toBe("true");
    asked.shift()!.answer();
    await settle();
    expect(shown()).toBe("b");
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });

  test("shows the page it answers with where the page before had failed", async () => {
    crash = true;
    await navigate("/crash");
    await settle();
    expect(document.querySelector("[data-borgo-error]")).not.toBeNull();
    submit("/b?/save");
    await settle();
    expect(shown()).toBe("b");
  });

  test("two forms sent side by side: the page is read again after the one that ends last", async () => {
    hold = true;
    submit("/a?/remove");
    submit("/a?/remove");
    await tick();
    const [first, second] = asked.splice(0);
    second!.answer({ props: { n: "first still there" }, route: "a.tsx", actionData: null });
    await settle();
    hold = false;
    first!.answer({ props: { n: "both gone" }, route: "a.tsx", actionData: null });
    await settle();
    expect(text()).not.toContain("still there");
  });

  test("refused for its size, it is said in a notice that closes under a policy without inline scripts", async () => {
    hold = true;
    submit("/a?/save");
    await tick();
    asked.shift()!.answer("no", { status: 413 });
    await settle();
    const notice = document.getElementById("borgo-overlay")!;
    expect(notice.innerHTML).not.toContain("onclick");
    notice.querySelector("button")!.click();
    expect(document.getElementById("borgo-overlay")).toBeNull();
  });
});

describe("an action whose answer never came", () => {
  const online = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
  const setOnline = (value: boolean) => Object.defineProperty(navigator, "onLine", { value, configurable: true });
  let again = 0;
  const send = async () => {
    hold = true;
    submit("/a?/save");
    (document.querySelector("#outside form") as HTMLFormElement).requestSubmit = () => void again++;
    await tick();
    return asked.shift()!;
  };
  const told = () => new Promise((r) => setTimeout(r, 1_200));
  const notice = () => document.getElementById("borgo-overlay");
  beforeEach(() => {
    again = 0;
    notice()?.remove();
    setOnline(true);
  });
  afterAll(() => {
    delete (navigator as { onLine?: boolean }).onLine;
    if (online) Object.defineProperty(Navigator.prototype, "onLine", online);
  });

  test("is not sent again: it may have run, and the visitor is told so", async () => {
    (await send()).fail();
    await told();
    expect(again).toBe(0);
    expect(notice()?.textContent).toContain("not sent again");
    expect(went).toEqual([]);
    // theirs to send again, on a form that is no longer busy
    const form = document.querySelector("#outside form")!;
    expect(form.hasAttribute("aria-busy")).toBe(false);
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await tick();
    expect(asked.map((a) => a.method)).toEqual(["POST"]);
    hold = false;
    asked.shift()!.answer({ redirect: "/a" });
    await settle();
  });

  test("cut off because the page is being left: nothing is said until it turns out that it stays", async () => {
    const post = await send();
    window.dispatchEvent(new Event("beforeunload"));
    post.fail();
    await new Promise((r) => setTimeout(r, 1_500));
    expect(notice()).toBeNull();
    expect(document.querySelector("#outside form")!.getAttribute("aria-busy")).toBe("true");
    // a download, a page that came back: here after all
    await new Promise((r) => setTimeout(r, 4_000));
    expect(notice()).not.toBeNull();
    expect(again).toBe(0);
  }, 10_000);

  test("the visitor who has gone to another page meanwhile is told too", async () => {
    const post = await send();
    hold = false;
    await navigate("/b");
    post.fail();
    await told();
    expect(shown()).toBe("b");
    expect(again).toBe(0);
    expect(notice()).not.toBeNull();
  });

  test("went offline with the request on its way: not sent again either", async () => {
    const post = await send();
    setOnline(false);
    post.fail();
    await told();
    expect(again).toBe(0);
    expect(notice()).not.toBeNull();
  });

  test("offline before it was sent, it never left: the browser's own submit, as ever", async () => {
    setOnline(false);
    (await send()).fail();
    await settle();
    expect(again).toBe(1);
    expect(notice()).toBeNull();
  });

  for (const [policy, resent] of [["default-src 'self'; connect-src 'none'", 1], ["default-src 'none'; form-action 'self'", 1], ["default-src 'self'; connect-src https://api.test", 1], ["connect-src https://app.test", 0], ["connect-src 'self'", 0]] as const) {
    test(`refused under "${policy}": ${resent ? "it never left" : "it left, and a redirect was refused"}`, async () => {
      const post = await send();
      document.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), { effectiveDirective: "connect-src", disposition: "enforce", originalPolicy: policy, blockedURI: post.url.href }));
      post.fail();
      await settle();
      expect(again).toBe(resent);
    });
  }
});

test("a line break is posted as a browser posts it, in a name and in a value", async () => {
  hold = true;
  const form = outside('<form method="post" action="/a?/save"><textarea name="text"></textarea><button>go</button></form>') as HTMLFormElement;
  form.querySelector("textarea")!.value = "one\ntwo";
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  await tick();
  const post = asked.shift()!;
  expect(String(post.body)).toBe("text=one%0D%0Atwo");
  hold = false;
  post.answer({ redirect: "/a" });
  await settle();
});

describe("what an action said, and the page read again", () => {
  const said = async () => {
    asked = [];
    hold = true;
    submit("/a?/save");
    await tick();
    asked.shift()!.answer({ props: { n: "x" }, route: "a.tsx", actionData: { said: "too short" } });
    hold = false;
    await settle();
    expect(text()).toContain("too short");
  };

  test("revalidate() brings new props and keeps the form's errors", async () => {
    await said();
    const before = text();
    await revalidate();
    await settle();
    expect(text()).not.toBe(before);
    expect(text()).toContain("too short");
  });

  test("the page asked for again by the visitor, or by an action's redirect, does not have them", async () => {
    await said();
    click(outside('<a href="/a">again</a>'));
    await settle();
    expect(text()).not.toContain("too short");
    await said();
    hold = true;
    submit("/a?/save");
    await tick();
    hold = false;
    asked.shift()!.answer({ redirect: "/a" });
    await settle();
    expect(text()).not.toContain("too short");
    // gone, and not back with the next refresh
    await revalidate();
    await settle();
    expect(text()).not.toContain("too short");
  });
});

describe("a form sent from a tab older than the deploy", () => {
  const send = async (more: object) => {
    const before = text();
    hold = true;
    submit("/a?/save");
    await tick();
    asked.at(-1)!.answer({ props: { count: "new shape" }, route: "a.tsx", ...more });
    hold = false;
    await settle();
    return before;
  };

  test("the same build: its props are shown", async () => {
    await send({ build: "client-one.js", props: { n: "fresh" } });
    expect([text()?.trim(), went]).toEqual(["a fresh", []]);
  });

  test("another build and nothing said: the page is loaded whole", async () => {
    const before = await send({ build: "client-two.js" });
    expect([text(), went]).toEqual([before, ["reload"]]);
  });

  test("another build and an answer: it is shown over the props the page has", async () => {
    const before = await send({ build: "client-two.js", actionData: { said: "too short" } });
    expect([text(), went]).toEqual([`${before!.trimEnd()} too short`, []]);
  });
});

describe("a props fetch overtaken", () => {
  test("by another navigation is aborted", async () => {
    hold = true;
    void navigate("/b");
    await tick();
    const going = navigate("/c");
    await tick();
    expect(asked.map((a) => [a.url.pathname, a.signal?.aborted ?? false])).toEqual([["/b", true], ["/c", false]]);
    hold = false;
    asked[1]!.answer();
    await going;
    await settle();
    expect(shown()).toBe("c");
    expect(went).toEqual([]);
  });

  test("what was fetched ahead and is not asked for yet is left alone, and used", async () => {
    hold = true;
    outside('<a href="/b">b</a>').dispatchEvent(new Event("focusin", { bubbles: true }));
    await tick();
    void navigate("/c");
    await tick();
    const going = navigate("/b");
    await tick();
    expect(asked.map((a) => [a.url.pathname, a.ahead, a.signal?.aborted ?? false])).toEqual([["/b", true, false], ["/c", false, true]]);
    asked[0]!.answer();
    await going;
    await settle();
    expect(shown()).toBe("b");
  });
});

test("a chunk is asked for once by the links ahead of it, and again when it did not come", async () => {
  const target = routes.find((r) => r.pattern === "/b")!;
  const load = target.load;
  let loads = 0;
  target.load = () => (loads++ ? load() : Promise.reject(new Error("offline")));
  const hover = async () => {
    outside('<a href="/b">b</a>').dispatchEvent(new Event("focusin", { bubbles: true }));
    await settle();
  };
  await hover();
  await hover();
  expect(loads).toBe(2);
  await hover();
  expect(loads).toBe(2);
  target.load = load;
});
