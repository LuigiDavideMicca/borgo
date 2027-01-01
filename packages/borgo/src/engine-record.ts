// The two files the choice of an engine is in: "borgo" of the app's package.json, and .borgo/engine.json, where
// `borgo build` writes what it was made with for the `borgo start` that serves it. Which of what was said is heard
// is ssr-string/switches.ts's to decide. The record is read by the server alone: nothing under .borgo/ but
// .borgo/public is sent to a browser.
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { chooseEngine, INTARSIO_FLAG, readRecord, recordText, settingMistake, ssrMistake, startWords, type EngineSetting, type EngineWords } from "./ssr-string/switches";

export type Asked = { words: EngineWords; said?: string } | { mistake: string };
type Env = Record<string, string | undefined>;

export const ENGINE_RECORD = ".borgo/engine.json";
// a record is under 120 bytes: a longer file is not one, and is not read
const RECORD_MOST = 512;

const textOf = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

function readSetting(text: string | null): unknown {
  try {
    // as Bun reads it, which takes a comma too many and a comment: refused here, they would turn the engine off without a word
    const pkg = (Bun as unknown as { JSONC: { parse(text: string): { borgo?: unknown } } }).JSONC.parse(text!);
    return Object.hasOwn(pkg, "borgo") ? pkg.borgo : undefined;
  } catch {
    // none, or one that whoever cannot do without it complains of
    return undefined;
  }
}

// what dev, build, export and check run with, or what is wrong with how it was asked
export function askedWords(argv: readonly string[], env: Env = process.env, pkg = textOf("package.json")): Asked {
  const setting = readSetting(pkg);
  const mistake = ssrMistake(env) ?? settingMistake(setting);
  return mistake ? { mistake } : { words: chooseEngine({ flag: argv.includes(INTARSIO_FLAG), env, setting: setting as EngineSetting | undefined }) };
}

export function writeRecord(words: EngineWords | null): void {
  const text = words && recordText(words);
  // removed first: a link in its place is not written through
  rmSync(ENGINE_RECORD, { recursive: true, force: true });
  if (text) writeFileSync(ENGINE_RECORD, text, { flag: "wx" });
}

// the record's text: null where a build wrote none, "" for what cannot be read as one
function recordOnDisk(): string | null {
  try {
    const found = statSync(ENGINE_RECORD);
    return found.isFile() && found.size <= RECORD_MOST ? readFileSync(ENGINE_RECORD, "utf8") : "";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "";
  }
}

// what borgo start and each of its render processes run with: what the build on the disk was made with
export function followBuild(argv: readonly string[], env: Env = process.env, text = recordOnDisk(), scope = textOf(".borgo/island-scope")): Asked {
  const mistake = ssrMistake(env);
  if (mistake) return { mistake };
  const record = text === null ? null : readRecord(text);
  // the same build wrote, beside it, whether its islands read an id scope: of two builds, neither is believed. Nor is
  // a copy that left the record behind
  if (text === null && scope?.trim() === "1") {
    return { mistake: `${ENGINE_RECORD}, where borgo build says which engine it was made with, is missing: run borgo build again, or copy the whole of .borgo/. Or it was made by a pre-release of 2.0 [BORGO_E2007]` };
  }
  if (text !== null && scope?.trim() !== (record?.BORGO_ENGINE === "2" ? "1" : record ? "0" : null)) {
    return { mistake: `${ENGINE_RECORD}, where borgo build says which engine it was made with, is damaged: run borgo build again [BORGO_E2007]` };
  }
  return startWords({ flag: argv.includes(INTARSIO_FLAG), env, record });
}
