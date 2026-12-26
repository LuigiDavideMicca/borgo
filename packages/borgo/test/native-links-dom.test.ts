// What a link leaves to the browser: an address of /api, which go answers and
// no page does, and a link that says data-borgo-native. In an app with a
// [...all] page both read as a page: the handler ran when the pointer crossed
// the link, and twice more on the click.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientPageModule, ClientRoute } from "../src/runtime";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, URLSearchParams: globalThis.URLSearchParams };
GlobalRegistrator.register({ url: "https://app.test/a" });
Object.assign(globalThis, native);
const React = await import("react");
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
const { navigate } = await import("../src/index");

const module = { default: () => React.createElement("main", null, "all") } as ClientPageModule;
let loads = 0;
const routes: ClientRoute[] = [{ pattern: "/:all*", file: "[[...all]].tsx", hydrate: true, load: async () => (loads++, module), layouts: [] }];
let asked: string[] = [];
let went: string[] = [];
const settle = async (ms = 90) => {
  await new Promise((r) => setTimeout(r, ms));
};

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"><main>all</main></div><div id="outside"></div>';
  globalThis.fetch = (async (input: string) => {
    if (!String(input).includes("__borgo=view")) asked.push(String(input));
    return Response.json({ props: {}, route: "[[...all]].tsx" });
  }) as unknown as typeof fetch;
  Object.assign(location, { assign: (to: string) => void went.push(to), replace: (to: string) => void went.push(to), reload() {} });
  (globalThis as { scrollTo: unknown }).scrollTo = () => {};
  mount({ createElement: React.createElement, hydrateRoot, Component: React.Component, routes, notFound: null });
  await settle();
});
afterAll(async () => {
  for (const root of mounted.splice(0)) root.unmount();
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  asked = [];
  went = [];
});

const link = (html: string) => {
  const outside = document.getElementById("outside")!;
  outside.innerHTML = html;
  return outside.firstElementChild!;
};
const hoverAndClick = async (el: Element) => {
  el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await settle();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(event);
  await settle(20);
  return event.defaultPrevented;
};

test("a link to /api is the browser's: nothing is fetched on hover, and the click is not taken", async () => {
  for (const href of ["/api/language?to=it", "/api", "https://app.test/api/files/1"]) {
    expect(await hoverAndClick(link(`<a href="${href}">x</a>`)), href).toBe(false);
    expect(asked, href).toEqual([]);
  }
  // a page whose address only begins with the letters is a page
  expect(await hoverAndClick(link('<a href="/apiary">x</a>'))).toBe(true);
  expect(asked.length).toBeGreaterThan(0);
});

test("so is a form that posts there, and navigate() to it asks the browser alone", async () => {
  const form = link('<form method="post" action="/api/logout"><button>x</button></form>');
  const event = new SubmitEvent("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  await navigate("/api/language?to=it");
  expect(asked).toEqual([]);
  expect(went).toEqual(["https://app.test/api/language?to=it"]);
});

test("data-borgo-native on a link says the same of any address", async () => {
  expect(await hoverAndClick(link('<a href="/report" data-borgo-native>x</a>'))).toBe(false);
  expect(asked).toEqual([]);
  expect(await hoverAndClick(link('<a href="/report">x</a>'))).toBe(true);
  expect(asked.length).toBeGreaterThan(0);
});
