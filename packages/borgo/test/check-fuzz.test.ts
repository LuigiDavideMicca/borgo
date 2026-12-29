import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeRules, type Rules } from "../src/rules";

// The differential fuzz of the check tags: forms and bodies made up here, each
// judged by rules.ts and by Go (internal/check/judge_test.go), and one
// verdict that differs fails. A few seconds by default;
// BORGO_FUZZ_SECONDS=600 is the longer run, BORGO_FUZZ_SEED runs one again.
const seconds = Number(process.env.BORGO_FUZZ_SECONDS ?? 3);
const seed = Number(process.env.BORGO_FUZZ_SEED ?? Date.now() % 2 ** 32);
const root = join(import.meta.dir, "../../..");
const dir = mkdtempSync(join(tmpdir(), "borgo-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let state = seed >>> 0;
// mulberry32: the same numbers for the same seed
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const below = (n: number) => Math.floor(random() * n);
const pick = <T>(of: readonly T[]): T => of[below(of.length)]!;
const some = <T>(most: number, make: () => T): T[] => Array.from({ length: below(most + 1) }, make);

type Field = { name: string; type: string; tag: string; fields?: Field[] };

// the texts of the vectors are what the made-up ones start from
const corpus = (Object.values(JSON.parse(readFileSync(join(root, "testdata/check-vectors.json"), "utf8")).forms) as { cases: { body: string; raw?: boolean }[] }[])
  .flatMap((form) => form.cases.filter((c) => !c.raw).map((c) => (JSON.parse(c.body) as { v?: unknown }).v))
  .filter((v): v is string => typeof v === "string");
const PIECES = [..."aZ09-@.:/?#[]\\ <\"&'_+", "\r\n", "\n", "\r", "\t", "\u000b", "\u001c", "\u007f", "\u0085", "\u00a0", "\u1680", "\u180e", "\u2000", "\u200b", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", "\ufffd", "\u0301", "\ud800", "\udc00", "\u{1f600}", "http://", "https://", "2024-02-29", "free", "pro", "\0"];
const text = (): string => {
  const base = pick(["", "", pick(corpus), pick(corpus), some(6, () => pick(PIECES)).join("")]);
  if (random() < 0.5) return base;
  const at = below(base.length + 1);
  return base.slice(0, at) + pick(PIECES) + base.slice(at + below(3));
};
const EDGES = [0, 1, 13, 127, 128, 255, 256, 32767, 32768, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, 2 ** 63 - 1024, 2 ** 63, 2 ** 64 - 2048, 2 ** 64, 0.5, 1e21, 1e300, 5e-324, 1.7976931348623157e308];
const number = (): number => (random() < 0.5 ? pick(EDGES) : below(300) / pick([1, 1, 1, 4, 3])) * pick([1, 1, -1]);
const junk = (): unknown => pick<() => unknown>([() => null, () => undefined, text, number, () => random() < 0.5, () => [], () => ({}), () => some(3, junk)])();

const length = () => pick(["", `min=${2 + below(3)}`, `max=${5 + below(4)}`, `min=${2 + below(3)},max=${5 + below(4)}`]);
const range = (whole: boolean) => pick(["", `min=${whole ? below(200) - 100 : (below(400) - 200) / 4}`, `max=${whole ? 100 + below(200) : 60.25}`, "max=9007199254740991"]);
const tag = (...parts: string[]) => parts.filter(Boolean).join(",");
const maybe = (word: string) => (random() < 0.5 ? word : "");
// every field has a rule: a wrong value in one without is not known to the
// browser's half, and is TypeScript's to refuse
let made = 0;
const make = (depth: number): Field[] =>
  Array.from({ length: 1 + below(4) }, () => {
    for (;;) {
      const field = invent(depth);
      if (field.tag || field.fields) return field;
    }
  });
const invent = (depth: number): Field => {
    // a number of its own: the fields of an embedded struct are the form's
    const name = pick(["f", "F", "constructor", "a-b", "f f", "è"]) + made++;
    // name "" is a struct embedded as it is, any other one that has a json name
    if (depth < 2 && random() < 0.15) return { name: random() < 0.6 ? "" : name, type: "embedded", tag: "", fields: make(depth + 1) };
    const type = pick(["string", "string", "string", "*string", "[]string", "int", "*int", "int8", "[]int16", "uint32", "uint64", "float64", "*float64", "*bool", "[]bool", ...(depth < 2 ? ["struct", "*struct", "[]struct", "[]*struct"] : [])]);
    if (type.endsWith("struct")) return { name, type, tag: type === "struct" ? "" : type === "*struct" ? maybe("required") : tag(maybe("required"), length()), fields: make(depth + 1) };
    if (type.endsWith("string") && type[0] !== "[") return { name, type, tag: tag(maybe("required"), pick([length(), length(), "oneof=free pro", "email", "url", "date", "uuid", "slug", "url,min=9", "email,max=9"])) };
    if (type[0] === "[") return { name, type, tag: tag(maybe("required"), length()) };
    if (type === "*bool") return { name, type, tag: "required" };
    return { name, type, tag: tag(type[0] === "*" ? maybe("required") : "", range(!type.endsWith("float64")), type.endsWith("float64") ? maybe("integer") : "") };
};
const fill = (fields: Field[]): Record<string, unknown> => Object.fromEntries(fields.flatMap((f) => (f.name ? [[f.name, valueOf(f)]] : Object.entries(fill(f.fields!)))));
const valueOf = (f: Field): unknown => {
  if (random() < 0.07) return junk();
  const type = f.type.replace("*", "");
  if (type.startsWith("[]")) return some(7, () => (random() < 0.05 ? junk() : valueOf({ ...f, type: type.slice(2) })));
  return type === "struct" || type === "embedded" ? fill(f.fields!) : type === "string" ? text() : type === "bool" ? random() < 0.5 : random() < 0.6 ? Math.round(number()) : number();
};

test(
  `the browser and Go judge alike (seed ${seed})`,
  async () => {
    const binary = join(dir, "judge.exe");
    const built = Bun.spawnSync(["go", "test", "-c", "-o", binary, "./internal/check"], { cwd: root, windowsHide: true, timeout: 120_000, stderr: "pipe" });
    expect([built.exitCode, built.stderr.toString()]).toEqual([0, ""]);
    const until = Date.now() + seconds * 1000;
    let bodies = 0;
    let refused = 0;
    while (Date.now() < until) {
      const forms = Array.from({ length: 200 }, () => {
        const fields = make(0);
        return { fields, bodies: Array.from({ length: 50 }, () => JSON.stringify(fill(fields))) };
      });
      const judge = Bun.spawnSync([binary, "-test.run", "^TestJudgeStdin$"], {
        cwd: join(root, "internal/check"),
        env: { ...process.env, BORGO_CHECK_JUDGE: "1" },
        stdin: Buffer.from(forms.map((form) => JSON.stringify(form)).join("\n")),
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 1 << 30,
      });
      const answers = judge.stdout.toString().split("\n");
      if (judge.exitCode !== 0) throw new Error(judge.stdout.toString().slice(-2000));
      forms.forEach((form, i) => {
        const { rules, verdicts } = JSON.parse(answers[i]!) as { rules: Rules | null; verdicts: { refused?: Record<string, unknown>; decode?: boolean }[] };
        const own = routeRules<string>(rules ?? {});
        form.bodies.forEach((body, n) => {
          bodies++;
          const checked = own.check(JSON.parse(body));
          const errors = checked.ok ? {} : checked.errors;
          const verdict = verdicts[n]!;
          if (!checked.ok) refused++;
          const where = `seed ${seed}: ${JSON.stringify(form.fields)} ${body}`;
          if (!verdict.decode) return expect<unknown>([where, errors]).toEqual([where, verdict.refused ?? {}]);
          // Go stops at the first value that does not fit its field, and names none
          if (checked.ok) throw new Error(`Go cannot read it, the browser accepts it: ${where}`);
        });
      });
    }
    console.log(`${bodies} bodies, ${refused} of them refused`);
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(bodies);
  },
  seconds * 1000 + 240_000,
);
