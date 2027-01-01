import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { registerCsrf } from "../src/internal";
import { useHydrated } from "../src/index";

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
const createRoot = ((...args: Parameters<typeof dom.createRoot>) => {
  const root = dom.createRoot(...args);
  mounted.push(root);
  return root;
}) as typeof dom.createRoot;

afterAll(async () => {
  await React.act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  registerCsrf(null);
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

const register = () =>
  registerCsrf({
    createElement: React.createElement,
    createContext: React.createContext,
    useContext: React.useContext,
    useSyncExternalStore: React.useSyncExternalStore,
  });

// the first paint is the server's, in the zone both sides agree on
const at = new Date(Date.UTC(2026, 11, 7, 23, 30));
function Stamp() {
  const hydrated = useHydrated();
  const shown = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: hydrated ? "Asia/Tokyo" : "UTC" }).format(at);
  return React.createElement("time", null, `${hydrated ? "local" : "utc"} ${shown}`);
}

describe("useHydrated", () => {
  test("is false on the server, and the browser hydrates the same markup before it turns true", async () => {
    register();
    const html = renderToString(React.createElement(Stamp));
    expect(html).toBe("<time>utc 23:30</time>");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const recovered: unknown[] = [];
    await React.act(async () => {
      hydrateRoot(container, React.createElement(Stamp), { onRecoverableError: (error) => recovered.push(error) });
    });
    expect(recovered).toEqual([]);
    expect(container.textContent).toBe("local 08:30");
    container.remove();
  });

  test("is true at once for a component first mounted after hydration", async () => {
    register();
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useHydrated());
      return null;
    }
    const container = document.createElement("div");
    await React.act(async () => {
      createRoot(container).render(React.createElement(Probe));
    });
    expect(seen).toEqual([true]);
  });

  test("names the fix when the app's entry registered a react without it", () => {
    registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext });
    expect(() => renderToString(React.createElement(Stamp))).toThrow("run borgo build or borgo dev again");
  });
});
