// What the browser half of navigation by data is, read as a source and weighed as built (src/navigation-client.js). What
// it does is e2e/navigation-client.e2e.ts's, in three browsers.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { boundaryEntrySource, NAVIGATION } from "../src/boundaries";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const source = readFileSync(at("../src/navigation-client.js"), "utf8").replaceAll("\r\n", "\n");
const code = source.replace(/^\s*\/\/.*$/gm, "");
const count = (re: RegExp) => code.match(re)?.length ?? 0;

test("one place where text is read as markup, and none where it is read as code", () => {
  expect(count(/innerHTML/g)).toBe(1);
  expect(code).toContain("const markup = (el, html) => (el.innerHTML = html);");
  // (called for the raw node alone, where it is made and where it changes)
  expect(code.match(/.*\bmarkup\(.*/g)!.map((line) => line.trim())).toEqual(['if (kind === "r") markup(e, z);', "else if (z !== was[3]) todo.push(() => markup(el, z));"]);
  expect(code).toContain('if (kind === "h") kids(p.e.o, p.e, n, 3, heap);\n    else if (z !== was[3])');
  expect(count(/outerHTML|insertAdjacentHTML|createContextualFragment|setHTML|DOMParser|srcdoc|document\.write|\beval\b|\bFunction\b|setTimeout|<template/g)).toBe(0);
  // what is written on an element that is not an attribute: a sound that is off, the choice a select had, and the file and the
  // password that do not go to another address
  expect(code.match(/\bel?\.(?!innerHTML|message)\w+ = /g)).toEqual(["el.muted = ", "el.value = "]);
  expect(code.match(/Reflect\.set\(.*/g)).toEqual(['Reflect.set(HTMLInputElement.prototype, "value", "", el);']);
  // and a node is asked nothing by name: a form answers with its control of that name
  expect(count(/\.(nextSibling|previousSibling|parentNode|firstChild|lastChild|remove|append|replaceWith)\b/g)).toBe(0);
});

// (6,000 of them before it changed a page in place)
// (770 B of it are the forms of a page whose address changes: decision 53)
// (78 B of it are the rows of React's islands: a marker alone mounts nothing, decision 61)
// (11 B: the first island of a tab may come in a late part, and its entry is there before it is drawn)
const BUDGET = 8_855;
test(`the reader and applier are within ${BUDGET} B gzip`, async () => {
  const built = await Bun.build({ entrypoints: ["/reader.js"], files: { "/reader.js": `export { clear, navigate } from ${JSON.stringify(at("../src/navigation-client.js"))};` }, minify: true, target: "browser", define: { "globalThis.__BORGO_OVERS__": "false", "globalThis.__BORGO_ADAPTERS__": "false" } });
  const out = await built.outputs[0]!.text();
  expect(out).not.toContain("import{");
  expect(Bun.gzipSync(Buffer.from(out), { level: 9 }).length).toBeLessThanOrEqual(BUDGET);
});

// (the entry with one client component that is nothing, React outside: as boundaries-budget.test.ts weighs it)
const GROWS = 504;
test(`the entry of a server page grows by ${GROWS} B gzip at most`, async () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-nav-entry-"));
  try {
    const runtime = readFileSync(at("../src/boundary-runtime.js"), "utf8").replaceAll("\r\n", "\n");
    const external = ["react", "react-dom", "react-dom/client", "react/jsx-runtime"];
    const page = { modules: [{ file: "gate.tsx", names: ["Gate"] }], borgo: false } as never;
    writeFileSync(join(dir, "gate.js"), "export const Gate = () => null;\n");
    const sizes: number[] = [];
    for (const navigation of [false, true]) {
      const entry = join(dir, `entry-${navigation}.tsx`);
      writeFileSync(entry, boundaryEntrySource(page, runtime, () => join(dir, "gate.js").replaceAll("\\", "/"), { elements: true, navigation }));
      const built = await Bun.build({ entrypoints: [entry], minify: true, target: "browser", external, define: { "process.env.NODE_ENV": '"production"' } });
      sizes.push(Bun.gzipSync(Buffer.from(await built.outputs[0]!.text()), { level: 9 }).length);
    }
    expect(sizes[1]! - sizes[0]!).toBeGreaterThan(50);
    expect(sizes[1]! - sizes[0]!).toBeLessThanOrEqual(GROWS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an entry built without BORGO_NAVIGATION has nothing of it, and one with it is the same runtime and the marked pieces", () => {
  const runtime = readFileSync(at("../src/boundary-runtime.js"), "utf8").replaceAll("\r\n", "\n");
  const page = { modules: [], borgo: false } as never;
  const [without, off, on] = [undefined, false, true].map((navigation) => boundaryEntrySource(page, runtime, (f) => f, { elements: true, navigation }));
  expect(off).toBe(without!);
  expect(without).not.toMatch(/navigation|__bv|flushSync|useInsertionEffect/i);
  expect(on).toContain("export const nav = ");
  expect(on).toContain("__bv");
  expect(runtime.replace(NAVIGATION, "")).not.toMatch(/<\/?navigation>|\bkit\b/);
});
