// theme.ts's own themes and axes, in the document the server writes: apart
// from theme-looks.test.ts, where a document exists and useTheme reads that
import { afterAll, describe, expect, test } from "bun:test";
import * as React from "react";
import { renderToReadableStream } from "react-dom/server";
import { ThemeToggle, useTheme } from "../src/index";
import { registerCsrf } from "../src/internal";
import type { PageModule, Route } from "../src/router";
import { defineTheme, holdSettings, lookFromCookie, themeFromCookie, themeScript } from "../src/theme";
import { answerThemePost } from "../src/theme-server";
import { createSecurity, prepareShell, renderPage } from "../src/util";

registerCsrf({ createElement: React.createElement, createContext: React.createContext, useContext: React.useContext, useSyncExternalStore: React.useSyncExternalStore });
const settings = defineTheme({ default: "hour", themes: { hour: { dark: [20, 5] } }, axes: { density: ["comfortable", "compact"], contrast: ["system", "more"] } });
holdSettings(settings);
afterAll(() => {
  holdSettings(null);
  registerCsrf(null);
});

describe("the document", () => {
  const SHELL = '<!doctype html><html lang="en"><head><title>x</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>';
  const Shown = () => {
    const { theme, resolved, axes } = useTheme();
    return React.createElement("p", null, `${theme}/${resolved}/${JSON.stringify(axes)}`.replaceAll('"', ""));
  };
  const page = async (cookie: string, tree: React.ReactNode = React.createElement(Shown)) => {
    const route: Route = { pattern: "/x", file: "x.tsx", module: { default: () => null, hydrate: false } as unknown as PageModule, layouts: [] };
    const res = await renderPage(new Request("http://app.test/x", { headers: { cookie } }), route, {}, 200, {
      dev: false,
      shell: prepareShell(SHELL, false),
      security: createSecurity(false, {}),
      csrfCookieAttrs: "Path=/",
      runLoader: async () => ({}),
      compose: () => tree,
      renderToStream: (element, init) => renderToReadableStream(element, init) as never,
      theme: (req) => themeFromCookie(req.headers.get("cookie"), settings.default),
      axes: (req) => lookFromCookie(req.headers.get("cookie")).axes,
      themeScript: themeScript(settings)!,
    });
    return { html: await res.text(), csp: res.headers.get("content-security-policy") ?? "" };
  };

  test("says the look on <html>, resolved where the server can know it, the script under the nonce", async () => {
    const { html, csp } = await page("borgo_theme=dark; borgo_theme_density=compact; borgo_theme_contrast=nonsense");
    expect(html).toContain('<html lang="en" data-theme="dark" data-resolved="dark" data-density="compact" data-contrast="system" style="color-scheme:dark">');
    expect(html).toContain("<p>dark/dark/{density:compact,contrast:system}</p>");
    const nonce = /'nonce-([^']+)'/.exec(csp)![1];
    expect(html.slice(0, html.indexOf("</head>"))).toContain(`<script nonce="${nonce}">${themeScript(settings)}</script>`);
  });

  test("leaves the hour to the browser: both schemes without javascript, and no resolved word", async () => {
    const { html } = await page("");
    expect(html).toContain('<html lang="en" data-theme="hour" data-density="comfortable" data-contrast="system" style="color-scheme:light dark">');
    expect(html).toContain("<p>hour/undefined/");
  });

  test("the script is small, and there is none without a theme of the app's own", () => {
    const script = themeScript(settings)!;
    expect(script.length).toBeLessThan(700);
    // what the go front's cache and a parser must read past
    expect(script).not.toMatch(/<\/|<!--|nonce/);
    expect(themeScript(defineTheme({ axes: { density: ["a", "b"] } }))).toBeNull();
    expect(themeScript(null)).toBeNull();
  });

  test("the toggle offers the app's theme, and its post without javascript is taken", async () => {
    const { html } = await page("borgo_theme=hour", React.createElement(ThemeToggle, { labels: { hour: "By the hour" } as never }));
    expect(html).toContain('<button type="submit" value="hour" aria-pressed="true" name="theme">By the hour</button>');
    const post = (theme: string) => answerThemePost(new Request("http://app.test/_theme", { method: "POST", body: `theme=${theme}` }), "Path=/");
    expect((await post("hour")).headers.get("set-cookie")).toContain("borgo_theme=hour;");
    expect((await post("constructor")).status).toBe(400);
  });
});
