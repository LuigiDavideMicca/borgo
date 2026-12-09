import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateCommand, parseMigrateArgv } from "../src/migrate-cli";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("borgo migrate", () => {
  test.each([
    [[], "missing subcommand"],
    [["down"], 'unknown subcommand "down"'],
    [["status", "--dry-run"], 'unknown option "--dry-run"'],
    [["up", "--force"], 'unknown option "--force"'],
    [["up", "0003_x.sql"], 'unexpected argument "0003_x.sql"'],
  ])("%p is refused before the app is run", (argv, reason) => {
    expect(parseMigrateArgv(argv)).toEqual({ ok: false, reason });
  });

  test("what it takes is handed on as it is, the global flags aside", () => {
    expect(parseMigrateArgv(["status"])).toEqual({ ok: true, args: ["status"] });
    expect(parseMigrateArgv(["up", "--dry-run", "--debug"])).toEqual({ ok: true, args: ["up", "--dry-run"] });
  });

  test("the app's binary is run with migrate and the arguments, and its exit code is borgo's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-migrate-"));
    dirs.push(dir);
    writeFileSync(join(dir, "go.mod"), "module m\n\ngo 1.27.4\n");
    writeFileSync(
      join(dir, "main.go"),
      'package main\n\nimport (\n\t"os"\n\t"strings"\n)\n\nfunc main() {\n\tos.WriteFile("args.txt", []byte(strings.Join(os.Args[1:], " ")), 0o644)\n\tos.Exit(3)\n}\n',
    );
    const code = await migrateCommand(["up", "--dry-run"], dir);
    expect(code).toBe(3);
    expect(await Bun.file(join(dir, "args.txt")).text()).toBe("migrate up --dry-run");
  }, 120_000);
});
