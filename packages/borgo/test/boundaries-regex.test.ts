import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

const found: { file: string; source: string; flags: string }[] = [];
for (const file of FILES) {
  const text = readFileSync(join(import.meta.dir, "..", "src", file), "utf8");
  // a regular expression where a value may stand: after = ( , : ! & | ? [ or `return`, never after a name or a )
  const literal = /(?:[=(,:!&|?[]|return)\s*\/((?:[^/\\\n[*]|\\.|\[(?:[^\]\\\n]|\\.)*\])(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])*)\/([dgimsuvy]*)/g;
  for (const line of text.split("\n")) {
    if (/^\s*(\/\/|\*)/.test(line)) continue;
    for (const m of line.matchAll(literal)) found.push({ file, source: m[1]!, flags: m[2]! });
  }
}

test("the expressions of the five files were read out of them", () => {
  const per = (file: string) => found.filter((f) => f.file === file).length;
  expect(per("boundaries.ts")).toBeGreaterThanOrEqual(12);
  expect(per("boundaries-react.ts")).toBeGreaterThanOrEqual(2);
  expect(per("ssr-string/engine.js")).toBeGreaterThanOrEqual(10);
  expect(per("boundary-runtime.js")).toBeGreaterThanOrEqual(7);
  expect(per("nesting.ts")).toBeGreaterThanOrEqual(9);
  // (ones known to meet data are among them)
  for (const known of ["^(class|id|title|lang|dir|role|(data|aria)-[a-z0-9-]+)$", "^~([bcselrfmp])(\\d*)\\.(.+)$", "[\\r\\0]"]) expect(found.map((f) => f.source)).toContain(known);
});

test(`no expression that can meet data costs more than ${BUDGET_MS} ms on 100,000 characters made to cost the most`, () => {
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
      const re = new RegExp(source, flags);
      const t = performance.now();
      re.test(input);
      re.lastIndex = 0;
      input.replace(re, "");
      const ms = performance.now() - t;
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
test("a key of 100,000 digits and a letter is walked in the time of any other key, by one function on both sides", () => {
  const runtime = readFileSync(join(import.meta.dir, "..", "src", "boundary-runtime.js"), "utf8");
  const server = readFileSync(join(import.meta.dir, "..", "src", "boundaries.ts"), "utf8");
  const body = (text: string) => /const next = \(k(?:: string)?\)(?:: string)? => (\{[^\r\n]*\});\r?\n/.exec(text)?.[1];
  // (one function, written the same in both: the browser must give the key the server meant)
  expect(body(runtime)).toBeDefined();
  expect(body(server)).toBe(body(runtime)!);
  const next = new Function("return (k) => " + body(runtime))() as (k: string) => string;
  for (const [was, is] of [["r7", "r8"], ["r9", "r10"], ["7", "8"], ["a", "a"], ["", ""], ["a1b", "a1b"], ["x-099", "x-100"], ["row-1", "row-2"]] as const) expect(next(was)).toBe(is);
  const t = performance.now();
  for (let i = 0; i < 20; i++) next("1".repeat(N) + "x");
  expect(performance.now() - t).toBeLessThan(BUDGET_MS);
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
  const t = performance.now();
  literalDepth(big);
  expect(performance.now() - t).toBeLessThan(BUDGET_MS);
});
