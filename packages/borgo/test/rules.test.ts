import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formMessage } from "../src/forms";
import { FORMATS, routeRules, type RuleRefusal, type Rules } from "../src/rules";

// the lines internal/check/vectors_test.go runs through Go
type Vector = { body: string; refused?: Record<string, RuleRefusal>; decode?: boolean; raw?: boolean };
const vectors = JSON.parse(readFileSync(join(import.meta.dir, "../../../testdata/check-vectors.json"), "utf8")) as {
  formats: Record<string, string>;
  texts: Record<RuleRefusal[0], string[]>;
  forms: Record<string, { rules: Rules; cases: Vector[] }>;
};

describe("the vectors shared with Go", () => {
  let lines = 0;
  for (const [name, form] of Object.entries(vectors.forms)) {
    test(name, () => {
      const rules = routeRules<string>(form.rules);
      for (const c of form.cases) {
        lines++;
        let values: unknown;
        try {
          values = JSON.parse(c.body);
        } catch {
          expect(c.raw).toBe(true);
          continue;
        }
        // Go judged the very text a browser sends for these values, except
        // for the lines said to be Go's alone
        expect([c.body, JSON.stringify(values) === c.body]).toEqual([c.body, !c.raw]);
        if (c.raw) continue;
        const checked = rules.check(values);
        expect([c.body, checked.ok ? {} : checked.errors]).toEqual([c.body, c.refused ?? {}]);
      }
    });
  }
  test("all of them ran", () => expect(lines).toBeGreaterThan(500));
  test("the formats are Go's, character for character", () => {
    expect(Object.fromEntries(Object.entries(FORMATS).map(([name, re]) => [name, re.source]))).toEqual(vectors.formats);
    expect(Object.values(FORMATS).map((re) => re.flags)).toEqual(["", "", "", "", ""]);
  });
});

test("a refusal reads the same in the 422 and in a form", () => {
  for (const [code, said] of Object.entries(vectors.texts) as [RuleRefusal[0], string[]][]) {
    expect(said).toEqual(said.length === 1 ? [formMessage([code])] : [formMessage([code, 1]), formMessage([code, 7])]);
  }
  expect(formMessage(["tooLong", 80], { tooLong: (max) => `al massimo ${max}` })).toBe("al massimo 80");
});

describe("rules(route)", () => {
  const rules = routeRules<string>({
    email: { kind: "text", required: true, max: 254, format: "email" },
    age: { kind: "i64", min: 13 },
    lines: { kind: "objects", max: 2, fields: { name: { kind: "text", required: true } } },
    constructor: { kind: "text", max: 3 },
  } as Rules);
  test("checkField is one field, down to a nested one", () => {
    expect(rules.checkField("email", "x")).toEqual(["notEmail"]);
    expect(rules.checkField("email", "a@b.c")).toBeNull();
    expect(rules.checkField("lines[12].name", "")).toEqual(["required"]);
    // the list itself, not its rows
    expect(rules.checkField("lines", [{}, {}, {}])).toEqual(["tooMany", 2]);
    expect(rules.checkField("lines", [{}])).toBeNull();
    // the text of an input is no number: Go refuses it as well
    expect(rules.checkField("age", "13")).toEqual(["notNumber"]);
    expect(rules.checkField("age", NaN)).toEqual(["notNumber"]);
    expect(rules.checkField("toString", "x")).toBeNull();
    expect(rules.checkField("email.x.y", "x")).toBeNull();
  });
  test("what an object inherits is not a value it was given", () => {
    expect(rules.check({ email: "a@b.c", age: 13 })).toEqual({ ok: true });
  });
  test("a body that is no object is the page's mistake", () => {
    expect(() => rules.check([])).toThrow("takes the body as an object");
    expect(rules.check(null)).toEqual({ ok: false, errors: { email: ["required"], age: ["tooSmall", 13] } });
  });
  test("every rule is linear in the text", () => {
    const text = (rule: object) => routeRules<string>({ v: { kind: "text", max: 9_000_000, ...rule } });
    for (const [rule, value] of [
      [{ format: "email" }, "a@" + "a.".repeat(500_000) + "@"],
      [{ format: "slug" }, "a-".repeat(500_000)],
      [{ format: "url" }, "http://" + "a".repeat(1_000_000) + " "],
      [{ max: 10 }, "\u0301".repeat(1_000_000)],
    ] as const) {
      const start = performance.now();
      expect(text(rule).checkField("v", value)).not.toBeNull();
      expect(performance.now() - start).toBeLessThan(3000);
    }
  });
});
