import { describe, expect, test } from "bun:test";
import { defineI18n, routeAlternates, xDefault } from "../src/i18n";
import { sitemapUrls } from "../src/metadata-routes";
import { defineSitemap } from "../src/sitemap";
import { detectedAddress, detectLanguage } from "../src/i18n-server";
import { localizeRoutes } from "../src/localized";
import { compileRedirects, defineRedirects } from "../src/redirects";

// the shape of luigimicca.com: a prefix on every address, translated
// pathnames, and proxy.ts's order - the switcher's cookie, the country, then
// the browser
const i18n = defineI18n({
  languages: ["en", "es", "it"],
  defaultLanguage: "en",
  cookie: "NEXT_LOCALE",
  detect: { countries: { ES: "es", MX: "es", IT: "it" } },
  pathnames: {
    "/about": { es: "/sobre-mi", it: "/chi-sono" },
    "/work/[slug]": { es: "/proyectos/[slug]", it: "/progetti/[slug]" },
  },
});

const routes = localizeRoutes(
  [
    { file: "[lang]/index.tsx", pattern: "/:lang" },
    { file: "[lang]/about.tsx", pattern: "/:lang/about" },
    { file: "[lang]/work/[slug].tsx", pattern: "/:lang/work/:slug" },
    { file: "[lang]/[...rest].tsx", pattern: "/:lang/:rest+" },
  ],
  i18n,
);

const req = (headers: Record<string, string>) => new Request("http://x/", { headers });

describe("defineI18n's detect", () => {
  test("its defaults: the order, with the country only when countries says something", () => {
    expect(i18n.detect).toEqual({ order: ["cookie", "country", "accept-language"], countries: { ES: "es", MX: "es", IT: "it" } });
    expect(defineI18n({ languages: ["en", "it"], detect: true }).detect).toEqual({ order: ["cookie", "accept-language"], countries: {} });
    expect(defineI18n({ languages: ["en", "it"], detect: true }).cookie).toBe("borgo_lang");
    expect(defineI18n({ languages: ["en", "it"] }).detect).toBeNull();
    expect(defineI18n({ languages: ["en", "it"] }).cookie).toBe("");
    // read back by the build, it is the same
    expect(defineI18n(i18n).detect).toEqual(i18n.detect);
    expect(defineI18n(i18n).cookie).toBe("NEXT_LOCALE");
    // the cookie is not read when the order leaves it out
    expect(defineI18n({ languages: ["en", "it"], detect: { order: ["accept-language"] } }).cookie).toBe("");
  });

  test.each([
    [{ languages: ["en"], localePrefix: "never", detect: true }, "no address names one"],
    [{ languages: ["en"], detect: { order: ["geo"] } }, "are the sources"],
    [{ languages: ["en"], detect: { order: ["cookie", "cookie"] } }, "twice"],
    [{ languages: ["en"], detect: { order: ["country"] } }, "detect.countries says no language"],
    [{ languages: ["en"], detect: { countries: { it: "en" } } }, "two upper-case letters"],
    [{ languages: ["en"], detect: { countries: { IT: "it" } } }, "not one of languages"],
    [{ languages: ["en"], detect: { order: ["cookie"] }, cookie: false }, "cookie is false"],
    [{ languages: ["en"], detect: { lang: true } }, "not an option"],
    [{ languages: ["en"], cookie: "lang" }, "the address is the choice"],
  ])("refuses %j", (config, message) => {
    expect(() => defineI18n(config as never)).toThrow(message);
  });
});

describe("detectLanguage", () => {
  test.each([
    [{}, "", "en"],
    [{ "accept-language": "it-IT,it;q=0.9,en;q=0.8" }, "", "it"],
    [{ "accept-language": "it" }, "MX", "es"],
    [{ "accept-language": "it", cookie: "NEXT_LOCALE=en" }, "MX", "en"],
    // a cookie or a country that names no language is skipped
    [{ cookie: "NEXT_LOCALE=zz" }, "IT", "it"],
    [{ cookie: "other=es" }, "DE", "en"],
    // the same language of another region
    [{ cookie: "NEXT_LOCALE=es-MX" }, "", "es"],
  ])("%j from %s is %s", (headers, country, want) => {
    expect(detectLanguage(i18n, req(headers as Record<string, string>), country)).toBe(want);
  });
});

describe("detectedAddress", () => {
  test.each([
    ["/", "it", "/it"],
    ["/about", "it", "/it/chi-sono"],
    ["/about", "en", "/en/about"],
    // an address of another language, its prefix left off, is the same page
    ["/chi-sono", "es", "/es/sobre-mi"],
    ["/proyectos/ferry", "it", "/it/progetti/ferry"],
    ["/work/caf%C3%A9", "es", "/es/proyectos/caf%C3%A9"],
    // what no page answers goes to the catch-all of the language
    ["/nothing/here", "es", "/es/nothing/here"],
  ])("%s in %s is %s", (path, lang, want) => {
    expect(detectedAddress(i18n, routes, path, lang)).toBe(want);
  });

  test("an address in a language, an app without detect, and nothing to match are left alone", () => {
    expect(detectedAddress(i18n, routes, "/it/chi-sono", "en")).toBeNull();
    expect(detectedAddress(i18n, routes, "/EN/about", "it")).toBeNull();
    const plain = defineI18n({ languages: ["en", "it"] });
    expect(detectedAddress(plain, localizeRoutes([{ file: "[lang]/about.tsx", pattern: "/:lang/about" }], plain), "/about", "it")).toBeNull();
    const noCatchAll = routes.filter((r) => !r.pattern.endsWith("+"));
    expect(detectedAddress(i18n, noCatchAll, "/nothing", "it")).toBeNull();
  });

  test("the address is spelled with the site's trailing slash", () => {
    expect(detectedAddress(i18n, routes, "/about", "it", "always")).toBe("/it/chi-sono/");
  });
});

describe("x-default under detect", () => {
  test("is the address with no language, which detect answers, as next-intl writes it", () => {
    expect(routeAlternates(i18n, { lang: "it", key: "/about" }, {})).toEqual({ en: "/en/about", es: "/es/sobre-mi", it: "/it/chi-sono", "x-default": "/about" });
    expect(routeAlternates(i18n, { lang: "it", key: "/" }, {})["x-default"]).toBe("/");
    expect(xDefault(i18n, "/en/work/x")).toBe("/work/x");
    const plain = defineI18n({ languages: ["en", "it"] });
    expect(routeAlternates(plain, { lang: "it", key: "/about" }, {})["x-default"]).toBe("/en/about");
  });

  test("and in the sitemap", () => {
    const urls = sitemapUrls({ routes, i18n, sitemap: defineSitemap({ origin: "https://example.com" }) }, []);
    const about = urls.find((u) => u.loc === "https://example.com/it/chi-sono")!;
    expect(about.alternates).toContainEqual(["x-default", "https://example.com/about"]);
  });
});

describe("redirects.ts's keepQuery", () => {
  test("is false or left out, and reaches the table", () => {
    const table = compileRedirects(
      defineRedirects([{ from: "/[lang]/[section]/[slug]/opengraph-image", to: "/og/[lang]/[section]/[slug].png", status: 301, keepQuery: false }]),
      ["/:lang/about"],
    );
    expect(table).toEqual([{ from: "/:lang/:section/:slug/opengraph-image", to: "/og/[lang]/[section]/[slug].png", status: 301, keepQuery: false }]);
    expect(compileRedirects(defineRedirects([{ from: "/a", to: "/b", status: 301, keepQuery: true }]), [])).toEqual([{ from: "/a", to: "/b", status: 301 }]);
    expect(() => defineRedirects([{ from: "/a", to: "/b", status: 301, keepQuery: "no" as never }])).toThrow("keepQuery is false or left out");
  });
});
