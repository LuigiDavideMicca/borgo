// What a page keeps for the server stays out of public/assets, in real builds
// of a small app: under examples/tasks, where react resolves.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAssets, pureForms, serverLeftovers } from "../src/build";

const HOST = realpathSync(join(import.meta.dir, "../../../examples/tasks"));
const cwd = process.cwd();
let dir = "";
let link = "";
const said: string[] = [];

const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const shipped = () =>
  readdirSync(join(dir, "public/assets"))
    .filter((f) => f.endsWith(".js"))
    .map((f) => readFileSync(join(dir, "public/assets", f), "utf8"))
    .join("\n");
const build = async (from = dir) => {
  process.chdir(from);
  const warn = spyOn(console, "warn").mockImplementation((line: string) => void said.push(line));
  try {
    await buildAssets(false);
  } finally {
    warn.mockRestore();
    process.chdir(cwd);
  }
};

beforeAll(() => {
  dir = mkdtempSync(join(HOST, "borgo-server-code-"));
  link = `${dir}-link`;
  symlinkSync(dir, link, "junction");
  write("env.ts", 'import { defineEnv } from "borgo-framework";\nexport const env = defineEnv({ server: { DB_URL: { type: "string", default: "postgres://ENV_SECRET@h/db" } }, client: { BORGO_PUBLIC_NAME: { type: "string", default: "PUBLIC_WORD" } } });\n');
  write("lib/db.ts", 'export const make = (name: string) => ({ x: () => name + "MAKE_CODE" });\n');
  write("pages/index.tsx", 'import { env } from "../env";\nexport default () => <h1>{env.BORGO_PUBLIC_NAME}</h1>;\n');
  write("pages/docs/node_modules.tsx", 'import { make } from "../../lib/db";\nexport const loader = async () => ({ a: make("NAMED_SECRET").x() });\nexport default ({ a }: { a: string }) => <p>{a.length}</p>;\n');
});
afterAll(() => {
  process.chdir(cwd);
  rmSync(link, { recursive: false, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test("env.ts and a page called node_modules keep their server half, from a directory reached by another name too", async () => {
  for (const from of [dir, link]) {
    await build(from);
    const js = shipped();
    expect(js).toContain("PUBLIC_WORD");
    for (const secret of ["ENV_SECRET", "DB_URL", "NAMED_SECRET", "MAKE_CODE"]) expect([from === link, js.includes(secret) && secret]).toEqual([from === link, false]);
  }
}, 60_000);

test("a call at the top of a page that only the loader reads is said; a loader that cannot be taken out is refused", async () => {
  write("pages/top.tsx", 'import { make } from "../lib/db";\nconst handle = make("TOP");\nexport const loader = async () => ({ a: handle.x() });\nexport default () => <p>top</p>;\n');
  said.length = 0;
  await build();
  expect(said.filter((s) => s.includes("pages/top.tsx: handle is used by the server's half alone"))).toHaveLength(1);
  write("pages/top.tsx", 'import { make } from "../lib/db";\nexport const { x: loader } = make("DESTRUCTURED");\nexport default () => <p>top</p>;\n');
  await expect(build()).rejects.toThrow("exports loader in a form the build cannot take out");
}, 60_000);

test("a form's schema only the action reads is dropped with the parser, and one the page reads stays", async () => {
  const form = 'import { defineForm, field as f } from "borgo-framework";\nconst note = defineForm({\n  text: f.text({ min: 1, max: 4321 }),\n});\nexport const action = async ({ request }: { request: Request }) => note.parse(request);\n';
  write("pages/top.tsx", `${form}export default () => <p>top</p>;\n`);
  said.length = 0;
  await build();
  expect([shipped().includes("4321"), said.filter((s) => s.includes("top.tsx"))]).toEqual([false, []]);
  write("pages/top.tsx", `${form}export default () => <p>{Object.keys(note.schema).join()}</p>;\n`);
  await build();
  expect(shipped()).toContain("4321");
}, 60_000);

test("only the schema's own calls are marked: a page's own field, and its own defineForm, are not", () => {
  const from = 'import { defineForm, field } from "borgo-framework";\n';
  const marked = (js: string) => pureForms(js).split("/* @__PURE__ */ ").length - 1;
  expect(marked(`${from}const a = defineForm({\n  t: field.text(),\n  n: field.number({ max: limit() })\n});\nfunction P() {\n  each((field) => {\n    field.text();\n  });\n  const b = defineForm({});\n}\n`)).toBe(3);
  expect(marked('const a = defineForm({ t: field.text() });\n')).toBe(0);
  expect(marked(`${from}defineForm({ t: field.text() });\n`)).toBe(0);
});

test("what the page itself uses, and what reads like a use, is not said", () => {
  const eliminate = new Bun.Transpiler({ loader: "tsx", exports: { eliminate: ["loader"] }, trimUnusedImports: true, treeShaking: true, autoImportJSX: true });
  const left = (source: string) => serverLeftovers(source, eliminate.transformSync(source)).left;
  expect(left('const a = make(); export const loader = () => a; export default () => null;')).toEqual(["a"]);
  expect(left('const a = make(); export const loader = () => a; export default () => a;')).toEqual([]);
  expect(left('const a = make(); export default () => null;')).toEqual([]);
  expect(left('const a = "x"; export const loader = () => a; export default () => null;')).toEqual([]);
});

// docs/mutations.md says that no tag is told to the browser: asked of every file the build serves
test("what a page says to the cache is in no file of the browser, however it is written; and a page that reads its own has it", async () => {
  write("lib/tag.ts", 'export const TAG = "TAG_IMPORTED";\n');
  write("islands/Counter.tsx", "export default function Counter() { return <b>isle</b>; }\n");
  write("pages/_layout.tsx", 'export const tags = ["TAG_LAYOUT"];\nexport default ({ children }: { children: unknown }) => <div>{children as never}</div>;\n');
  write(
    "pages/top.tsx",
    'import { TAG } from "../lib/tag";\nexport const revalidate = 86399, tags = ["TAG_PLAIN", TAG];\nexport const languages = ["x-lang"];\nexport const cacheQuery = ["QUERY_NAME"];\nexport const messages = ["MESSAGES_NAME"];\n' +
      "// a prop of the same name is the page's own\nexport default ({ tags }: { tags?: string[] }) => <p>top {tags?.length}</p>;\n",
  );
  write("pages/named.tsx", 'const own = ["TAG_NAMED"];\nexport { own as tags };\nexport default () => <p>named</p>;\n');
  write("pages/isle.tsx", 'import { Island } from "borgo-framework";\nexport const hydrate = false;\nexport const tags = ["TAG_ISLE"];\nexport default () => <Island name="Counter" props={{}} />;\n');
  // a tags of the app's own, which the page renders: as it was before
  write("pages/blog.tsx", 'export const tags = ["SHOWN_BY_THE_PAGE"];\nexport default () => <p>{tags.join()}</p>;\n');
  // a form the build cannot take out: it passed before 2.0, and is said and not refused
  write("pages/loose.tsx", 'const made = () => ({ tags: ["x"] });\nexport const { tags } = made();\nexport default () => <p>loose</p>;\n');
  said.length = 0;
  await build();
  const js = shipped();
  for (const name of ["TAG_", "86399", "x-lang", "QUERY_NAME", "MESSAGES_NAME"]) expect([name, js.includes(name)]).toEqual([name, false]);
  expect(js).toContain("SHOWN_BY_THE_PAGE");
  expect(said.filter((line) => line.includes("pages/loose.tsx") && line.includes("tags"))).toHaveLength(1);
  for (const page of ["_layout", "named", "isle", "blog", "loose"]) rmSync(join(dir, `pages/${page}.tsx`));
}, 60_000);

// what of the runtime an app with borgo-framework/mutation needs is in its bundle, and in no other: the bundle itself is asked
test("the graph of the bundle says whether the app imports borgo-framework/mutation, not only a look at its files", async () => {
  const has = () => shipped().includes("could not be read again after a mutation");
  write("pages/top.tsx", "// borgo-framework/mutation is named here and not imported\nexport default () => <p>top</p>;\n");
  await build();
  expect(has()).toBe(false);
  // through a file the look leaves out
  write("tests/hook.ts", 'export { useMutation } from "borgo-framework/mutation";\n');
  write("pages/top.tsx", 'import { useMutation } from "../tests/hook";\nexport default () => <button onClick={() => useMutation("POST /api/x" as never)}>top</button>;\n');
  await build();
  expect(has()).toBe(true);
  write("pages/top.tsx", "export default () => <p>top</p>;\n");
}, 60_000);
