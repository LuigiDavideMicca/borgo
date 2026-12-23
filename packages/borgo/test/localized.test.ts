import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, createElement, useContext } from "react";
import { renderToString } from "react-dom/server";
import { generateManifest, readI18n } from "../src/build";
import { Island } from "../src/index";
import { registerCsrf, registerIslands } from "../src/internal";
import { defineI18n, localizeHead } from "../src/i18n";
import { i18nRuntime, pageLanguage, pagePayload } from "../src/i18n-server";
import { localizeRoutes } from "../src/localized";
import { filePathToPattern, matchRoute, resolveHead, type PageModule, type Route } from "../src/router";
import { createSecurity, prepareShell, renderPage, runPropsRequest, type RenderPageOptions } from "../src/util";

// luigimicca.com's i18n/routing.ts, the table a site moving here brings as it is
const site = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  origin: "https://luigimicca.com",
  pathnames: {
    "/": "/",
    "/services": { en: "/services", es: "/servicios", it: "/servizi" },
    "/services/web-development": { en: "/services/web-development", es: "/servicios/desarrollo-web", it: "/servizi/sviluppo-web" },
    "/work/[slug]": { en: "/work/[slug]", es: "/proyectos/[slug]", it: "/progetti/[slug]" },
    "/about": { en: "/about", es: "/sobre-mi", it: "/chi-sono" },
    "/blog": "/blog",
    "/blog/[slug]": "/blog/[slug]",
    "/blog/archive/[page]": { en: "/blog/archive/[page]", es: "/blog/pagina/[page]", it: "/blog/pagina/[page]" },
  },
});

const files = [
  "index.tsx",
  "[lang]/index.tsx",
  "[lang]/services/index.tsx",
  "[lang]/services/[slug].tsx",
  "[lang]/work/[slug].tsx",
  "[lang]/about.tsx",
  "[lang]/blog/index.tsx",
  "[lang]/blog/[slug].tsx",
  "[lang]/blog/archive/[page].tsx",
  "[lang]/[...rest].tsx",
];
const pages = files.map((file) => ({ file, pattern: filePathToPattern(file) }));

describe("defineI18n refuses what would move every address", () => {
  test.each([
    [{ languages: [] }, "languages is empty"],
    [{ languages: ["EN"] }, "in lower case"],
    [{ languages: ["en", "en"] }, "listed twice"],
    [{ languages: ["en"], defaultLanguage: "it" }, "is not one of languages"],
    [{ languages: ["en", "es"], pathnames: { "/work/[slug]": { es: "/proyectos/[id]" } } }, "must have the params of the key"],
    [{ languages: ["en"], pathnames: { "/a": { fr: "/b" } } }, '"fr", which is not one of languages'],
    [{ languages: ["en"], pathnames: { a: "/b" } }, "must start with /"],
    [{ languages: ["en"], origin: "https://x.com/path" }, "must be a scheme and a host"],
    [{ languages: ["en"], origin: "https://x.com?x=1" }, "must be a scheme and a host"],
    [{ languages: ["en"], origin: "https://x.com#f" }, "must be a scheme and a host"],
    [{ languages: ["en"], origin: "https://user:pw@x.com" }, "carries credentials"],
    [{ languages: ["en"], origin: "https://X.com:443" }, "must be a scheme and a host"],
  ] as const)("%j", (config, message) => {
    expect(() => defineI18n(config as never)).toThrow(message);
  });

  test("the first language is the default, and an origin loses its trailing slash", () => {
    const i18n = defineI18n({ languages: ["it", "en"], origin: "https://example.com/" });
    expect(i18n.defaultLanguage).toBe("it");
    expect(i18n.origin).toBe("https://example.com");
  });
});

describe("href: the address of a page in a language", () => {
  test("translated, untranslated, concrete and catch-all keys", () => {
    expect(site.href("es", "/work/[slug]", { slug: "ferry-ticketing" })).toBe("/es/proyectos/ferry-ticketing");
    expect(site.href("it", "/services")).toBe("/it/servizi");
    expect(site.href("es", "/services/web-development")).toBe("/es/servicios/desarrollo-web");
    expect(site.href("it", "/blog/[slug]", { slug: "x" })).toBe("/it/blog/x");
    expect(site.href("en", "/")).toBe("/en");
    expect(site.href("en", "/contact")).toBe("/en/contact");
    expect(site.href("en", "/docs/[...path]", { path: ["a", "b c"] })).toBe("/en/docs/a/b%20c");
    expect(site.href("en", "/docs/[[...path]]", { path: [] })).toBe("/en/docs");
  });

  test("a param is encoded, and a missing one is an error, not /undefined", () => {
    expect(site.href("es", "/work/[slug]", { slug: "a/b?c" })).toBe("/es/proyectos/a%2Fb%3Fc");
    expect(() => site.href("es", "/work/[slug]", {} as never)).toThrow('needs the param "slug"');
    expect(() => site.href("es", "/docs/[...p]", { p: [] })).toThrow("at least one segment");
  });
});

describe("the routes of pages/[lang]/", () => {
  const routes = localizeRoutes(pages, site);
  const byPattern = new Map(routes.map((r) => [r.pattern, r]));

  test("one route per language at its translated address, the page fixed to its language", () => {
    expect(byPattern.get("/es/servicios")).toMatchObject({ file: "[lang]/services/index.tsx", fixed: { lang: "es" } });
    expect(byPattern.get("/it/chi-sono")).toMatchObject({ file: "[lang]/about.tsx", i18n: { lang: "it", key: "/about" } });
    expect(byPattern.get("/es/proyectos/:slug")).toMatchObject({ file: "[lang]/work/[slug].tsx", fixed: { lang: "es" } });
    expect(byPattern.get("/it/blog/pagina/:page")?.file).toBe("[lang]/blog/archive/[page].tsx");
    expect(byPattern.get("/en")?.file).toBe("[lang]/index.tsx");
    expect(byPattern.get("/")?.file).toBe("index.tsx");
  });

  test("a key naming one address of a dynamic page fixes its param, and the page answers only there", () => {
    expect(byPattern.get("/es/servicios/desarrollo-web")).toMatchObject({
      file: "[lang]/services/[slug].tsx",
      fixed: { lang: "es", slug: "web-development" },
      i18n: { key: "/services/web-development" },
    });
    expect(byPattern.has("/es/servicios/:slug")).toBe(false);
    expect(byPattern.has("/en/services/:slug")).toBe(false);
    const m = matchRoute("/it/servizi/sviluppo-web", routes);
    expect(m?.params).toEqual({ lang: "it", slug: "web-development" });
    expect(matchRoute("/es/services/web-development", routes)?.route.file).toBe("[lang]/[...rest].tsx");
  });

  test("a page outside pathnames is at its own address in every language", () => {
    expect(byPattern.get("/es/:rest+")?.file).toBe("[lang]/[...rest].tsx");
    expect(matchRoute("/fr/servicios", routes)).toBeNull();
    expect(matchRoute("/es/proyectos/ferry", routes)?.params).toEqual({ lang: "es", slug: "ferry" });
  });

  test("a key that names no page, and two keys of one address, are refused by name", () => {
    expect(() => localizeRoutes(pages, defineI18n({ languages: ["en"], pathnames: { "/contact": "/contatti" } }))).toThrow(
      'pathnames key "/contact" names no page under pages/[lang]/',
    );
    expect(() =>
      localizeRoutes(pages, defineI18n({ languages: ["en", "it"], pathnames: { "/about": { it: "/servizi" }, "/services": { it: "/servizi" } } })),
    ).toThrow("/it/servizi is the address of both");
    expect(() => localizeRoutes(pages, defineI18n({ languages: ["en"], pathnames: { "/x/y": "/x/y" } }))).toThrow("names no page");
  });

  test("an app without i18n.ts keeps pages/[lang]/ as a plain param", () => {
    expect(filePathToPattern("[lang]/about.tsx")).toBe("/:lang/about");
  });
});

describe("the language of a page", () => {
  const runtime = i18nRuntime(site);
  const page = (module: Record<string, unknown> = {}, i18n?: { lang: string; key: string }) => ({ module, ...(i18n ? { i18n } : {}) });
  const req = (path: string, headers: Record<string, string> = {}) => new Request(`http://x${path}`, { headers });

  test("the address's, then the first segment's, then a cached copy's, then the default", () => {
    expect(pageLanguage(runtime, req("/es/servicios"), page({}, { lang: "es", key: "/services" }))).toBe("es");
    expect(pageLanguage(runtime, req("/it/nothing-here"), page())).toBe("it");
    expect(pageLanguage(runtime, req("/news", { "accept-language": "it-IT,en;q=0.5" }), page({ languages: ["en", "it"] }))).toBe("it");
    expect(pageLanguage(runtime, req("/news", { "accept-language": "de" }), page({ languages: ["es", "en"] }))).toBe("es");
    expect(pageLanguage(runtime, req("/news"), page())).toBe("en");
  });

  test("the alternates of a localized page, x-default the default language's", () => {
    const payload = pagePayload(runtime, "es", { i18n: { lang: "es", key: "/work/[slug]" } }, { lang: "es", slug: "ferry" });
    expect(payload.alternates).toEqual({
      en: "/en/work/ferry",
      es: "/es/proyectos/ferry",
      it: "/it/progetti/ferry",
      "x-default": "/en/work/ferry",
    });
    expect(pagePayload(runtime, "en", {}, {}).alternates).toBeUndefined();
  });

  test("the head: lang unless the page names one, alternates unless the page wrote its own", () => {
    const payload = pagePayload(runtime, "it", { i18n: { lang: "it", key: "/about" } }, { lang: "it" });
    const head = localizeHead({ title: "Chi sono" }, payload);
    expect(head.lang).toBe("it");
    expect(head.links).toContainEqual({ rel: "alternate", hreflang: "es", href: "https://luigimicca.com/es/sobre-mi" });
    expect(head.links).toContainEqual({ rel: "alternate", hreflang: "x-default", href: "https://luigimicca.com/en/about" });
    const own = localizeHead({ lang: "en-GB", links: [{ rel: "alternate", hreflang: "en", href: "/en/about" }] }, payload);
    expect(own.lang).toBe("en-GB");
    expect(own.links).toHaveLength(1);
    expect(localizeHead({ title: "t" }, null)).toEqual({ title: "t" });
  });

  test("with no origin in i18n.ts the alternates are written under BORGO_ORIGIN, and i18n.ts's wins over it", () => {
    const { origin: _, ...rest } = site;
    const bare = defineI18n({ ...rest, origin: undefined });
    const given = pagePayload(i18nRuntime(bare, { origin: "https://piazza.example" }), "it", { i18n: { lang: "it", key: "/about" } }, { lang: "it" });
    expect(localizeHead({}, given).links).toContainEqual({ rel: "alternate", hreflang: "es", href: "https://piazza.example/es/sobre-mi" });
    const declared = pagePayload(i18nRuntime(site, { origin: "https://piazza.example" }), "it", { i18n: { lang: "it", key: "/about" } }, { lang: "it" });
    expect(declared.origin).toBe("https://luigimicca.com");
    expect(pagePayload(i18nRuntime(bare), "it", { i18n: { lang: "it", key: "/about" } }, { lang: "it" }).origin).toBe("");
  });

  test("a head function is told the language and the alternates", () => {
    let seen: unknown;
    const module = { default: () => null, head: (_: unknown, ctx: unknown) => ((seen = ctx), {}) } as unknown as PageModule;
    resolveHead(module, {}, { lang: "es", alternates: { es: "/es" } });
    expect(seen).toMatchObject({ layouts: [], lang: "es", alternates: { es: "/es" } });
    expect(typeof (seen as { t: unknown }).t).toBe("function");
  });
});

describe("a localized page through renderPage and the props", () => {
  const SHELL = '<!doctype html><html lang="en"><head><title>Shell</title></head><body><div id="root"><!--app--></div><!--props--><script type="module" src="/assets/client.js"></script></body></html>';
  const runtime = i18nRuntime(site);
  const options = (): RenderPageOptions => ({
    dev: false,
    shell: prepareShell(SHELL, false),
    security: createSecurity(true, {}),
    csrfCookieAttrs: "Path=/",
    runLoader: async () => ({}),
    compose: () => null as never,
    renderToStream: async () => ({ async *[Symbol.asyncIterator]() {} }),
    onError: () => {},
    i18n: (req, route, params) => pagePayload(runtime, pageLanguage(runtime, req, route), route, params),
  });
  const route = (module: Partial<PageModule>, extra: Partial<Route> = {}): Route =>
    ({ pattern: "/it/chi-sono", file: "[lang]/about.tsx", module: { default: () => null, ...module }, layouts: [], i18n: { lang: "it", key: "/about" }, ...extra }) as Route;
  const doc = async (r: Route) => (await renderPage(new Request("http://x/it/chi-sono"), r, { lang: "it" }, 200, options())).text();

  test("<html lang>, the alternates, and the language for the browser", async () => {
    const html = await doc(route({ head: { title: "Chi sono" } }));
    expect(html).toContain('<html lang="it">');
    expect(html).toContain('<link rel="alternate" hreflang="es" href="https://luigimicca.com/es/sobre-mi"');
    expect(html).toContain('<script type="application/json" id="borgo-i18n">{"lang":"it"');
  });

  test("head's t reads the messages the page ships", async () => {
    const o = options();
    const withMessages: RenderPageOptions = { ...o, i18n: (req, r, params) => ({ ...o.i18n!(req, r, params)!, messages: { about: { title: "Chi siamo" } } }) };
    const res = await renderPage(new Request("http://x/it/chi-siamo"), route({ head: (_: unknown, { t }: { t: (k: string) => string }) => ({ title: t("about.title") }) } as never), { lang: "it" }, 200, withMessages);
    expect(await res.text()).toContain("<title>Chi siamo</title>");
  });

  test("a page that ships nothing to the browser tells it nothing, unless its islands are there to read it", async () => {
    expect(await doc(route({ hydrate: false }))).not.toContain('id="borgo-i18n"');
    // an island drawn by the render is what gives the page a script to read it
    registerCsrf({ createElement, createContext, useContext });
    registerIslands({ Toggle: () => createElement("button", null, "theme") }, createElement);
    try {
      const drawn: RenderPageOptions = {
        ...options(),
        compose: () => createElement(Island, { name: "Toggle" }),
        renderToStream: async (element) => {
          renderToString(element as never);
          return { async *[Symbol.asyncIterator]() {} };
        },
      };
      const html = await (await renderPage(new Request("http://x/it/chi-sono"), route({ hydrate: false }), { lang: "it" }, 200, drawn)).text();
      expect(html).toContain('id="borgo-i18n"');
      expect(html).toContain("islands-client");
    } finally {
      registerCsrf(null);
    }
  });

  test("a client navigation's props carry the language", async () => {
    const res = await runPropsRequest(new Request("http://x/it/chi-sono?__borgo=props"), route({}), { lang: "it" }, {
      runLoader: async () => ({ a: 1 }),
      sendJson: (_req, value) => Response.json(value),
      i18n: options().i18n,
    });
    const body = (await res.json()) as { i18n: { lang: string; alternates: Record<string, string> } };
    expect(body.i18n.lang).toBe("it");
    expect(body.i18n.alternates.es).toBe("/es/sobre-mi");
  });
});

describe("borgo build reads i18n.ts", () => {
  const cwd = process.cwd();
  let dir: string;
  const write = (path: string, content: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    return Bun.write(join(dir, path), content);
  };
  const i18nSource = join(import.meta.dir, "../src/i18n.ts").replaceAll("\\", "/");

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "borgo-localized-"));
    await write("i18n.ts", `import { defineI18n } from "${i18nSource}";\nexport const i18n = defineI18n({ languages: ["en", "it"], pathnames: { "/about": { it: "/chi-sono" } } });\n`);
    await write("pages/[lang]/about.tsx", "export default function About() { return null; }");
    await write("pages/[lang]/_layout.tsx", "export default function L({ children }) { return children; }");
    await write("pages/index.tsx", "export default function Home() { return null; }");
    process.chdir(dir);
    await generateManifest();
  }, 30_000);

  afterAll(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  test("one entry per language, one import per file, and the configuration for the server", async () => {
    const manifest = await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text();
    expect(manifest).toContain('{ pattern: "/it/chi-sono", file: "[lang]/about.tsx", module: page1, layouts: [layout0], i18n: {"lang":"it","key":"/about"}, fixed: {"lang":"it"} }');
    expect(manifest).toContain('{ pattern: "/en/about", file: "[lang]/about.tsx", module: page1,');
    expect(manifest.match(/import \* as page1 /g)).toHaveLength(1);
    expect(manifest).toContain('import { i18n as i18nConfig } from "../i18n";');
    const client = await Bun.file(join(dir, ".borgo/client-routes.gen.ts")).text();
    expect(client).toContain('pattern: "/it/chi-sono", file: "[lang]/about.tsx"');
    expect(client).toContain('fixed: {"lang":"it"}');
  });

  test("an edit to i18n.ts is read by the next build, not the module the first imported", async () => {
    await write("i18n.ts", `import { defineI18n } from "${i18nSource}";\nexport const i18n = defineI18n({ languages: ["en", "it"], pathnames: { "/about": { it: "/su-di-me" } } });\n`);
    await generateManifest();
    expect(await Bun.file(join(dir, ".borgo/routes.gen.tsx")).text()).toContain('pattern: "/it/su-di-me"');
  });

  test("an i18n.ts that prints is read all the same", async () => {
    const other = mkdtempSync(join(tmpdir(), "borgo-localized-print-"));
    try {
      await Bun.write(
        join(other, "i18n.ts"),
        'console.log("languages");\nexport const i18n = { languages: ["en", "it"] };\nconsole.log(JSON.stringify({ languages: ["xx"] }));\n',
      );
      expect((await readI18n(other))?.languages).toEqual(["en", "it"]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("an i18n.ts that exports no i18n fails the build with the line to write", async () => {
    const other = mkdtempSync(join(tmpdir(), "borgo-localized-bad-"));
    try {
      await Bun.write(join(other, "i18n.ts"), "export const languages = ['en'];\n");
      await expect(readI18n(other)).rejects.toThrow("i18n.ts must export const i18n = defineI18n(");
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});
