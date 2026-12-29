// What .borgo/rules.ts puts in a browser's bundle: the checker and the rules
// of the routes the app's pages name, in the pages that call rules(), and
// nothing in any other
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { rulesAskedFor, rulesTable } from "../src/rules-table";

let root: string;
const write = (name: string, text: string) => {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text);
};
// as borgogen writes it (cmd/borgogen/rules.go), with a form of twelve fields
const rule = (route: string) => `  ${JSON.stringify(route)}: ${JSON.stringify(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${route.slice(10)}${i}`, { kind: "text", required: true, max: 80 + i, format: "email" }])))},\n`;
const RULES = `import { routeRules, type RouteRules, type Rules } from "borgo-framework/rules";

type Fields = { [route: string]: string };

const table: Partial<Record<keyof Fields, Rules>> = {
${["signup", "ad\\min", "orders"].map((name) => rule(`POST /api/${name}`)).join("")}};

export const rules = <Route extends keyof Fields>(route: Route): RouteRules<Fields[Route]> => routeRules(table[route], route as string);
`;

beforeAll(() => {
  root = mkdtempSync(join(import.meta.dir, ".rules-"));
  write(".borgo/rules.ts", RULES);
  write("lib/api.ts", 'export { rules } from "../.borgo/rules";\nexport const place = () => fetch("POST /api/orders");\n');
  write("pages/signup.tsx", "import { rules } from \"../lib/api\";\nconst signup = rules('POST /api/signup');\nglobalThis.check = signup.check;\n");
  write("pages/plain.tsx", 'import { place } from "../lib/api";\nglobalThis.check = place;\n');
  write("pages/orders.tsx", 'globalThis.check = () => fetch("POST /api/ad\\\\min");\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// each entry with all it imports
async function bundled(...entries: string[]) {
  const built = await Bun.build({ entrypoints: entries.map((name) => join(root, "pages", name + ".tsx")), splitting: true, minify: true, metafile: true, plugins: rulesTable(root), naming: "[name]-[hash].[ext]" });
  const text = new Map<string, string>();
  for (const output of built.outputs) text.set(basename(output.path), await output.text());
  const imports = new Map(Object.entries(built.metafile!.outputs).map(([path, o]) => [basename(path), o.imports.map((i) => basename(i.path))]));
  const all = (name: string): string => text.get(name)! + (imports.get(name) ?? []).map(all).join("");
  return Object.fromEntries(entries.map((entry) => [entry, all([...text.keys()].find((name) => name.startsWith(entry + "-"))!)]));
}

test("a page that does not call rules() is sent not one byte of it, beside one that does", async () => {
  const both = await bundled("plain", "signup");
  expect(both.signup).toContain("notEmail");
  for (const said of ["notEmail", "tooLong", "signup0", "rules("]) expect(both.plain).not.toContain(said);
  // all it is, apart from the way its chunks are cut
  expect(both.plain!.length).toBeLessThan(200);
});

test("the checker and a route's rules are under 2 kB gzipped, and the other routes' are not there", async () => {
  const { signup } = await bundled("signup");
  const gzip = Bun.gzipSync(Buffer.from(signup!)).length;
  console.log(`rules() on a form of twelve fields: ${signup!.length} bytes, ${gzip} gzipped`);
  expect(gzip).toBeLessThan(2048);
  expect(signup).toContain("signup11");
  // named by no source beside the word: api() names a route too
  expect(signup).not.toContain("min11");
});

test("a route is found however its string is quoted, and through a file that hands rules on", () => {
  const left = rulesAskedFor(RULES, root);
  expect([left.includes("signup11"), left.includes("orders11"), left.includes("min11")]).toEqual([true, true, false]);
  expect(left).toContain("export const rules");
});

test("no rules.ts, no plugin", () => expect(rulesTable(join(root, "pages"))).toEqual([]));
