import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineI18n } from "../src/i18n";
import { checkMessageFiles, i18nRuntime, pagePayload, readMessages } from "../src/i18n-server";
import { registerCsrf, withI18n } from "../src/internal";
import { useT } from "../src/index";
import { createTranslator, messageParity, parseMessage, shippedMessages } from "../src/messages";
import { loaderContext } from "../src/testing";

const en = {
  nav: { about: "About" },
  tasks: {
    count: "{count, plural, =0 {No tasks} one {# task} other {# tasks}}",
    hello: "Hello {name}, <em>welcome back</em>.",
    who: "{g, select, f {she} m {he} other {they}} left",
    quoted: "It''s '{literal}' and don't",
    big: "{n, number} items",
    steps: ["Write", "Build", "Ship"],
  },
};

describe("t(): the part of ICU next-intl's files use", () => {
  const t = createTranslator("en", en);

  test("placeholders, plurals with =N first, select, numbers", () => {
    expect(t("tasks.hello", { name: "Ada" })).toBe("Hello Ada, welcome back.");
    expect(t("tasks.count", { count: 0 })).toBe("No tasks");
    expect(t("tasks.count", { count: 1 })).toBe("1 task");
    expect(t("tasks.count", { count: 1200 })).toBe("1,200 tasks");
    expect(t("tasks.who", { g: "f" })).toBe("she left");
    expect(t("tasks.who", { g: "x" })).toBe("they left");
    expect(t("tasks.big", { n: 12345.5 })).toBe("12,345.5 items");
  });

  test("the plural rules are the language's", () => {
    const ru = createTranslator("ru", { n: "{n, plural, one {# книга} few {# книги} many {# книг} other {# книги}}" });
    expect([1, 3, 5, 21].map((n) => ru("n", { n }))).toEqual(["1 книга", "3 книги", "5 книг", "21 книга"]);
    const it = createTranslator("it", { n: "{n, plural, one {# compito} other {# compiti}}" });
    expect(it("n", { n: 2.5 })).toBe("2,5 compiti");
  });

  test("apostrophes: '' is one, a quote opens only before a brace", () => {
    expect(t("tasks.quoted")).toBe("It's {literal} and don't");
  });

  test("rich: a tag becomes what its function returns; plain t keeps the text", () => {
    const parts = t.rich("tasks.hello", { name: "Ada", em: (chunks) => ["<", ...chunks, ">"] });
    expect(parts).toEqual(["Hello ", "Ada", ", ", ["<", "welcome back", ">"], "."]);
  });

  test("raw and has", () => {
    expect(t.raw("tasks.steps")).toEqual(["Write", "Build", "Ship"]);
    expect(t.has("tasks.hello")).toBe(true);
    expect(t.has("tasks.steps")).toBe(false);
    expect(t.has("tasks.nope")).toBe(false);
  });

  test("a missing key, a non-string, a missing value and a malformed message are visible and told", () => {
    const told: string[] = [];
    const tt = createTranslator("en", { ...en, bad: "{oops" }, { missing: (key, why) => told.push(`${key}: ${why}`) });
    expect(tt("tasks.cuont")).toBe("tasks.cuont");
    expect(tt("tasks.steps")).toBe("tasks.steps");
    expect(tt("tasks.hello")).toBe("Hello {name}, welcome back.");
    expect(tt("bad")).toBe("{oops");
    expect(told).toEqual([
      "tasks.cuont: no message",
      "tasks.steps: not a string - read it with t.raw",
      "tasks.hello: the value {name} was not given",
      "bad: the message is not ICU this t() reads",
    ]);
  });

  test("a namespace scopes the keys", () => {
    expect(createTranslator("en", en, { namespace: "tasks" })("count", { count: 2 })).toBe("2 tasks");
  });

  test("a value is text, never a tag: <em> in a name is not markup", () => {
    const parts = t.rich("tasks.hello", { name: "<em>x</em>", em: () => "TAG" });
    expect(parts).toEqual(["Hello ", "<em>x</em>", ", ", "TAG", "."]);
  });

  test.each(["{", "}", "{a, plural, one {x}}", "<b>x", "x</b>", "{a, select, other {x}"])("%j is not a message", (source) => {
    expect(parseMessage(source)).toBeNull();
  });
});

describe("useT renders the same on the server as in the browser", () => {
  afterEach(() => registerCsrf(null));

  test("in a component, under the page's language, rich text keyed", () => {
    registerCsrf({ createElement, createContext: (require("react") as typeof import("react")).createContext, useContext: (require("react") as typeof import("react")).useContext, Fragment });
    function Hello() {
      const t = useT("tasks");
      return createElement("p", null, t.rich("hello", { name: "Ada", em: (c) => createElement("em", null, c) }), " ", t("count", { count: 3 }));
    }
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      const html = renderToStaticMarkup(withI18n(createElement(Hello), { lang: "en", messages: en }) as never);
      expect(html).toBe("<p>Hello Ada, <em>welcome back</em>. 3 tasks</p>");
    } finally {
      console.error = original;
    }
    // a tag's element is keyed: react says nothing about a list without keys
    expect(errors.filter((e) => String(e).includes("key"))).toEqual([]);
  });

  test("outside an app with i18n.ts it says what to write", () => {
    const React = require("react") as typeof import("react");
    registerCsrf({ createElement, createContext: React.createContext, useContext: React.useContext });
    const Bare = () => (useT(), null);
    expect(() => renderToStaticMarkup(createElement(Bare))).toThrow("useT() is for an app with i18n.ts");
  });
});

describe("what the browser is sent", () => {
  const dir = mkdtempSync(join(tmpdir(), "borgo-messages-"));
  writeFileSync(join(dir, "en.json"), JSON.stringify(en));
  writeFileSync(join(dir, "it.json"), JSON.stringify({ nav: { about: "Chi siamo" }, tasks: { count: "{count} compiti" } }));
  const config = defineI18n({ languages: ["en", "it"] });
  const runtime = i18nRuntime(config, { dir });

  test("the page's language only, narrowed to the namespaces it names", () => {
    const all = pagePayload(runtime, "it", {}, {});
    expect(all.messages).toEqual({ nav: { about: "Chi siamo" }, tasks: { count: "{count} compiti" } });
    const narrowed = pagePayload(runtime, "it", { module: { messages: ["nav"] } }, {});
    expect(narrowed.messages).toEqual({ nav: { about: "Chi siamo" } });
    expect(narrowed.version).not.toBe(all.version);
    expect(shippedMessages(en, ["nope"])).toEqual({});
  });

  test("a version the browser holds is not sent again, another one is", () => {
    const first = pagePayload(runtime, "en", {}, {});
    expect(pagePayload(runtime, "en", {}, {}, first.version).messages).toBeUndefined();
    expect(pagePayload(runtime, "it", {}, {}, first.version).messages).toBeDefined();
  });

  test("a file that is not json refuses the boot by name; a missing one is said", () => {
    const bad = mkdtempSync(join(tmpdir(), "borgo-messages-bad-"));
    try {
      writeFileSync(join(bad, "en.json"), "{ nope");
      expect(() => readMessages(bad, ["en"])).toThrow("en.json is not JSON");
      const said: string[] = [];
      expect(readMessages(bad, ["it"], (line) => said.push(line))).toEqual({ it: {} });
      expect(said[0]).toContain("it.json does not exist");
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  test("a loader's t reads every message of the language", () => {
    const ctx = loaderContext({ lang: "it", messages: { a: { b: "c {n}" } } });
    expect(ctx.lang).toBe("it");
    expect(ctx.t("a.b", { n: 1 })).toBe("c 1");
    expect(loaderContext().t("x")).toBe("x");
  });
});

describe("parity of the files", () => {
  test("missing keys, array positions, placeholders and tags, unreadable messages", () => {
    const problems = messageParity(
      {
        en: { a: "x {n}", b: ["1", "2"], c: "<em>y</em>" },
        it: { a: "y {m}", b: ["1"], c: "y", d: "z", e: "{" },
      },
      "en",
    );
    expect(problems).toEqual([
      { lang: "it", key: "e", problem: "is not a message t() can read" },
      { lang: "it", key: "a", problem: "has {m} where en has {n}" },
      { lang: "it", key: "b[1]", problem: "is missing (en has it)" },
      { lang: "it", key: "c", problem: "has {} where en has {<em>}" },
      { lang: "it", key: "d", problem: "is not in en" },
      { lang: "it", key: "e", problem: "is not in en" },
    ]);
  });

  test("a select reads its own branches: a value named like an object's method is other", () => {
    const t = createTranslator("en", { who: "{g, select, f {she} other {they}}", n: "{n, plural, one {x} other {xs}}" });
    expect(t("who", { g: "constructor" })).toBe("they");
    expect(t("who", { g: "toString" })).toBe("they");
  });

  test("an apostrophe doubled inside quotes is one apostrophe, as in ICU", () => {
    const t = createTranslator("en", { a: "'{it''s}' {name}" });
    expect(t("a", { name: "Ada" })).toBe("{it's} Ada");
  });

  test("borgo i18n check: a language without its file is one problem, not a crash", () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-parity-"));
    try {
      mkdirSync(join(dir, "m"));
      writeFileSync(join(dir, "m", "en.json"), JSON.stringify({ a: "x" }));
      const problems = checkMessageFiles(defineI18n({ languages: ["en", "it"] }), join(dir, "m"));
      expect(problems).toHaveLength(1);
      expect(problems[0]!.problem).toBe("does not exist");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
