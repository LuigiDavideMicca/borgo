import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { adoptChosenTheme, registerCsrf } from "../src/internal";
import { useTheme } from "../src/index";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask };
GlobalRegistrator.register({ url: "https://app.test/" });
Object.assign(globalThis, native, { IS_REACT_ACT_ENVIRONMENT: true });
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

afterAll(async () => {
  await React.act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  registerCsrf(null);
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

registerCsrf({
  createElement: React.createElement,
  createContext: React.createContext,
  useContext: React.useContext,
  useSyncExternalStore: React.useSyncExternalStore,
});

function Shown() {
  return React.createElement("span", null, useTheme().theme);
}

// an exported page is rendered without a cookie, so in the default: the
// choice made on the page before, kept in the cookie, was never read again,
// and a visitor who chose dark saw every next page in the default for good
describe("the theme of an exported page", () => {
  test("is the visitor's choice from the cookie, painted before hydration and hydrated without a mismatch", async () => {
    document.cookie = "borgo_theme=dark; Path=/";
    const root = document.documentElement;
    root.setAttribute("data-theme", "system");
    root.style.colorScheme = "light dark";
    const tree = React.createElement(Shown);
    const container = document.createElement("div");
    container.innerHTML = renderToString(React.createElement("span", null, "system"));
    document.body.appendChild(container);

    adoptChosenTheme();
    // painted at once, before any react runs
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");

    const recovered: unknown[] = [];
    await React.act(async () => {
      hydrateRoot(container, tree, { onRecoverableError: (error) => recovered.push(error) });
    });
    expect(recovered).toEqual([]);
    expect(container.querySelector("span")!.textContent).toBe("dark");
    container.remove();
  });

  test("a page without theme.ts, or without a choice, is left as it is", () => {
    const root = document.documentElement;
    root.removeAttribute("data-theme");
    adoptChosenTheme();
    expect(root.hasAttribute("data-theme")).toBe(false);
    document.cookie = "borgo_theme=; Path=/; Max-Age=0";
    root.setAttribute("data-theme", "light");
    adoptChosenTheme();
    expect(root.getAttribute("data-theme")).toBe("light");
  });
});
