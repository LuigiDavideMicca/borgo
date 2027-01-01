// What the build refuses of useApi(), and what it lets by: a wrong call is
// another visitor's client, and a wrong refusal is an app that does not build.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { hookMistakes } from "../src/hook-calls";
import { appSourceRefusals } from "../src/permission-calls";

const head = `import { useApi, useApi as mine } from "borgo-framework";\nimport * as borgo from "borgo-framework";\nimport { cache } from "borgo-framework/cache";\n`;
const said = (body: string, top = head) => hookMistakes("pages/x.tsx", top + body, parseSync as never).map((one) => one.said);
const inPart = (body: string) => said(`const Part = async (props) => {\n${body}\n};`);

for (const [name, body, how] of [
  ["a then", `await batch.then(() => useApi()("GET /api/me"));`, ".then()"],
  ["a then that draws", `return batch.then(() => <b>{useApi()("GET /api/me")}</b>);`, ".then()"],
  ["a then, by another name", `batch.then(() => mine());`, ".then()"],
  ["a then, by the namespace", `batch.then(function () { return borgo.useApi(); });`, ".then()"],
  ["a then, with more in it", `batch.then((rows) => { if (rows) { const api = useApi(); return api("GET /api/me"); } });`, ".then()"],
  ["a catch", `batch.catch(async () => useApi());`, ".catch()"],
  ["a timer", `setTimeout(() => useApi(), 5);`, "setTimeout()"],
  ["a promise", `await new Promise((done) => done(useApi()));`, "new Promise()"],
  ["a function of the app's", `said = await called(async () => (await useApi()("GET /api/me")).name);`, "called()"],
  ["a loader of a library", `const all = new DataLoader(async (keys) => useApi()("GET /api/me"));`, "new DataLoader()"],
] as const)
  test(`refused in a callback: ${name}`, () => expect(inPart(body)).toEqual([expect.stringContaining(`handed to ${how}, and answers as the visitor of whoever runs it`)]));

for (const [name, body] of Object.entries({
  "the line before": `await sleep(1); const api = useApi();`,
  "in the same expression": `return show(await sleep(1), useApi());`,
  "a branch that goes on": `if (a) { await sleep(1); } const api = useApi();`,
  "a branch that goes on, sometimes": `if (a) { await sleep(1); if (b) return null; } const api = useApi();`,
  "a test": `if (await sleep(1)) { const api = useApi(); }`,
  "a try": `try { await sleep(1); } catch {} const api = useApi();`,
  "a loop": `for (const one of all) await one; const api = useApi();`,
  "a list that is waited for": `for await (const one of all) take(one); const api = useApi();`,
  "a case that falls to the next": `switch (a) { case 1: await sleep(1); case 2: return useApi(); }`,
  "a branch of the same": `const rows = a ? await sleep(1) : []; const api = useApi();`,
}))
  test(`refused after an await: ${name}`, () => expect(inPart(body)).toEqual([expect.stringContaining("after an await, where no component is being drawn")]));

for (const [name, body] of Object.entries({
  "the first line": `const Part = async () => { const api = useApi(); const me = await api("GET /api/me"); return <b>{me}</b>; };`,
  "in the question": `async function Part() { return <b>{await useApi()("GET /api/me")}</b>; }`,
  "a component inside another function": `export function make(kind) { const Part = async () => { const api = useApi(); return <b>{await api("GET /api/me")}</b>; }; return Part; }`,
  "one after an await of the function around it": `export async function make() { await sleep(1); return function Part() { const api = useApi(); return null; }; }`,
  "a hook of the app's": `export function useMe() { const api = useApi(); return () => api("GET /api/me"); }`,
  "a hook with its own name in a call": `const Part = () => { register(function useMe() { return useApi(); }); };`,
  "cache() of the module": `const client = cache(() => useApi());`,
  "cache() in a function": `const make = () => cache(() => useApi());`,
  "a wrapper of the module's": `export default observer(() => { const api = useApi(); return null; });`,
  "a wrapper with a name": `export default withUser("x", function Part() { const api = useApi(); return null; });`,
  "a wrapper in a function": `export const make = () => observer(() => { const api = useApi(); return <b>x</b>; });`,
  "a wrapper in a function, that takes props apart": `export const make = () => styled(({ id }) => show(useApi(), id));`,
  "keep()": `export const Mine = keep("mine", { revalidate: 60 }, async () => { const api = useApi(); return <b>{await api("GET /api/me")}</b>; });`,
  "a list of components": `const Part = () => { const api = useApi(); return rows.map((row) => <Row key={row} api={api} />); };`,
  "a list whose rows ask": `const Part = () => <>{rows.map((row) => { const api = useApi(); return <Row key={row} got={api("GET /api/me")} />; })}</>;`,
  "a list, all at once": `const Part = async () => { const all = await Promise.all(rows.map((row) => useApi()("GET /api/me"))); return all.join(); };`,
  "the client in a callback": `const Part = async () => { const api = useApi(); return (await batch.then(() => api("GET /api/me"))).name; };`,
  "a branch that ends": `const Part = async () => { if (a) { const x = await sleep(1); return x; } const api = useApi(); return null; };`,
  "a branch that ends in its first line": `const Part = async () => { if (a) return await sleep(1); const api = useApi(); return null; };`,
  "a branch that ends either way": `const Part = async () => { if (a) { await sleep(1); if (b) return 1; else throw no; } const api = useApi(); return null; };`,
  "a switch whose cases end": `const Part = async () => { switch (a) { case 1: await sleep(1); return 1; case 2: return useApi(); } };`,
  "the other side": `const Part = async () => { if (a) { await sleep(1); } else { return useApi(); } };`,
  "the other side of a ?": `const Part = async () => (a ? await sleep(1) : useApi());`,
  "an await in a function of its own": `const Part = () => { const later = async () => { await sleep(1); }; const api = useApi(); return null; };`,
  "one called on the spot": `const Part = () => { const me = (() => useApi()("GET /api/me"))(); return null; };`,
  "a name of the file's own": `const Part = () => { const useApi = () => 1; batch.then(() => useApi()); };`,
}))
  test(`let by: ${name}`, () => expect(said(body)).toEqual([]));

test("another's useApi() is not this one", () => {
  expect(said(`const Part = () => { batch.then(() => useApi()); };`, `import { useApi } from "./mine"; // borgo-framework\n`)).toEqual([]);
});
test("the build is told the file, the line and the column", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-hook-calls-"));
  try {
    for (const dir of ["pages", "lib", "test"]) mkdirSync(join(root, dir));
    const wrong = `import { useApi } from "borgo-framework";\nexport const Part = async () => {\n  await wait();\n  const api = useApi();\n};\n`;
    writeFileSync(join(root, "lib/part.tsx"), wrong);
    writeFileSync(join(root, "test/part.tsx"), wrong);
    writeFileSync(join(root, "pages/index.tsx"), `import { can } from "borgo-framework/permissions";\nexport const loader = () => { if (can("a")) return 1; };\n`);
    const [permission, hook, ...more] = await appSourceRefusals(root);
    expect(more).toEqual([]);
    expect(permission).toMatch(/^a permission is asked and its answer is not used:\n {4}pages\/index\.tsx:2:\d+ .*\[BORGO_E4158\]$/);
    expect(hook).toMatch(/^useApi\(\) is called where it cannot be said whose page it is:\n {4}lib\/part\.tsx:4:15 .*\[BORGO_E4217\]$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("a theme asked for in an app with no theme.ts: each file, its line, and what is missing - and nothing in an app that has one", async () => {
  const root = mkdtempSync(join(tmpdir(), "borgo-theme-calls-"));
  try {
    const files = {
      "pages/index.tsx": `import { useTheme } from "borgo-framework";\nexport default () => {\n  const { theme } = useTheme();\n  return <p>{theme}{useTheme().theme}</p>;\n};\n`,
      "islands/Toggle.tsx": `import { ThemeToggle as Mine } from "borgo-framework";\nexport default () => <Mine />;\n`,
      "lib/space.ts": `import * as borgo from "borgo-framework";\nexport const mine = () => borgo.useTheme();\n`,
      // another library's, a type alone, one that is imported and not called, and a test
      "lib/other.tsx": `import { useTheme } from "a-theme"; // not borgo-framework\nexport const x = () => useTheme();\n`,
      "lib/type.ts": `import type { useTheme } from "borgo-framework";\nexport type T = ReturnType<typeof useTheme>;\n`,
      "test/part.tsx": `import { useTheme } from "borgo-framework";\nuseTheme();\n`,
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const warned: string[] = [];
    expect(await appSourceRefusals(root, (line) => warned.push(line))).toEqual([]);
    const why = `and this app has no theme.ts: it throws, and a page that draws it answers 500 - write theme.ts at the app root, export const theme = defineTheme({ default: "system" })`;
    expect(warned.sort()).toEqual([`islands/Toggle.tsx:2:22 draws <ThemeToggle />, ${why}`, `lib/space.ts:2:27 calls useTheme(), ${why}`, `pages/index.tsx:3:21 calls useTheme(), ${why}`]);
    writeFileSync(join(root, "theme.ts"), `import { defineTheme } from "borgo-framework";\nexport const theme = defineTheme({ default: "system" });\n`);
    expect(await appSourceRefusals(root, (line) => warned.push(line))).toEqual([]);
    expect(warned).toHaveLength(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
