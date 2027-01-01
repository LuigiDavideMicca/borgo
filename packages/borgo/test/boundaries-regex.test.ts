import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { best } from "./patience";

// EVERY REGULAR EXPRESSION OF THE FILES THAT MEET A VISITOR'S DATA - keys, texts, attribute values, markup - is
// run against texts of 100,000 characters made to cost the most, and each must answer within a budget. A key of
// digits that did not end in one cost its length squared under /\d+$/ (80,001 characters: 4.7 s of a render that
// is synchronous; security review, note 51, D-1). The expressions are read out of the sources, so one written
// tomorrow is held to this the day it is written.
const FILES = ["boundaries.ts", "boundaries-react.ts", "ssr-string/engine.js", "boundary-runtime.js", "nesting.ts"];
// (what never meets data, with the reason: an expression added here says why)
const NOT_DATA: Record<string, string> = {
  "/^-+|-+$/g": "boundaries.ts: the name of a file of the app, at build",
};
const N = 100_000;
const HOSTILE: string[] = [
  "1".repeat(N) + "x",
  "x" + "1".repeat(N),
  "-".repeat(N) + "x",
  "a".repeat(N) + "!",
  " ".repeat(N) + "x",
  "\t ".repeat(N / 2) + "x",
  "<".repeat(N),
  "</a>".repeat(N / 4) + "<",
  "<a b>".repeat(N / 5) + "<",
  "<a ".repeat(N / 3),
  "\r".repeat(N),
  "\r\n".repeat(N / 2),
  "\0".repeat(N),
  "'\"".repeat(N / 2),
  "--".repeat(N / 2) + "x",
  "a-".repeat(N / 2) + "!",
  "data-" + "a-".repeat(N / 2) + "!",
  "~b" + "1".repeat(N),
  "~b" + "1".repeat(N) + ".",
  "\ud83d".repeat(N),
  "s".repeat(N) + "cript",
  "<s".repeat(N / 2),
  "`$".repeat(N / 2),
  "NaN".repeat(N / 3),
  "A".repeat(N),
  "export ".repeat(N / 7),
  "\n".repeat(N),
];
const BUDGET_MS = 60;

// READ TOKEN BY TOKEN, not by an expression of this file's: every regular expression literal of each file,
// wherever it stands (the first form of this test looked after "=", "(", "," and a few more, and saw none after
// "=>", "{", ";" or "+": security review, note 52, O-2). Comments, strings and templates (with what they hold in
// ${}) are stepped over as what they are; a "/" opens an expression where a value may stand - after an operator,
// an opening bracket, "}" or a keyword - and divides after a name, a number, ")" or "]".
// AND EVERY `RegExp` BUILT WHILE RUNNING is refused unless it is listed here with its reason and the expression
// it comes to, which is then timed like the others: one made of a value is one no test can have run.
const BUILT: Record<string, { why: string; source: string; flags: string }> = {
  'boundaries.ts|const body = (options.elements ? asked : asked.replace(new RegExp(ELEMENTS, "gm"), "")).replace(/^export /gm, "");': {
    why: "ELEMENTS is a constant of the file, and it is run over the runtime's own source at build",
    source: "^// <elements>$[\\s\\S]*?^// </elements>$\\n?",
    flags: "gm",
  },
  'boundaries-react.ts|const tags = new RegExp(`<${name}([^">]*(?:"[^"]*"[^">]*)*)>|</${name}>`, "g");': {
    why: "the render's own token (eight of 0-9a-z, boundaryToken) and nothing else is put in it; it runs over markup",
    source: '<borgo-0000aaaa([^">]*(?:"[^"]*"[^">]*)*)>|</borgo-0000aaaa>',
    flags: "g",
  },
  'boundaries-react.ts|const ours = new RegExp(`<!--~(/?)([cslrmp])(\\\\d+)\\\\.${token}-->|<!--(/?\\\\$)([?!~]?)-->|<template id="([^"]{1,99})"`, "g");': {
    why: "the render's own token (eight of 0-9a-z, boundaryToken) and nothing else is put in it; it runs over markup",
    source: '<!--~(/?)([cslrmp])(\\d+)\\.0000aaaa-->|<!--(/?\\$)([?!~]?)-->|<template id="([^"]{1,99})"',
    flags: "g",
  },
  "ssr-string/engine.js|const VALID_ATTRIBUTE_NAME_REGEX = RegExp(": {
    why: "React's own expression for an attribute's name, of texts written there",
    source: "^[:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD][:A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$",
    flags: "",
  },
};
const KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
export function expressions(text: string): { literals: { source: string; flags: string }[]; built: string[]; odd: string[] } {
  const literals: { source: string; flags: string }[] = [];
  const built: string[] = [];
  const odd: string[] = [];
  const lineAt = (i: number) => text.slice(text.lastIndexOf("\n", i - 1) + 1, (text.indexOf("\n", i) + 1 || text.length + 1) - 1).trim();
  // what stood before: "v" a value (a "/" divides), "o" anything else (a "/" opens an expression)
  let before = "o";
  // the braces open: true for the ${ of a template, which its } goes back into
  const braces: boolean[] = [];
  const name = /[A-Za-z0-9_$\u0080-\uffff]/;
  const template = (i: number): number => {
    // from after a ` or a }: to the closing ` (returns after it) or into a ${ (pushes, returns after it)
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === "`") return (before = "v"), i + 1;
      else if (c === "$" && text[i + 1] === "{") return braces.push(true), (before = "o"), i + 2;
    }
    odd.push("a template that does not end");
    return i;
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") i++;
    else if (c === "/" && text[i + 1] === "/") i = (text.indexOf("\n", i) + 1 || text.length + 1) - 1;
    else if (c === "/" && text[i + 1] === "*") i = (text.indexOf("*/", i + 2) + 2 || text.length + 2) - 0;
    else if (c === '"' || c === "'") {
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === "\\") j++;
        else if (text[j] === "\n") { odd.push("a string that does not end: " + lineAt(i)); break; }
      }
      i = j + 1;
      before = "v";
    } else if (c === "`") i = template(i + 1);
    else if (c === "{") braces.push(false), (before = "o"), i++;
    else if (c === "}") {
      if (braces.pop()) i = template(i + 1);
      else (before = "o"), i++;
    } else if (c === "/" && before === "o") {
      let j = i + 1;
      let inClass = false;
      for (; j < text.length; j++) {
        const d = text[j];
        if (d === "\n") break;
        if (d === "\\") j++;
        else if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
      }
      if (text[j] !== "/") { odd.push("an expression that does not end: " + lineAt(i)); i++; continue; }
      let k = j + 1;
      while (k < text.length && /[a-z]/.test(text[k]!)) k++;
      literals.push({ source: text.slice(i + 1, j), flags: text.slice(j + 1, k) });
      i = k;
      before = "v";
    } else if (name.test(c)) {
      let j = i + 1;
      while (j < text.length && name.test(text[j]!)) j++;
      const word = text.slice(i, j);
      if (word === "RegExp") built.push(lineAt(i));
      before = KEYWORDS.has(word) ? "o" : "v";
      i = j;
    } else {
      before = c === ")" || c === "]" ? "v" : "o";
      // (x++ / y: a value)
      if ((c === "+" || c === "-") && text[i + 1] === c) (before = "v"), i++;
      i++;
    }
  }
  return { literals, built, odd };
}

const found: { file: string; source: string; flags: string }[] = [];
const unlisted: string[] = [];
const odd: string[] = [];
for (const file of FILES) {
  const read = expressions(readFileSync(join(import.meta.dir, "..", "src", file), "utf8").replaceAll("\r\n", "\n"));
  for (const literal of read.literals) found.push({ file, ...literal });
  for (const line of read.built) {
    const listed = BUILT[file + "|" + line];
    if (listed) found.push({ file, source: listed.source, flags: listed.flags });
    else unlisted.push(file + ": " + line);
  }
  odd.push(...read.odd.map((o) => file + ": " + o));
}

test("the reader of expressions: after =>, {, ; and +, in a template's ${}, never in a comment, a string or a division", () => {
  const read = (text: string) => expressions(text).literals.map((l) => `/${l.source}/${l.flags}`);
  expect(read("const f = (s) => /a+$/.test(s);")).toEqual(["/a+$/"]);
  expect(read("if (x) { /b[/]c/g.test(s) }; /d/.test(s)")).toEqual(["/b[/]c/g", "/d/"]);
  expect(read('x = "a" + /e/.source + `t${/f\\}/u.test(s) ? `u${1 / 2}` : 3}v / w /`')).toEqual(["/e/", "/f\\}/u"]);
  expect(read("a = b / c / d; e = (f) / g; h = i[0] / 2 / k; l = m++ / n / o")).toEqual([]);
  expect(read("// /x/ in a comment\n/* /y/ */ 'a /z/ b' \"/q/\"")).toEqual([]);
  expect(read("return /r/.test(a) ? typeof /s/ : void /t/")).toEqual(["/r/", "/s/", "/t/"]);
  expect(expressions("a = new RegExp(b); c = RegExp('d')").built.length).toBe(2);
});

test("no expression of the five files is built while running, but the ones listed with their reason; and the files read whole", () => {
  expect(unlisted).toEqual([]);
  expect(odd).toEqual([]);
});

test("the expressions of the five files were read out of them", () => {
  if (process.env.BORGO_REGEX_TABLE) console.log("READ " + FILES.map((f) => f + " " + found.filter((x) => x.file === f).length).join(", "));
  const per = (file: string) => found.filter((f) => f.file === file).length;
  expect(per("boundaries.ts")).toBeGreaterThanOrEqual(12);
  expect(per("boundaries-react.ts")).toBeGreaterThanOrEqual(2);
  expect(per("ssr-string/engine.js")).toBeGreaterThanOrEqual(10);
  expect(per("boundary-runtime.js")).toBeGreaterThanOrEqual(7);
  expect(per("nesting.ts")).toBeGreaterThanOrEqual(6);
  // (the ones the first reader did not see: after "=>", after "{", after ";" - each is in a file today)
  const sources = found.map((f) => f.source);
  for (const missed of ["[bc]"]) expect(sources).toContain(missed);
  // (ones known to meet data are among them)
  for (const known of ["^(class|id|title|lang|dir|role|(data|aria)-[a-z0-9-]+)$", "^~(\\/?)([bcselrfmp])(\\d+)\\.(.+)$", "[\\r\\0]"]) expect(found.map((f) => f.source)).toContain(known);
});

test(`no expression that can meet data costs more than ${BUDGET_MS} ms on 100,000 characters made to cost the most`, async () => {
  const slow: string[] = [];
  const table: string[] = [];
  const seen = new Set<string>();
  for (const { file, source, flags } of found) {
    const said = `/${source}/${flags}`;
    if (seen.has(file + said)) continue;
    seen.add(file + said);
    if (NOT_DATA[said]) continue;
    let worst = 0;
    let worstOn = 0;
    for (let i = 0; i < HOSTILE.length; i++) {
      const input = HOSTILE[i]!;
      // (one over the budget is measured again: thousands of measures meet a stall of the machine sooner or later)
      // (each time as another expression, which says the same: one that took too long is given up by the engine, and answers at
      // once the second time)
      let n = 0;
      const ms = await best(BUDGET_MS, () => {
        const re = new RegExp(n ? `(?:${source})${"(?:)".repeat(n)}` : source, flags);
        n++;
        re.test(input);
        re.lastIndex = 0;
        input.replace(re, "");
      });
      if (ms > worst) [worst, worstOn] = [ms, i];
      if (ms > 2_000) break;
    }
    table.push(`${worst.toFixed(1).padStart(8)} ms  ${file}  ${said}`);
    if (worst > BUDGET_MS) slow.push(`${file} ${said}: ${worst.toFixed(0)} ms on hostile input ${worstOn} (${JSON.stringify(HOSTILE[worstOn]!.slice(0, 12))}...)`);
  }
  if (process.env.BORGO_REGEX_TABLE) console.log(table.sort().reverse().join("\n"));
  expect(slow).toEqual([]);
});

// The key that follows another by one: the same walk on both sides, no expression, and no mark past 64 characters
test("a key of 100,000 digits and a letter is walked in the time of any other key, by one function on both sides", async () => {
  const runtime = readFileSync(join(import.meta.dir, "..", "src", "boundary-runtime.js"), "utf8");
  const server = readFileSync(join(import.meta.dir, "..", "src", "boundaries.ts"), "utf8");
  const body = (text: string) => /const next = \(k(?:: string)?\)(?:: string)? => (\{[^\r\n]*\});\r?\n/.exec(text)?.[1];
  // (one function, written the same in both: the browser must give the key the server meant)
  expect(body(runtime)).toBeDefined();
  expect(body(server)).toBe(body(runtime)!);
  const next = new Function("return (k) => " + body(runtime))() as (k: string) => string;
  for (const [was, is] of [["r7", "r8"], ["r9", "r10"], ["7", "8"], ["a", "a"], ["", ""], ["a1b", "a1b"], ["x-099", "x-100"], ["row-1", "row-2"]] as const) expect(next(was)).toBe(is);
  expect(await best(BUDGET_MS, () => { for (let i = 0; i < 20; i++) next("1".repeat(N) + "x"); })).toBeLessThan(BUDGET_MS);
});

// The records in the page's script: a literal as far as a browser reads one, a text for JSON.parse past that
test("records that nest deeper than a browser reads in a script are written as a text JSON.parse reads, and say the same", async () => {
  const { recordsLiteral, literalDepth, LITERAL_DEPTH } = await import("../src/util");
  const nested = (n: number) => { let v: unknown = { end: 'a "quoted" </script><!-- [[[ {{{ \\ \u2028 text' }; for (let i = 0; i < n; i++) v = i % 2 ? [v] : { in: v }; return v; };
  expect(literalDepth('["[[[{{{\\"[[",{"a":[1,[2]]}]')).toBe(4);
  const shallow = ["tok", [0, nested(LITERAL_DEPTH - 4)]];
  expect(recordsLiteral(shallow).startsWith('["tok"')).toBe(true);
  for (const depth of [LITERAL_DEPTH, 1_024, 5_000]) {
    const records = ["tok", [0, nested(depth)]];
    const text = recordsLiteral(records, (t) => t.replaceAll("quoted", "redacted"));
    expect(text.startsWith('JSON.parse("')).toBe(true);
    // (nothing nests in the script, nothing in it ends the script or begins a comment, and it is the records)
    expect(literalDepth(text)).toBe(0);
    expect(text).not.toMatch(/<|\u2028/);
    expect(JSON.stringify((0, eval)(text))).toBe(JSON.stringify(records).replaceAll("quoted", "redacted"));
  }
  // (and the measuring is no cost to speak of: 2 MB of records)
  const big = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ["li", "k" + i, { href: "/r/" + i, title: 'a "b" c' }, [9]]));
  expect(await best(BUDGET_MS, () => literalDepth(big))).toBeLessThan(BUDGET_MS);
});
