// theme.ts's own themes and axes: refused where they are written wrong, on
// <html> before the first paint, chosen and taken back in the browser.
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { setTheme, useTheme } from "../src/index";
import { adoptChosenTheme, configureTheme, pageShown, registerCsrf, withTheme } from "../src/internal";
import { pageRoutesTypes } from "../src/build";
import { MAX_LOOKS, THEME_CHANNEL, defineTheme, holdSettings, lookFromCookie, themeRules, themeScript } from "../src/theme";
import { withHtmlTheme } from "../src/util";
import { until } from "./patience";

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, BroadcastChannel: globalThis.BroadcastChannel };
GlobalRegistrator.register({ url: "https://app.test/" });
Object.assign(globalThis, native, { IS_REACT_ACT_ENVIRONMENT: true });
const { hydrateRoot } = await import("react-dom/client");
registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore });

const settings = defineTheme({
  default: "hour",
  themes: { hour: { dark: [20, 5] } },
  axes: { density: ["comfortable", "compact"], contrast: ["system", "more"] },
  sync: true,
});
const root = () => document.documentElement;
const choose = setTheme as (choice: unknown) => void;
const at = (hour: number, minute = 0) => setSystemTime(new Date(2026, 0, 15, hour, minute));
const runScript = () => new Function(themeScript(settings)!)();
const forget = () => {
  for (const name of ["borgo_theme", "borgo_theme_density", "borgo_theme_contrast"]) document.cookie = `${name}=; Path=/; Max-Age=0`;
};
// <html> as the server writes it for a cookie header
const serve = (cookie = "") => {
  const { theme, axes } = lookFromCookie(cookie);
  for (const name of root().getAttributeNames()) root().removeAttribute(name);
  for (const [, name, value] of withHtmlTheme("<html>", theme, axes).matchAll(/ ([\w-]+)="([^"]*)"/g)) root().setAttribute(name!, value!);
};

beforeEach(() => {
  holdSettings(settings);
  forget();
  serve();
});
afterEach(() => {
  setSystemTime();
  delete (window as { __BORGO_PAINT__?: unknown }).__BORGO_PAINT__;
});
afterAll(async () => {
  holdSettings(null);
  registerCsrf(null);
  // what react put off runs in a task of its own, and reads window
  await Bun.sleep(20);
  await GlobalRegistrator.unregister();
});

describe("defineTheme with themes and axes", () => {
  test("keeps what it was given, and an app that adds none gets the settings of 1.4", () => {
    expect(settings as unknown).toEqual({ default: "hour", themes: { hour: { dark: [20, 5] } }, axes: { density: ["comfortable", "compact"], contrast: ["system", "more"] }, sync: true });
    expect(defineTheme({ default: "dark" })).toEqual({ default: "dark" });
    // read back from the manifest, where the build checks it again
    expect(defineTheme(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  test("refuses, saying what, a name or an hour that would be wrong where it ends", () => {
    for (const name of ["Hour", "my hour", "h;x", 'h"', "1h", "", "è", "h".repeat(33)]) expect(() => defineTheme({ themes: { [name]: { dark: [20, 5] } } }), name).toThrow("is no name for a theme");
    expect(() => defineTheme({ themes: { dark: { dark: [20, 5] } } })).toThrow("dark is a theme already");
    for (const dark of [[20], [20, 20], [20, 24], [-1, 5], ["20", "5"], [NaN, 5], "night", undefined]) expect(() => defineTheme({ themes: { hour: { dark } as never } })).toThrow("between which hours it is dark");
    expect(() => defineTheme({ default: "hour" })).toThrow('default must be "light", "dark" or "system", got "hour"');
    for (const axis of ["theme", "resolved", "borgo-island", "Density", "a b"]) expect(() => defineTheme({ axes: { [axis]: ["a", "b"] } }), axis).toThrow("is no name for an axis");
    for (const values of [["one"], ["a", "a"], ["a", "b c"], ["a", 2], "a"]) expect(() => defineTheme({ axes: { density: values as never } })).toThrow("a list of two values or more");
  });

  test("refuses more looks than a cached page should have copies", () => {
    const two = ["a", "b"];
    expect(MAX_LOOKS).toBe(32);
    expect(defineTheme({ themes: { hour: { dark: [20, 5] } }, axes: { x: two, y: two, z: two } }).axes).toBeDefined();
    expect(() => defineTheme({ axes: { x: two, y: two, z: two, w: two } })).toThrow("make 48 looks, and a cached page is kept in one copy of each - 32 at most");
  });

  test("the build types them, and an app without them gets the file it always got", () => {
    expect(pageRoutesTypes(["/"], settings)).toContain('  interface AppTheme {\n    themes: "hour";\n    axes: { "density": "comfortable" | "compact"; "contrast": "system" | "more" };\n  }');
    expect(pageRoutesTypes(["/"], defineTheme())).toBe(pageRoutesTypes(["/"]));
    expect(themeRules(settings) as unknown).toEqual({ default: "hour", themes: ["light", "dark", "system", "hour"], axes: [{ name: "density", values: ["comfortable", "compact"] }, { name: "contrast", values: ["system", "more"] }] });
  });
});

describe("the script of the head", () => {
  const drawn = () => `${root().getAttribute("data-theme")} ${root().getAttribute("data-resolved")} ${root().style.colorScheme}`;

  test("is dark between the two hours of the visitor's clock, over midnight and not", () => {
    for (const [hour, minute, want] of [[19, 59, "light"], [20, 0, "dark"], [0, 0, "dark"], [4, 59, "dark"], [5, 0, "light"], [12, 0, "light"]] as const) {
      at(hour, minute);
      runScript();
      expect(drawn(), `${hour}:${minute}`).toBe(`hour ${want} ${want}`);
    }
    const noon = themeScript(defineTheme({ themes: { hour: { dark: [12, 13.5] } } }))!;
    for (const [hour, minute, want] of [[11, 59, "light"], [13, 29, "dark"], [13, 30, "light"]] as const) {
      at(hour, minute);
      new Function(noon)();
      expect(root().getAttribute("data-resolved")).toBe(want);
    }
  });

  test("leaves a theme chosen as the server painted it", () => {
    at(23);
    serve("borgo_theme=light");
    runScript();
    expect(drawn()).toBe("light light light");
    serve("borgo_theme=system");
    runScript();
    expect(root().style.colorScheme).toBe("light dark");
    expect(["light", "dark"]).toContain(root().getAttribute("data-resolved")!);
  });
});

describe("setTheme", () => {
  test("the app's theme is painted resolved at once; null takes the choice and its cookie away", () => {
    at(23);
    runScript();
    choose("light");
    expect(root().getAttribute("data-resolved")).toBe("light");
    expect(document.cookie).toContain("borgo_theme=light");
    choose(null);
    expect(root().getAttribute("data-theme")).toBe("hour");
    expect(root().getAttribute("data-resolved")).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
    // expired; the dom of this test keeps the name of a cookie that is
    expect(document.cookie).not.toMatch(/borgo_theme=[^;]/);
  });

  test("an axis by its name, alone, and back; a word theme.ts does not have does nothing at all", () => {
    choose({ density: "compact" });
    expect(root().getAttribute("data-density")).toBe("compact");
    expect(root().getAttribute("data-theme")).toBe("hour");
    expect(document.cookie).toContain("borgo_theme_density=compact");
    for (const bad of [{ density: "huge" }, { density: null, colour: "red" }, { density: "comfortable; Domain=x" }, { constructor: "x" }, "constructor", "sepia", undefined, 7]) choose(bad);
    expect(root().getAttribute("data-density")).toBe("compact");
    choose({ density: null, contrast: "more" });
    expect(root().getAttribute("data-density")).toBe("comfortable");
    expect(root().getAttribute("data-contrast")).toBe("more");
    expect(document.cookie).not.toMatch(/density=[^;]/);
  });

  test("the other tabs hear a choice taken back and an axis, and ignore what is neither", async () => {
    const other = new BroadcastChannel(THEME_CHANNEL);
    const heard: unknown[] = [];
    other.onmessage = (event) => heard.push(event.data);
    try {
      configureTheme({ sync: true });
      other.postMessage("dark");
      other.postMessage({ density: "huge" });
      other.postMessage(["dark"]);
      // (the last, so that what came before it was heard)
      other.postMessage({ density: "compact" });
      await until("the density of the other tab", () => root().getAttribute("data-density") === "compact");
      expect(root().getAttribute("data-theme")).toBe("dark");
      expect(root().getAttribute("data-density")).toBe("compact");
      other.postMessage(null);
      await until("the choice taken back", () => root().getAttribute("data-theme") === "hour");
      expect(root().getAttribute("data-theme")).toBe("hour");
      expect(heard).toEqual([]);
      choose(null);
      choose({ contrast: "more" });
      await until("both, in the other tab", () => heard.length > 1);
      expect(heard).toEqual([null, { contrast: "more" }]);
    } finally {
      other.close();
    }
  });
});

describe("useTheme", () => {
  test("hydrates what the server said, then says light or dark, and hears the hour turn", async () => {
    at(19, 59);
    const Shown = () => {
      const { theme, resolved, axes } = useTheme();
      return React.createElement("span", null, `${theme} ${resolved} ${(axes as Record<string, string>).density}`);
    };
    const container = document.createElement("div");
    container.innerHTML = renderToString(withTheme(React.createElement(Shown), settings.default, { density: "comfortable", contrast: "system" }) as never);
    document.body.appendChild(container);
    runScript();
    const recovered: unknown[] = [];
    let mounted!: ReturnType<typeof hydrateRoot>;
    await React.act(async () => {
      mounted = hydrateRoot(container, React.createElement(Shown), { onRecoverableError: (error) => recovered.push(error) });
    });
    expect(recovered).toEqual([]);
    expect(container.textContent).toBe("hour light comfortable");
    at(20);
    await React.act(async () => {
      window.dispatchEvent(new Event("pageshow"));
      await Bun.sleep(5);
    });
    expect(container.textContent).toBe("hour dark comfortable");
    await React.act(async () => choose({ density: "compact" }));
    expect(container.textContent).toBe("hour dark compact");
    await React.act(async () => mounted.unmount());
    container.remove();
  });
});

describe("a cookie that changed under the page", () => {
  const restored = () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));

  test("is read again when the browser takes the page back, and after a client navigation", () => {
    configureTheme({});
    document.cookie = "borgo_theme=dark; Path=/";
    window.dispatchEvent(new Event("pageshow"));
    expect(root().getAttribute("data-theme")).toBe("hour");
    restored();
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
    // taken back in another tab
    forget();
    restored();
    expect(root().getAttribute("data-theme")).toBe("hour");
    document.cookie = "borgo_theme_density=compact; Path=/";
    pageShown();
    expect(root().getAttribute("data-density")).toBe("compact");
  });

  test("a first load without a cookie leaves what the server painted", () => {
    serve("borgo_theme=dark");
    adoptChosenTheme();
    expect(root().getAttribute("data-theme")).toBe("dark");
  });
});
