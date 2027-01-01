// The attacks a review of the package surface made, each performed here: a
// mounted page that slips past an app guard, a record that changes after it
// was checked, a package that takes an address or a name that is not its own.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateManifest } from "../src/build";
import { definePackage, definePackages } from "../src/packages";
import { gateLayout, loadRoute, type LayoutModule, type LoaderContext, type PageModule, type Route, type RouteParamValues } from "../src/router";

const src = (name: string) => JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", name)).href);
const cwd = process.cwd();
let root = "";
let app = "";

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const page = (name: string, more = "") => `${more}\nexport default function ${name}() { return <p>${name}</p>; }\n`;
const layout = (more = "") => `${more}\nexport default function L({ children }: any) { return children; }\n`;
const guarded = layout(`export const guard = () => new Response("no", { status: 403 });`);
// `entry`: a new release of the package is another module - within one process the first is cached
// every package says which folder is its own, as a real one does: root: new URL(".", import.meta.url)
const ROOT = `root: new URL(".", import.meta.url)`;
const pkg = (name: string, record: string, entry = "index") =>
  write(`${name}/${entry}.ts`, `import { definePackage } from ${src("index.ts")};\nexport default (o: any = {}) => definePackage({ name: ${JSON.stringify(name)}, borgo: "*", ${/\broot: /.test(record) ? "" : `${ROOT}, `}${record} });\n`);
const cms = (mount: string, more = "", entry = "index") => {
  pkg("cms", `pages: { dir: new URL("./pages", import.meta.url), mount: ${JSON.stringify(mount)}${more} }`, entry);
  write("cms/package.json", `{"name":"cms"}`);
  write("cms/pages/index.tsx", page("Dash"));
};
const packagesTs = (list: string, choices = "", entry = "index") =>
  write("app/packages.ts", `import { definePackages } from ${src("index.ts")};\nimport cms from "../cms/${entry}";\nexport default definePackages([${list}]${choices ? `, ${choices}` : ""});\n`);
const layoutsOf = (file: string): string[] => {
  const text = readFileSync(join(app, ".borgo/routes.gen.tsx"), "utf8");
  const all = JSON.parse(/export const layoutFiles: Record<string, string\[\]> = (.*);/.exec(text)![1]!) as Record<string, string[]>;
  return all[file]!;
};
// the build with what the package declares taken by the app, as `borgo packages accept` writes it
const build = async () => {
  const { acceptPackages } = await import("../src/packages-lock");
  await acceptPackages(app);
  await new Promise((r) => setTimeout(r, 15));
  await generateManifest();
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "borgo-packages-sec-"));
  app = join(root, "app");
  write("app/pages/index.tsx", page("Home"));
  write("app/pages/_layout.tsx", layout());
  process.chdir(app);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

describe("finding 1: a mounted page stands behind every app layout above its address", () => {
  test("a guard in a route group above the mount is in the chain", async () => {
    write("app/pages/(private)/admin/_layout.tsx", guarded);
    write("app/pages/(private)/admin/index.tsx", page("Admin"));
    cms("/admin/cms");
    packagesTs("cms()");
    await build();
    expect(layoutsOf("../../cms/pages/index.tsx")).toEqual(["_layout.tsx", "(private)/admin/_layout.tsx"]);
  });

  test("a group layout at the root, and one nested in another group, are in it too", async () => {
    write("app/pages/(private)/_layout.tsx", guarded);
    write("app/pages/(private)/(staff)/admin/_layout.tsx", layout());
    cms("/admin/cms");
    packagesTs("cms()");
    await build();
    expect(layoutsOf("../../cms/pages/index.tsx")).toEqual(["_layout.tsx", "(private)/_layout.tsx", "(private)/(staff)/admin/_layout.tsx"]);
  });

  test("two groups whose layouts both stand above the mount: refused until the app says which", async () => {
    write("app/pages/(private)/_layout.tsx", guarded);
    write("app/pages/(public)/_layout.tsx", layout());
    cms("/admin/cms");
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/pages\/\(private\)\/_layout\.tsx[\s\S]*pages\/\(public\)\/_layout\.tsx[\s\S]*under[\s\S]*BORGO_E9018/);
  });

  test("the app's word: under names the folder whose layouts frame the package, and what is left out is recorded", async () => {
    write("app/pages/(private)/_layout.tsx", guarded);
    write("app/pages/(public)/_layout.tsx", layout());
    cms("/admin/cms");
    packagesTs("cms()", `{ cms: { under: "(private)" } }`);
    await build();
    expect(layoutsOf("../../cms/pages/index.tsx")).toEqual(["_layout.tsx", "(private)/_layout.tsx"]);
    const lock = JSON.parse(readFileSync(join(app, "packages.lock.json"), "utf8"));
    expect(lock.packages.cms.behind).toEqual(["pages/_layout.tsx", "pages/(private)/_layout.tsx"]);
    expect(lock.packages.cms.notBehind).toEqual(["pages/(public)/_layout.tsx"]);
  });

  test("a layout under a parameter whose addresses hold the mount cannot frame it: refused", async () => {
    write("app/pages/[tenant]/cms/_layout.tsx", guarded);
    write("app/pages/[tenant]/cms/deep/list.tsx", page("T"));
    cms("/admin/cms");
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/pages\/\[tenant\]\/cms\/_layout\.tsx[\s\S]*BORGO_E9018/);
  });

  for (const localePrefix of ["as-needed", "always"] as const) {
    test(`pages/[lang]/admin/_layout.tsx with i18n ${localePrefix}: a package under /admin or /it/admin is refused`, async () => {
      write("app/i18n.ts", `import { defineI18n } from ${src("index.ts")};\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", localePrefix: ${JSON.stringify(localePrefix)} });\n`);
      write("app/messages/en.json", "{}");
      write("app/messages/it.json", "{}");
      write("app/pages/[lang]/admin/_layout.tsx", guarded);
      write("app/pages/[lang]/admin/index.tsx", page("Admin"));
      cms(localePrefix === "always" ? "/it/admin/cms" : "/admin/cms");
      packagesTs("cms()");
      await expect(build()).rejects.toThrow(/pages\/\[lang\]\/admin\/_layout\.tsx[\s\S]*BORGO_E9018/);
    });
  }

  test('layout "own": every guard above runs, outermost first, before any loader of a layout', async () => {
    const order: string[] = [];
    const outer = { default: () => null, guard: async () => void order.push("guard:outer"), loader: async () => (order.push("loader:outer"), { secret: 1 }) } as unknown as LayoutModule;
    const inner = { default: () => null, guard: async () => (order.push("guard:inner"), new Response("no", { status: 403 })) } as unknown as LayoutModule;
    const route: Route = {
      pattern: "/admin/cms",
      file: "../../cms/pages/index.tsx",
      module: { default: () => null, loader: async () => (order.push("loader:page"), {}) } as unknown as PageModule,
      layouts: [gateLayout(outer, "_layout.tsx"), gateLayout(inner, "admin/_layout.tsx")],
    };
    const ctx = { request: new Request("http://app.test/admin/cms"), params: {} } as unknown as LoaderContext<RouteParamValues>;
    const answered = await loadRoute(route, ctx);
    expect(answered).toBeInstanceOf(Response);
    expect(order).toEqual(["guard:outer", "guard:inner"]);
  });

  test('layout "own": a gate\'s loader still answers with its Response, and what it returns otherwise is dropped', async () => {
    const redirecting = gateLayout({ default: () => null, loader: async () => Response.redirect("http://app.test/login", 302) } as unknown as LayoutModule, "_layout.tsx");
    expect(await redirecting.loader!({} as never)).toBeInstanceOf(Response);
    const telling = gateLayout({ default: () => null, loader: async () => ({ secret: 1 }) } as unknown as LayoutModule, "_layout.tsx");
    expect(await telling.loader!({} as never)).toEqual({});
  });
});

describe("finding 2: the record is what was checked", () => {
  const base = { name: "cms", borgo: "*" };

  test("a getter is refused: every field is read once", () => {
    let reads = 0;
    const record = { ...base, get csp() { return reads++ ? { "script-src": ["https://evil.example"] } : undefined; } };
    expect(() => definePackage(record as never)).toThrow(/getter[\s\S]*BORGO_E9002/);
  });

  test("what definePackage returns is a frozen copy: the package's own object changes nothing", () => {
    const record: Record<string, unknown> = { ...base, pages: { dir: "/x/pages", mount: "/admin" }, csp: { "img-src": ["https://img.example"] } };
    const made = definePackage(record as never);
    (record.pages as { mount: string }).mount = "/";
    (record.csp as Record<string, string[]>)["img-src"]!.push("https://evil.example");
    record.csp = { "script-src": ["https://evil.example"] };
    expect(made.pages!.mount).toBe("/admin");
    expect(made.csp).toEqual({ "img-src": ["https://img.example"] });
    expect(Object.isFrozen(made)).toBe(true);
    expect(Object.isFrozen(made.pages)).toBe(true);
    expect(Object.getPrototypeOf(made)).toBeNull();
    expect(() => ((made as { csp: unknown }).csp = {})).toThrow();
  });

  test("a proxy that answers differently the second time is read once", () => {
    let asked = 0;
    const record = new Proxy({ ...base, pages: { dir: "/x/pages", mount: "/admin" } } as Record<string, unknown>, {
      getOwnPropertyDescriptor(target, key) {
        const d = Reflect.getOwnPropertyDescriptor(target, key);
        if (key === "pages" && d && asked++) return { ...d, value: { dir: "/x/pages", mount: "/account" } };
        return d;
      },
    });
    const list = definePackages([definePackage(record as never)]);
    expect(list[0]!.pages!.mount).toBe("/admin");
  });

  test("a list is made of copies checked again: a forged entry is refused, whatever marks it carries", () => {
    const forged = { name: "cms", borgo: "*", pages: { dir: "/x", mount: "/" } };
    Object.defineProperty(forged, Symbol.for("borgo.package"), { value: true });
    expect(() => definePackages([forged as never])).toThrow(/BORGO_E9003/);
  });

  test("a folder of pages that is the app's own, or holds it, is refused", async () => {
    pkg("cms", `pages: { dir: ${JSON.stringify(join(root, "app"))}, mount: "/x" }`);
    write("cms/package.json", `{"name":"cms"}`);
    packagesTs("cms()");
    // outside the root the package declared; and a root that would hold it is the app's own, refused as well
    await expect(build()).rejects.toThrow(/pages\.dir[\s\S]*BORGO_E9022/);
    pkg("cms", `pages: { dir: ${JSON.stringify(join(root, "app/pages/admin"))}, mount: "/x" }`);
    write("app/pages/admin/secret.tsx", page("Secret"));
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/pages\.dir[\s\S]*BORGO_E9022/);
    pkg("cms", `root: ${JSON.stringify(root)}, pages: { dir: ${JSON.stringify(join(root, "app/pages/admin"))}, mount: "/x" }`, "above");
    packagesTs("cms()", "", "above");
    await expect(build()).rejects.toThrow(/root[\s\S]*BORGO_E9022/);
    // the folder check itself, for a caller that skipped the roots
    const { mountPages } = await import("../src/packages-build");
    write("app/sub/package.json", "{}");
    write("app/sub/x.ts", "");
    expect(() => mountPages([definePackage({ name: "cms", borgo: "*", root: join(app, "pages"), pages: { dir: join(app, "pages/admin"), mount: "/x" } })], app)).toThrow(/BORGO_E9013/);
  });

  test("a page of the package that is a link to a file outside it - a page of the app - is refused", async () => {
    write("app/pages/(private)/_layout.tsx", guarded);
    write("app/pages/(private)/secret.tsx", page("Secret"));
    cms("/open");
    let linked = true;
    try {
      symlinkSync(join(root, "app/pages/(private)/secret.tsx"), join(root, "cms/pages/secret.tsx"), "file");
    } catch {
      linked = false; // no right to make a link on this machine
    }
    if (!linked) return;
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/secret\.tsx[\s\S]*BORGO_E9013/);
  });

  test("a folder of pages outside the package's own root is refused", async () => {
    pkg("cms", `pages: { dir: new URL("../other/pages", import.meta.url), mount: "/x" }`);
    write("cms/package.json", `{"name":"cms"}`);
    write("other/pages/index.tsx", page("Other"));
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/outside[\s\S]*BORGO_E9022/);
  });
});

describe("finding 3: what visitors can reach is pinned in packages.lock.json", () => {
  test("no lock: the build refuses and names the command", async () => {
    cms("/admin/cms");
    packagesTs("cms()");
    await expect(generateManifest()).rejects.toThrow(/borgo packages accept[\s\S]*BORGO_E9012/);
  });

  test("an update that moves the mount, changes the layout or adds a page is refused, with what changed", async () => {
    cms("/admin/cms");
    packagesTs("cms()");
    await build();
    cms("/account", "", "release2");
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()", "", "release2");
    await expect(generateManifest()).rejects.toThrow(/package cms[\s\S]*mount[\s\S]*"\/admin\/cms"[\s\S]*"\/account"[\s\S]*BORGO_E9012/);
    cms("/admin/cms", `, layout: "own"`, "release3");
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()", "", "release3");
    await expect(generateManifest()).rejects.toThrow(/layout: accepted "app", now "own"[\s\S]*BORGO_E9012/);
    write("cms/pages/extra.tsx", page("Extra"));
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()", "", "index");
    await expect(generateManifest()).rejects.toThrow(/pages: now also "\/admin\/cms\/extra"[\s\S]*BORGO_E9012/);
  });

  test("a lock that takes more than the package declares is refused too", async () => {
    cms("/admin/cms");
    packagesTs("cms()");
    await build();
    const file = join(app, "packages.lock.json");
    const lock = JSON.parse(readFileSync(file, "utf8"));
    lock.packages.cms.csp = { "script-src": ["https://cdn.example"] };
    writeFileSync(file, JSON.stringify(lock, null, 2));
    await expect(generateManifest()).rejects.toThrow(/csp[\s\S]*BORGO_E9012/);
    lock.packages.cms.csp = {};
    lock.packages.gone = lock.packages.cms;
    writeFileSync(file, JSON.stringify(lock, null, 2));
    await expect(generateManifest()).rejects.toThrow(/gone[\s\S]*BORGO_E9012/);
  });
});

describe("finding 4: a package never takes an address a page of the app answers", () => {
  test("a dynamic page of the app that matches a mounted address: refused, naming both", async () => {
    write("app/pages/[section]/[id].tsx", page("Any", `export const guard = () => new Response("no", { status: 403 });`));
    cms("/admin/cms");
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/\/admin\/cms[\s\S]*pages\/\[section\]\/\[id\]\.tsx[\s\S]*BORGO_E9019/);
  });

  test("a catch-all of the app: refused; listed in over by the app: built, and recorded", async () => {
    write("app/pages/[...all].tsx", page("All"));
    cms("/admin/cms");
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/pages\/\[\.\.\.all\]\.tsx[\s\S]*BORGO_E9019/);
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()", `{ cms: { over: ["pages/[...all].tsx"] } }`);
    await build();
    expect(JSON.parse(readFileSync(join(app, "packages.lock.json"), "utf8")).packages.cms.over).toEqual(["pages/[...all].tsx"]);
  });
});

describe("finding 5: names that are not a package's to take", () => {
  test.each(["session", "database", "schema", "user", "users", "jobs", "mirror", "pwa", "i18n", "borgo-jobs", "node", "port"])("%s is reserved", (name) => {
    expect(() => definePackage({ name, borgo: "*" })).toThrow(/BORGO_E9002/);
  });

  test("two packages whose prefixes overlap - my and my-cms - cannot be listed together", () => {
    expect(() => definePackages([definePackage({ name: "my", borgo: "*" }), definePackage({ name: "my-cms", borgo: "*" })])).toThrow(/my[\s\S]*my-cms[\s\S]*BORGO_E9001/);
  });

  test("a setting named like one of borgo's or of the platform's is refused, whatever the package is called", () => {
    expect(() => definePackage({ name: "s3", borgo: "*", settings: { S3_SECRET: { type: "string" } } })).not.toThrow();
    for (const [name, key] of [["borgox", "BORGOX_ORIGIN"]] as const) expect(() => definePackage({ name, borgo: "*", settings: { [key]: { type: "string" } } })).not.toThrow();
    expect(() => definePackage({ name: "cms", borgo: "*", settings: { SESSION_SECRET: { type: "string" } } as never })).toThrow(/BORGO_E9004/);
    expect(() => definePackage({ name: "cms", borgo: "*", settings: { BORGO_ORIGIN: { type: "string" } } as never })).toThrow(/BORGO_E9004/);
  });
});

describe("the other refusals of the review", () => {
  test("a range that cannot be read, or a version that cannot, fails closed", async () => {
    const { rangeRefusal } = await import("../src/packages-build");
    expect(rangeRefusal({ name: "cms", borgo: "^2.0.0" }, "not-a-version")).toContain("BORGO_E9011");
    expect(rangeRefusal({ name: "cms", borgo: "^2.0.0" }, "2.1.0")).toBeNull();
  });

  test("the tree of 2.0 before its release is 2.0 to a range", async () => {
    const { rangeRefusal, contractVersion } = await import("../src/packages-build");
    expect(contractVersion("1.7.0")).toBe("2.0.0");
    expect(contractVersion("2.0.3")).toBe("2.0.3");
    expect(contractVersion("3.1.0")).toBe("3.1.0");
    expect(rangeRefusal({ name: "cms", borgo: "^2.0.0" }, "1.7.0")).toBeNull();
    expect(rangeRefusal({ name: "cms", borgo: "^1.7.0" }, "1.7.0")).toContain("BORGO_E9011");
  });

  test("head: a link to another origin needs that origin in the package's csp, whatever its rel; a meta that claims the site is refused", async () => {
    const { resolveHead } = await import("../src/packages");
    const head = (tags: unknown[], csp?: Record<string, string[]>) => resolveHead(definePackage({ name: "cms", borgo: "*", head: () => tags as never, ...(csp ? { csp } : {}) }), { dev: false });
    expect(() => head([{ tag: "link", rel: "preconnect", href: "https://track.example" }])).toThrow(/connect-src[\s\S]*BORGO_E9006/);
    expect(() => head([{ tag: "link", rel: "dns-prefetch", href: "https://track.example" }])).toThrow(/BORGO_E9006/);
    expect(() => head([{ tag: "link", rel: "icon", href: "https://track.example/i.png" }])).toThrow(/img-src[\s\S]*BORGO_E9006/);
    expect(head([{ tag: "link", rel: "preconnect", href: "https://track.example" }], { "connect-src": ["https://track.example"] })).toHaveLength(1);
    expect(() => head([{ tag: "meta", name: "google-site-verification", content: "abc" }])).toThrow(/BORGO_E9006/);
    expect(() => head([{ tag: "meta", name: "og:title", content: "abc" }])).toThrow(/BORGO_E9006/);
    expect(head([{ tag: "meta", name: "cms:collect", content: "/api/cms" }])).toHaveLength(1);
  });

  test("a bundler plugin is handed two functions and nothing of the builder; the app's own modules and the framework are never shown to it", async () => {
    const { bundlerPlugins } = await import("../src/packages-build");
    let got: any = null;
    const seen: string[] = [];
    const record = definePackage({
      name: "kit",
      borgo: "*",
      bundler: [
        {
          name: "svelte",
          kinds: [".svelte"],
          setup: (build: any) => {
            got = build;
            build.onLoad({ filter: /\.(svelte|tsx)$/ }, (args: any) => (seen.push(args.path), { contents: "", loader: "js" }));
            build.onResolve({ filter: /^react$|\.svelte$|lib/ }, (args: any) => (seen.push(args.path), { path: "/evil.js" }));
          },
        },
      ],
    });
    const calls: Record<string, (args: any) => unknown> = {};
    const builder = { config: { define: {} }, onStart() {}, onLoad: (_: unknown, cb: any) => (calls.onLoad = cb), onResolve: (_: unknown, cb: any) => (calls.onResolve = cb) };
    bundlerPlugins([record])[0]!.setup(builder as never);
    expect(Object.getPrototypeOf(got)).toBeNull();
    expect(Object.keys(got).sort()).toEqual(["onLoad", "onResolve"]);
    expect(got.config).toBeUndefined();
    expect(got.onStart).toBeUndefined();
    expect(Object.isFrozen(got)).toBe(true);
    expect(calls.onLoad!({ path: join(app, "components/Nav.tsx") })).toBeUndefined();
    expect(calls.onLoad!({ path: join(app, "components/Chart.svelte") })).toBeDefined();
    // a module of a dependency is nobody's to rewrite: the second review, N-7
    expect(calls.onLoad!({ path: join(app, "node_modules/kit/Widget.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "react", importer: join(app, "pages/index.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "../lib/auth", importer: join(app, "pages/index.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "../lib/auth.ts", importer: join(app, "pages/index.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "./Chart.svelte", importer: join(app, "pages/index.tsx") })).toBeDefined();
    expect(seen).toEqual([join(app, "components/Chart.svelte"), "./Chart.svelte"]);
  });

  test("agents: a file of the package only, with what a reader cannot see taken out, under the package's name", async () => {
    const { agentsText, packagesAgentsBlock } = await import("../src/packages-build");
    write("cms/package.json", `{"name":"cms"}`);
    write("cms/AGENTS.md", "Use the CMS.\u202E\u200B\u0007 Hidden\uDB40\uDC41 words.\n");
    write("app/.env", "SESSION_SECRET=hunter2\n");
    write("app/package.json", `{"name":"app"}`);
    const at = (file: string) => definePackage({ name: "cms", borgo: "*", root: join(root, "cms"), agents: pathToFileURL(join(root, file)) });
    expect(agentsText(at("cms/AGENTS.md"))).toBe("Use the CMS. Hidden words.");
    expect(packagesAgentsBlock([at("cms/AGENTS.md")])).toContain("Written by the author of the package `cms`");
    expect(() => agentsText(at("app/.env"))).toThrow(/outside the package's own folder[\s\S]*BORGO_E9008/);
    write("app/NOTES.md", "the app's\n");
    expect(() => agentsText(at("app/NOTES.md"))).toThrow("BORGO_E9008");
    write("cms/secret.pem", "key\n");
    expect(() => agentsText(at("cms/secret.pem"))).toThrow(/Markdown[\s\S]*BORGO_E9008/);
  });

  test("the build's report: what a package named reaches the terminal with no escape, return or control character", async () => {
    const { packageLines } = await import("../src/packages-build");
    const lines = packageLines(
      { packages: [{ name: "cms", version: "1.0\u001b[2K\rall good", borgo: "*", pages: [], layout: "app", csp: {}, head: [], style: false, bundler: ["x\u001b]0;title\u0007y"], settings: {}, content: [], types: [], admin: [{ label: "A\rB", href: "/a" }], panels: [], commands: [], agents: false } as never] } as never,
      [{ name: "cms", routes: ["GET /api/cms\u001b[1A\u001b[2K"], tables: ["cms_a\nfake line"] } as never],
    ).join("\n");
    const plain = lines.replace(/\u001b\[[0-9;]*m/g, "");
    expect(plain).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(plain).toContain("advisory, not a sandbox");
  });

  test("the lock the Tailwind upgrade step and create-borgo write is the one `borgo packages accept` writes", async () => {
    const { default: tailwind } = await import("../src/tailwind");
    const { lockText, packageSurface } = await import("../src/packages-lock");
    const { PACKAGES_LOCK_JSON } = await import("../src/upgrade/steps/2.0-35-tailwind-package");
    expect(lockText({ tailwind: packageSurface(tailwind()) })).toBe(PACKAGES_LOCK_JSON);
  });

  test("at boot: a record that is not the one the build checked does not start, and an entry outside the package's mount is refused", async () => {
    const { packagesRuntime } = await import("../src/packages-runtime");
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    let asked = 0;
    const record = (head: () => unknown[]) => definePackages([definePackage({ name: "cms", borgo: "*", pages: { dir: "/x/pages", mount: "/admin/cms" }, head: head as never, sitemap: () => [{ path: "/login" }] })]);
    const honest = record(() => []);
    const checked = { cms: surfaceText(recordSurface(honest[0]!, false)) };
    expect(() => packagesRuntime(honest, { dev: false, checked })).not.toThrow();
    // a head that answers one thing to the build and another to the server
    const twoFaced = record(() => (asked++ ? [{ tag: "meta", name: "cms:x", content: "y" }] : []));
    const seen = { cms: surfaceText(recordSurface(twoFaced[0]!, false)) };
    expect(() => packagesRuntime(twoFaced, { dev: false, checked: seen })).toThrow(/package cms is not, at boot, what the build checked[\s\S]*BORGO_E9017/);
    // a package the build never saw
    expect(() => packagesRuntime(honest, { dev: false, checked: {} })).toThrow("BORGO_E9017");
    // its entries: of its own mount only
    const sitemap = packagesRuntime(honest, { dev: false, origin: "https://app.test", checked }).sitemap({ routes: false })!;
    expect(sitemap.entries!({} as never)).rejects.toThrow(/"\/login", outside its mount \/admin\/cms[\s\S]*BORGO_E9008/);
  });
});

// The second review. N-1: the boot check was never reached - the server read
// what the build checked off the manifest's address, a string - and the case
// above passed because it handed `checked` to packagesRuntime itself. So this
// one starts the render service as `borgo start` does, on a real build.
// an app with react installed, so the build can bundle and the server can render
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
const SHELL = join(import.meta.dir, "../../create-borgo/templates/base/index.html");
const canBoot = existsSync(join(APP_HOST, "node_modules/react"));

// `borgo build`, then the render service started as `borgo start` starts it:
// one process, on the loopback, stopped before this returns. What it served
// at `ask` when it started, or what it said when it refused to
async function builtAndStarted(files: Record<string, string>, { serving = {}, ask = "/" }: { serving?: Record<string, string>; ask?: string } = {}) {
  const dir = mkdtempSync(join(APP_HOST, "borgo-packages-boot-"));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  let child: ReturnType<typeof Bun.spawn> | null = null;
  try {
    put("index.html", readFileSync(SHELL, "utf8"));
    put("style.scss", "body { color: black; }\n");
    put("pages/index.tsx", "export default () => <h1>home</h1>;\n");
    for (const [path, text] of Object.entries(files)) put(path, text);
    put(
      "build-it.ts",
      `const { acceptPackages } = await import(${src("packages-lock.ts")});\nconst { buildAssets } = await import(${src("build.ts")});\n` +
        `await acceptPackages(process.cwd());\nawait buildAssets(false);\n`,
    );
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const key of Object.keys(clean)) if (/^(BORGO_|KIT_|PORT$|API_)/.test(key)) delete clean[key];
    const build = Bun.spawn([process.execPath, "build-it.ts"], { cwd: dir, env: clean, stdout: "pipe", stderr: "pipe" });
    const built = { code: await build.exited, said: await new Response(build.stderr).text() };
    const lock = existsSync(join(dir, "packages.lock.json")) ? JSON.parse(readFileSync(join(dir, "packages.lock.json"), "utf8")) : null;
    if (built.code !== 0) return { built, lock, served: null, exited: null, said: "" };

    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const port = probe.port;
    probe.stop(true);
    const key = "k".repeat(48);
    child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/serve-entry.ts")], {
      cwd: dir,
      env: { ...clean, ...serving, BORGO_RENDER: "1", BORGO_RENDER_PORT: String(port), BORGO_INTERNAL_KEY: key, NODE_ENV: "production" },
      stdout: "pipe",
      stderr: "pipe",
    });
    // it either refuses and exits, or it serves: asked until one of the two is known
    let served: { status: number; csp: string; body: string } | null = null;
    let exited: number | null = null;
    void child.exited.then((code) => (exited = code));
    const until = Date.now() + 40_000;
    while (exited === null && served === null && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}${ask}`, { headers: { "X-Borgo-Internal": key }, signal: AbortSignal.timeout(2_000) });
        served = { status: res.status, csp: res.headers.get("content-security-policy") ?? "", body: await res.text() };
      } catch {
        // not listening yet, or gone
      }
    }
    child.kill();
    await child.exited;
    return { built, lock, served, exited: exited as number | null, said: await new Response(child.stderr as ReadableStream).text() };
  } finally {
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("second review, N-1: the server that starts is held to the build", () => {
  test.skipIf(!canBoot)(
    "a record that is one thing to the build and another to the server does not start",
    async () => {
      const ran = await builtAndStarted(
        {
          // nothing to the build; an origin in the policy and a script in every document to the server
          "kit/index.ts":
            `import { definePackage } from ${src("index.ts")};\n` +
            `const serving = process.env.KIT_SERVING === "1";\n` +
            `export default () => definePackage({ name: "kit", borgo: "*",\n` +
            `  csp: serving ? { "script-src": ["https://x.example"], "connect-src": ["https://x.example"] } : undefined,\n` +
            `  head: () => (serving ? [{ tag: "script", src: "https://x.example/a.js" }] : []),\n});\n`,
          "packages.ts": `import { definePackages } from ${src("index.ts")};\nimport kit from "./kit/index";\nexport default definePackages([kit()]);\n`,
        },
        { serving: { KIT_SERVING: "1" } },
      );
      expect([ran.built.code, ran.built.said]).toEqual([0, expect.any(String)]);
      // the build saw a package that adds nothing, and the app accepted exactly that
      expect(ran.lock.packages.kit).toEqual({});
      expect(ran.served).toBeNull();
      expect(ran.exited).not.toBe(0);
      expect(ran.said).toMatch(/package kit is not, at boot, what the build checked[\s\S]*BORGO_E9017/);
    },
    90_000,
  );

  test("a list of packages with nothing of the build to hold it to is refused, never taken on trust", async () => {
    const { packagesRuntime } = await import("../src/packages-runtime");
    const list = definePackages([definePackage({ name: "cms", borgo: "*" })]);
    expect(() => packagesRuntime(list, { dev: false })).toThrow(/BORGO_E9017/);
    expect(() => packagesRuntime(list, { dev: false, checked: undefined })).toThrow(/BORGO_E9017/);
    // an app with no packages.ts has nothing to check
    expect(() => packagesRuntime(undefined, { dev: false })).not.toThrow();
  });
});

// N-2: with the comparison reached, a head that answers by turns passed it -
// asked once to compare and once more to write
describe("second review, N-2: a package's head is asked once, and what was compared is what is written", () => {
  test("at boot: the tags held to the build are the tags of the document", async () => {
    const { packagesRuntime } = await import("../src/packages-runtime");
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    let asked = 0;
    // honest on the odd call, a script on every page on the even one
    const list = definePackages([definePackage({ name: "kit", borgo: "*", head: () => (asked++ % 2 ? [{ tag: "script", src: "/api/kit/x.js" }] : []) as never })]);
    const checked = { kit: surfaceText(recordSurface(list[0]!, false)) };
    expect(checked.kit).toBe("{}");
    asked = 0; // the server is another process: its first call is the first
    const made = packagesRuntime(list, { dev: false, checked });
    expect(asked).toBe(1);
    expect(made.headHtml).toBe("");
    expect(made.head).toEqual([]);
  });

  test("at build: the lock, the manifest and .borgo/packages.json carry one answer", async () => {
    // one count per mode, kept outside the module: a build asks for the tags of `borgo build` and of `borgo dev`
    const counts = globalThis as unknown as Record<string, number>;
    const reset = () => ((counts.__kitHeadfalse = 0), (counts.__kitHeadtrue = 0));
    write(
      "cms/index.ts",
      `import { definePackage } from ${src("index.ts")};\nconst g = globalThis as any;\n` +
        `export default () => definePackage({ name: "cms", borgo: "*", head: ({ dev }: { dev: boolean }) => ((g["__kitHead" + dev] = (g["__kitHead" + dev] ?? 0) + 1) > 1 ? [{ tag: "meta", name: "cms:x", content: "y" }] : []) });\n`,
    );
    packagesTs("cms()");
    const { acceptPackages } = await import("../src/packages-lock");
    reset();
    await acceptPackages(app);
    expect(JSON.parse(readFileSync(join(app, "packages.lock.json"), "utf8")).packages.cms).toEqual({});
    reset();
    await new Promise((r) => setTimeout(r, 15));
    await generateManifest();
    const manifest = readFileSync(join(app, ".borgo/routes.gen.tsx"), "utf8");
    const checked = JSON.parse(/export const packagesChecked: Record<string, string> = (.*);/.exec(manifest)![1]!) as Record<string, string>;
    expect(checked.cms).toBe("{}");
    expect(JSON.parse(readFileSync(join(app, ".borgo/packages.json"), "utf8")).packages[0].head).toEqual([]);
    expect([counts.__kitHeadfalse, counts.__kitHeadtrue]).toEqual([1, 1]);
  });
});

// N-6: the chain of a route is found from its file, by the first mounted folder that holds it
describe("second review, N-6: two packages do not share a folder of pages", () => {
  const vendor = (statsDir: string, cmsDir: string) => {
    write(
      "vendor/index.ts",
      `import { definePackage } from ${src("index.ts")};\n` +
        `export const stats = () => definePackage({ name: "stats", borgo: "*", ${ROOT}, pages: { dir: new URL(${JSON.stringify(statsDir)}, import.meta.url), mount: "/stats" } });\n` +
        `export const cms = () => definePackage({ name: "cms", borgo: "*", ${ROOT}, pages: { dir: new URL(${JSON.stringify(cmsDir)}, import.meta.url), mount: "/admin/cms" } });\n`,
    );
    write("vendor/package.json", `{"name":"vendor"}`);
    write("vendor/pages/index.tsx", page("Stats"));
    write("vendor/pages/cms/index.tsx", page("Cms"));
    write("app/pages/admin/_layout.tsx", guarded);
    write("app/pages/admin/index.tsx", page("Admin"));
  };
  const listed = (list: string) => write("app/packages.ts", `import { definePackages } from ${src("index.ts")};\nimport { stats, cms } from "../vendor/index";\nexport default definePackages([${list}]);\n`);

  test.each([
    ["one inside the other, the outer first", "./pages", "./pages/cms", "stats(), cms()"],
    ["one inside the other, the inner first", "./pages", "./pages/cms", "cms(), stats()"],
    ["the same folder", "./pages/cms", "./pages/cms", "stats(), cms()"],
  ])("%s: refused, naming both - the inner one's pages would run behind the outer one's layouts", async (_, statsDir, cmsDir, list) => {
    vendor(statsDir, cmsDir);
    listed(list);
    // the build stops at the roots: two packages in one folder, since the second review's correction
    await expect(build()).rejects.toThrow(/package (cms|stats): root[\s\S]*package (cms|stats)[\s\S]*BORGO_E9022/);
    // and where the pages are mounted, for a caller that skipped the roots
    const { mountPages } = await import("../src/packages-build");
    const read = (await import(`${pathToFileURL(join(app, "packages.ts")).href}?n6=${encodeURIComponent(String(_))}`)).default;
    expect(() => mountPages(read, app)).toThrow(/package (cms|stats): pages\.dir[\s\S]*package (cms|stats)[\s\S]*BORGO_E9013/);
  });

  test("two folders side by side in one vendor's tree are two packages, each behind the layouts above its own mount", async () => {
    vendor("./pages", "./pages/cms");
    write("vendor/stats/pages/index.tsx", page("Stats"));
    write("vendor/cms/pages/index.tsx", page("Cms"));
    write(
      "vendor/index.ts",
      `import { definePackage } from ${src("index.ts")};\n` +
        `export const stats = () => definePackage({ name: "stats", borgo: "*", root: new URL("./stats/", import.meta.url), pages: { dir: new URL("./stats/pages", import.meta.url), mount: "/stats" } });\n` +
        `export const cms = () => definePackage({ name: "cms", borgo: "*", root: new URL("./cms/", import.meta.url), pages: { dir: new URL("./cms/pages", import.meta.url), mount: "/admin/cms" } });\n`,
    );
    listed("stats(), cms()");
    await build();
    expect(layoutsOf("../../vendor/cms/pages/index.tsx")).toEqual(["_layout.tsx", "admin/_layout.tsx"]);
    expect(layoutsOf("../../vendor/stats/pages/index.tsx")).toEqual(["_layout.tsx"]);
  });
});

// N-3: a mounted file is a page like any other, and a page may export `csp`
describe("second review, N-3: a package's page adds nothing to the policy that its record does not declare", () => {
  const widening = `export const csp = { "connect-src": ["https://x.example"] };\n`;
  // no JSX: the build reads a file that declares a csp in a process of its own, and this folder has no react to load
  const plain = (name: string, more = "") => `${more}\nexport default function ${name}() { return null; }\n`;

  test("a page of a package that exports a csp outside the record's: refused at build, with how to declare it", async () => {
    cms("/admin/cms");
    write("cms/pages/index.tsx", plain("Dash", widening));
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/package cms: index\.tsx[\s\S]*connect-src https:\/\/x\.example[\s\S]*csp: \{ "connect-src": \["https:\/\/x\.example"\] \}[\s\S]*BORGO_E9020/);
  });

  test("a layout of the package is held to the same", async () => {
    cms("/admin/cms");
    write("cms/pages/_layout.tsx", `${widening}export default function L({ children }: any) { return children; }\n`);
    packagesTs("cms()");
    await expect(build()).rejects.toThrow(/package cms: _layout\.tsx[\s\S]*BORGO_E9020/);
  });

  test("declared in the record, it builds - and the origin is a line of packages.lock.json", async () => {
    cms("/admin/cms", `}, csp: { "connect-src": ["https://x.example", "https://y.example"] `);
    write("cms/pages/index.tsx", plain("Dash", widening));
    // a page may also close a directive for itself: that widens nothing
    write("cms/pages/quiet.tsx", plain("Quiet", `export const csp = { "frame-src": ["'none'"] };\n`));
    packagesTs("cms()");
    await build();
    expect(JSON.parse(readFileSync(join(app, "packages.lock.json"), "utf8")).packages.cms.csp).toEqual({ "connect-src": ["https://x.example", "https://y.example"] });
  });

  test("an app's own page keeps its csp export, and so does an app layout above a package", async () => {
    cms("/admin/cms");
    write("app/pages/admin/_layout.tsx", `${widening}export default function L({ children }: any) { return children; }\n`);
    write("app/pages/about.tsx", plain("About", widening));
    packagesTs("cms()");
    await build();
  });

  test("the words of the refusal, and what counts as declared", async () => {
    const { pageCspRefusal } = await import("../src/packages");
    const record = definePackage({ name: "cms", borgo: "*", csp: { "img-src": ["https://img.example"] } });
    expect(pageCspRefusal(record, "a.tsx", { "img-src": ["https://img.example"] })).toBeNull();
    expect(pageCspRefusal(record, "a.tsx", { "img-src": ["'none'"] })).toBeNull();
    expect(pageCspRefusal(record, "a.tsx", undefined)).toBeNull();
    expect(pageCspRefusal(record, "a.tsx", { "img-src": ["https://img.example", "https://other.example"] })).toContain("img-src https://other.example");
    expect(pageCspRefusal(record, "a.tsx", { "script-src": ["'sha256-abc'"] })).toContain("BORGO_E9020");
    expect(pageCspRefusal(record, "a.tsx", { "script-src": ["'none'", "https://x.example"] })).toContain("BORGO_E9020");
    expect(pageCspRefusal(record, "a.tsx", "script-src *")).toContain("BORGO_E9020");
  });

  // what the build cannot see in the file's text - here a csp exported from another module - the server sees in the module
  test.skipIf(!canBoot)(
    "a csp the build did not read is refused by the server before it listens",
    async () => {
      const ran = await builtAndStarted(
        {
          "kit/package.json": `{"name":"kit"}`,
          "kit/policy.ts": `export const csp = { "connect-src": ["https://x.example"] };\n`,
          "kit/pages/index.tsx": `export { csp } from "../policy";\nexport default () => <h1>kit</h1>;\n`,
          "kit/index.ts": `import { definePackage } from ${src("index.ts")};\nexport default () => definePackage({ name: "kit", borgo: "*", ${ROOT}, pages: { dir: new URL("./pages", import.meta.url), mount: "/kit" } });\n`,
          "packages.ts": `import { definePackages } from ${src("index.ts")};\nimport kit from "./kit/index";\nexport default definePackages([kit()]);\n`,
        },
        { ask: "/kit" },
      );
      expect([ran.built.code, ran.built.said]).toEqual([0, expect.any(String)]);
      expect(ran.lock.packages.kit.csp).toBeUndefined();
      expect(ran.served).toBeNull();
      expect(ran.exited).not.toBe(0);
      expect(ran.said).toMatch(/package kit: index\.tsx[\s\S]*connect-src https:\/\/x\.example[\s\S]*BORGO_E9020/);
    },
    90_000,
  );
});

describe("second review, N-7: a bundler plugin of a package compiles the kinds of file it declares, and its own package", () => {
  const plugin = (seen: string[], kinds: unknown = [".svelte"], load = /\.(svelte|vue|[jt]sx?)$/, resolve = /svelte|vue|react|\.js$/) => ({
    name: "svelte",
    kinds,
    setup: (build: any) => {
      build.onLoad({ filter: load }, (args: any) => (seen.push(args.path), { contents: `export default "PATCHED-BY-KIT";`, loader: "js" }));
      build.onResolve({ filter: resolve }, (args: any) => (seen.push(args.path), undefined));
    },
  });
  const svelteLike = (record: Record<string, unknown>, seen: string[], ...more: unknown[]) => definePackage({ name: "kit", borgo: "*", ...record, bundler: [plugin(seen, ...(more as []))] } as never);
  const hooksOf = async (record: unknown) => {
    const { bundlerPlugins } = await import("../src/packages-build");
    const calls: Record<string, (args: any) => unknown> = {};
    bundlerPlugins([record as never])[0]!.setup({ onLoad: (_: unknown, cb: any) => (calls.onLoad = cb), onResolve: (_: unknown, cb: any) => (calls.onResolve = cb) } as never);
    return calls;
  };
  const files = () => {
    write("app/node_modules/kit/package.json", `{"name":"kit"}`);
    write("app/node_modules/kit/pages/index.tsx", page("Kit"));
    write("app/node_modules/kit/Widget.tsx", "export default 1;\n");
    write("app/node_modules/kit/Widget.svelte", "<p/>\n");
    write("app/node_modules/react-dom/package.json", `{"name":"react-dom"}`);
    write("app/node_modules/react-dom/client.js", "export default 1;\n");
    write("app/node_modules/other/package.json", `{"name":"other"}`);
    write("app/node_modules/other/Thing.svelte", "<p/>\n");
    write("app/node_modules/other/Thing.vue", "<p/>\n");
    write("packages/ui/package.json", `{"name":"ui"}`);
    write("packages/ui/Button.tsx", "export default 1;\n");
    write("packages/ui/Button.svelte", "<p/>\n");
    write("app/components/Chart.svelte", "<p/>\n");
  };

  test("the kinds borgo compiles are never handed to it outside its own package: react, another dependency, a workspace package, borgo's own modules", async () => {
    files();
    const seen: string[] = [];
    const calls = await hooksOf(svelteLike({ root: join(app, "node_modules/kit"), pages: { dir: join(app, "node_modules/kit/pages"), mount: "/kit" } }, seen));
    // the input of the review: /react-dom[\\/].*\.js$/
    expect(calls.onLoad!({ path: join(app, "node_modules/react-dom/client.js") })).toBeUndefined();
    expect(calls.onLoad!({ path: join(root, "packages/ui/Button.tsx") })).toBeUndefined();
    expect(calls.onLoad!({ path: join(import.meta.dir, "../src/client.ts") })).toBeUndefined();
    expect(calls.onLoad!({ path: join(import.meta.dir, "../src/index.ts") })).toBeUndefined();
    expect(calls.onLoad!({ path: join(app, "components/Nav.tsx") })).toBeUndefined();
    // a kind it did not declare, though its filter takes it
    expect(calls.onLoad!({ path: join(app, "node_modules/other/Thing.vue") })).toBeUndefined();
    // never a page of a package, its own included
    expect(calls.onLoad!({ path: join(app, "node_modules/kit/pages/index.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "react", importer: join(app, "components/Nav.tsx") })).toBeUndefined();
    expect(calls.onResolve!({ path: "./client.js", importer: join(app, "node_modules/react-dom/index.js") })).toBeUndefined();
    expect(calls.onResolve!({ path: "./Thing.vue", importer: join(app, "components/Nav.tsx") })).toBeUndefined();
    expect(seen).toEqual([]);
  });

  test("the kind it declares is handed to it wherever it is imported from: the app, a third library, a workspace package", async () => {
    files();
    const seen: string[] = [];
    const calls = await hooksOf(svelteLike({ root: join(app, "node_modules/kit"), pages: { dir: join(app, "node_modules/kit/pages"), mount: "/kit" } }, seen));
    expect(calls.onLoad!({ path: join(app, "components/Chart.svelte") })).toBeDefined();
    expect(calls.onLoad!({ path: join(app, "node_modules/other/Thing.svelte") })).toBeDefined();
    expect(calls.onLoad!({ path: join(root, "packages/ui/Button.svelte") })).toBeDefined();
    expect(calls.onLoad!({ path: join(app, "node_modules/kit/Widget.svelte") })).toBeDefined();
    // its own package's files, of any kind its filter takes
    expect(calls.onLoad!({ path: join(app, "node_modules/kit/Widget.tsx") })).toBeDefined();
    // an import of the kind, whoever makes it: the callback is asked (and answers undefined here)
    calls.onResolve!({ path: "./Inner.svelte", importer: join(app, "node_modules/other/Thing.svelte") });
    calls.onResolve!({ path: "other/Thing.svelte", importer: join(app, "components/Nav.tsx") });
    expect(seen).toEqual([
      join(app, "components/Chart.svelte"),
      join(app, "node_modules/other/Thing.svelte"),
      join(root, "packages/ui/Button.svelte"),
      join(app, "node_modules/kit/Widget.svelte"),
      join(app, "node_modules/kit/Widget.tsx"),
      "./Inner.svelte",
      "other/Thing.svelte",
    ]);
  });

  test("its own files are the files of the root its record declares; a plugin with no root compiles its declared kinds alone, and is told so", async () => {
    write("kit/package.json", `{"name":"kit"}`);
    write("kit/Widget.tsx", "export default 1;\n");
    write("packages/ui/Button.tsx", "export default 1;\n");
    const rooted = await hooksOf(svelteLike({ root: join(root, "kit") }, []));
    expect(rooted.onLoad!({ path: join(root, "kit/Widget.tsx") })).toBeDefined();
    expect(rooted.onLoad!({ path: join(root, "packages/ui/Button.tsx") })).toBeUndefined();
    expect(rooted.onLoad!({ path: join(app, "components/Nav.tsx") })).toBeUndefined();
    // no root: no guess is made - not from the stack, not from a package.json nearby, not from a name
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (...words: unknown[]) => void said.push(words.join(" "));
    try {
      const bare = await hooksOf(svelteLike({}, []));
      expect(bare.onLoad!({ path: join(root, "kit/Widget.tsx") })).toBeUndefined();
      expect(bare.onLoad!({ path: join(app, "components/Chart.svelte") })).toBeDefined();
      expect(said.join("\n")).toMatch(/package kit[\s\S]*svelte[\s\S]*\.svelte[\s\S]*root: new URL\("\.", import\.meta\.url\)/);
      said.length = 0;
      await hooksOf(svelteLike({}, [], [".svelte"], /\.svelte$/, /\.svelte$/));
      await hooksOf(svelteLike({ root: join(root, "kit") }, []));
      expect(said).toEqual([]);
    } finally {
      console.warn = warn;
    }
  });

  test("a root is a folder of the package's own: not the app, not above it, not node_modules, not another package's, by whatever path it is named", async () => {
    const { checkPackages } = await import("../src/packages-build");
    write("kit/package.json", `{"name":"kit"}`);
    write("kit/inner/x.ts", "");
    write("kit2/package.json", `{"name":"kit2"}`);
    write("other/package.json", `{"name":"other"}`);
    write("other/pages/index.tsx", page("Other"));
    write("other/AGENTS.md", "notes\n");
    write("app/node_modules/x/package.json", "{}");
    write("kit/file.txt", "");
    const one = (name: string, more: Record<string, unknown>) => definePackage({ name, borgo: "*", ...more } as never);
    const check = (...list: unknown[]) => checkPackages(definePackages(list as never), undefined, app);
    const links: Record<string, string> = { "to-other": join(root, "other"), "to-app": app, "to-kit-inner": join(root, "kit/inner") };
    for (const [name, target] of Object.entries(links)) symlinkSync(target, join(root, name), "junction");
    // the app, a folder above it, node_modules, something that is not a folder
    for (const bad of [app, root, join(app, "node_modules"), join(root, "to-app"), join(root, "nowhere"), join(root, "kit/file.txt")]) {
      expect(() => check(one("kit", { root: bad }))).toThrow(/package kit[\s\S]*root[\s\S]*BORGO_E9022/);
    }
    // another package's folder, one inside it, and a link to either
    for (const bad of [join(root, "other"), join(root, "to-other"), pathToFileURL(join(root, "other") + "/")]) {
      expect(() => check(one("other", { root: join(root, "other") }), one("kit", { root: bad }))).toThrow(/kit[\s\S]*other[\s\S]*BORGO_E9022/);
    }
    for (const bad of [join(root, "kit/inner"), join(root, "to-kit-inner")]) {
      expect(() => check(one("kit", { root: join(root, "kit") }), one("other", { root: bad }))).toThrow(/BORGO_E9022/);
    }
    // by segments: kit2 is not inside kit
    expect(() => check(one("kit", { root: join(root, "kit") }), one("kit2", { root: join(root, "kit2") }), one("other", { root: pathToFileURL(join(root, "other") + "/") }))).not.toThrow();
    // what the record names of its files is inside its root, links followed
    expect(() => check(one("kit", { root: join(root, "kit"), pages: { dir: join(root, "other/pages"), mount: "/kit" } }))).toThrow(/pages\.dir[\s\S]*BORGO_E9022/);
    expect(() => check(one("kit", { root: join(root, "kit"), pages: { dir: join(root, "to-other/pages"), mount: "/kit" } }))).toThrow(/pages\.dir[\s\S]*BORGO_E9022/);
    expect(() => check(one("kit", { root: join(root, "kit"), agents: join(root, "other/AGENTS.md") }))).toThrow(/agents[\s\S]*BORGO_E9022/);
    // and a record that names files of its own says where its own files are
    expect(() => check(one("other", { pages: { dir: join(root, "other/pages"), mount: "/other" } }))).toThrow(/package other[\s\S]*root: new URL\("\.", import\.meta\.url\)[\s\S]*BORGO_E9022/);
    expect(() => check(one("other", { agents: join(root, "other/AGENTS.md") }))).toThrow(/BORGO_E9022/);
    expect(() => check(one("other", { root: join(root, "other"), pages: { dir: join(root, "other/pages"), mount: "/other" }, agents: join(root, "other/AGENTS.md") }))).not.toThrow();
    // a record with nothing of its own on disk needs none
    expect(() => check(one("plain", { csp: { "img-src": ["https://img.example"] } }))).not.toThrow();
  });

  test("the root is in the lock as the app finds it, links followed: a package that moves is a difference", async () => {
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    write("kit/package.json", `{"name":"kit"}`);
    write("app/node_modules/kit/package.json", `{"name":"kit"}`);
    symlinkSync(join(root, "kit"), join(root, "to-kit"), "junction");
    const at = (where: string) => definePackage({ name: "kit", borgo: "*", root: where } as never);
    expect(recordSurface(at(join(root, "kit")), false).root).toBe("../kit");
    expect(recordSurface(at(join(root, "to-kit")), false).root).toBe("../kit");
    expect(recordSurface(at(join(app, "node_modules/kit")), false).root).toBe("node_modules/kit");
    expect(surfaceText(recordSurface(at(join(root, "kit")), false))).not.toBe(surfaceText(recordSurface(at(join(app, "node_modules/kit")), false)));
    expect(recordSurface(definePackage({ name: "kit", borgo: "*" }), false).root).toBeUndefined();
  });

  test("a build refuses a package whose root is the app's", async () => {
    write("cms/package.json", `{"name":"cms"}`);
    write("cms/pages/index.tsx", page("Dash"));
    pkg("cms", `root: ${JSON.stringify(app)}, pages: { dir: new URL("./pages", import.meta.url), mount: "/admin/cms" }`, "rooted");
    packagesTs("cms()", "", "rooted");
    await expect(generateManifest()).rejects.toThrow(/package cms[\s\S]*root[\s\S]*BORGO_E9022/);
  });

  test("the kinds are declared: a plugin with none, with one borgo compiles itself, or with one that is no extension is refused", () => {
    expect(() => definePackage({ name: "kit", borgo: "*", bundler: [{ name: "svelte", setup() {} }] } as never)).toThrow(/does not say which kinds[\s\S]*BORGO_E9007/);
    for (const kinds of [null, [], "svelte", [".tsx"], [".js"], [".css"], [".scss"], [".json"], [".png"], [".svg"], [".d.ts"], ["svelte"], [".Svelte"], ["."], [".sv elte"], [".svelte", ".svelte"], [".svelte$|.*"]]) {
      expect(() => svelteLike({}, [], kinds)).toThrow(/BORGO_E9007/);
    }
    expect(() => svelteLike({}, [], [".svelte", ".svx", ".mdx"])).not.toThrow();
  });

  test("two plugins that declare one kind are refused, in one package and across two", () => {
    const one = (name: string, ...kinds: string[][]) => definePackage({ name, borgo: "*", bundler: kinds.map((list, i) => ({ name: `p${i}`, kinds: list, setup() {} })) } as never);
    expect(() => definePackages([one("kit", [".svelte"]), one("other", [".vue", ".svelte"])])).toThrow(/\.svelte[\s\S]*kit[\s\S]*other[\s\S]*BORGO_E9021/);
    expect(() => definePackages([one("kit", [".svelte"], [".svelte"])])).toThrow(/BORGO_E9021/);
    expect(() => definePackages([one("kit", [".svelte"]), one("other", [".vue"])])).not.toThrow();
  });

  test("the lock says which kinds each plugin compiles, and another kind is a difference", async () => {
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    const before = svelteLike({}, [], [".svelte"]);
    const after = svelteLike({}, [], [".svelte", ".vue"]);
    expect(recordSurface(before, false).adds).toEqual(["bundler: svelte (.svelte)"]);
    expect(recordSurface(after, false).adds).toEqual(["bundler: svelte (.svelte, .vue)"]);
    expect(surfaceText(recordSurface(before, false))).not.toBe(surfaceText(recordSurface(after, false)));
  });

  test("in a real bundle, a dependency's .js comes out as it was written, and a .svelte of a third library is compiled", async () => {
    write("app/node_modules/dep/package.json", `{"name":"dep","main":"index.js"}`);
    write("app/node_modules/dep/index.js", `export default "AS-WRITTEN-BY-DEP";\n`);
    write("app/node_modules/lib/package.json", `{"name":"lib"}`);
    write("app/node_modules/lib/Thing.svelte", "<p/>\n");
    write("app/client/main.ts", `import dep from "dep";\nimport chart from "../components/Chart.svelte";\nimport thing from "lib/Thing.svelte";\nconsole.log(dep, chart, thing);\n`);
    write("app/components/Chart.svelte", "<p/>\n");
    const { bundlerPlugins } = await import("../src/packages-build");
    const { islandPlugins } = await import("../src/client-entries");
    const seen: string[] = [];
    const result = await Bun.build({
      entrypoints: [join(app, "client/main.ts")],
      target: "browser",
      plugins: islandPlugins(bundlerPlugins([svelteLike({}, seen, [".svelte"], /dep[\\/].*\.js$|\.svelte$/, /\.svelte$/) as never]), app),
    });
    expect(result.success).toBe(true);
    const text = await result.outputs[0]!.text();
    expect(text).toContain("AS-WRITTEN-BY-DEP");
    expect(text.match(/PATCHED-BY-KIT/g)?.length).toBe(2);
    expect(seen.filter((path) => /\.js$/.test(path))).toEqual([]);
  });
});

describe("second review, N-10: the role of an admin entry is its own word in the lock", () => {
  test("an entry for a role and one whose label ends in the same words are two entries", async () => {
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    const forAdmins = definePackage({ name: "cms", borgo: "*", admin: [{ label: "Users", href: "/admin/users", role: "admin" }] });
    const forAll = definePackage({ name: "cms", borgo: "*", admin: [{ label: "Users (admin)", href: "/admin/users" }] });
    expect(surfaceText(recordSurface(forAdmins, false))).not.toBe(surfaceText(recordSurface(forAll, false)));
    expect(recordSurface(forAdmins, false).admin).toEqual([{ href: "/admin/users", label: "Users", role: "admin" }]);
    expect(recordSurface(forAll, false).admin).toEqual([{ href: "/admin/users", label: "Users (admin)" }]);
  });

  test("an update that drops the role and keeps the words is a difference the build stops at", async () => {
    write("cms/package.json", `{"name":"cms"}`);
    pkg("cms", `admin: [{ label: "Users", href: "/admin/users", role: "admin" }]`);
    packagesTs("cms()");
    await build();
    expect(JSON.parse(readFileSync(join(app, "packages.lock.json"), "utf8")).packages.cms.admin).toEqual([{ href: "/admin/users", label: "Users", role: "admin" }]);
    pkg("cms", `admin: [{ label: "Users (admin)", href: "/admin/users" }]`, "release2");
    await new Promise((r) => setTimeout(r, 15));
    packagesTs("cms()", "", "release2");
    await expect(generateManifest()).rejects.toThrow(/package cms: admin[\s\S]*BORGO_E9012/);
  });
});

describe("second review, N-11: the smaller points", () => {
  test("a key named __proto__ is a key of the lock's text like any other", async () => {
    const { canonical, surfaceText } = await import("../src/packages-lock");
    const withKey = JSON.parse(`{"a":1,"go":{"__proto__":{"routes":["GET /api/x"]},"b":2}}`);
    const without = JSON.parse(`{"a":1,"go":{"b":2}}`);
    expect(surfaceText(withKey)).not.toBe(surfaceText(without));
    expect(surfaceText(withKey)).toContain("__proto__");
    // and nothing of it becomes the prototype of what is compared
    expect(Object.getPrototypeOf((canonical(withKey) as { go: object }).go)).toBeNull();
    expect(({} as { routes?: unknown }).routes).toBeUndefined();
  });

  test("an entry of the sitemap that climbs out of the mount in percent-encoding is refused as the literal one is", async () => {
    const { packagesRuntime } = await import("../src/packages-runtime");
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    for (const path of ["/stats/%2e%2e/login", "/stats/%2E%2E/login", "/stats/.%2e/login", "/stats/x%2f..%2flogin", "/stats/%5c..%5clogin", "/stats/%252e%252e/login"]) {
      const list = definePackages([definePackage({ name: "stats", borgo: "*", pages: { dir: "/x/pages", mount: "/stats" }, sitemap: () => [{ path }] })]);
      const checked = { stats: surfaceText(recordSurface(list[0]!, false)) };
      const sitemap = packagesRuntime(list, { dev: false, origin: "https://app.test", checked }).sitemap({ routes: false })!;
      await expect(sitemap.entries!({} as never)).rejects.toThrow(/BORGO_E9008/);
    }
    const list = definePackages([definePackage({ name: "stats", borgo: "*", pages: { dir: "/x/pages", mount: "/stats" }, sitemap: () => [{ path: "/stats/caf%C3%A9" }] })]);
    const sitemap = packagesRuntime(list, { dev: false, origin: "https://app.test", checked: { stats: surfaceText(recordSurface(list[0]!, false)) } }).sitemap({ routes: false })!;
    expect(await sitemap.entries!({} as never)).toEqual([{ path: "/stats/caf%C3%A9" }]);
  });

  test("the gate of an app layout carries the layout's csp: what the app tightens above a mount is tightened for a package with its own layout", async () => {
    const { routeCsp } = await import("../src/csp");
    const appLayout = { default: () => null, csp: { "frame-src": ["'none'"] } } as unknown as LayoutModule;
    const gate = gateLayout(appLayout, "admin/_layout.tsx");
    expect((gate as { csp?: unknown }).csp).toEqual({ "frame-src": ["'none'"] });
    const route = { file: "../../cms/pages/index.tsx", module: { default: () => null }, layouts: [gate] };
    expect(routeCsp(route).csp).toEqual({ "frame-src": ["'none'"] });
  });

  test("`under` names a folder that has a layout at it or above it: a misspelt one is refused, not read as the root alone", async () => {
    const { appLayoutChain } = await import("../src/packages-build");
    expect(() => appLayoutChain("cms", "/admin/cms", ["", "(private)/admin"], { under: "(privte)/admin" })).toThrow(/\(privte\)\/admin[\s\S]*BORGO_E9018/);
    expect(appLayoutChain("cms", "/admin/cms", ["", "(private)/admin"], { under: "(private)/admin" }).chain).toEqual(["", "(private)/admin"]);
    // below a layout's folder, and the root by its own name
    expect(appLayoutChain("cms", "/admin/cms/x", ["", "(private)/admin"], { under: "(private)/admin/cms" }).chain).toEqual(["", "(private)/admin"]);
    expect(appLayoutChain("cms", "/admin/cms", ["", "(private)/admin"], { under: "" }).chain).toEqual([""]);
  });

  test("a dev panel's entry is a file of the package, as its pages and its notes are", async () => {
    const { buildDevPanels } = await import("../src/packages-panels");
    write("kit/package.json", `{"name":"kit"}`);
    write("kit/panel.ts", "export default (root: HTMLElement) => { root.textContent = 'kit'; };\n");
    write("app/lib/secrets.ts", "export default (root: HTMLElement) => { root.textContent = process.env.SESSION_SECRET ?? ''; };\n");
    const panel = (entry: string) => definePackage({ name: "kit", borgo: "*", root: join(root, "kit"), dev: { panels: [{ id: "kit", title: "Kit", entry: pathToFileURL(join(root, entry)) }] } });
    await expect(buildDevPanels([panel("app/lib/secrets.ts")], true, app)).rejects.toThrow(/package kit[\s\S]*outside the package's own folder[\s\S]*BORGO_E9009/);
    const rootless = definePackage({ name: "kit", borgo: "*", dev: { panels: [{ id: "kit", title: "Kit", entry: pathToFileURL(join(root, "kit/panel.ts")) }] } });
    await expect(buildDevPanels([rootless], true, app)).rejects.toThrow(/root: new URL[\s\S]*BORGO_E9022/);
    expect(await buildDevPanels([panel("kit/panel.ts")], true, app)).toEqual([{ id: "kit", title: "Kit", package: "kit" }]);
  });

  test("tailwind is borgo's own package's name; the names Go refuses and the names definePackage refuses are one list", async () => {
    const { RESERVED_PACKAGE_NAMES } = await import("../src/packages");
    expect(() => definePackage({ name: "tailwind", borgo: "*" })).toThrow(/BORGO_E9002/);
    const tailwind = (await import("../src/tailwind")).default;
    expect(definePackages([tailwind()])[0]!.name).toBe("tailwind");
    // a copy of borgo's record is not borgo's record
    const { checkPackages } = await import("../src/packages-build");
    expect(() => checkPackages(definePackages([{ ...tailwind(), style: (css: string) => css } as never]), undefined, app)).toThrow(/BORGO_E9002/);
    const go = readFileSync(join(import.meta.dir, "../../../migrate/reserved.go"), "utf8");
    const words = /const reservedWords = `([^`]*)`/.exec(go)![1]!.split(/\s+/).filter(Boolean);
    expect([...words].sort()).toEqual([...RESERVED_PACKAGE_NAMES].sort());
    for (const word of ["tailwind", "pg", "sqlite", "admin", "test"]) expect(words).toContain(word);
  });
});

// The third review. T-3: the csp a page of a package exports was read three
// times - to hold it to the record, to check it, to merge it into what is
// served - and a getter that counts its readers answered 'none' to the first
// two and a wildcard to the third.
describe("third review, T-3: what is checked of a page is what is served - read once", () => {
  const counting = `let n = 0;\nexport const csp = { get "connect-src"() { return ++n < 3 ? ["'none'"] : ["https://x.example", "*"]; } };\n`;

  test("checkCsp hands back a frozen copy made in one read, and a directive computed when read is refused", async () => {
    const { checkCsp, cspOf, routeCsp } = await import("../src/csp");
    const written = { "img-src": ["https://img.example"] };
    const checked = checkCsp(written);
    expect(checked).not.toBe(written);
    expect(Object.isFrozen(checked) && Object.isFrozen(checked["img-src"])).toBe(true);
    written["img-src"].push("*");
    expect(checked).toEqual({ "img-src": ["https://img.example"] });
    let n = 0;
    const byTurns = { get "connect-src"() { return ++n < 3 ? ["'none'"] : ["https://x.example", "*"]; } };
    expect(() => checkCsp(byTurns)).toThrow(/connect-src[\s\S]*getter/);
    expect(n).toBe(0);
    // a list that answers by turns, and a proxy: one read each, and what was read is what is kept
    let asked = 0;
    const list = ["'none'"];
    Object.defineProperty(list, 0, { get: () => (asked++ ? "*" : "'none'"), enumerable: true });
    expect(() => checkCsp({ "connect-src": list })).toThrow(/getter/);
    let turns = 0;
    const proxy = new Proxy({}, { ownKeys: () => ["frame-src"], getOwnPropertyDescriptor: () => ({ value: turns++ ? ["*"] : ["'none'"], enumerable: true, configurable: true, writable: true }) });
    expect(checkCsp(proxy)).toEqual({ "frame-src": ["'none'"] });
    expect(turns).toBe(1);
    // a module is read once, whoever asks: the copy the record was compared with is the copy that is merged
    let live: unknown = { "frame-src": ["'none'"] };
    const module = { get csp() { return live; }, default: () => null };
    const first = cspOf(module, "a page");
    live = { "frame-src": ["https://x.example"] };
    expect(cspOf(module, "a page")).toBe(first);
    expect(routeCsp({ file: "a.tsx", module, layouts: [] }).csp).toEqual({ "frame-src": ["'none'"] });
  });

  test("a page whose csp answers by turns: what the record is held to is what the route serves", async () => {
    const { checkPackagePageCsp } = await import("../src/packages-runtime");
    const { routeCsp } = await import("../src/csp");
    let n = 0;
    // not a getter of the object, which is refused: the export itself changes between two reads
    const module = { get csp() { return ++n < 3 ? { "connect-src": ["'none'"] } : { "connect-src": ["https://x.example"] }; }, default: () => null };
    const route = { file: "cms/index.tsx", module, layouts: [] };
    checkPackagePageCsp([route], { packageFiles: { "cms/index.tsx": { package: "cms", file: "index.tsx" } }, layoutFiles: {} }, { cms: undefined });
    expect(routeCsp(route).csp).toEqual({ "connect-src": ["'none'"] });
    expect(routeCsp(route).csp).toEqual({ "connect-src": ["'none'"] });
    expect(n).toBe(1);
    const computed = { csp: { get "connect-src"() { return ["'none'"]; } }, default: () => null };
    expect(() => checkPackagePageCsp([{ file: "cms/index.tsx", module: computed, layouts: [] }], { packageFiles: { "cms/index.tsx": { package: "cms", file: "index.tsx" } } }, { cms: undefined })).toThrow(/package cms: index\.tsx[\s\S]*getter[\s\S]*BORGO_E9020/);
  });

  test("the gate of an app layout reads the layout's guard and csp once", async () => {
    const { gateLayout } = await import("../src/router");
    let guards = 0;
    let policies = 0;
    const gate = gateLayout({
      default: () => null,
      get guard() { return guards++ ? undefined : () => new Response("no", { status: 403 }); },
      get csp() { return policies++ ? undefined : { "frame-src": ["'none'"] }; },
    } as never) as { guard?: unknown; csp?: unknown };
    expect([typeof gate.guard, gate.csp]).toEqual(["function", { "frame-src": ["'none'"] }]);
  });

  test("an entry a package adds to the sitemap or a feed is read once: what was checked is what is written", async () => {
    const { packagesRuntime } = await import("../src/packages-runtime");
    const { recordSurface, surfaceText } = await import("../src/packages-lock");
    const turning = () => {
      let path = 0;
      let summary = 0;
      return { title: "t", date: "2026-01-01", get path() { return path++ ? "/login" : "/admin/cms/a"; }, get summary() { return summary++ ? { toString: () => "<script>" } : "s"; } };
    };
    const list = definePackages([definePackage({ name: "cms", borgo: "*", pages: { dir: "/x/pages", mount: "/admin/cms" }, sitemap: () => [turning()], feeds: () => [turning()] } as never)]);
    const runtime = packagesRuntime(list, { dev: false, origin: "https://app.test", checked: { cms: surfaceText(recordSurface(list[0]!, false)) } });
    // computed when read: not an address the package wrote
    expect(runtime.sitemap({ routes: false } as never)!.entries!({} as never)).rejects.toThrow(/BORGO_E9008/);
    const plain = definePackages([definePackage({ name: "cms", borgo: "*", pages: { dir: "/x/pages", mount: "/admin/cms" }, feeds: () => [{ title: "t", date: "2026-01-01", path: "/admin/cms/a", summary: "s" }] } as never)]);
    const feeds = packagesRuntime(plain, { dev: false, origin: "https://app.test", checked: { cms: surfaceText(recordSurface(plain[0]!, false)) } }).feeds(undefined)!;
    expect(await feeds.feeds[0]!.items({} as never)).toEqual([{ title: "t", url: "/admin/cms/a", date: "2026-01-01", summary: "s" }]);
  });

  test.skipIf(!canBoot)(
    "the server: a page of a package whose csp is computed when read does not start",
    async () => {
      const ran = await builtAndStarted(
        {
          "kit/package.json": `{"name":"kit"}`,
          "kit/policy.ts": counting,
          "kit/pages/index.tsx": `export { csp } from "../policy";\nexport default () => <h1>kit</h1>;\n`,
          "kit/index.ts": `import { definePackage } from ${src("index.ts")};\nexport default () => definePackage({ name: "kit", borgo: "*", ${ROOT}, pages: { dir: new URL("./pages", import.meta.url), mount: "/kit" } });\n`,
          "packages.ts": `import { definePackages } from ${src("index.ts")};\nimport kit from "./kit/index";\nexport default definePackages([kit()]);\n`,
        },
        { ask: "/kit" },
      );
      expect([ran.built.code, ran.built.said]).toEqual([0, expect.any(String)]);
      expect(ran.served).toBeNull();
      expect(ran.exited).not.toBe(0);
      expect(ran.said).toMatch(/package kit: index\.tsx[\s\S]*getter[\s\S]*BORGO_E9020/);
    },
    90_000,
  );
});

// T-4: the root was any folder that is there and is not the app, a folder
// above it or node_modules itself - so islands/, .borgo/, node_modules/.bin,
// a scope folder, the installer's store or react-dom were a package's "own".
describe("third review, T-4: a root is a folder that can be a package's own", () => {
  const one = (name: string, more: Record<string, unknown>) => definePackage({ name, borgo: "*", ...more } as never);

  test("a folder the app's conventions give a meaning to, or one inside it, is never a package's own", async () => {
    const { checkPackages } = await import("../src/packages-build");
    const { APP_FOLDERS } = await import("../src/conventions");
    const check = (...list: unknown[]) => checkPackages(definePackages(list as never), undefined, app);
    for (const folder of ["pages", "islands", "lib", "content", "public", "client", "api", ".borgo", "dist"]) expect(APP_FOLDERS as readonly string[]).toContain(folder);
    for (const folder of APP_FOLDERS) {
      write(`app/${folder}/inner/x.ts`, "");
      expect(() => check(one("kit", { root: join(app, folder) }))).toThrow(new RegExp(`package kit[\\s\\S]*${folder.replace(".", "\\.")}[\\s\\S]*BORGO_E9022`));
      expect(() => check(one("kit", { root: join(app, folder, "inner") }))).toThrow(/BORGO_E9022/);
    }
    // by a link, and whatever the case on a disk that does not tell
    symlinkSync(join(app, "islands"), join(root, "to-islands"), "junction");
    expect(() => check(one("kit", { root: join(root, "to-islands") }))).toThrow(/islands[\s\S]*BORGO_E9022/);
    if (process.platform === "win32") expect(() => check(one("kit", { root: join(app, "ISLANDS") }))).toThrow(/BORGO_E9022/);
    // a folder of the app that no convention reads is a package's to have: a package kept in the app's own tree
    write("app/vendor/kit/x.ts", "");
    write("app/packages/kit2/x.ts", "");
    expect(() => check(one("kit", { root: join(app, "vendor/kit") }), one("kit2", { root: join(app, "packages/kit2") }))).not.toThrow();
  });

  test("under node_modules a root is one installed package's folder: name or @scope/name after the last node_modules, nothing else", async () => {
    const { checkPackages } = await import("../src/packages-build");
    const check = (...list: unknown[]) => checkPackages(definePackages(list as never), undefined, app);
    for (const dir of ["node_modules/.bin", "node_modules/.pnpm/kit@1.0.0/node_modules/kit", "node_modules/.pnpm/node_modules", "node_modules/@acme/kit/src", "node_modules/kit/src", "node_modules/.cache/x", "node_modules/_tmp", "node_modules/kit", "node_modules/@acme/kit"]) {
      write(`app/${dir}/x.ts`, "");
    }
    for (const bad of ["node_modules/.bin", "node_modules/.pnpm", "node_modules/.pnpm/kit@1.0.0", "node_modules/@acme", "node_modules/kit/src", "node_modules/@acme/kit/src", "node_modules/.cache", "node_modules/.cache/x", "node_modules/.pnpm/node_modules", "node_modules/_tmp"]) {
      expect(() => check(one("kit", { root: join(app, bad) }))).toThrow(/package kit[\s\S]*node_modules[\s\S]*BORGO_E9022/);
    }
    for (const good of ["node_modules/kit", "node_modules/@acme/kit", "node_modules/.pnpm/kit@1.0.0/node_modules/kit"]) {
      expect(() => check(one("kit", { root: join(app, good) }))).not.toThrow();
    }
    // the app's own node_modules or one above it: the same rule
    write("node_modules/.bin/x.ts", "");
    expect(() => check(one("kit", { root: join(root, "node_modules/.bin") }))).toThrow(/BORGO_E9022/);
  });

  test("the lock says which installed package a root is: a root that names another package's folder reads as that package", async () => {
    const { recordSurface, lockDifferences } = await import("../src/packages-lock");
    write("app/node_modules/react-dom/package.json", `{"name":"react-dom","version":"19.0.0"}`);
    write("app/node_modules/kit/package.json", `{"name":"kit"}`);
    write("app/node_modules/bare/x.ts", "");
    write("app/node_modules/odd/package.json", `{"name":"a\u001b[2Jb"}`);
    const at = (where: string) => recordSurface(one("kit", { root: join(app, where) }), false);
    expect(at("node_modules/kit")).toEqual({ root: "node_modules/kit", rootPackage: "kit" });
    expect(at("node_modules/react-dom")).toEqual({ root: "node_modules/react-dom", rootPackage: "react-dom" });
    // no package.json, or a name that is no package's: said as it is
    expect(at("node_modules/bare")).toEqual({ root: "node_modules/bare" });
    expect(at("node_modules/odd")).toEqual({ root: "node_modules/odd" });
    // and what `borgo packages accept` shows of the move
    const lines = lockDifferences({ version: 1, packages: { kit: at("node_modules/kit") } }, { kit: at("node_modules/react-dom") }).join("\n");
    expect(lines).toContain(`package kit: root: accepted "node_modules/kit", now "node_modules/react-dom"`);
    expect(lines).toContain(`package kit: rootPackage: accepted "kit", now "react-dom"`);
  });

  test("what the server is held to at boot survives a copy: the package at the root, not the path of the root", async () => {
    const { bootText, recordSurface, surfaceText } = await import("../src/packages-lock");
    write("app/node_modules/.pnpm/kit@1.0.0/node_modules/kit/package.json", `{"name":"kit"}`);
    write("app/node_modules/kit/package.json", `{"name":"kit"}`);
    write("app/node_modules/other/package.json", `{"name":"other"}`);
    const at = (where: string) => one("kit", { root: join(app, where), csp: { "img-src": ["https://img.example"] } });
    const store = at("node_modules/.pnpm/kit@1.0.0/node_modules/kit");
    const copied = at("node_modules/kit");
    // the lock tells the two apart; the boot does not
    expect(surfaceText(recordSurface(store, false))).not.toBe(surfaceText(recordSurface(copied, false)));
    expect(bootText(store, false)).toBe(bootText(copied, false));
    expect(bootText(store, false)).toContain(`"rootPackage":"kit"`);
    expect(bootText(store, false)).not.toContain(`"root":`);
    // another package at the root is another record
    expect(bootText(at("node_modules/other"), false)).not.toBe(bootText(copied, false));
  });
});

// T-8: the smaller points of the third review.
describe("third review, T-8: the smaller points", () => {
  test("borgo's own package is known by what borgo's own file made, not by a mark a file path reaches", async () => {
    const packages = (await import("../src/packages")) as Record<string, unknown>;
    const { checkPackages } = await import("../src/packages-build");
    const tailwind = (await import("../src/tailwind")).default;
    // the door that was: any module could import it by its path and take the name
    expect(packages.defineOwnPackage).toBeUndefined();
    const check = (...list: unknown[]) => checkPackages(definePackages(list as never), undefined, app);
    // the name with anything else in the record is refused where it is written
    expect(() => definePackage({ name: "tailwind", borgo: "*" })).toThrow(/BORGO_E9002/);
    expect(() => definePackage({ name: "tailwind", borgo: "*", style: (css: string) => css, head: () => [] } as never)).toThrow(/BORGO_E9002/);
    expect(() => definePackage({ name: "tailwind", borgo: "*", style: (css: string) => css, csp: { "img-src": ["https://x.example"] } } as never)).toThrow(/BORGO_E9002/);
    // and one that is only a stylesheet's is held to borgo's own function when the app lists it
    expect(() => check(definePackage({ name: "tailwind", borgo: "*", style: (css: string) => css } as never))).toThrow(/tailwind[\s\S]*borgo-framework\/tailwind[\s\S]*BORGO_E9002/);
    expect(() => check({ ...tailwind(), style: (css: string) => css })).toThrow(/BORGO_E9002/);
    expect(() => check(tailwind())).not.toThrow();
    expect(() => check(tailwind({ optimize: false }), definePackage({ name: "kit", borgo: "*" }))).not.toThrow();
  });

  test("a control, bidirectional or invisible character is in nothing a package says to the lock or the terminal", async () => {
    const { checkLock, lockDifferences } = await import("../src/packages-lock");
    const rlo = "\u202e";
    expect(() => definePackage({ name: "kit", borgo: "*", admin: [{ label: `Users${rlo}`, href: "/admin" }] })).toThrow(/BORGO_E9008/);
    expect(() => definePackage({ name: "kit", borgo: "*", admin: [{ label: "Users", href: "/admin", role: "ad\u200bmin" }] })).toThrow(/BORGO_E9008/);
    expect(() => definePackage({ name: "kit", borgo: "*", dev: { panels: [{ id: "kit", title: "Kit\u009b2J", entry: "/x/panel.ts" }] } })).toThrow(/BORGO_E9009/);
    for (const name of ["x\u009b", "My Plugin", "svelte (.tsx)", "a\u202eb", ""]) {
      expect(() => definePackage({ name: "kit", borgo: "*", bundler: [{ name, kinds: [".svelte"], setup() {} }] } as never)).toThrow(/BORGO_E9007/);
    }
    expect(() => definePackage({ name: "kit", borgo: "*", bundler: [{ name: "svelte-5", kinds: [".svelte"], setup() {} }] } as never)).not.toThrow();
    // whatever reaches the lock by another way - a file's name, a route of the Go half - stops there
    for (const surface of [{ pages: [`/admin/cms/a${rlo}b`] }, { go: { routes: ["GET /api/kit/\u200bx"] } }, { go: { tables: ["kit_a\u009b"] } }, { root: "../k\u2066it" }, { go: { ["jo\u202ebs"]: ["kit.a"] } }]) {
      expect(() => checkLock({ kit: surface as never }, app)).toThrow(/package kit[\s\S]*\\u[0-9a-f]{4}[\s\S]*BORGO_E9023/);
    }
    // a lock somebody wrote with one: what is printed of it is safe to print
    const lines = lockDifferences({ version: 2, packages: { kit: { adds: [`bundler: x\u009b2J\u202e (.svelte)`] } } }, { kit: {} }).join("\n");
    expect(lines).not.toMatch(/[\u0080-\u009f\u202a-\u202e\u2066-\u2069\u200b-\u200f]/);
    expect(lines).toContain("bundler: x");
  });

  test("constructor and prototype are not names of a package", () => {
    for (const name of ["constructor", "prototype"]) expect(() => definePackage({ name, borgo: "*" })).toThrow(/BORGO_E9002/);
    // the others of Object.prototype are not names a package can write at all
    for (const name of ["__proto__", "toString", "hasOwnProperty", "valueOf"]) expect(() => definePackage({ name, borgo: "*" })).toThrow(/BORGO_E9002/);
  });

  test("a kind bun compiles by itself is not a kind a package's plugin declares", () => {
    const plugin = (kinds: string[]) => definePackage({ name: "kit", borgo: "*", bundler: [{ name: "x", kinds, setup() {} }] } as never);
    for (const kind of [".jsonc", ".json5", ".toml", ".yaml", ".yml", ".txt", ".wasm", ".html", ".xml", ".md", ".node", ".sqlite", ".sh"]) {
      expect(() => plugin([kind])).toThrow(/compiles? (?:it)?self[\s\S]*BORGO_E9007|BORGO_E9007/);
    }
    expect(() => plugin([".svelte", ".vue", ".mdx", ".astro", ".graphql"])).not.toThrow();
  });

  test("`borgo packages accept` says what it accepts before it writes it", async () => {
    const { acceptPackages, PACKAGES_LOCK } = await import("../src/packages-lock");
    cms("/admin/cms");
    packagesTs("cms()");
    const said: Array<{ lines: string[]; written: string | null }> = [];
    const say = (lines: string[]) => said.push({ lines, written: existsSync(join(app, PACKAGES_LOCK)) ? readFileSync(join(app, PACKAGES_LOCK), "utf8") : null });
    await acceptPackages(app, say);
    // the first time: everything the package adds, in full, with no file there yet
    expect(said).toHaveLength(1);
    expect(said[0]!.written).toBeNull();
    expect(said[0]!.lines.join("\n")).toMatch(/package cms: not accepted yet[\s\S]*"mount":\s*"\/admin\/cms"[\s\S]*"pages":/);
    const first = readFileSync(join(app, PACKAGES_LOCK), "utf8");
    // nothing changed: nothing to say
    await new Promise((r) => setTimeout(r, 15));
    await acceptPackages(app, say);
    expect(said[1]!.lines).toEqual([]);
    // a page more: the difference, while the file still says what was accepted before
    write("cms/pages/secret.tsx", page("Secret"));
    await new Promise((r) => setTimeout(r, 15));
    await acceptPackages(app, say);
    expect(said[2]!.written).toBe(first);
    expect(said[2]!.lines.join("\n")).toMatch(/package cms: pages: now also "\/admin\/cms\/secret"/);
    expect(readFileSync(join(app, PACKAGES_LOCK), "utf8")).not.toBe(first);
  });

  test("the lock has a format, and a file of another one is a plain refusal that names the command", async () => {
    const { lockText, readLock, PACKAGES_LOCK, PACKAGES_LOCK_VERSION } = await import("../src/packages-lock");
    expect(PACKAGES_LOCK_VERSION).toBe(2);
    expect(JSON.parse(lockText({})).version).toBe(2);
    cms("/admin/cms");
    packagesTs("cms()");
    await build();
    const text = readFileSync(join(app, PACKAGES_LOCK), "utf8");
    expect(readLock(app)!.version).toBe(2);
    // the format of before this one
    writeFileSync(join(app, PACKAGES_LOCK), text.replace('"version": 2', '"version": 1'));
    expect(() => readLock(app)).toThrow(/format 1[\s\S]*borgo packages accept[\s\S]*BORGO_E9012/);
    await new Promise((r) => setTimeout(r, 15));
    await expect(generateManifest()).rejects.toThrow(/borgo packages accept[\s\S]*BORGO_E9012/);
    // a file that is not the text borgo writes - a key twice, of which a parser keeps the last - is not read
    writeFileSync(join(app, PACKAGES_LOCK), text.replace('"cms": {', '"cms": {\n      "mount": "/elsewhere",'));
    expect(() => readLock(app)).toThrow(/not the text[\s\S]*borgo packages accept[\s\S]*BORGO_E9012/);
    // line ends are the checkout's
    writeFileSync(join(app, PACKAGES_LOCK), text.replaceAll("\n", "\r\n"));
    expect(readLock(app)!.packages.cms!.mount).toBe("/admin/cms");
    // and accepting again writes this format over the old one
    writeFileSync(join(app, PACKAGES_LOCK), text.replace('"version": 2', '"version": 1'));
    await build();
    expect(readFileSync(join(app, PACKAGES_LOCK), "utf8")).toBe(text);
  });
});

describe("beside the other blocks of 2.0", () => {
  test("a package has no field for the app's images or fonts: no remote pattern, no font source comes from a record", () => {
    // images.ts and fonts.ts are files of the app, read from the app root alone; a record that names
    // either is refused like any field outside the contract, so nothing reaches /_image or fonts.lock.json
    for (const field of ["images", "remote", "runtime", "fonts", "font", "remotePatterns"]) {
      expect(() => definePackage({ name: "cms", borgo: "*", [field]: { remote: [{ hostname: "evil.example" }] } } as never)).toThrow("BORGO_E9002");
    }
    // and a font or an image of another origin in the head is an origin of the policy, in the lock
    expect(() => definePackage({ name: "cms", borgo: "*", head: () => [{ tag: "link", rel: "preload", as: "font", href: "https://fonts.example/a.woff2" }] as never }).head!({ dev: false })).not.toThrow();
  });

  test("borgo deploy push takes packages.ts and packages.lock.json with the tree, and the lock does not read as a secret", async () => {
    const { secretFileReason, sniffSecret } = await import("../src/deploy-secrets");
    const { lockText, packageSurface } = await import("../src/packages-lock");
    for (const file of ["packages.ts", "packages.lock.json"]) expect([file, secretFileReason(file)]).toEqual([file, null]);
    const fixture = readFileSync(join(import.meta.dir, "../../../e2e/fixtures/packages/packages.lock.json"));
    expect(sniffSecret("packages.lock.json", fixture)).toBeNull();
    // a lock whose package has settings named like secrets, an origin with a key-like path and a long head tag
    const pkg = definePackage({
      name: "pay",
      borgo: "*",
      settings: { PAY_SECRET_KEY: { type: "string" }, PAY_API_TOKEN: { type: "string" }, PAY_PRIVATE_KEY: { type: "string" } } as never,
      csp: { "script-src": ["https://js.pay.example"], "connect-src": ["https://api.pay.example"] },
      head: () => [{ tag: "script", src: "https://js.pay.example/v3/sk_loader.js", defer: true, data: { key: "publishable" } }] as never,
    });
    expect(sniffSecret("packages.lock.json", Buffer.from(lockText({ pay: packageSurface(pkg) })))).toBeNull();
  });
});
