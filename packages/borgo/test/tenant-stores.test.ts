// What the render half keeps between two renders (docs/design/tenancy.md, I3):
// each module-level variable something can be put into has a line in
// tenant-stores.txt that says how one tenant's is kept from another's, or why
// it is everybody's. The Go half has the same test, by type
// (tenants_stores_test.go); this one reads the source, which is formatted, so
// what is at the module's level begins its line. What a function keeps in a
// variable of its own for the process - the memory of tenants-server.ts, a
// cache serve() makes - it does not see.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../src");

// a declaration, with everything up to the next line that begins one
const DECLARED = /^(?:export )?(let|var|const) ([\w$]+)([^\n]*(?:\n(?![\w/}])[^\n]*)*)/gm;
// what cannot hold anything given to it
const INERT = /^new (RegExp|TextEncoder|TextDecoder|URL|Error|Intl\.\w+)\b/;

export function storesOf(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, how, name, rest] of source.matchAll(DECLARED)) {
    // the others of one declaration: let a, b = null
    const line = rest!.split("\n")[0]!;
    const others = [...line.matchAll(/, ([\w$]+)(?=[,;]| = (?:null|undefined|0|false|""|new |\[\]|\{\})|$)/g)].map((one) => one[1]!);
    if (how !== "const") {
      for (const one of [name!, ...others]) found.set(one, how!);
      continue;
    }
    if (/ = new /.test(line)) for (const one of others) found.set(one, "new");
    // the value begins after the first = that is no part of a type's arrow
    const value = rest!.replace(/^[^=]*(?:=>[^=]*)*=(?![>=])\s*/, "").replace(/;\s*$/, "").trim();
    const kind = /^(new [\w$.]+|\[|\{|Object\.create\(null\)|Array\b|structuredClone)/.exec(value)?.[0];
    if (!kind || INERT.test(value)) continue;
    const at = name!.replace(/\$/g, "\\$");
    // a table is written out, and nothing in its module puts more into it
    const changed = new RegExp(
      `(?<![\\w$.])${at}(\\.(set|add|delete|clear|push|pop|shift|unshift|splice|sort|reverse|fill)\\(|(\\??\\.[\\w$]+|\\[[^\\]\\n]*\\])+!?\\s*([-+*/|&?]{0,2}=(?!=)|\\+\\+|--)|\\.length = )|delete ${at}[.[]|Object\\.assign\\(${at}\\b`,
    );
    const written = /^(new (Set|Map)\(\s*\[|\[\s*[^\]\s]|\{\s*[^}\s])/.test(value);
    if (written && !changed.test(source)) continue;
    found.set(name!, kind);
  }
  return found;
}

test("every module-level store of the render half says how tenants are apart in it", () => {
  const found = new Map<string, string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx,js}").scanSync(SRC)) {
    const path = file.replaceAll("\\", "/");
    for (const [name, kind] of storesOf(readFileSync(join(SRC, file), "utf8").replaceAll("\r\n", "\n"))) found.set(`${path}:${name}`, kind);
  }
  expect(found.size).toBeGreaterThan(50);
  const decided = new Map<string, string>();
  for (const line of readFileSync(join(import.meta.dir, "tenant-stores.txt"), "utf8").split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const [, file, names, , why] = /^([^\s:]+):(\S+)\s+(tenant|shared|setting|request|browser|build)\s+(.{5,})$/.exec(line) ?? [];
    if (!file || !names || !why) throw new Error(`want FILE:NAME,NAME tenant|shared|setting|request|browser|build and the reason: ${line}`);
    for (const one of names.split(",")) {
      if (decided.has(`${file}:${one}`)) throw new Error(`${file}:${one} twice`);
      decided.set(`${file}:${one}`, why);
    }
  }
  expect([...found].filter(([name]) => !decided.has(name)).map((one) => one.join(" "))).toEqual([]);
  expect([...decided.keys()].filter((name) => !found.has(name))).toEqual([]);
});

test("a store is seen however it is written, and a table is none", () => {
  const seen = storesOf(`
let last = "";
export let current: Foo | null = null;
const empty = new Map<string, number>();
export const typed: Map<string, () => void> = new Map();
const weak = new WeakMap<object, string>();
const list: string[] = [];
const bag: Record<string, string> = {};
const own = new Lru(9);
const grown = new Set(["a"]);
const table = { a: 1 };
const long = new Map(
  [["a", 1]],
);
function use() {
  grown.add("b");
  table.a = 2;
  let inner = 1;
}
let one, two;
let three = 0, four = null;
const five = new Map(), six = new Map();
const FIXED = new Set(["a"]);
const NAMES = ["a", "b"];
const WORDS = { a: 1 };
const RE = new RegExp("a");
const arrow = (a: string) => a;
`);
  expect([...seen.keys()].sort()).toEqual(["last", "current", "empty", "typed", "weak", "list", "bag", "own", "grown", "table", "one", "two", "three", "four", "five", "six"].sort());
});
