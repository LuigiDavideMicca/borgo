// What a production bundle leaves out because the app does not use it, and what it says briefly because the server or the
// build says it whole: when it is left out (client-uses.ts), and that what is left does what the whole code does.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, createElement, useContext, useSyncExternalStore, Fragment, type ComponentType } from "react";
import { preload } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAssets, buildDefine, imageRemoteDefine, mutationsDefine, slotsDefine } from "../src/build";
import { asksArt, learnUses, usesDefine } from "../src/client-uses";
import * as whole from "../src/index";
import { registerCsrf, registerImageRuntime } from "../src/internal";
import { navigationDefine } from "../src/navigation-build";
import { tenantsDefine } from "../src/tenants-server";

const RESUME = "globalThis.__BORGO_RESUME__";
const ART = "globalThis.__BORGO_IMAGE_ART__";
let dir = "";
beforeAll(() => {
  // (inside the package: the bundle below is imported, and asks for react)
  dir = mkdtempSync(join(import.meta.dir, ".uses-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let apps = 0;
const app = (files: Record<string, string>) => {
  const root = join(dir, `app-${apps++}`);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
};

describe("whether an app asks for <Image art> or <Image focus>", () => {
  const image = 'import { Image } from "borgo-framework";\n';
  const no: Record<string, string> = {
    "the props written": `${image}export default () => <Image src="/a.jpg" alt="" width={1} height={1} />;`,
    "a renamed import": 'import { Image as Picture } from "borgo-framework";\nexport default () => <Picture src="/a.jpg" alt="" />;',
    "art and focus of something else": `${image}const art = { focus: 1, Image: 2 };\nexport default () => <><input ref={(e) => e?.focus()} /><b>{art.focus}{art.Image}</b><Image src="/a.jpg" alt="" /></>;`,
    "another Image": 'import { Image } from "./image";\nimport { api } from "borgo-framework";\nexport default (p) => <Image {...p} art={[]} onClick={api} />;',
    "none": 'import { api } from "borgo-framework";\nexport const x = [api, "art", "focus"];',
  };
  const yes: Record<string, string> = {
    art: `${image}export default () => <Image src="/a.jpg" alt="" art={[]} />;`,
    focus: `${image}export default () => <Image src="/a.jpg" alt="" focus="top" />;`,
    "a renamed one": 'import { Image as P } from "borgo-framework";\nexport default () => <P src="/a.jpg" alt="" focus="top" />;',
    "a spread": `${image}export default (props) => <Image {...props} />;`,
    "the component handed on": `${image}export const Other = Image;`,
    "createElement": `${image}import { createElement } from "react";\nexport default () => createElement(Image, { focus: "top" });`,
    "in a prop of another": `${image}export default () => <Image src="/a.jpg" alt={<Image src="/b.jpg" focus="top" alt="" />} />;`,
    "in a shorthand": `${image}export const parts = { Image };`,
    "exported again": 'export { Image } from "borgo-framework";',
    "exported whole": 'export * from "borgo-framework"; // Image',
    "a namespace": 'import * as borgo from "borgo-framework";\nexport default (p) => <borgo.Image {...p} />;',
    "an import()": 'export const load = () => import("borgo-framework").then((m) => m.Image);',
    "a file that does not parse": `${image}export default () => <Image`,
  };
  for (const [name, text] of Object.entries(no)) test(`no: ${name}`, () => expect(asksArt("page.tsx", text)).toBe(false));
  for (const [name, text] of Object.entries(yes)) test(`yes: ${name}`, () => expect(asksArt("page.tsx", text)).toBe(true));
  test("yes: a file that is not read as JavaScript", () => expect(asksArt("page.mdx", `${image}<Image src="/a.jpg" alt="" />`)).toBe(true));
});

describe("whether an app asks a subscription to resume", () => {
  const asks = (body: string, path = "pages/a.tsx") => usesDefine(false, app({ [path]: body }))[RESUME];
  const call = 'import { subscribe } from "borgo-framework";\n';
  test("yes, however it is written", () => {
    for (const options of ["{ resume: true }", "{ shared: true, resume }", '{ "resume": true }', "{\n  // from where it was\n  resume: true,\n}", "Object.assign({}, { resume: on })"]) {
      expect(asks(`${call}subscribe("a", f, ${options});`), options).toBe("true");
    }
    expect(asks(`${call}const o = {}; o.resume = true; subscribe("a", f, o);`)).toBe("true");
    expect(asks('import { resubscribe } from "borgo-framework";\nresubscribe();')).toBe("true");
  });
  test("no, where nobody does", () => {
    expect(asks(`${call}subscribe("a", f, { shared: true }); // we resume the talk`)).toBe("false");
    expect(asks("export const pages = <p>Download my resume</p>;")).toBe("false");
  });
  test("always yes under dev", () => {
    expect(usesDefine(true, app({ "pages/a.tsx": "" }))).toEqual({ [RESUME]: "true", [ART]: "true" });
  });
});

test("a package that asks is found among the modules of the bundle, and only one that knows borgo is read", () => {
  const code = 'import { subscribe, Image } from "borgo-framework"; subscribe("a", f, { resume: true }); export const I = Image;';
  const root = app({
    "node_modules/live/package.json": JSON.stringify({ peerDependencies: { "borgo-framework": "2" } }),
    "node_modules/live/index.js": code,
    "node_modules/other/package.json": "{}",
    "node_modules/other/index.js": code,
  });
  const of = (name: string) => ({ inputs: { [join(root, "node_modules", name, "index.js")]: {}, [join(import.meta.dir, "../src/client-api.ts")]: {} } });
  const none = { [RESUME]: "false", [ART]: "false" };
  const define = { ...none };
  expect(learnUses(define, of("other"))).toBe(false);
  expect(define).toEqual(none);
  expect(learnUses(define, of("live"))).toBe(true);
  expect(define).toEqual({ [RESUME]: "true", [ART]: "true" });
  // an island of another framework, by its file
  const island = { [RESUME]: "false", [ART]: "true" };
  const svelte = app({ "islands/A.svelte": '<script>\nimport { subscribe } from "borgo-framework/client";\nsubscribe("a", f, { resume: true });\n</script>' });
  expect(learnUses(island, { inputs: { [join(svelte, "islands/A.svelte")]: {} } })).toBe(true);
  // and it is not learned twice: a bundle made again for it is the last
  expect(learnUses(define, of("live"))).toBe(false);
});

const HOST = join(import.meta.dir, "../../../examples/tasks");
test.skipIf(!existsSync(join(HOST, "node_modules/react")))("a package that asks has the page bundled again with what it asks for", async () => {
  const root = mkdtempSync(join(HOST, "borgo-uses-"));
  const cwd = process.cwd();
  const files: Record<string, string> = {
    "package.json": '{ "name": "uses", "private": true, "type": "module" }',
    "tsconfig.json": '{ "compilerOptions": { "jsx": "react-jsx" } }',
    "index.html": readFileSync(join(import.meta.dir, "../../create-borgo/templates/base/index.html"), "utf8"),
    "style.scss": "body { color: red; }\n",
    "pages/index.tsx": 'import { listen } from "live";\nexport default () => <button onClick={listen}>listen</button>;\n',
    "node_modules/live/package.json": '{ "name": "live", "type": "module", "main": "index.js", "peerDependencies": { "borgo-framework": "2" } }',
    "node_modules/live/index.js": 'import { subscribe } from "borgo-framework";\nexport const listen = () => subscribe("a", () => {}, { RESUME: true });\n',
  };
  const shipped = async (option: string) => {
    writeFileSync(join(root, "node_modules/live/index.js"), files["node_modules/live/index.js"]!.replace("RESUME", option));
    await buildAssets(false);
    const { files: written } = JSON.parse(readFileSync(".borgo/build-output.json", "utf8")) as { files: string[] };
    // (and what the bundle made first wrote is not left there)
    const js = written.filter((name) => name.endsWith(".js"));
    return { js, text: js.map((name) => readFileSync(join("public/assets", name), "utf8")).join("\n") };
  };
  try {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    mkdirSync(join(root, "public"));
    process.chdir(root);
    const asked = await shipped("resume");
    expect(asked.text).toContain("&resume=");
    expect(asked.text).not.toContain("resume must be written");
    expect(readdirSync("public/assets").filter((name) => name.endsWith(".js")).sort()).toEqual([...asked.js].sort());
    expect((await shipped("shared")).text).not.toContain("&resume=");
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

// The pages' bundle is made before that of the "use client" boundaries where the two are apart, so what a package of a
// boundary asks for is learned after the pages were made without it. The two share no file, or this would be a page
// whose subscribe is the other's; and where they are one bundle, it is made again as one
test.skipIf(!existsSync(join(HOST, "node_modules/react"))).each([
  ["one bundle", false],
  ["bundles of their own", true],
])("the pages and the boundaries of an app cannot disagree on it: %s", async (_name, apart) => {
  const root = mkdtempSync(join(HOST, "borgo-uses-"));
  const cwd = process.cwd();
  const engine = process.env.BORGO_ENGINE;
  const files: Record<string, string> = {
    "package.json": '{ "name": "uses", "private": true, "type": "module" }',
    "tsconfig.json": '{ "compilerOptions": { "jsx": "react-jsx", "paths": { "@/*": ["./*"] } } }',
    "index.html": readFileSync(join(import.meta.dir, "../../create-borgo/templates/base/index.html"), "utf8"),
    "style.scss": "body { color: red; }\n",
    "islands/Dot.tsx": 'import { subscribe } from "borgo-framework";\nexport default () => <i onClick={() => subscribe("a", () => {}, { shared: true })}>.</i>;\n',
    "pages/whole.tsx": 'import { subscribe } from "borgo-framework";\nexport default () => <b onClick={() => subscribe("a", () => {}, { shared: true })}>w</b>;\n',
    "pages/server.tsx": 'import { Island } from "borgo-framework";\nimport { Listen } from "@/components/Listen";\nexport const hydrate = false;\nexport default () => <main><Listen /><Island name="Dot" /></main>;\n',
    "components/Listen.tsx": '"use client";\nimport { listen } from "live";\nexport const Listen = () => <button onClick={listen}>listen</button>;\n',
    "node_modules/live/package.json": '{ "name": "live", "type": "module", "main": "index.js", "peerDependencies": { "borgo-framework": "2" } }',
    "node_modules/live/index.js": 'import { subscribe } from "borgo-framework";\nexport const listen = () => subscribe("a", () => {}, { shared: true, resume: true });\n',
    ...(apart ? { "client.config.ts": 'import { defineClient } from "borgo-framework";\nexport const client = defineClient({ islands: true, plugins: [{ name: "none", setup() {} }] });\n' } : {}),
  };
  // every file a page may come to load: what each imports, statically or when it is due
  const reach = (start: string) => {
    const seen = new Map<string, string>();
    const take = (name: string) => {
      if (seen.has(name)) return;
      seen.set(name, readFileSync(join("public/assets", name), "utf8"));
      for (const [, next] of seen.get(name)!.matchAll(/"\.\/([A-Za-z0-9_-]+\.js)"/g)) take(next!);
    };
    take(start);
    return seen;
  };
  const dials = (of: Map<string, string>) => [...of.values()].filter((js) => js.includes("subscribe: topic "));
  try {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    mkdirSync(join(root, "public"));
    process.chdir(root);
    process.env.BORGO_ENGINE = "2";
    await buildAssets(false);
    const { entries } = JSON.parse(readFileSync(".borgo/build-output.json", "utf8")) as { entries: Record<string, string> };
    const index = JSON.parse(readFileSync(".borgo/boundaries.json", "utf8")) as Record<string, { entry: string }>;
    const boundary = reach(index["server.tsx"]!.entry.split("/").pop()!);
    const others = ["client.js", "islands-client.js"].map((name) => reach(entries[name]!));
    // one subscribe in each, and the one of the boundary resumes, on a socket of its own and on the shared one
    for (const of of [boundary, ...others]) expect(dials(of)).toHaveLength(1);
    expect(dials(boundary)[0]).toContain("&resume=");
    expect([...boundary.values()].join("")).not.toContain("resume must be written");
    expect([...boundary].filter(([name]) => name.includes("shared-socket") || name.startsWith("b-")).some(([, js]) => js.includes("resubscribeShared"))).toBe(true);
    for (const of of others) {
      if (apart) {
        expect(dials(of)[0]).toContain("resume must be written");
        expect([...of.keys()].filter((name) => boundary.has(name))).toEqual([]);
      } else expect(dials(of)[0]).toBe(dials(boundary)[0]!);
    }
  } finally {
    if (engine === undefined) delete process.env.BORGO_ENGINE;
    else process.env.BORGO_ENGINE = engine;
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

describe("the bundle of an app that uses none of them", () => {
  let brief: typeof whole & { registerCsrf: typeof registerCsrf; registerImageRuntime: typeof registerImageRuntime };
  let text = "";
  beforeAll(async () => {
    writeFileSync(join(dir, "all.ts"), 'export * from "../../src/index"; export { registerCsrf, registerImageRuntime } from "../../src/internal";');
    const define = { ...buildDefine(false, {}), ...slotsDefine(false), ...mutationsDefine(false), ...tenantsDefine(false), ...navigationDefine(false), ...usesDefine(false, app({ "a.ts": "" })), ...imageRemoteDefine(false) };
    const built = await Bun.build({ entrypoints: [join(dir, "all.ts")], outdir: join(dir, "out"), target: "browser", minify: true, define, external: ["react", "react-dom"] });
    text = await built.outputs[0]!.text();
    brief = (await import(built.outputs[0]!.path)) as typeof brief;
    const react = { createElement, createContext, useContext, useSyncExternalStore, Fragment, preload } as never;
    brief.registerCsrf(react);
    registerCsrf(react);
    registerImageRuntime({ widths: [128, 640], formats: ["avif", "webp"] } as never);
  });
  afterAll(() => {
    registerImageRuntime(null as never);
    registerCsrf(null as never);
  });

  const drawn = (Image: unknown, props: object) => renderToStaticMarkup(createElement(Image as ComponentType<object>, props));
  const refusal = (Image: unknown, props: object) => {
    try {
      drawn(Image, props);
    } catch (error) {
      return (error as Error).message;
    }
    return "";
  };
  const record = { src: "/assets/a-800.jpg", width: 800, height: 400, blur: "data:image/webp;base64,AAAA", sources: [{ type: "image/avif", candidates: [["/assets/a-64.avif", 64], ["/assets/a-800.avif", 800]] }, { type: "image/jpeg", candidates: [["/assets/a-64.jpg", 64], ["/assets/a-800.jpg", 800]] }] };

  test("draws the pictures the whole code draws, to the byte", () => {
    const pictures: object[] = [
      { src: record, alt: "a" },
      { src: record, alt: "", sizes: "100vw", placeholder: "blur", className: "wide", style: { borderRadius: 4 } },
      { src: record, alt: "", priority: true, width: 200 },
      { src: "/photos/a.jpg", alt: "", width: 640, height: 480 },
      { src: "store:avatars/0f3a", alt: "", width: 64, height: 64, sizes: "4rem", priority: true },
      { src: "images/team/a.jpg", alt: "", width: 64, height: 64, id: "x", "data-a": 1 },
    ];
    for (const props of pictures) {
      const said = drawn(whole.Image, props);
      expect(said).toContain("<img");
      expect(drawn(brief.Image, props)).toBe(said);
    }
  });

  test("refuses what the whole code refuses", () => {
    const refused: object[] = [
      { src: "https://media.example.com/a.jpg", alt: "", width: 1, height: 1 },
      { src: "HTTP://media.example.com/a.jpg", alt: "", width: 1, height: 1 },
      { src: "//media.example.com/a.jpg", alt: "", width: 1, height: 1 },
      { src: "javascript:alert(1)", alt: "", width: 1, height: 1 },
      { src: "/../a.jpg", alt: "", width: 1, height: 1 },
      { src: "/a.svg", alt: "", width: 1, height: 1 },
      { src: "store:.hidden", alt: "", width: 1, height: 1 },
      { src: "/a.jpg", alt: "" },
      { src: "/a.jpg", width: 1, height: 1 },
      { src: "/a.jpg", alt: "", width: 1, height: 1, placeholder: "blur" },
    ];
    for (const props of refused) {
      expect(refusal(whole.Image, props), JSON.stringify(props)).not.toBe("");
      expect(refusal(brief.Image, props), JSON.stringify(props)).not.toBe("");
    }
    // by the same code
    for (const { Image } of [whole, brief]) expect(refusal(Image, refused[0]!)).toContain("[BORGO_E4101]");
  });

  test("does not draw a picture without the art or the focus it was given: it says so", () => {
    for (const more of [{ art: [{ media: "(max-width: 40rem)", src: record }] }, { focus: "top" }]) {
      expect(refusal(brief.Image, { src: record, alt: "", ...more })).toContain("must be written on the tag");
      expect(refusal(whole.Image, { src: record, alt: "", ...more })).toBe("");
    }
  });

  test("has the config of i18n.ts, and the addresses, of the whole code", () => {
    const configs: object[] = [
      { languages: ["en", "it"] },
      { languages: ["en", "it"], defaultLanguage: "it", origin: "https://example.com/", pathnames: { "/about": { it: "/chi" }, "/g/[...rest]": "/guide/[...rest]" } },
      { languages: ["en", "it"], localePrefix: "as-needed", detect: false },
      { languages: ["en", "it"], localePrefix: "never", cookie: "lang" },
      { languages: ["en", "it"], detect: { countries: { IT: "it" } }, cookie: "lang" },
      { languages: ["en", "it"], detect: true },
    ];
    for (const config of configs) {
      const [a, b] = [whole, brief].map((one) => one.defineI18n(config as never) as unknown as { href(to: string, lang: string, params?: object): string });
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      for (const lang of ["en", "it"]) for (const to of ["/", "/about"]) expect(b!.href(to, lang)).toBe(a!.href(to, lang));
    }
  });

  test("refuses a topic that cannot be, and an option it was built without", () => {
    for (const topic of ["a,b", "", " a", "x".repeat(200)]) {
      for (const { subscribe } of [whole, brief]) expect(() => subscribe(topic, () => {}), topic).toThrow(/^subscribe: topic /);
    }
    expect(() => brief.subscribe("a", () => {}, { resume: true })).toThrow("resume must be written in the app");
  });

  test("holds none of their code, nor the long words", () => {
    for (const said of ["resume=", "__joined", "needs the react the app registers", "a media condition", "defineI18n: languages", "__BORGO_RESUME__", "__BORGO_IMAGE_", "__BORGO_BROWSER__"]) expect(text, said).not.toContain(said);
  });
});
