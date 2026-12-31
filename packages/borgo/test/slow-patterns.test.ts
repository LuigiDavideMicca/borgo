// Patterns that took seconds of what an app may well have in its files: a banner
// of slashes, a run of comments, a page of blanks. Found by code scanning.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { asksResume } from "../src/client-uses";
import { withoutShellLinks } from "../src/router";
import { withSources } from "../src/tailwind";

const dir = join(import.meta.dir, "app");
// (the slow ones took from one second to more than twenty-five)
const LIMIT = 500;
const timed = <T>(run: () => T): T => {
  const began = performance.now();
  const said = run();
  expect(performance.now() - began).toBeLessThan(LIMIT);
  return said;
};
// (of a text and not of a file: Windows Defender alone reads one of these for twenty seconds)
const asks = (text: string) => timed(() => asksResume("subscribe();\n" + text));

test("whether an app asks for resume is read at once, whatever its comments", () => {
  for (const text of ["{\n" + "/".repeat(60) + "\n}", "{\n" + "/* a */ ".repeat(5_000) + "\n}", "{\n" + "// a\n".repeat(5_000) + "}", "\n".repeat(100_000) + "x", "{" + " ".repeat(100_000) + "x", "{" + "/*".repeat(50_000)]) expect(asks(text)).toBe(false);
  for (const text of ["f({ resume: true })", "f({\n  // a word on it\n  resume: true })", "f({ /* one */ /* two */ resume, a })", "f({ // a word\n  resume = false })", "f({ at: \"https://a.example\", /* on */ resume })", "f({\n" + "/".repeat(60) + "\n  resume: true })", "const o = {\n  a,\n  resume,\n}", "  resume: true", "o.resume = 1", "f('resume')", "resubscribe()"]) expect(asks(text), text).toBe(true);
  expect(asks("the word resume in a sentence")).toBe(false);
});

test("the folders of a stylesheet are named after its imports, whatever its comments", () => {
  const outside = join(dir, "..", "other");
  const put = (css: string) => timed(() => withSources(css, [outside], dir));
  const note = "/* note */\n".repeat(5_000);
  expect(put(`@import "tailwindcss";\n${note}a{}`)).toStartWith('@import "tailwindcss";\n@source ');
  expect(put(`${note}@import "tailwindcss";\na{}`)).toStartWith(`${note}@import "tailwindcss";\n@source `);
  expect(put(`/* a * b ** */ @charset "utf-8"; /***/ @import "a";\nb{}`)).toStartWith('/* a * b ** */ @charset "utf-8"; /***/ @import "a";\n@source ');
  expect(put("/* never closed ".repeat(5_000))).toStartWith("@source ");
});

test("index.html's links are taken out at once, with the blanks before them", () => {
  const icon = new Set(["icon"]);
  expect(timed(() => withoutShellLinks(" ".repeat(200_000) + "x", icon))).toHaveLength(200_001);
  expect(withoutShellLinks('<head>\n  \t<link rel="icon" href="/a.svg">\n  <link rel="stylesheet" href="/a.css">\n</head>', icon)).toBe('<head>\n  <link rel="stylesheet" href="/a.css">\n</head>');
});

// %c in an address took the place of the error that was to follow it
test("what a page says in the console names an address as a value, and not as its format", async () => {
  const said: string[] = [];
  for await (const file of new Glob("**/*.ts").scan(join(import.meta.dir, "../src"))) {
    for (const [line] of readFileSync(join(import.meta.dir, "../src", file), "utf8").matchAll(/console\.\w+\(`[^`]*\$\{(?:url|path|href|address|to)\b[^`]*`, .*/g)) said.push(`${file}: ${line}`);
  }
  expect(said).toEqual([]);
});
