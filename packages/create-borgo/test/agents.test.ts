import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS_BEGIN, AGENTS_END, agentsFile, managedBlock, replaceManagedBlock } from "../src/agents";

const cli = join(import.meta.dir, "../src/cli.ts");
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "create-borgo-agents-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const scaffold = (name: string, template: string) =>
  Bun.spawnSync([process.execPath, cli, name, "-t", template, "--yes", "--no-git", "--no-install", "--no-start"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe" });

describe("AGENTS.md", () => {
  test("every template is scaffolded with one, the managed block between its markers", () => {
    for (const template of ["minimal", "base", "full", "site"]) {
      const proc = scaffold(template, template);
      expect(proc.exitCode).toBe(0);
      const path = join(cwd, template, "AGENTS.md");
      expect(existsSync(path)).toBe(true);
      const text = readFileSync(path, "utf8");
      expect(text.startsWith(`# ${template}\n`)).toBe(true);
      expect(text.split(AGENTS_BEGIN)).toHaveLength(2);
      expect(text.split(AGENTS_END)).toHaveLength(2);
      expect(text.indexOf(AGENTS_BEGIN)).toBeLessThan(text.indexOf(AGENTS_END));
      // no placeholder left behind
      expect(text).not.toContain("{{");
    }
  }, 120_000);

  test("the block says what an agent gets wrong, and where the docs of the installed version are", () => {
    const block = managedBlock();
    for (const needle of [
      "//borgo:route",
      "<CsrfField />",
      "loader",
      "action",
      "api(",
      "apiFetch",
      "node_modules/borgo-framework/docs/",
      "bunx borgo docs",
      "bun run typecheck",
      "bunx borgo routes",
      "bunx borgo doctor",
      ".borgo/",
    ]) {
      expect(block).toContain(needle);
    }
    // a route may be written in either language (2.0)
    expect(block).toContain("api/*.ts");
    expect(block).not.toMatch(/no API route in TypeScript|not a TypeScript file/);
    // what borgo is, in ten lines at most
    const what = block.split("## What borgo is")[1]!.split("##")[0]!.trim().split("\n");
    expect(what.length).toBeLessThanOrEqual(10);
  });

  test("it is written for any coding agent: no assistant, vendor or editor is named", () => {
    const text = agentsFile("app").toLowerCase();
    for (const name of ["claude", "anthropic", "copilot", "cursor", "openai", "chatgpt", "gemini", "codex", "windsurf", "llm"]) {
      expect(text).not.toContain(name);
    }
  });

  test("the block can be rewritten in place, and what a person wrote around it stays", () => {
    const file = agentsFile("app") + "\n## Our own rules\n\nNever touch the billing module.\n";
    const next = replaceManagedBlock(file, `${AGENTS_BEGIN}\nnew text\n${AGENTS_END}`) ?? "";
    expect(next).toContain("new text");
    expect(next).not.toContain("## What borgo is");
    expect(next).toContain("Never touch the billing module.");
    expect(next.startsWith("# app\n")).toBe(true);
    // a file whose markers are gone is left alone: null, for the caller to say so
    expect(replaceManagedBlock("# app\n\nno markers here\n", "x")).toBeNull();
    expect(replaceManagedBlock(`${AGENTS_END}\n${AGENTS_BEGIN}`, "x")).toBeNull();
  });
});

// borgo-framework owns the block: `borgo upgrade` rewrites it in an app from
// packages/borgo/src/agents-block.ts. create-borgo is published alone, with no
// dependency, so it carries a copy - and this is what keeps it one
describe("the copy create-borgo carries", () => {
  test("is the file of the framework package, byte for byte but for line endings", () => {
    const lf = (path: string) => readFileSync(join(import.meta.dir, path), "utf8").replace(/\r\n/g, "\n");
    expect(lf("../src/agents.ts")).toBe(lf("../../borgo/src/agents-block.ts"));
  });
});
