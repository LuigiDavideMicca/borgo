// i18n.ts with localePrefix "never": an app whose addresses name no language,
// each request in the one chosen for it - the app's word, which the go front
// states, then the cookie, then Accept-Language, then the default.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readI18n } from "../src/build";
import { defineI18n, LANGUAGE_COOKIE, LANGUAGE_HEADER, localizeHead } from "../src/i18n";
import { i18nRuntime, pageLanguage, pagePayload, serverTranslator } from "../src/i18n-server";
import { isrPolicyTable } from "../src/isr";
import { localizeRoutes } from "../src/localized";
import { forwardedClient } from "../src/util";

const app = defineI18n({ languages: ["en", "it", "pt-br"], defaultLanguage: "it", localePrefix: "never" });

describe("defineI18n, localePrefix never", () => {
  test("a cookie of its own by default, none with false, a name of the app's", () => {
    expect(app.localePrefix).toBe("never");
    expect(app.cookie).toBe(LANGUAGE_COOKIE);
    expect(defineI18n({ languages: ["en"], localePrefix: "never", cookie: false }).cookie).toBe("");
    expect(defineI18n({ languages: ["en"], localePrefix: "never", cookie: "NEXT_LOCALE" }).cookie).toBe("NEXT_LOCALE");
    expect(defineI18n({ languages: ["en"] }).localePrefix).toBe("always");
    expect(defineI18n({ languages: ["en"] }).cookie).toBe("");
  });

  test.each([
    [{ languages: ["en", "it"], localePrefix: "never", pathnames: { "/about": { it: "/chi-siamo" } } }, "leave pathnames out"],
    [{ languages: ["en"], localePrefix: "never", cookie: "a b" }, "is not a cookie name"],
    [{ languages: ["en"], localePrefix: "never", cookie: "x;Path=/" }, "is not a cookie name"],
    [{ languages: ["en"], cookie: "lang" }, "with a prefix, the address is the choice"],
    [{ languages: ["en"], localePrefix: "sometimes" }, 'localePrefix is "always", "as-needed" or "never"'],
  ])("%o is refused: %s", (config, message) => {
    expect(() => defineI18n(config as never)).toThrow(message);
  });

  test("read back by the build as it was written: defined twice is the same", () => {
    for (const config of [app, defineI18n({ languages: ["en"], localePrefix: "never", cookie: false }), defineI18n({ languages: ["en", "it"] })]) {
      const again = defineI18n(JSON.parse(JSON.stringify(config)));
      expect({ ...again, href: null }).toEqual({ ...config, href: null } as never);
    }
  });

  test("href is the address itself: no address is in a language", () => {
    expect(app.href("it", "/settings")).toBe("/settings");
    expect(app.href("en", "/w/[slug]", { slug: "news" })).toBe("/w/news");
  });

  test("the build refuses pages/[lang]/, and routes the others as they are", () => {
    const pages = [{ file: "index.tsx", pattern: "/" }, { file: "settings.tsx", pattern: "/settings" }];
    expect(localizeRoutes(pages, app)).toEqual(pages);
    expect(() => localizeRoutes([...pages, { file: "[lang]/about.tsx", pattern: "/:lang/about" }], app)).toThrow(
      /localePrefix is "never", and pages\/\[lang\]\/about.tsx is a page of pages\/\[lang\]\/ - .* move the page out of pages\/\[lang\]\//,
    );
  });

  test("an i18n.ts with localePrefix never is read by the build", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-i18n-never-"));
    try {
      const source = join(import.meta.dir, "../src/i18n.ts").replaceAll("\\", "/");
      await Bun.write(join(dir, "i18n.ts"), `import { defineI18n } from "${source}";\nexport const i18n = defineI18n({ languages: ["en", "it"], localePrefix: "never", cookie: "lang" });\n`);
      const read = await readI18n(dir);
      expect([read?.localePrefix, read?.cookie]).toEqual(["never", "lang"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the language of a request", () => {
  const runtime = i18nRuntime(app);
  const page = (module: Record<string, unknown> = {}) => ({ module });
  const req = (headers: Record<string, string> = {}, path = "/inbox") => new Request(`http://x${path}`, { headers });

  test("the front's word in render mode, then the cookie, then the browser, then the default", () => {
    expect(pageLanguage(runtime, req(), page(), true)).toBe("it");
    expect(pageLanguage(runtime, req({ "accept-language": "pt-PT,en;q=0.5" }), page(), true)).toBe("pt-br");
    expect(pageLanguage(runtime, req({ "accept-language": "it", cookie: "a=1; borgo_lang=en" }), page(), true)).toBe("en");
    expect(pageLanguage(runtime, req({ [LANGUAGE_HEADER]: "pt-BR", cookie: "borgo_lang=en", "accept-language": "it" }), page(), true)).toBe("pt-br");
  });

  test("the front's header is no one's word outside render mode, and a value no language is is nothing", () => {
    expect(pageLanguage(runtime, req({ [LANGUAGE_HEADER]: "en" }), page(), false)).toBe("it");
    expect(pageLanguage(runtime, req({ [LANGUAGE_HEADER]: "de", "accept-language": "en" }), page(), true)).toBe("en");
    expect(pageLanguage(runtime, req({ cookie: "borgo_lang=<x>" }), page(), true)).toBe("it");
  });

  test("the first segment of the address is not a language here", () => {
    expect(pageLanguage(runtime, req({}, "/en/whatever"), page(), true)).toBe("it");
  });

  test("a page with languages is in one of its own", () => {
    const news = page({ languages: ["en", "it"] });
    expect(pageLanguage(runtime, req({ cookie: "borgo_lang=en" }), news, true)).toBe("en");
    // chose Portuguese, which this page is not written in: what the browser asks among the page's
    expect(pageLanguage(runtime, req({ cookie: "borgo_lang=pt-br", "accept-language": "en" }), news, true)).toBe("en");
  });

  test("the payload says the language and names no alternates, and the head writes none", () => {
    const payload = pagePayload(runtime, "en", {}, {});
    expect(payload.lang).toBe("en");
    expect(payload.alternates).toBeUndefined();
    const head = localizeHead({ title: "Inbox" }, payload);
    expect(head.lang).toBe("en");
    expect(head.links ?? []).toEqual([]);
  });

  test("t reads the language decided", () => {
    const withMessages = { ...runtime, messages: { en: { nav: { inbox: "Inbox" } }, it: { nav: { inbox: "Posta" } }, "pt-br": {} } };
    expect(serverTranslator(withMessages, pageLanguage(withMessages, req({ cookie: "borgo_lang=en" }), page(), true))("nav.inbox")).toBe("Inbox");
    expect(serverTranslator(withMessages, pageLanguage(withMessages, req(), page(), true))("nav.inbox")).toBe("Posta");
  });

  test("a loader's api call carries the language the front decided, in render mode only", () => {
    expect(forwardedClient(req({ [LANGUAGE_HEADER]: "en" }), true)[LANGUAGE_HEADER]).toBe("en");
    expect(forwardedClient(req({ [LANGUAGE_HEADER]: "en" }), false)[LANGUAGE_HEADER]).toBeUndefined();
  });
});

describe("a cached page", () => {
  test("one copy for every language is refused, named; a copy per language is kept", () => {
    const lines: string[] = [];
    const routes = [
      { pattern: "/news", module: { revalidate: 60 } },
      { pattern: "/blog", module: { revalidate: 60, languages: ["en", "it"] } },
    ];
    const unshared = (route: { module: { languages?: unknown } }) => (Array.isArray(route.module.languages) ? null : "one copy for every language");
    const table = isrPolicyTable(routes, (l) => lines.push(l), () => false, unshared);
    expect(table).toEqual([
      { pattern: "/news", seconds: null, tags: [] },
      { pattern: "/blog", seconds: 60, tags: [], languages: ["en", "it"] },
    ]);
    expect(lines).toEqual(["/news: exports revalidate but one copy for every language - served fresh, never cached"]);
  });
});

// the two halves agree on the wire: the rules the render service declares
// with the route table, under the names the go front reads, and the header
// the front states the language in. A process-level test needs an app built
// with localePrefix "never"; until one is in the e2e suite, this pins the seam
describe("the render service and the front agree", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");
  const server = read("../src/server.ts");
  const go = read("../../../language.go");

  test("the rules travel with the route table, under the names go reads", () => {
    expect(server).toContain("{ languages: i18n.languages, defaultLanguage: i18n.defaultLanguage, cookie: i18n.cookie }");
    expect(server).toContain("...(languageRules ? { i18n: languageRules } : {})");
    for (const tag of ['json:"i18n"', 'json:"languages"', 'json:"defaultLanguage"', 'json:"cookie"']) expect(go).toContain(tag);
  });

  test("one header name on both sides, and the render believes it in render mode only", () => {
    expect(go).toContain(`const languageHeader = "${LANGUAGE_HEADER}"`);
    expect(server.match(/pageLanguage\(languages, req, route, render\)/g)?.length).toBe(3);
  });
});

describe("borgo export", () => {
  test("refuses an app with localePrefix never unless --language names one of its languages", async () => {
    const { exportLanguageRefusal } = await import("../src/export");
    expect(exportLanguageRefusal(app, undefined)).toContain('localePrefix "never"');
    expect(exportLanguageRefusal(app, undefined)).toContain("borgo export --language it");
    expect(exportLanguageRefusal(app, "fr")).toContain("--language fr is not one of i18n.ts's en, it, pt-br");
    expect(exportLanguageRefusal(app, "en")).toBeNull();
    expect(exportLanguageRefusal(defineI18n({ languages: ["en", "it"] }), "it")).toContain("every page of pages/[lang]/ is exported in each language");
    expect(exportLanguageRefusal(null, "it")).toContain("there is no i18n.ts");
    expect(exportLanguageRefusal(null, undefined)).toBeNull();
  });

  test("--language is read off the command line, once, with its value", async () => {
    const { exportArgv } = await import("../src/deploy");
    expect(exportArgv(["--language", "IT", "--debug"])).toEqual({ ok: true, language: "it", rest: ["--debug"] });
    expect(exportArgv(["--language=en"])).toEqual({ ok: true, language: "en", rest: [] });
    expect(exportArgv([])).toEqual({ ok: true, rest: [] });
    expect(exportArgv(["--language"])).toMatchObject({ ok: false });
    expect(exportArgv(["--language", "--debug"])).toMatchObject({ ok: false });
    expect(exportArgv(["--language", "en", "--language", "it"])).toEqual({ ok: false, reason: "--language is given twice" });
  });

  test("the pages are fetched with the language stated, as the front states it", () => {
    const src = readFileSync(join(import.meta.dir, "../src/export.ts"), "utf8");
    const site = src.slice(src.indexOf("export async function exportSite"));
    expect(site).toContain("...(options.language !== undefined ? { [LANGUAGE_HEADER]: options.language } : {}),");
    expect(site.indexOf("exportLanguageRefusal(await readI18n(), options.language)")).toBeLessThan(site.indexOf("await buildAssets(false)"));
  });
});
