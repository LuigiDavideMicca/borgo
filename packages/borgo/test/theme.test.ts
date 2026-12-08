import { afterAll, describe, expect, test } from "bun:test";
import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from "react";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { ThemeToggle, useTheme } from "../src/index";
import { registerCsrf } from "../src/internal";
import { themedPolicies, type IsrPolicyEntry } from "../src/isr";
import type { PageModule, Route } from "../src/router";
import { THEME_COOKIE, defineTheme, safeBack, themeFromCookie, themePathConflict, type Theme } from "../src/theme";
import { answerThemePost } from "../src/theme-server";
import { createSecurity, prepareShell, renderPage, routeLoaders, withHtmlTheme, type RenderPageOptions } from "../src/util";

afterAll(() => registerCsrf(null));

const register = () => registerCsrf({ createElement, createContext, useContext, useSyncExternalStore });

describe("defineTheme", () => {
  test("system is the default, and the three are the only themes", () => {
    expect(defineTheme()).toEqual({ default: "system" });
    expect(defineTheme({})).toEqual({ default: "system" });
    expect(defineTheme({ default: "dark" })).toEqual({ default: "dark" });
    expect(() => defineTheme({ default: "sepia" as Theme })).toThrow('default must be "light", "dark" or "system"');
    expect(() => defineTheme({ cookie: "x" } as never)).toThrow("unknown option");
    expect(() => defineTheme([] as never)).toThrow("takes an object");
  });
});

describe("themeFromCookie", () => {
  test("the first borgo_theme, one of three words, or the default", () => {
    expect(themeFromCookie(null, "system")).toBe("system");
    expect(themeFromCookie("", "dark")).toBe("dark");
    expect(themeFromCookie("a=1; borgo_theme=dark; b=2", "system")).toBe("dark");
    expect(themeFromCookie("borgo_theme=light; borgo_theme=dark", "system")).toBe("light");
    expect(themeFromCookie('borgo_theme="dark"', "system")).toBe("dark");
    expect(themeFromCookie("borgo_theme=system", "dark")).toBe("system");
    // what nobody wrote is no choice
    for (const bad of ["borgo_theme=sepia", "borgo_theme=DARK", "borgo_theme=", "xborgo_theme=dark", "borgo_theme=dark<script>"]) {
      expect(themeFromCookie(bad, "light")).toBe("light");
    }
  });
});

describe("safeBack", () => {
  test("a path of this site, and nothing that leaves it", () => {
    expect(safeBack("/")).toBe("/");
    expect(safeBack("/blog/one?page=2")).toBe("/blog/one?page=2");
    expect(safeBack("/a/../b")).toBe("/b");
    for (const bad of ["", "blog", "//evil.example", "/\\evil.example", "https://evil.example/", "/x\r\nSet-Cookie: a=b", "/x\\y", "javascript:alert(1)", "/" + "a".repeat(3000), null, undefined]) {
      expect(safeBack(bad)).toBeNull();
    }
    // nor a path that normalises into another host: each of these came out
    // as //evil.example, a Location a browser follows off the site
    for (const bad of ["/.//evil.example", "/a/..//evil.example", "/%2e%2e//evil.example", "/%2E%2E//evil.example/x?y", "/././/evil.example", "/a/%2e%2e//evil.example", "/%5cevil.example"]) {
      expect(safeBack(bad), bad).toBeNull();
    }
  });
});

describe("withHtmlTheme", () => {
  test("data-theme and color-scheme on <html>, whatever the shell said", () => {
    expect(withHtmlTheme('<!DOCTYPE html><html lang="en"><head>', "dark")).toBe('<!DOCTYPE html><html lang="en" data-theme="dark" style="color-scheme:dark"><head>');
    expect(withHtmlTheme('<html data-theme="light" lang="en">', "system")).toBe('<html lang="en" data-theme="system" style="color-scheme:light dark">');
    // a style of the shell's own is kept, after: its word wins
    expect(withHtmlTheme(`<html style='font-size:18px; --x:"a"'>`, "light")).toBe('<html data-theme="light" style="color-scheme:light;font-size:18px; --x:&quot;a&quot;">');
    // a shell with no <html> is left alone
    expect(withHtmlTheme("<head>", "dark")).toBe("<head>");
  });
});

const SHELL = '<!doctype html><html lang="en"><head><title>Shell</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>';

const route = (module: Partial<PageModule> = {}): Route => ({ pattern: "/x", file: "x.tsx", module: { default: () => null, ...module } as PageModule, layouts: [] });

function Painted() {
  const { theme } = useTheme();
  return createElement("p", null, `painted ${theme}`);
}

const options = (theme: RenderPageOptions["theme"], tree: ReactNode = createElement(Painted)): RenderPageOptions => ({
  dev: false,
  shell: prepareShell(SHELL, false),
  security: createSecurity(false, {}),
  csrfCookieAttrs: "Path=/; SameSite=Lax",
  runLoader: async () => ({}),
  compose: () => tree,
  renderToStream: (element, init) => renderToReadableStream(element, init) as never,
  onError: () => {},
  ...(theme ? { theme } : {}),
});

const page = (cookie?: string) => new Request("http://app.test/x", { headers: cookie ? { cookie } : {} });

describe("renderPage with theme.ts", () => {
  const themeFor = (req: Request) => themeFromCookie(req.headers.get("cookie"), "system");

  test("the first byte is painted in the visitor's theme, and useTheme reads the same", async () => {
    register();
    const html = await (await renderPage(page("borgo_theme=dark"), route(), {}, 200, options(themeFor))).text();
    expect(html).toContain('<html lang="en" data-theme="dark" style="color-scheme:dark">');
    expect(html).toContain("<p>painted dark</p>");
    // nothing in the head runs to get there
    expect(html.slice(0, html.indexOf("</head>"))).not.toContain("<script");
  });

  test("a page rendered for its visitor is theirs alone: private, never stored on the way", async () => {
    register();
    for (const cookie of [undefined, "borgo_theme=dark"]) {
      const res = await renderPage(page(cookie), route(), {}, 200, options(themeFor));
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      await res.text();
    }
  });

  test("no cookie is the default, which is system", async () => {
    register();
    const html = await (await renderPage(page(), route({ hydrate: false }), {}, 200, options(themeFor))).text();
    expect(html).toContain('data-theme="system" style="color-scheme:light dark"');
    expect(html).toContain("<p>painted system</p>");
    // a page that ships no javascript ships none for the theme either
    expect(html).not.toContain("<script");
  });

  test("an app without theme.ts is told nothing, and useTheme says why", async () => {
    register();
    const html = await (await renderPage(page("borgo_theme=dark"), route(), {}, 200, options(undefined, createElement("p", null, "plain")))).text();
    expect(html).toContain('<html lang="en">');
    expect(html).not.toContain("data-theme");
    expect(() => renderToString(createElement(Painted))).toThrow("useTheme() is for an app with theme.ts");
  });

  test("the toggle is a form that works without javascript, the theme in use pressed", async () => {
    register();
    const html = await (await renderPage(page("borgo_theme=light"), route({ hydrate: false }), {}, 200, options(themeFor, createElement(ThemeToggle, { back: "/blog", labels: { system: "Auto" } })))).text();
    expect(html).toMatch(/<form [^>]*action="\/_theme" method="post">/);
    expect(html).toContain('<input type="hidden" name="back" value="/blog"/>');
    expect(html).toContain('<button type="submit" value="light" aria-pressed="true" name="theme">Light</button>');
    expect(html).toContain('<button type="submit" value="dark" aria-pressed="false" name="theme">Dark</button>');
    expect(html).toContain('value="system" aria-pressed="false" name="theme">Auto</button>');
  });

  test("a loader is told the theme; without theme.ts it is told none", async () => {
    let seen: unknown = "unset";
    const r: Route = { ...route({ loader: async ({ theme }) => ((seen = theme), {}) }) };
    const wiring = {
      apiUrl: "http://127.0.0.1:1/api",
      serverError: null,
      apiFor: () => (() => Promise.reject(new Error("no api"))) as never,
      sessionFor: () => null,
      localsFor: () => ({}),
    };
    await routeLoaders({ ...wiring, themeFor }).runLoader(page("borgo_theme=light"), r, {});
    expect(seen).toBe("light");
    await routeLoaders(wiring).runLoader(page("borgo_theme=light"), r, {});
    expect(seen).toBeUndefined();
  });
});

describe("the form post to /_theme", () => {
  const post = (body: string, headers: Record<string, string> = {}, method = "POST") =>
    answerThemePost(
      new Request("http://app.test/_theme", {
        method,
        headers: { "content-type": "application/x-www-form-urlencoded", host: "app.test", ...headers },
        ...(method === "POST" ? { body } : {}),
      }),
      "Path=/; SameSite=Lax; Secure",
    );

  test("sets the cookie and sends the visitor back, painted", async () => {
    const res = await post("theme=dark&back=%2Fblog%2Fone", { "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/blog/one");
    expect(res.headers.get("set-cookie")).toBe(`${THEME_COOKIE}=dark; Path=/; SameSite=Lax; Secure; Max-Age=31536000`);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("without a back field, the page it came from; failing that, the home page", async () => {
    expect((await post("theme=light", { referer: "http://app.test/about?x=1" })).headers.get("location")).toBe("/about?x=1");
    expect((await post("theme=light", { referer: "https://evil.example/phish" })).headers.get("location")).toBe("/");
    // a dot segment that leaves the site after normalising, in the field or the Referer
    expect((await post("theme=light&back=%2F.%2F%2Fevil.example")).headers.get("location")).toBe("/");
    expect((await post("theme=light", { referer: "http://app.test/a/..//evil.example" })).headers.get("location")).toBe("/");
    expect((await post("theme=light&back=%2F%2Fevil.example")).headers.get("location")).toBe("/");
    expect((await post("theme=light")).headers.get("location")).toBe("/");
  });

  test("another site cannot choose for the visitor", async () => {
    expect((await post("theme=dark", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post("theme=dark", { origin: "https://evil.example" })).status).toBe(403);
  });

  test("anything but one of three words, a big body, another method: refused, no cookie", async () => {
    for (const body of ["theme=sepia", "", "theme=dark%0d%0aX:1", "back=%2F"]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect((await post("theme=dark&pad=" + "x".repeat(5000))).status).toBe(413);
    expect((await post("", {}, "GET")).status).toBe(405);
  });
});

describe("themedPolicies", () => {
  test("every cacheable page is kept per theme; site files, cards and uncached pages are not", () => {
    const table: IsrPolicyEntry[] = [
      { pattern: "/", seconds: 60, tags: [] },
      { pattern: "/live", seconds: null, tags: [] },
      { pattern: "/sitemap.xml", seconds: 3600, tags: [] },
      { pattern: "/og/:path*", seconds: "manual", tags: [], anyHost: true },
    ];
    const pages = new Set(["/", "/live"]);
    expect(themedPolicies(table, pages, "system")).toEqual([
      { pattern: "/", seconds: 60, tags: [], theme: "system" },
      { pattern: "/live", seconds: null, tags: [] },
      { pattern: "/sitemap.xml", seconds: 3600, tags: [] },
      { pattern: "/og/:path*", seconds: "manual", tags: [], anyHost: true },
    ]);
    expect(themedPolicies(table, pages, null)).toBe(table);
  });
});

describe("themePathConflict", () => {
  test("a page, a redirect or a file at /_theme is refused; a [slug] page steps aside", () => {
    const none = () => false;
    expect(themePathConflict(["/", "/[slug]", "/blog/[slug]"], ["/old"], none)).toBeNull();
    expect(themePathConflict(["/", "/_theme"], [], none)).toContain("a page answers at /_theme");
    expect(themePathConflict(["/"], ["/_theme"], none)).toContain("redirects.ts redirects /_theme");
    expect(themePathConflict(["/"], ["/_theme/"], none)).toContain("redirects.ts");
    expect(themePathConflict(["/"], [], (path) => path === "/_theme")).toContain("public/_theme");
  });
});
