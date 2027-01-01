// Which engine an app gets, from what it says and where: the flag, the variables, package.json; and what a start
// makes of the record its build left (ssr-string/switches.ts, engine-record.ts)
import { afterEach, describe, expect, test } from "bun:test";
import { unknownArg } from "../src/deploy";
import { parseCheckArgv } from "../src/check";
import { askedWords, followBuild } from "../src/engine-record";
import { chooseEngine, engineWords, holdEngine, readRecord, recordText, rendererSwitches, settingMistake, startWords, type EngineWords } from "../src/ssr-string/switches";

const words = (BORGO_ENGINE = "", BORGO_SSR = "", BORGO_SSR_STATIC = "", BORGO_NAVIGATION = ""): EngineWords => ({ BORGO_ENGINE, BORGO_SSR, BORGO_SSR_STATIC, BORGO_NAVIGATION });
const NONE = words();
const INTARSIO = words("2", "borgo");
const setting = { engine: "intarsio" } as const;
const said = (found: { words: EngineWords } | { mistake: string }) => ("mistake" in found ? found.mistake : found.words);

afterEach(() => holdEngine(null));

describe("what an app asks for", () => {
  test("nothing is nothing", () => {
    expect(chooseEngine({ env: {} })).toEqual(NONE);
    expect(chooseEngine({ env: { BORGO_ENGINE: "", BORGO_SSR: "", BORGO_NAVIGATION: "0" }, setting: {} })).toEqual(NONE);
    expect(rendererSwitches({ NODE_ENV: "production", ...NONE })).toMatchObject({ renderer: "react", hydrated: false, islandScopeBuild: false, navigationBuild: false });
  });
  test("the flag, the variables and package.json each say it, and say the same", () => {
    expect(chooseEngine({ flag: true, env: {} })).toEqual(INTARSIO);
    expect(chooseEngine({ env: { BORGO_ENGINE: "2", BORGO_SSR: "borgo" } })).toEqual(INTARSIO);
    expect(chooseEngine({ env: {}, setting })).toEqual(INTARSIO);
    expect(chooseEngine({ env: {}, setting: { engine: "react" } })).toEqual(words("", "react"));
  });
  test("the flag is heard before the variables, and the variables before package.json", () => {
    expect(chooseEngine({ flag: true, env: { BORGO_ENGINE: "0", BORGO_SSR: "react" }, setting: { engine: "react" } })).toEqual(INTARSIO);
    expect(chooseEngine({ env: { BORGO_SSR: "react" }, setting })).toEqual(words("", "react"));
    // one of the two answers the whole question
    expect(chooseEngine({ env: { BORGO_ENGINE: "2" }, setting })).toEqual(words("2"));
    expect(chooseEngine({ env: { BORGO_ENGINE: "0" }, setting })).toEqual(NONE);
  });
  test("navigation is a question of its own, of Intarsio's pages alone", () => {
    const both = { ...setting, navigation: true };
    expect(chooseEngine({ env: {}, setting: both })).toEqual(words("2", "borgo", "", "1"));
    expect(chooseEngine({ env: { BORGO_NAVIGATION: "0" }, setting: both })).toEqual(INTARSIO);
    expect(chooseEngine({ flag: true, env: { BORGO_NAVIGATION: "1" } })).toEqual(words("2", "borgo", "", "1"));
    expect(chooseEngine({ env: { BORGO_SSR: "react" }, setting: both })).toEqual(words("", "react"));
  });
  test("package.json is refused where it says something that is not a setting", () => {
    for (const fine of [undefined, {}, { engine: "intarsio" }, { engine: "react" }, { engine: "react", navigation: false }, { engine: "intarsio", navigation: true }]) expect([fine, settingMistake(fine)]).toEqual([fine, null]);
    for (const [wrong, named] of [
      ["intarsio", '"intarsio"'],
      [null, "null"],
      [["intarsio"], '["intarsio"]'],
      [{ engine: "Intarsio" }, '"Intarsio"'],
      [{ engine: true }, "true"],
      [{ engine: "intarsio", navigate: true }, '"navigate"'],
      [{ engine: "intarsio", navigation: "yes" }, '"yes"'],
      [{ navigation: true }, 'without "engine": "intarsio"'],
      [{ engine: "react", navigation: true }, 'without "engine": "intarsio"'],
      [JSON.parse('{ "__proto__": { "engine": "intarsio" } }'), '"__proto__"'],
    ] as const) {
      const mistake = settingMistake(wrong);
      expect(mistake).toContain(named);
      expect(mistake).toContain('write "borgo": { "engine": "intarsio" }');
      expect(mistake).toEndWith("[BORGO_E2005]");
    }
    expect(said(askedWords([], {}, '{"borgo":{"engine":"solid"}}'))).toContain('"solid"');
    // the flag does not hide it
    expect(said(askedWords(["--intarsio"], {}, '{"borgo":{"navigation":true}}'))).toEndWith("[BORGO_E2005]");
    expect(said(askedWords([], { BORGO_SSR: "string" }, null))).toEndWith("[BORGO_E2004]");
    // what Bun reads is read: a comma too many, a comment, a byte order mark
    const asked = said(askedWords([], {}, '{"borgo":{"engine":"intarsio"}}'));
    expect(asked).not.toEqual(NONE);
    for (const text of ['{"borgo":{"engine":"intarsio",},}', '{// ours\n"borgo":{"engine":"intarsio"/* 2.0 */}}', '\ufeff{"borgo":{"engine":"intarsio"}}']) expect(said(askedWords([], {}, text))).toEqual(asked);
    for (const none of [null, "", "[]", "null", '"borgo"', '{"name":"borgo"}']) expect(said(askedWords([], {}, none))).toEqual(NONE);
  });
  test("the commands that take the flag, and those that do not", () => {
    for (const command of ["dev", "build", "export", "start"]) expect([command, unknownArg(command, ["--intarsio"])]).toEqual([command, null]);
    for (const command of ["mirror", "doctor", "reload"]) expect(unknownArg(command, ["--intarsio"])).toContain("--intarsio");
    expect(unknownArg("dev", ["--intarsio=1"])).toContain("--intarsio=1");
    expect(parseCheckArgv(["--intarsio"]).ok).toBe(true);
  });
});

describe("what a build writes down", () => {
  test("a build that was asked nothing writes nothing, and any other is read back as it was", () => {
    expect(recordText(NONE)).toBeNull();
    for (const made of [INTARSIO, words("2"), words("", "react"), words("2", "borgo", "1", "1")]) expect(readRecord(recordText(made)!)).toEqual(made);
  });
  test("what no build wrote is not read", () => {
    const text = recordText(INTARSIO)!;
    for (const wrong of ["", "{", "null", "[]", "2", text.trim(), `${text} `, text.replace('"2"', '"3"'), text.replace('"2"', "2"), text.replace("1", "2"), text.replace('"borgo"', '"string"'), text.replace("BORGO_ENGINE", "BORGO_MOTOR"), text.replace("}", ',"more":1}'), '{"version":1,"BORGO_ENGINE":"","BORGO_SSR":"","BORGO_SSR_STATIC":"","BORGO_NAVIGATION":""}\n', text.replace('"2"', '{"toString":1}')])
      expect([wrong, readRecord(wrong)]).toEqual([wrong, null]);
  });
});

describe("what a start runs with", () => {
  test("its build's words, with no flag and no variable", () => {
    expect(startWords({ env: {}, record: INTARSIO })).toEqual({ words: INTARSIO });
    expect(startWords({ env: { BORGO_ENGINE: "2", BORGO_SSR: "borgo" }, record: INTARSIO })).toEqual({ words: INTARSIO });
    expect(startWords({ flag: true, env: {}, record: INTARSIO })).toEqual({ words: INTARSIO });
  });
  test("the variables, where the build wrote none", () => {
    expect(startWords({ env: { BORGO_SSR: "borgo" }, record: null })).toEqual({ words: words("", "borgo") });
    expect(startWords({ env: {}, record: null })).toEqual({ words: NONE });
  });
  test("a variable that says something else is refused by its name, with the way out", () => {
    for (const [name, value] of [["BORGO_ENGINE", "1"], ["BORGO_ENGINE", "0"], ["BORGO_NAVIGATION", "1"], ["BORGO_SSR_STATIC", "1"]] as const) {
      const mistake = said(startWords({ env: { [name]: value }, record: INTARSIO }));
      expect(mistake).toStartWith(`${name} is "${value}", and this build was made with BORGO_ENGINE=2 BORGO_SSR=borgo: `);
      expect(mistake).toContain(`take ${name} out of its environment, or run borgo build with it`);
      expect(mistake).toEndWith("[BORGO_E2006]");
    }
    expect(said(startWords({ env: { BORGO_NAVIGATION: "0" }, record: words("2", "", "", "1") }))).toStartWith("BORGO_NAVIGATION is");
    // (what a build without it is asked not to be is no contradiction)
    expect(startWords({ env: { BORGO_NAVIGATION: "0" }, record: INTARSIO })).toEqual({ words: INTARSIO });
  });
  test("a build with BORGO_ENGINE=2 alone leaves the renderer of the other pages to the start, as before", () => {
    expect(startWords({ env: { BORGO_SSR: "react" }, record: words("2") })).toMatchObject({ words: words("2", "react") });
    expect(startWords({ env: { BORGO_SSR: "borgo" }, record: words("2") })).toEqual({ words: INTARSIO });
  });
  test("BORGO_SSR=react is the way back that needs no build: said, with what is lost, and what only Intarsio does is off", () => {
    for (const record of [INTARSIO, words("2", "borgo", "1", "1"), words("2", "", "", "1"), words("", "borgo", "1")]) {
      for (const env of [{}, { BORGO_SSR_STATIC: record.BORGO_SSR_STATIC, BORGO_NAVIGATION: record.BORGO_NAVIGATION }]) {
        const found = startWords({ env: { ...env, BORGO_SSR: "react" }, record });
        expect(found).toEqual({ words: words(record.BORGO_ENGINE, "react"), said: expect.stringMatching(/^BORGO_SSR=react: [^\n]*keep\(\) keeps nothing[^\n]*Take BORGO_SSR out of the environment/) });
        expect(rendererSwitches({ NODE_ENV: "production", ...(found as { words: EngineWords }).words })).toMatchObject({ renderer: "react", hydrated: false, staticSegments: false, navigation: false, islandScopeBuild: record.BORGO_ENGINE === "2" });
      }
    }
    // a build that is react-dom's already has nothing to go back from, and is not made Intarsio's by a word
    expect(startWords({ env: { BORGO_SSR: "react" }, record: words("", "react") })).toEqual({ words: words("", "react") });
    expect(said(startWords({ env: { BORGO_SSR: "borgo" }, record: words("", "react") }))).toStartWith('BORGO_SSR is "borgo", and this build was made with BORGO_SSR=react');
    // the flag and the variable say two things
    expect(said(startWords({ flag: true, env: { BORGO_SSR: "react" }, record: INTARSIO }))).toEndWith("[BORGO_E2006]");
    // and another variable that contradicts the build is refused all the same
    expect(said(startWords({ env: { BORGO_SSR: "react", BORGO_ENGINE: "0" }, record: INTARSIO }))).toStartWith("BORGO_ENGINE is");
  });
  test("the flag beside a build made without it is refused", () => {
    for (const record of [null, words("2"), words("", "borgo"), words("", "react")]) {
      const mistake = said(startWords({ flag: true, env: {}, record }));
      expect(mistake).toContain("run borgo build --intarsio, or start without the flag");
      expect(mistake).toEndWith("[BORGO_E2006]");
    }
  });
  test("a damaged record is refused, and so is one of another build", () => {
    const text = recordText(INTARSIO)!;
    expect(followBuild([], {}, text, "1\n")).toEqual({ words: INTARSIO });
    for (const scope of [null, "0\n"]) expect(followBuild([], {}, null, scope)).toEqual({ words: NONE });
    // the islands read a scope, so there was one: a copy that is not whole
    expect(said(followBuild([], {}, null, "1\n"))).toBe(".borgo/engine.json, where borgo build says which engine it was made with, is missing: run borgo build again, or copy the whole of .borgo/. Or it was made by a pre-release of 2.0 [BORGO_E2007]");
    for (const [record, scope] of [["", "1\n"], ["{}", "0\n"], ["{}", null], [text, "0\n"], [text, null], [recordText(words("", "borgo"))!, "1\n"]] as const) {
      expect(said(followBuild([], {}, record, scope))).toBe(".borgo/engine.json, where borgo build says which engine it was made with, is damaged: run borgo build again [BORGO_E2007]");
    }
  });
});

test("the words a process holds stand for its variables, and are not written into them", () => {
  const before = { ...process.env };
  holdEngine(INTARSIO);
  expect(rendererSwitches().islandScopeBuild).toBe(true);
  expect(engineWords()).toEqual(INTARSIO);
  // somebody else's environment is somebody else's
  expect(rendererSwitches({}).islandScopeBuild).toBe(false);
  expect({ ...process.env }).toEqual(before);
});
