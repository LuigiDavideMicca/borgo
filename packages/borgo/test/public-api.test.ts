// THE PUBLIC SURFACE, PINNED.
//
// borgo's root entry is the application-facing api: what an app writes by
// hand, and nothing else. Everything generated code or a sibling module needs
// lives on a subpath whose name says it is not for you. That rule is easy to
// state and easy to break, because breaking it looks like a convenience - one
// re-export so an import path gets shorter - and nothing else in the build
// notices. These tests notice.
//
// Adding a name to the root list below is a stability promise for all of 1.x.
// Removing one is a breaking change. Neither should be possible by accident,
// so the list is exact rather than a set of `toBeDefined` probes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as internal from "../src/internal";
import * as root from "../src/index";

const PKG_DIR = join(import.meta.dir, "..");

// value exports only: `export type` is erased and cannot be observed at
// runtime. the type surface is held by tsc, which fails the moment a file
// imports a type this entry no longer re-exports.
const ROOT_VALUES = [
  "ApiError",
  "CSRF_FIELD",
  "CSRF_HEADER",
  "CsrfField",
  // 0.30: what a //borgo:export call throws when the Go function returned an
  // error - public because an app catches it by class, in its own code
  "GoError",
  "Island",
  // the typed client where a hydrated page calls the api itself (piazza's F20)
  "api",
  "apiFetch",
  "csrfCookieValue",
  // 0.22: the typed app environment - a deliberate stability promise.
  // (browserEnv, what the client bundle's env.ts shim is built on, moved to
  // /internal with the cookie's name before 1.0: generated code imports it)
  "defineEnv",
  // what the runtime already did for a clicked link and a redirecting
  // action, callable from the app's own code (piazza's F19)
  "navigate",
  // 0.30: what middleware.ts returns, beside redirect
  "next",
  // 1.2: a loader's answer for an address that names nothing
  "notFound",
  // 1.1: told of what fails in the browser
  "onClientError",
  "onServerError",
  "redirect",
  "rewrite",
  "registerServiceWorker",
  "resubscribe",
  "revalidate",
  "subscribe",
  // 1.3: what a time in the visitor's zone waits for (piazza's F27)
  "useHydrated",
  // 1.3: a site in more than one language - i18n.ts, and a language switcher
  "defineI18n",
  "useLanguage",
  "useT",
  // 1.3: redirects.ts, the table the go front answers before any page
  "defineRedirects",
  // 1.3: fonts.ts, the families the app serves itself
  "defineFont",
  // 1.3: an image of images/, as a <picture> of the sizes the build made
  "Image",
  // 1.3: images.ts, the widths and qualities the build makes images/ with
  "defineImages",
  // 1.3: sitemap.ts, robots.ts and feeds.ts, the files the render service answers for crawlers and readers
  "defineSitemap",
  "defineRobots",
  "defineFeeds",
  // 1.3: a page's social card, drawn from JSX
  "defineCard",
  // 1.4: a page's own sources in the content security policy
  "defineCsp",
  // 1.4: redirects.ts's hosts, the names the front moves to another origin
  "defineHosts",
  // 1.4: client.config.ts, the plugins client/'s entries are bundled with
  "defineClient",
  // 1.4: content.ts, Markdown collections rendered at build, and what loaders read of them
  "defineContent",
  "content",
  // 1.4: llms.ts, the markdown index of the site for language models
  "defineLlms",
  // 1.4: theme.ts, a theme painted from the first byte, and the
  // hook, the setter and the toggle that change it
  "defineTheme",
  "useTheme",
  "setTheme",
  "ThemeToggle",
  // 1.4: typed form input - a schema of fields, parsed to typed values or an
  // error for each field - and the pending state of an enhanced form
  "defineForm",
  "field",
  "formMessage",
  "DEFAULT_FORM_MESSAGES",
  "useActionPending",
  // 1.4: the address of a page, from its route and its params, checked by tsc
  // against the .borgo/page-routes.d.ts the build writes
  "href",
  // 1.4: sites.ts, more than one site from one process, and the hook a page
  // reads its site with
  "defineSites",
  "useSite", "useTenant",
  // 1.6: pwa.ts, the app installed on a desk and on a phone; the hooks for what
  // opens its window again and for the browser's offer to install it; and a
  // link of the app's own read as a path of it (piazza's F47)
  "definePwa",
  "openLink",
  "useInstall",
  "useLaunch",
  // 2.0: a list walked a page at a time, as the api writes a borgo.Page
  "pageItems",
  "pages",
  // 2.0: packages.ts, the list of the app's packages, and a package's record
  // (what the app accepts of one is a file, packages.lock.json: no export)
  "PackagesAdmin",
  "definePackage",
  "definePackages",
].sort();

const INTERNAL_VALUES = [
  // 0.30: the call the generated .borgo/go.ts makes for each //borgo:export
  // the double-submit cookie's name: a wire contract, not an app's import
  "CSRF_COOKIE",
  // what the generated env.ts client shim calls
  "browserEnv",
  "callExport",
  // what navigate() and revalidate() reach, and what the runtime fills
  "clientNavigator",
  "csrfRuntime",
  // 2.0: what the runtime tells borgo-framework/mutation of the data the browser holds
  "heldPages",
  "holdPages",
  // and which page a component is rendered in: its address, and when its data was asked for
  "pageFrames",
  "withFrame",
  "islandRegistry",
  "registerCsrf",
  "registerIslands",
  "registerNavigator",
  // 1.1: the handler onClientError sets, and the runtime's way to it
  "reportClientError",
  "reportServerError",
  "setClientErrorHandler",
  "setServerErrorHandler",
  "unsafeMethod",
  "withCsrf",
  // 1.3: the language of the page, for what renders under it
  "withI18n",
  // 1.4: told when an <Island> renders, so a page without a bundle gets the islands entry
  "withIslandWatch",
  // 2.0: the islands of other frameworks, for the entries of an app that has any
  "adapterElement",
  "startAdapterIslands",
  // 1.4: the theme of the document, for useTheme on the server
  "withTheme",
  // 1.4: an exported page takes the visitor's theme from the cookie, and
  // useTheme hydrates the word the markup was rendered with
  "adoptChosenTheme",
  "renderedThemeOf",
  // 1.4.1: theme.ts's migrateFrom and sync, which the generated entries hand the browser
  "configureTheme",
  // 1.6: told by the runtime that a navigation is on screen, for the theme's cookie
  "pageShown",
  // 1.4: images.ts's runtime widths and formats, registered by the server and
  // the generated client entries for <Image> of a picture named at run time
  "registerImageRuntime",
  "imageRuntime",
  // 2.0: the other sites of images.ts, registered apart so that an app that lists none ships no code for them
  "registerImageRemote",
  // 1.4: the form action in flight, which the runtime sets and useActionPending reads
  "IDLE_ACTION",
  "setActionPending",
  "actionPendingSnapshot",
  "subscribeActionPending",
  // 1.4: the name a post's address gives its action, "?/delete"
  "ACTION_NAME",
  "actionNameOf",
  // 1.4: the site of sites.ts the page is served for, for useSite
  "withSite",
].sort();

describe("root entry: borgo-framework", () => {
  test("exports exactly the application-facing api", () => {
    expect(Object.keys(root).sort()).toEqual(ROOT_VALUES);
  });

  // the four the 0.21 audit found leaking. named one by one so a failure says
  // which promise was made by accident rather than "the list changed".
  test.each(["registerCsrf", "registerIslands", "withCsrf"])(
    "%s is not on the root entry - it exists only because generated code calls it",
    (name) => {
      expect(root).not.toHaveProperty(name);
    },
  );

  test.each(["filePathToPattern", "matchRoute", "resolveHead"])(
    "%s is not on the root entry - borgo's own code imports it from ./router",
    (name) => {
      expect(root).not.toHaveProperty(name);
    },
  );

  // removed outright at 0.21: it was reachable, undocumented and called by
  // nothing, and its duplicate-tolerant reading was a footgun sitting next to
  // csrfCookieValue's deliberate duplicate-intolerant one
  test("cookieValue is gone entirely, from the root entry and from /internal", () => {
    expect(root).not.toHaveProperty("cookieValue");
    expect(internal).not.toHaveProperty("cookieValue");
  });

  test("the survivors are still there and still callable", () => {
    expect(typeof root.redirect).toBe("function");
    expect(root.redirect("/x").status).toBe(303);
    expect(internal.CSRF_COOKIE).toBe("borgo_csrf");
    expect(root.CSRF_FIELD).toBe("__borgo_csrf");
    expect(root.csrfCookieValue("borgo_csrf=tok")).toBe("tok");
  });

  // the api half of the double submit. an app writes these by hand - the
  // header name into a fetch it rolled itself, apiFetch into every browser
  // mutation of an /api route - so both belong on the stable surface
  test("the csrf header name is the one the front server demands", () => {
    expect(root.CSRF_HEADER).toBe("X-CSRF-Token");
    expect(typeof root.apiFetch).toBe("function");
  });
});

describe("internal subpath: borgo-framework/internal", () => {
  test("exports exactly the registries the mechanical callers need", () => {
    expect(Object.keys(internal).sort()).toEqual(INTERNAL_VALUES);
  });

  test("registerCsrf and withCsrf still work through the subpath", () => {
    const seen: unknown[] = [];
    const context = { Provider: "provider" } as never;
    internal.registerCsrf({
      createElement: ((type: unknown, props: unknown, child: unknown) => {
        seen.push({ type, props, child });
        return "element";
      }) as never,
      createContext: (() => context) as never,
      useContext: (() => "") as never,
    });
    expect(internal.withCsrf("tree" as never, "tok3n")).toBe("element" as never);
    expect(seen).toEqual([{ type: "provider", props: { value: "tok3n" }, child: "tree" }]);
    internal.registerCsrf(null);
    // with nothing registered the tree passes through untouched
    expect(internal.withCsrf("tree" as never, "tok3n")).toBe("tree" as never);
  });
});

describe("package.json exports map", () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")) as {
    exports: Record<string, string>;
  };

  test("declares ./internal, or nothing can import it", () => {
    expect(pkg.exports["./internal"]).toBe("./src/internal.ts");
  });

  test("every declared subpath points at a file that exists", async () => {
    for (const [subpath, target] of Object.entries(pkg.exports)) {
      expect(await Bun.file(join(PKG_DIR, target)).exists()).toBe(true);
      expect(subpath.startsWith(".")).toBe(true);
    }
  });

  // dropped at 0.21. src/server.ts stays exactly where it is - it is the ssr
  // front server - but it was published either as a supported embedding point
  // or by accident, and nothing in the repository ever imported it through the
  // subpath: cli.ts, export.ts and serve-entry.ts all reach it relatively.
  // Removing an entry from `exports` is breaking, so it happens before 1.0 or
  // never. Re-adding one later is additive, which is why this is the safe
  // order: publish nothing you have no consumer for, add it back on demand.
  // 2.0 gave the name to something else that has one: what a file of routes in
  // api/*.ts imports
  test("./server is what declares a route in TypeScript, and not the front server", () => {
    expect(pkg.exports["./server"]).toBe("./src/route.ts");
  });

  // once a package declares `exports`, every path not listed is blocked,
  // including deep ones - so this really is unreachable, not merely undocumented
  test("the module is not reachable by a deep path either", () => {
    expect(Object.values(pkg.exports)).not.toContain("./src/server.ts");
    expect(pkg.exports["./*"]).toBeUndefined();
    expect(pkg.exports["./src/*"]).toBeUndefined();
  });
});

// the front server is booted by the cli, not imported by an app. these three
// call sites are what keep `borgo dev`, `borgo build`, `borgo start` and
// `borgo export` working after ./server left the exports map - a well-meaning
// "use the public subpath" refactor here would break all four at once.
describe("the framework reaches its own server relatively", () => {
  test.each(["cli.ts", "export.ts", "serve-entry.ts"])("src/%s", (file) => {
    const source = readFileSync(join(PKG_DIR, "src", file), "utf8");
    expect(source).toMatch(/["']\.\/server["']/);
    expect(source).not.toContain("borgo-framework/server");
  });
});

// build.ts writes these specifiers into .borgo/client.tsx and
// .borgo/islands-client.tsx as literal strings. a wrong one typechecks fine
// here and breaks every app at its next build, so the strings are matched
// against the exports map rather than trusted.
describe("the specifiers build.ts emits into generated entries", () => {
  const source = readFileSync(join(PKG_DIR, "src", "build.ts"), "utf8");
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")) as {
    name: string;
    exports: Record<string, string>;
  };
  const emitted = [...source.matchAll(/from "(borgo-framework[^"]*)"/g)].map((m) => m[1]);

  test("there are some, so a rename cannot make this suite vacuously green", () => {
    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted).toContain("borgo-framework/internal");
  });

  test("each one is a subpath the package actually exports", () => {
    for (const specifier of new Set(emitted)) {
      const subpath = specifier === pkg.name ? "." : `.${specifier.slice(pkg.name.length)}`;
      expect(Object.keys(pkg.exports)).toContain(subpath);
    }
  });

  test("none of them reaches for the registries through the root entry", () => {
    expect(source).not.toContain('registerCsrf, registerIslands } from "borgo-framework"');
  });
});
