import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAssets, modulePreloads, readModulePreloads } from "../src/build";
import type { PageModule, Route } from "../src/router";
import { createSecurity, prepareShell, renderPage, type RenderPageOptions } from "../src/util";

// A cold load fetched the document, then the entry, then what the entry
// imports, and only once the runtime had run did import() ask for the page's
// chunk: three fetches one after another before hydration. A document now
// names the chunks its page needs in <link rel="modulepreload">, read from
// the bundler's chunk graph, so the browser fetches them beside the entry.

// the shape Bun.build's metafile has, paths as it writes them
const metafile = {
  outputs: {
    "./client-e1.js": {
      imports: [
        { path: "./page-p1.js", kind: "dynamic-import" },
        { path: "./...slug-s1.js", kind: "dynamic-import" },
        { path: "./client-c1.js", kind: "import-statement" },
      ],
      entryPoint: ".borgo/client.tsx",
    },
    "./client-c1.js": { imports: [], entryPoint: undefined },
    "./page-p1.js": {
      imports: [
        { path: "./client-c1.js", kind: "import-statement" },
        { path: "./chart-x1.js", kind: "import-statement" },
      ],
      entryPoint: "pages/page.tsx",
    },
    "./chart-x1.js": { imports: [{ path: "./client-c1.js", kind: "import-statement" }] },
    "./...slug-s1.js": { imports: [], entryPoint: "pages/docs/[...slug].tsx" },
  },
};

const NONE = { entry: [], pages: {}, islands: { entry: [], react: [] } };

describe("modulePreloads: the chunk graph read", () => {
  test("the entry's static imports, and per page its chunk and what that imports, without the entry's", () => {
    const got = modulePreloads(metafile, (name) => (name === "...slug-s1.js" ? "slug-s1.js" : name));
    expect(got.entry).toEqual(["client-c1.js"]);
    expect(got.pages["page.tsx"]).toEqual(["page-p1.js", "chart-x1.js"]);
    // renamed where renameUnsafeChunks moved it: a name starting with a dot
    // is one the front refuses to serve
    expect(got.pages["docs/[...slug].tsx"]).toEqual(["slug-s1.js"]);
  });

  test("a page of islands: what its entry imports, and apart what that one downloads for the first island", () => {
    const on = (...paths: string[]) => paths.map((path) => ({ path: `./${path}`, kind: "import-statement" }));
    const outputs = {
      "./islands-client-i1.js": { imports: [...on("shared-s1.js"), { path: "./islands-react-r1.js", kind: "dynamic-import" }], entryPoint: ".borgo/islands-client.tsx" },
      "./islands-react-r1.js": { imports: on("shared-s1.js", "react-x1.js"), entryPoint: ".borgo/islands-react.tsx" },
      "./react-x1.js": { imports: on("shared-s1.js") },
      "./shared-s1.js": { imports: [] },
    };
    expect(modulePreloads({ outputs })).toEqual({ ...NONE, islands: { entry: ["shared-s1.js"], react: ["islands-react-r1.js", "react-x1.js"] } });
  });

  test("a metafile as a string is read the same, and nothing is no graph", () => {
    expect(modulePreloads(JSON.stringify(metafile)).entry).toEqual(["client-c1.js"]);
    expect(modulePreloads(undefined)).toEqual(NONE);
  });

  test("only plain names of scripts are kept from the record", () => {
    const dir = mkdtempSync(join(import.meta.dir, ".preload-"));
    try {
      const path = join(dir, "build-output.json");
      writeFileSync(
        path,
        JSON.stringify({
          modules: { entry: ["ok-1.js", "../up.js", 'q"x.js', "style.css", 7], pages: { "a.tsx": ["a-1.js", "/abs.js"], "b.tsx": "nope" } },
        }),
      );
      expect(readModulePreloads(path)).toEqual({ ...NONE, entry: ["ok-1.js"], pages: { "a.tsx": ["a-1.js"], "b.tsx": [] } });
      writeFileSync(path, JSON.stringify({ modules: { islands: { entry: ["e-1.js", "../e.js"], react: ["r-1.js", 'r"x.js', 7] } } }));
      expect(readModulePreloads(path)).toEqual({ ...NONE, islands: { entry: ["e-1.js"], react: ["r-1.js"] } });
      writeFileSync(path, "{}");
      expect(readModulePreloads(path)).toEqual(NONE);
      expect(readModulePreloads(join(dir, "missing.json"))).toEqual(NONE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const SHELL =
  "<!doctype html><html><head><title>Shell</title></head>" +
  '<body><div id="root"><!--app--></div><!--props-->' +
  '<script type="module" src="/assets/client.js"></script></body></html>';

const page = (module: Partial<PageModule> = {}): Route => ({
  pattern: "/x",
  file: "x.tsx",
  module: { default: () => null, ...module } as PageModule,
  layouts: [],
});

const options = (nonce: boolean): RenderPageOptions => ({
  dev: false,
  shell: prepareShell(SHELL, false),
  security: createSecurity(false, nonce ? {} : { csp: "default-src 'self'" }),
  csrfCookieAttrs: "Path=/",
  runLoader: async () => ({}),
  compose: () => null,
  renderToStream: async () => ({
    async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode("<h1>x</h1>");
    },
  }),
  modulePreloads: (route) => (route.file === "x.tsx" ? ["/assets/client-c1.js", "/assets/x-1.js"] : []),
  randomToken: () => "n0nce",
});

describe("renderPage: the links in the head", () => {
  test("one per script, in the head, carrying the nonce the page's scripts carry", async () => {
    const html = await (await renderPage(new Request("http://app.test/x"), page(), {}, 200, options(true))).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain('<link rel="modulepreload" href="/assets/client-c1.js" nonce="n0nce">');
    expect(head).toContain('<link rel="modulepreload" href="/assets/x-1.js" nonce="n0nce">');
    const plain = await (await renderPage(new Request("http://app.test/x"), page(), {}, 200, options(false))).text();
    expect(plain).toContain('<link rel="modulepreload" href="/assets/x-1.js">');
  });

  test("a page that ships no javascript is asked to fetch none", async () => {
    const html = await (await renderPage(new Request("http://app.test/x"), page({ hydrate: false }), {}, 200, options(true))).text();
    expect(html).not.toContain("modulepreload");
  });
});

// a real build: what the record names exists, is a script, and holds the
// page's own code
const APP_HOST = join(import.meta.dir, "../../../examples/tasks");
describe("a production build records what each page preloads", () => {
  test.skipIf(!existsSync(join(APP_HOST, "node_modules/react")))(
    "the page's chunk and the shared ones, every one written",
    async () => {
      const dir = mkdtempSync(join(APP_HOST, "borgo-preload-build-"));
      const cwd = process.cwd();
      try {
        mkdirSync(join(dir, "pages/docs"), { recursive: true });
        mkdirSync(join(dir, "public"), { recursive: true });
        writeFileSync(join(dir, "index.html"), SHELL);
        writeFileSync(join(dir, "lib.ts"), 'export const shout = (s: string) => s.toUpperCase() + "!";\n');
        writeFileSync(join(dir, "pages/index.tsx"), 'import { shout } from "../lib";\nexport default () => <h1>{shout("index-page-marker")}</h1>;\n');
        writeFileSync(join(dir, "pages/about.tsx"), 'import { shout } from "../lib";\nexport default () => <h1>{shout("about-page-marker")}</h1>;\n');
        writeFileSync(join(dir, "pages/docs/[...slug].tsx"), 'export default () => <h1>{"docs-page-marker"}</h1>;\n');
        writeFileSync(join(dir, "pages/plain.tsx"), 'export const hydrate = false;\nexport default () => <h1>plain</h1>;\n');
        process.chdir(dir);
        await buildAssets(false);
        const record = readModulePreloads();
        const read = (name: string) => readFileSync(join(dir, "public/assets", name), "utf8");
        for (const [file, marker] of [
          ["index.tsx", "index-page-marker"],
          ["about.tsx", "about-page-marker"],
          ["docs/[...slug].tsx", "docs-page-marker"],
        ]) {
          const names = record.pages[file];
          expect(names?.length).toBeGreaterThan(0);
          expect(names.some((name) => read(name).includes(marker))).toBe(true);
        }
        // a page without a bundle is not in the client graph at all
        expect(record.pages["plain.tsx"]).toBeUndefined();
        for (const name of [...record.entry, ...Object.values(record.pages).flat()]) {
          expect(`${name}: ${existsSync(join(dir, "public/assets", name))}`).toBe(`${name}: true`);
        }
      } finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
