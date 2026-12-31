// What a page of an app asks the browser for, weighed as it is sent: every file, React included, gzipped one by one.
//
// client-bundle.test.ts weighs the two entries borgo generates, with nothing of the app in them. What an app imports
// from "borgo-framework" itself - subscribe, api, useT, <Image>, the config of i18n.ts - is in none of the two, and
// that is where the pages of 2.0 had grown by 750 bytes, and the one with <Image> by 3,600, with that test green. This
// one builds an app, as `borgo build` builds it, that uses what 1.7 had and nothing newer, and holds its pages to
// what they weighed under 1.7.0.
//
// The figures are those of one bun and one react: with others, write the new ones and say in the commit what moved.
//   now:  BORGO_RECORD_BUDGET=1 bun test test/page-weight.test.ts prints them
//   1.7:  the same, with this file copied into packages/borgo/test of a checkout of v1.7.0, that react installed there
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAssets } from "../src/build";

const HOST = join(import.meta.dir, "../../../examples/tasks");
const PHOTO = join(HOST, "images", "harbour.jpg");
const ready = existsSync(join(HOST, "node_modules/react")) && existsSync(PHOTO);

type Weight = { gzip: number; files: number };
const MEASURED_WITH = { bun: "1.5.0", react: "19.3.1" };
// the bundler's import(), a file of its own (393 B) in an app that has pages React hydrates and pages of islands alone:
// the entry of either has it, and React is no longer in both. Every page links it with the rest, so none waits for it
const SPLIT = 1;
const WEIGHTS: Record<string, { now: Weight; then: Weight }> = {
  // 1.7.0: 84276; 2.0 before what an app does not use was taken out: 85213
  hydrated: { now: { gzip: 83888, files: 4 }, then: { gzip: 84276, files: 3 + SPLIT } },
  // 1.7.0: 87548; 2.0 before what an app does not use was taken out: 91261
  pictured: { now: { gzip: 86978, files: 4 }, then: { gzip: 87548, files: 3 + SPLIT } },
  // 1.7.0: 84050; 2.0 before what an app does not use was taken out: 84990
  "[lang]/hello": { now: { gzip: 83665, files: 4 }, then: { gzip: 84050, files: 3 + SPLIT } },
  // 1.7.0: 74948; 2.0 before what an app does not use was taken out: 75807
  // (with an island that is live: the loader, what import() is made of, the islands' own file, React - each linked in the
  // document. The 585 B are what it costs that a page like the next one downloads no React; 58 of them are what is said, once,
  // when React does not come, and 20 that it is asked for again for an island that came near meanwhile. 10 more
  // are the check that a table of islands written for two keys at once is nobody's)
  island: { now: { gzip: 75543, files: 4 }, then: { gzip: 74948 + 600, files: 2 + SPLIT + 1 } },
  // with visible islands alone, before one is near: React was downloaded here too
  waiting: { now: { gzip: 1757, files: 2 }, then: { gzip: 74948, files: 2 } },
};
// a name the minifier chose otherwise moves the gzip of a file by some bytes with no change in it
const MARGIN = 24;

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "weight", private: true, type: "module" }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] }, jsx: "react-jsx" } }),
  "style.scss": "body { color: rebeccapurple; }\n",
  "index.html": readFileSync(join(import.meta.dir, "../../create-borgo/templates/base/index.html"), "utf8"),
  "i18n.ts": 'import { defineI18n } from "borgo-framework";\nexport const i18n = defineI18n({ languages: ["en", "it"], defaultLanguage: "en", origin: "https://example.com", pathnames: { "/hello": { it: "/ciao" } } });\n',
  "messages/en.json": '{ "hello": "Hello {name}" }',
  "messages/it.json": '{ "hello": "Ciao {name}" }',
  // /_image on, and no site named
  "images.ts": 'import { defineImages } from "borgo-framework";\nexport const images = defineImages({ runtime: { widths: [128, 640] } });\n',
  "islands/Counter.tsx": 'import { useState } from "react";\nexport default function Counter({ start = 0 }: { start?: number }) {\n  const [n, setN] = useState(start);\n  return <button onClick={() => setN(n + 1)}>{n}</button>;\n}\n',
  "pages/_layout.tsx": 'import type { ReactNode } from "react";\nexport default ({ children }: { children?: ReactNode }) => <main>{children}</main>;\n',
  "pages/hydrated.tsx": `import { useEffect, useState } from "react";
import { ApiError, CsrfField, api, apiFetch, navigate, revalidate, subscribe, useActionPending, useHydrated } from "borgo-framework";
export default function Hydrated() {
  const [said, say] = useState("");
  const { pending } = useActionPending();
  useEffect(() => {
    const own = subscribe("own", (event) => say(event));
    const shared = subscribe("shared", () => void revalidate(), { shared: true });
    return () => (own.close(), shared.close());
  }, []);
  const save = () => (api as (route: string) => Promise<unknown>)("GET /api/x").catch((error) => say(error instanceof ApiError ? String(error.status) : "")).then(() => apiFetch("/api/x", { method: "POST" })).then(() => navigate("/pictured"));
  return <form method="post"><CsrfField /><button disabled={pending} onClick={save}>{useHydrated() ? said : "..."}</button></form>;
}
`,
  "pages/pictured.tsx": `import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";
export default () => <><Image src={harbour} alt="" sizes="100vw" placeholder="blur" /><Image src="/uploads/a.jpg" alt="" width={640} height={480} /></>;
`,
  "pages/island.tsx": 'import { Island } from "borgo-framework";\nexport const hydrate = false;\nexport default () => <Island name="Counter" props={{ start: 1 }} />;\n',
  "pages/[lang]/hello.tsx": 'import { useLanguage, useT } from "borgo-framework";\nexport default () => <p>{useT()("hello", { name: useLanguage().lang })}</p>;\n',
};

let dir = "";
const pages: Record<string, { gzip: number; files: number; names: string[]; text: string }> = {};

// the files a document names, and those its page then imports: each entry with all it imports statically
function sent(starts: string[]) {
  const texts = new Map<string, string>();
  const take = (name: string) => {
    if (texts.has(name)) return;
    const text = readFileSync(join(dir, "public/assets", name), "utf8");
    texts.set(name, text);
    for (const [, next] of text.matchAll(/(?:\bfrom|\bimport)\s*"\.\/([^"]+\.js)"/g)) take(next!);
  };
  for (const start of starts) take(start);
  // (weighed under one name: a chunk's is a hash of what it holds)
  const weigh = (text: string) => Bun.gzipSync(Buffer.from(text.replace(/-[a-z0-9]{8}\.js/g, "-00000000.js")), { level: 9 }).length;
  return { gzip: [...texts.values()].reduce((sum, text) => sum + weigh(text), 0), files: texts.size, names: [...texts.keys()], text: [...texts.values()].join("\n") };
}

beforeAll(async () => {
  if (!ready) return;
  dir = mkdtempSync(join(HOST, "borgo-page-weight-"));
  for (const [path, body] of Object.entries(FILES)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  mkdirSync(join(dir, "public"));
  mkdirSync(join(dir, "images"));
  writeFileSync(join(dir, "images/harbour.jpg"), readFileSync(PHOTO));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    await buildAssets(false);
  } finally {
    process.chdir(cwd);
  }
  const built = JSON.parse(readFileSync(join(dir, ".borgo/build-output.json"), "utf8")) as { entries: Record<string, string>; modules: { pages: Record<string, string[]>; islands: { entry: string[]; react: string[] } } };
  for (const name of ["hydrated", "pictured", "[lang]/hello"]) pages[name] = sent([built.entries["client.js"]!, ...built.modules.pages[`${name}.tsx`]!]);
  // a page whose islands are far below, and one with an island that is live
  const far = [built.entries["islands-client.js"]!, ...built.modules.islands.entry];
  pages.waiting = sent(far);
  pages.island = sent([...far, ...built.modules.islands.react]);
}, 120_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const react = ready ? (JSON.parse(readFileSync(join(HOST, "node_modules/react/package.json"), "utf8")) as { version: string }).version : "";

describe.skipIf(!ready)("the pages of an app that uses nothing newer than 1.7", () => {
  test("weigh no more than they did there, and ask for no more files", () => {
    const measured = Object.fromEntries(Object.entries(pages).map(([name, { gzip, files }]) => [name, { gzip, files }]));
    if (process.env.BORGO_RECORD_BUDGET === "1") return console.log(JSON.stringify({ bun: Bun.version, react, measured }, null, 2));
    expect({ bun: Bun.version, react }, "the figures of this file are another bun's or another react's: measure both again, as its head says").toEqual(MEASURED_WITH);
    for (const [name, { now, then }] of Object.entries(WEIGHTS)) {
      const page = measured[name]!;
      expect(page.files, `${name}: files`).toBe(now.files);
      expect(now.files).toBeLessThanOrEqual(then.files);
      const said = `${name}: ${page.gzip} B gzip, ${now.gzip} when it was recorded and ${then.gzip} under 1.7.0`;
      expect(page.gzip, said).toBeLessThanOrEqual(Math.min(now.gzip + MARGIN, then.gzip));
      // a saving is recorded too: left unrecorded, it is room the next change grows into unseen
      expect(page.gzip, said).toBeGreaterThanOrEqual(now.gzip - MARGIN);
    }
  });
});
