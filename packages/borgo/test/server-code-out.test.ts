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
