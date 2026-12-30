import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unknownArg } from "../src/deploy";
import { COMMANDS, helpAsked, helpText } from "../src/help";
import pkg from "../package.json";

const bare = (text: string | null) => text?.replace(/\x1b\[[0-9;]*m/g, "") ?? null;
const cli = join(import.meta.dir, "../src/cli.ts");

test("every command cli.ts has is in the help, and no other, each with a page of the docs", () => {
  const cases = [...readFileSync(cli, "utf8").matchAll(/^  case "([a-z0-9]+)"/gm)].map((m) => m[1]!);
  expect(Object.keys(COMMANDS).sort()).toEqual([...new Set(cases)].sort());
  for (const [name, one] of Object.entries(COMMANDS)) {
    expect([name, existsSync(join(import.meta.dir, "../../../docs", one.docs))]).toEqual([name, true]);
    expect(one.usage.startsWith(`borgo ${name}`)).toBe(true);
    expect(bare(helpText())).toMatch(new RegExp(`^    ${name} +${one.does.slice(0, 20).replace(/[()]/g, "\\$&")}`, "m"));
  }
});

test("an option the help names is one the command takes", () => {
  for (const name of ["dev", "build", "start", "export", "doctor"])
    for (const [flag] of COMMANDS[name]!.more ?? []) if (flag !== "--language <tag>") expect([name, flag, unknownArg(name, [flag])]).toEqual([name, flag, null]);
});

describe("what is asked", () => {
  test("the version, alone on its line", () => expect([helpAsked(["--version"]), helpAsked(["-v"])]).toEqual([pkg.version, pkg.version]));
  test("a command's own help, however it is asked", () => {
    for (const asked of [["build", "--help"], ["build", "-h"], ["help", "build"], ["build", "--json", "--help"]]) {
      expect(bare(helpAsked(asked))).toContain("usage: borgo build [--json]");
      expect(bare(helpAsked(asked))).toContain("one JSON object on stdout");
    }
  });
  test("a command that says more of itself is left to say it, and a command that runs, runs", () => {
    for (const other of [["audit", "--help"], ["openapi", "diff", "--help"], ["build"], ["stats", "--help"], ["constructor", "--help"]]) expect(helpAsked(other)).toBeNull();
    expect(bare(helpAsked(["help", "constructor"]))).toContain("usage: borgo <dev|build|start|");
  });
});

test("from the command line: 0 for who asked, 1 for a mistake, and nothing of the folder is read", () => {
  const run = (...args: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, cli, ...args], { cwd: import.meta.dir, windowsHide: true, timeout: 30_000, env: { ...process.env, NO_COLOR: "1" } });
    return [exitCode, `${stdout}${stderr}`] as const;
  };
  expect(run("dev", "--help")).toEqual([0, expect.stringContaining("run the app, rebuild at each save")]);
  expect(run()).toEqual([0, expect.stringContaining("usage: borgo <dev|build|start|")]);
  expect(run("biuld")).toEqual([1, expect.stringContaining('borgo has no command "biuld"')]);
  expect(run("build", "--jsno")).toEqual([1, expect.stringMatching(/unknown option "--jsno"\s+usage: borgo build \[--json\]/)]);
});
