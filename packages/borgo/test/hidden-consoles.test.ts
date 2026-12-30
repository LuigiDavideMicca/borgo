// On Windows a program started by one that has no console of its own - an
// editor, a service, an agent - opens a window of its own on the screen of
// whoever is there, one for each go build and each rebuild. Every process
// borgo starts asks for none.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";

const packages = join(import.meta.dir, "../..");
// the editor of whoever clicked in the overlay, which is a window
const SEEN = ["dev-errors.ts: found, ...argv.slice(1)"];
const STARTS = new Set(["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"]);

function shown(file: string, source: string): string[] {
  const out: string[] = [];
  const walk = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === "CallExpression") {
      const { callee } = node;
      const name = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && callee.object.name === "Bun" ? callee.property.name : null;
      const text = source.slice(node.start, node.end);
      // (a function handed in under that name takes the arguments alone)
      if (STARTS.has(name) && !/\bwindowsHide: true\b/.test(text) && !(name === "spawn" && text === "spawn(argv)")) out.push(`${file.split("/").at(-1)}: ${text.replace(/\s+/g, " ").replace(/^[\w.]+\(\[?/, "").split("]")[0]}`);
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(parseSync(file, source).program);
  return out;
}

test("every process borgo starts asks windows for no window", () => {
  const files = ["borgo/src", "create-borgo/src"].flatMap((dir) => [...new Bun.Glob("**/*.ts").scanSync(join(packages, dir))].map((file) => `${dir}/${file.replaceAll("\\", "/")}`));
  expect(files.length).toBeGreaterThan(60);
  expect(files.flatMap((file) => shown(file, readFileSync(join(packages, file), "utf8")))).toEqual(SEEN);
  // and one that does not ask is found
  expect(shown("a.ts", `Bun.spawn(["go", "build"], { stdout: "pipe" }); spawnSync("git", ["x"]);`)).toHaveLength(2);
});
