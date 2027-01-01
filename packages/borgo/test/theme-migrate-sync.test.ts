import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToString } from "react-dom/server";
import { configureTheme, registerCsrf, renderedThemeOf } from "../src/internal";
import { setTheme, useTheme } from "../src/index";
import { THEME_CHANNEL, defineTheme, hasThemeCookie, storedTheme, themeClientSettings } from "../src/theme";
import { until } from "./patience";

// Both sites ported to theme.ts wrote the same few lines by hand: read the
// localStorage entry the old toggle kept, carry it into the cookie, remove
// it. And neither repainted a second tab. theme.ts does both when asked.

const native = { Response: globalThis.Response, Request: globalThis.Request, Headers: globalThis.Headers, queueMicrotask: globalThis.queueMicrotask, BroadcastChannel: globalThis.BroadcastChannel };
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

const KEY = "old-site:theme";
const root = () => document.documentElement;
const forget = () => {
  document.cookie = "borgo_theme=; Path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  localStorage.clear();
  root().setAttribute("data-theme", "system");
  root().style.colorScheme = "light dark";
};

describe("defineTheme", () => {
  test("migrateFrom and sync are options, off unless set, and the browser is told only when one is", () => {
    expect(defineTheme({ default: "system" })).toEqual({ default: "system" });
    expect(themeClientSettings(defineTheme({ default: "system" }))).toBeNull();
    expect(themeClientSettings(defineTheme({ sync: false }))).toBeNull();
    expect(themeClientSettings(null)).toBeNull();
    const settings = defineTheme({ default: "light", migrateFrom: KEY, sync: true });
    expect(settings).toEqual({ default: "light", migrateFrom: KEY, sync: true });
    // the default is the server's to know: the browser reads it off <html>
    expect(themeClientSettings(settings)).toEqual({ migrateFrom: KEY, sync: true });
  });

  test("a key that is no key, and a sync that is no switch, are refused where they are written", () => {
    for (const bad of ["", 7, "a\nb", "k".repeat(201)]) expect(() => defineTheme({ migrateFrom: bad as string })).toThrow("migrateFrom is the localStorage key");
    expect(() => defineTheme({ sync: "yes" as never })).toThrow("sync is true or false");
  });

  test("an entry holds a theme as the word or as JSON wrote it, and nothing else is one", () => {
    expect(storedTheme("dark")).toBe("dark");
    expect(storedTheme('"light"')).toBe("light");
    expect(storedTheme(" system ")).toBe("system");
    for (const not of [null, undefined, "", "sepia", '{"theme":"dark"}', "DARK", '""dark""', "x".repeat(40)]) expect(storedTheme(not)).toBeNull();
    expect(hasThemeCookie("a=1; borgo_theme=dark")).toBe(true);
    expect(hasThemeCookie("borgo_theme=")).toBe(true);
    expect(hasThemeCookie("xborgo_theme=dark; a=1")).toBe(false);
    expect(hasThemeCookie(null)).toBe(false);
  });
});

describe("migrateFrom", () => {
  beforeEach(forget);

  test("a choice kept in localStorage becomes the cookie, the page is repainted, and the entry is gone", () => {
    localStorage.setItem(KEY, '"dark"');
    configureTheme({ migrateFrom: KEY });
    expect(document.cookie).toContain("borgo_theme=dark");
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().style.colorScheme).toBe("dark");
    expect(localStorage.getItem(KEY)).toBeNull();
    // once: a second load finds nothing to carry, and changes nothing
    setTheme("light");
    configureTheme({ migrateFrom: KEY });
    expect(root().getAttribute("data-theme")).toBe("light");
  });

  test("a theme's name is carried whatever its length, bare or as JSON", () => {
    const name = "high-contrast-dark-for-the-night"; // 32, the longest defineTheme takes
    const settings = defineTheme({ default: "light", themes: { [name]: { dark: [20, 5] } }, migrateFrom: KEY } as never);
    // the build writes it into the bundle
    const built = globalThis as { __BORGO_THEME__?: unknown };
    const before = built.__BORGO_THEME__;
    built.__BORGO_THEME__ = settings;
    try {
      for (const kept of [name, JSON.stringify(name)]) {
        forget();
        localStorage.setItem(KEY, kept);
        configureTheme(themeClientSettings(settings)!);
        expect([kept, root().getAttribute("data-theme"), localStorage.getItem(KEY)]).toEqual([kept, name, null]);
      }
    } finally {
      // a component another file left mounted reads the page's theme: one it knows
      setTheme("light");
      built.__BORGO_THEME__ = before;
    }
  });

  test("a visitor who already has the cookie keeps it, and the old entry is removed all the same", () => {
    document.cookie = "borgo_theme=light; Path=/";
    root().setAttribute("data-theme", "light");
    localStorage.setItem(KEY, "dark");
    configureTheme({ migrateFrom: KEY });
    expect(document.cookie).toContain("borgo_theme=light");
    expect(root().getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  test("an entry that holds no theme is left alone, and so is every other key", () => {
    localStorage.setItem(KEY, '{"mode":"dark"}');
    localStorage.setItem("other", "dark");
    configureTheme({ migrateFrom: KEY });
    expect(hasThemeCookie(document.cookie)).toBe(false);
    expect(root().getAttribute("data-theme")).toBe("system");
    expect(localStorage.getItem(KEY)).toBe('{"mode":"dark"}');
    expect(localStorage.getItem("other")).toBe("dark");
  });

  test("without the option nothing reads localStorage", () => {
    localStorage.setItem(KEY, "dark");
    configureTheme({ sync: false });
    expect(localStorage.getItem(KEY)).toBe("dark");
    expect(hasThemeCookie(document.cookie)).toBe(false);
  });

  test("a page without theme.ts on its <html> is not painted", () => {
    root().removeAttribute("data-theme");
    localStorage.setItem(KEY, "dark");
    configureTheme({ migrateFrom: KEY });
    expect(root().hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem(KEY)).toBe("dark");
  });

  test("hydration reads the word the server rendered, then moves to the choice, with no mismatch", async () => {
    function Shown() {
      return React.createElement("span", null, useTheme().theme);
    }
    // the server rendered the default: it had no cookie to read
    const tree = React.createElement(Shown);
    const html = renderToString(tree);
    expect(html).toContain("system");
    localStorage.setItem(KEY, "dark");
    configureTheme({ migrateFrom: KEY });
    expect(renderedThemeOf()).toBe("system");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const recovered: unknown[] = [];
    await React.act(async () => {
      hydrateRoot(container, tree, { onRecoverableError: (error) => recovered.push(error) });
    });
    expect(recovered).toEqual([]);
    expect(container.querySelector("span")!.textContent).toBe("dark");
    container.remove();
  });
});

describe("sync", () => {
  beforeEach(forget);

  test("a choice made in another tab repaints this one, and is not said back; a word that is no theme is ignored", async () => {
    const heard: unknown[] = [];
    // the other tab: the same channel, as another document of this origin opens it
    const other = new BroadcastChannel(THEME_CHANNEL);
    other.onmessage = (event) => heard.push(event.data);
    try {
      configureTheme({ sync: true });
      let renders = 0;
      function Shown() {
        renders++;
        return React.createElement("span", null, useTheme().theme);
      }
      const container = document.createElement("div");
      document.body.appendChild(container);
      const { createRoot } = await import("react-dom/client");
      const mounted = createRoot(container);
      await React.act(async () => mounted.render(React.createElement(Shown)));
      expect(container.textContent).toBe("system");

      await React.act(async () => {
        other.postMessage("dark");
        await until("the choice of the other tab", () => root().getAttribute("data-theme") === "dark");
      });
      expect(root().getAttribute("data-theme")).toBe("dark");
      expect(root().style.colorScheme).toBe("dark");
      expect(container.textContent).toBe("dark");
      // heard, not chosen here: nothing was announced back
      expect(heard).toEqual([]);

      await React.act(async () => {
        other.postMessage("sepia");
        other.postMessage({ theme: "light" });
        await Bun.sleep(20);
      });
      expect(root().getAttribute("data-theme")).toBe("dark");

      // and a choice made here reaches the other tab, once
      await React.act(async () => {
        setTheme("light");
        await until("it, in the other tab", () => heard.length > 0);
      });
      expect(heard).toEqual(["light"]);
      expect(renders).toBeGreaterThan(1);
      await React.act(async () => mounted.unmount());
      container.remove();
    } finally {
      other.close();
    }
  });
});

// the build's half: what theme.ts asks of the browser reaches the scripts
// the build generates, and an app that asks for nothing gets the entries it
// always got. Inside examples/tasks, whose react the pages' bundle needs
describe.skipIf(!existsSync(join(import.meta.dir, "../../../examples/tasks/node_modules/react")))("the generated entries", () => {
  const build = async (theme: string) => {
    const dir = mkdtempSync(join(import.meta.dir, "../../../examples/tasks", "borgo-theme-entries-"));
    const cwd = process.cwd();
    try {
      mkdirSync(join(dir, "pages"));
      mkdirSync(join(dir, "islands"));
      writeFileSync(join(dir, "pages/index.tsx"), "import { Island } from 'borgo-framework';\nexport const hydrate = false;\nexport default () => <main><Island name=\"Toggle\" /></main>;\n");
      writeFileSync(join(dir, "pages/app.tsx"), "export default () => <main>hydrated</main>;\n");
      writeFileSync(join(dir, "islands/Toggle.tsx"), "import { ThemeToggle } from 'borgo-framework';\nexport default function Toggle() { return <ThemeToggle />; }\n");
      if (theme) writeFileSync(join(dir, "theme.ts"), theme);
      process.chdir(dir);
      const { generateManifest } = await import("../src/build");
      await generateManifest(false);
      return { client: readFileSync(".borgo/client.tsx", "utf8"), islands: readFileSync(".borgo/islands-client.tsx", "utf8") };
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("migrateFrom and sync are handed to the page's entry and to the islands' entry, before either mounts", async () => {
    const { client, islands } = await build("import { defineTheme } from 'borgo-framework';\nexport const theme = defineTheme({ default: 'system', migrateFrom: 'old-site:theme', sync: true });\n");
    for (const entry of [client, islands]) {
      expect(entry).toContain('import { configureTheme } from "borgo-framework/internal";');
      expect(entry).toContain('configureTheme({"migrateFrom":"old-site:theme","sync":true});');
      expect(entry.indexOf("configureTheme({")).toBeLessThan(entry.search(/\bmount(Islands)?\(\{/));
    }
  }, 60_000);

  // the entries of 1.4.0 held nothing of the theme, and that was the bug of a
  // page restored from the back-forward cache in the theme it was left in
  test("a theme.ts with a default alone asks for neither, only for its cookie to be read again", async () => {
    const { client, islands } = await build("import { defineTheme } from 'borgo-framework';\nexport const theme = defineTheme({ default: 'dark' });\n");
    expect(client).toContain("configureTheme({});");
    expect(islands).toContain("configureTheme({});");
  }, 60_000);

  test("an app without theme.ts generates entries with nothing of the theme in them", async () => {
    const { client, islands } = await build("");
    expect(client).not.toContain("configureTheme");
    expect(islands).not.toContain("configureTheme");
  }, 60_000);
});
