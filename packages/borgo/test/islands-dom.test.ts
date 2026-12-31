// mountIslands against a dom, with the real react: a page that ships no
// bundle, its islands hydrated one by one and at different moments.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { Island, ThemeToggle, setTheme } from "../src/index";
import { registerCsrf, registerIslands, withTheme } from "../src/internal";
import { drawnPage, serverElement } from "./island-page";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask };
const h = React.createElement;

let clicks = 0;
const Button = () => h("button", { id: "inner", onClick: () => clicks++ }, "press");
const Frame = () => h("section", null, h(Island, { name: "Button" }));
const islands = { Button, Frame, ThemeToggle: () => h(ThemeToggle) };
const react = { createElement: h, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore };

registerCsrf(react);
// rendered as the server renders them, before there is a document
registerIslands(islands, serverElement);
const nested = drawnPage(h(Island, { name: "Frame" }), renderToString);
const toggles = drawnPage(withTheme(h(React.Fragment, null, h(Island, { name: "ThemeToggle" }), h(Island, { name: "ThemeToggle", client: "visible" })), "light"), renderToString);
registerIslands(islands, h);

let arrive: () => void = () => {};
let hydrateRoot: typeof import("react-dom/client").hydrateRoot;
// the islands of the document that is there, as the two files a build writes take them over
let take: (hydrate?: typeof import("react-dom/client").hydrateRoot) => void;
const mounted: Array<ReturnType<typeof import("react-dom/client").hydrateRoot>> = [];

beforeAll(async () => {
  GlobalRegistrator.register({ url: "https://app.test/" });
  Object.assign(globalThis, native, { IS_REACT_ACT_ENVIRONMENT: true });
  const watching: (() => void)[] = [];
  arrive = () => watching.splice(0).forEach((one) => one());
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = class {
    constructor(seen: (entries: Array<{ isIntersecting: boolean }>) => void) {
      watching.push(() => seen([{ isIntersecting: true }]));
    }
    observe() {}
    disconnect() {}
  };
  const real = (await import("react-dom/client")).hydrateRoot;
  hydrateRoot = ((...args: Parameters<typeof real>) => {
    const root = real(...args);
    mounted.push(root);
    return root;
  }) as typeof real;
  const { islandsReact, mountIslands } = await import("../src/runtime");
  take = (hydrate = hydrateRoot) => void mountIslands({ names: islands, load: async () => ({ react: islandsReact({ createElement: h, hydrateRoot: hydrate, islands }) }) });
});

afterAll(async () => {
  // every island is taken down with the document it was drawn in: one left
  // mounted keeps listening to the theme, which the files after this one
  // share, and is drawn again in a document of theirs
  await React.act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  registerCsrf(null);
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

describe("islands", () => {
  test("one drawn inside another is hydrated once, as a part of it", async () => {
    document.body.innerHTML = nested;
    let roots = 0;
    await React.act(async () => {
      take(((...args: Parameters<typeof hydrateRoot>) => (roots++, hydrateRoot(...args))) as typeof hydrateRoot);
    });
    await React.act(async () => (document.getElementById("inner") as HTMLButtonElement).click());
    expect(clicks).toBe(1);
    expect(roots).toBe(1);
  });

  test("one that hydrates after the theme was changed agrees with its markup, then with the page", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    document.body.innerHTML = toggles;
    const recovered: unknown[] = [];
    const options = { onRecoverableError: (error: unknown) => recovered.push(error) };
    const said: string[] = [];
    const heard = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(" "));
    try {
      await React.act(async () => {
        take(((el: Element, tree: React.ReactNode) => hydrateRoot(el, tree, options)) as typeof hydrateRoot);
      });
      await React.act(async () => setTheme("dark"));
      await React.act(async () => arrive());
    } finally {
      console.error = heard;
    }
    expect(recovered).toEqual([]);
    expect(said).toEqual([]);
    expect([...document.querySelectorAll('button[value="dark"]')].map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "true"]);
  });
});
