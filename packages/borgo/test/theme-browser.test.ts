import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { registerCsrf } from "../src/internal";
import { ThemeToggle, setTheme, useTheme } from "../src/index";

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

describe("the theme in the browser", () => {
  test("hydrates what the server painted, and a click repaints the page with no request", async () => {
    // what the server wrote on <html> for a visitor whose cookie said dark
    const root = document.documentElement;
    root.setAttribute("data-theme", "dark");
    root.style.colorScheme = "dark";
    const tree = React.createElement("div", null, React.createElement(ThemeToggle), React.createElement(Shown));
    const html = renderToString(tree);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const recovered: unknown[] = [];
    await React.act(async () => {
      hydrateRoot(container, tree, { onRecoverableError: (error) => recovered.push(error) });
    });
    expect(recovered).toEqual([]);
    expect(container.querySelector('button[value="dark"]')!.getAttribute("aria-pressed")).toBe("true");

    // the form is not posted: the button repaints in place
    let posted = false;
    container.querySelector("form")!.addEventListener("submit", () => (posted = true));
    await React.act(async () => {
      (container.querySelector('button[value="light"]') as HTMLButtonElement).click();
    });
    expect(posted).toBe(false);
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(document.cookie).toContain("borgo_theme=light");
    expect(container.querySelector('button[value="light"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("span")!.textContent).toBe("light");

    // system follows the visitor's system: both schemes, the media query decides
    await React.act(async () => setTheme("system"));
    expect(root.getAttribute("data-theme")).toBe("system");
    expect(root.style.colorScheme).toBe("light dark");
    expect(document.cookie).toContain("borgo_theme=system");
    expect(container.querySelector("span")!.textContent).toBe("system");
    container.remove();
  });

  test("a word that is not a theme repaints nothing", () => {
    document.documentElement.setAttribute("data-theme", "dark");
    setTheme("sepia" as never);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});
