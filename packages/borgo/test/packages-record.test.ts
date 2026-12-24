import { describe, expect, test } from "bun:test";
import { accept, checkHeadTag, checkPackageCsp, cspLiteral, definePackage, definePackages, headTagHtml, inRange, resolveHead, settingsPrefix, tablePrefix, unacceptedCsp } from "../src/packages";

const base = { name: "cms", borgo: "^2.0.0" } as const;
const code = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return String((error as { code?: string }).code) + " " + (error as Error).message;
  }
  return "no error";
};

describe("inRange", () => {
  test("the ranges npm writes", () => {
    expect(inRange("2.0.0", "^2.0.0")).toBe(true);
    expect(inRange("2.3.1", "^2.0.0")).toBe(true);
    expect(inRange("3.0.0", "^2.0.0")).toBe(false);
    expect(inRange("1.7.0", "^2.0.0")).toBe(false);
    expect(inRange("2.1.5", "~2.1.0")).toBe(true);
    expect(inRange("2.2.0", "~2.1.0")).toBe(false);
    expect(inRange("2.4.0", ">=2.1.0 <3.0.0")).toBe(true);
    expect(inRange("3.0.0", ">=2.1.0 <3.0.0")).toBe(false);
    expect(inRange("1.7.0", "^1.5.0 || ^2.0.0")).toBe(true);
    expect(inRange("2.0.0", "2.x")).toBe(true);
    expect(inRange("2.0.0", "*")).toBe(true);
    expect(inRange("0.3.1", "^0.3.0")).toBe(true);
    expect(inRange("0.4.0", "^0.3.0")).toBe(false);
    expect(inRange("2.0.0-rc.1", "^2.0.0")).toBe(true);
  });
  test("what cannot be read is null, never true", () => {
    expect(inRange("2.0.0", "latest")).toBeNull();
    expect(inRange("2.0.0", "")).toBeNull();
    expect(inRange("two", "^2.0.0")).toBeNull();
  });
});

describe("definePackage", () => {
  test("a record with its two required fields", () => {
    expect(definePackage({ ...base }).name).toBe("cms");
  });
  test("a name is a namespace", () => {
    expect(code(() => definePackage({ name: "CMS", borgo: "^2.0.0" }))).toStartWith("BORGO_E8002");
    expect(code(() => definePackage({ name: "migrate", borgo: "^2.0.0" }))).toContain("keeps for itself");
    expect(settingsPrefix("my-cms")).toBe("MY_CMS_");
    expect(tablePrefix("my-cms")).toBe("my_cms_");
  });
  test("a range that cannot be read is refused where it is written", () => {
    expect(code(() => definePackage({ name: "cms", borgo: "latest" }))).toStartWith("BORGO_E8002");
  });
  test("a field that is not a package's is refused by name, with why", () => {
    expect(code(() => definePackage({ ...base, middleware: () => {} } as never))).toContain("adds no middleware");
    expect(code(() => definePackage({ ...base, transformHtml: () => {} } as never))).toContain("never sees or changes a response");
    expect(code(() => definePackage({ ...base, setup() {} } as never))).toContain("no setup function");
    expect(code(() => definePackage({ ...base, anything: 1 } as never))).toContain("the fields are");
  });
  test("pages are mounted under a static prefix that is not the app's root", () => {
    const dir = new URL("./pages", import.meta.url);
    expect(definePackage({ ...base, pages: { dir, mount: "/admin" } }).pages!.mount).toBe("/admin");
    for (const mount of ["/", "admin", "/admin/", "/[id]", "/a/../b", "/api/x", "/assets", "/_x"]) {
      expect(code(() => definePackage({ ...base, pages: { dir, mount } }))).toStartWith("BORGO_E8003");
    }
    expect(code(() => definePackage({ ...base, pages: { dir, mount: "/admin", layout: "none" as never } }))).toStartWith("BORGO_E8003");
  });
  test("settings carry the package's prefix and no function", () => {
    expect(definePackage({ ...base, settings: { CMS_MEDIA_DIR: { default: "media" } } }).settings).toBeDefined();
    expect(code(() => definePackage({ ...base, settings: { MEDIA_DIR: {} } }))).toStartWith("BORGO_E8004");
    expect(code(() => definePackage({ ...base, settings: { SESSION_SECRET: {} } }))).toStartWith("BORGO_E8004");
    expect(code(() => definePackage({ ...base, settings: { CMS_X: { validate: (raw: string) => raw } } }))).toContain("read by the Go half");
  });
  test("commands, panels, admin, content", () => {
    expect(code(() => definePackage({ ...base, commands: { Reindex: () => {} } }))).toStartWith("BORGO_E8010");
    expect(code(() => definePackage({ ...base, dev: { panels: [{ id: "other", title: "x", entry: "x.ts" }] } }))).toStartWith("BORGO_E8009");
    expect(definePackage({ ...base, dev: { panels: [{ id: "cms-drafts", title: "Drafts", entry: "x.ts" }] } })).toBeDefined();
    expect(code(() => definePackage({ ...base, admin: [{ label: "x", href: "https://evil.example" }] }))).toStartWith("BORGO_E8008");
    expect(code(() => definePackage({ ...base, content: { Posts: { dir: "/x" } } }))).toStartWith("BORGO_E8008");
  });
});

describe("a package's csp", () => {
  test("origins are named one by one", () => {
    expect(checkPackageCsp({ "script-src": ["https://plausible.io"], "img-src": ["https://img.example"] }, "csp")).toBeDefined();
    for (const bad of [
      { "script-src": ["*"] },
      { "script-src": ["https://*.example.com"] },
      { "script-src": ["https:"] },
      { "script-src": ["'unsafe-inline'"] },
      { "script-src": ["'unsafe-eval'"] },
      { "script-src": ["data:"] },
      { "connect-src": ["*"] },
      { "img-src": ["'none'"] },
      { "default-src": ["https://a.example"] },
      { "script-src": ["http://localhost:3000"] },
    ]) {
      expect(code(() => checkPackageCsp(bad, "csp"))).toStartWith("BORGO_E8005");
    }
  });
  test("what the app has not accepted, and the line to write", () => {
    const pkg = definePackage({ ...base, csp: { "script-src": ["https://a.example", "https://b.example"], "img-src": ["https://img.example"] } });
    expect(unacceptedCsp(pkg)).toEqual({ "script-src": ["https://a.example", "https://b.example"], "img-src": ["https://img.example"] });
    accept(pkg, { csp: { "script-src": ["https://a.example"], "img-src": ["https://img.example"] } });
    expect(unacceptedCsp(pkg)).toEqual({ "script-src": ["https://b.example"] });
    expect(cspLiteral(pkg.csp!)).toBe('{ "img-src": ["https://img.example"], "script-src": ["https://a.example", "https://b.example"] }');
    expect(code(() => accept({ name: "x", borgo: "*" }, {}))).toStartWith("BORGO_E8001");
    expect(code(() => accept(pkg, { csp: { "script-src": ["*"] } }))).toStartWith("BORGO_E8005");
  });
});

describe("a package's head", () => {
  test("a tag is data: a script by its src, a link, a meta", () => {
    const tag = checkHeadTag({ tag: "script", src: "https://plausible.io/js/script.js", defer: true, data: { domain: 'a"b'.replace('"', "") } }, "head");
    expect(headTagHtml(tag, "analytics")).toBe('<script src="https://plausible.io/js/script.js" defer data-domain="ab" data-borgo-package="analytics"></script>');
    expect(headTagHtml(checkHeadTag({ tag: "link", rel: "preconnect", href: "https://plausible.io" }, "head"), "a")).toBe('<link rel="preconnect" href="https://plausible.io" data-borgo-package="a">');
    expect(headTagHtml(checkHeadTag({ tag: "meta", name: "generator", content: "cms 1 & 2" }, "head"), "a")).toBe('<meta name="generator" content="cms 1 &amp; 2" data-borgo-package="a">');
  });
  test("no inline code, no handler, no address that runs", () => {
    for (const bad of [
      { tag: "script", children: "alert(1)" },
      { tag: "script", src: "/a.js", innerHTML: "x" },
      { tag: "script", src: "javascript:alert(1)" },
      { tag: "script", src: "data:text/javascript,alert(1)" },
      { tag: "script", src: "//evil.example/a.js" },
      { tag: "script", src: "http://evil.example/a.js" },
      { tag: "script", src: "/a.js", onload: "x()" },
      { tag: "script", src: "/a.js", type: "text/template" },
      { tag: "script", src: "/a.js", data: { x: '"><script>' } },
      { tag: "script", src: "/a.js", data: { "borgo-head": "1" } },
      { tag: "link", rel: "import", href: "/a" },
      { tag: "link", rel: "stylesheet", href: "/a.css", onerror: "x" },
      { tag: "meta", "http-equiv": "refresh", content: "0;url=https://evil.example" },
      { tag: "meta", name: "referrer", content: "unsafe-url" },
      { tag: "meta", name: "x", content: '"><script>' },
      { tag: "style", children: "body{}" },
      { tag: "base", href: "https://evil.example" },
      { tag: "iframe", src: "/x" },
      "<script>alert(1)</script>",
    ]) {
      expect(code(() => checkHeadTag(bad, "head"))).toStartWith("BORGO_E8006");
    }
  });
  test("an address of another origin is one the package's csp names", () => {
    const tags = () => [{ tag: "script" as const, src: "https://plausible.io/js/script.js" }];
    expect(code(() => resolveHead(definePackage({ ...base, head: tags }), { dev: false }))).toContain('csp: { "script-src": ["https://plausible.io"] }');
    expect(resolveHead(definePackage({ ...base, head: tags, csp: { "script-src": ["https://plausible.io"] } }), { dev: false })).toHaveLength(1);
    expect(code(() => resolveHead(definePackage({ ...base, head: (async () => []) as never }), { dev: false }))).toContain("returned a promise");
    expect(code(() => resolveHead(definePackage({ ...base, head: () => "<script>" as never }), { dev: false }))).toStartWith("BORGO_E8006");
  });
});

describe("definePackages", () => {
  test("a list, in its order, of packages named once", () => {
    const a = definePackage({ name: "a", borgo: "*" });
    const b = definePackage({ name: "b", borgo: "*" });
    expect(definePackages([b, a]).map((p) => p.name)).toEqual(["b", "a"]);
    expect(code(() => definePackages([a, definePackage({ name: "a", borgo: "*" })]))).toContain('two packages are named "a"');
    expect(code(() => definePackages([{ name: "raw", borgo: "*" }]))).toStartWith("BORGO_E8001");
    expect(code(() => definePackages([(() => a) as never]))).toContain("call it");
  });
  test("no mount inside another's", () => {
    const dir = "pages";
    const a = definePackage({ name: "a", borgo: "*", pages: { dir, mount: "/admin" } });
    const b = definePackage({ name: "b", borgo: "*", pages: { dir, mount: "/admin/media" } });
    const c = definePackage({ name: "c", borgo: "*", pages: { dir, mount: "/administration" } });
    expect(code(() => definePackages([a, b]))).toStartWith("BORGO_E8003");
    expect(definePackages([a, c])).toHaveLength(2);
  });
});
