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
    [["up", "--fail-on"], "--fail-on needs a value"],
    [["check", "--dry-run"], 'unknown option "--dry-run"'],
    [["check", "backup.db"], 'unexpected argument "backup.db"'],
    [["check", "--since"], "--since needs a value"],
    [["backup"], "backup needs the path of a file to write"],
    [["backup", "a.dump", "--restore-into"], "--restore-into needs a value"],
    [["backup", "a.db", "b.db"], 'unexpected argument "b.db"'],
    [["backup", "--force", "a.db"], 'unknown option "--force"'],
    [["constructor"], 'unknown subcommand "constructor"'],
  ])("%p is refused before the app is run", (argv, reason) => {
    expect(parseMigrateArgv(argv)).toEqual({ ok: false, reason });
  });

  test("what it takes is handed on as it is, the global flags aside", () => {
    expect(parseMigrateArgv(["status"])).toEqual({ ok: true, args: ["status"] });
    expect(parseMigrateArgv(["up", "--dry-run", "--debug"])).toEqual({ ok: true, args: ["up", "--dry-run"] });
    expect(parseMigrateArgv(["up", "--fail-on", "destructive,incompatible"])).toEqual({ ok: true, args: ["up", "--fail-on", "destructive,incompatible"] });
    expect(parseMigrateArgv(["check"])).toEqual({ ok: true, args: ["check"] });
    const check = ["check", "--json", "--fail-on", "destructive", "--offline", "--since", "0007_x.sql"];
    expect(parseMigrateArgv(check)).toEqual({ ok: true, args: check });
    expect(parseMigrateArgv(["check", "--try"])).toEqual({ ok: true, args: ["check", "--try"] });
    expect(parseMigrateArgv(["backup", "backups/app.db", "--json"])).toEqual({ ok: true, args: ["backup", "backups/app.db", "--json"] });
    const restore = ["backup", "app.dump", "--restore-into", "env:RESTORE_CHECK_URL", "--source", "env:DATABASE_URL", "--content"];
    expect(parseMigrateArgv(restore)).toEqual({ ok: true, args: restore });
  });

  test("a misuse exits 2, as the app's own binary does, and --json gets an object", async () => {
    expect(await migrateCommand(["check", "--bogus"])).toBe(2);
    expect(parseMigrateArgv(["backup", "a.dump", "--allow-not-empty"])).toEqual({ ok: false, reason: 'unknown option "--allow-not-empty"' });
    const dir = mkdtempSync(join(tmpdir(), "borgo-migrate-"));
    dirs.push(dir);
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "migrate", "check", "--json"], {
      cwd: dir,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: dir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(4);
    expect(JSON.parse(out)).toEqual({ version: 1, error: expect.stringContaining("go is not on PATH") });
  }, 30_000);

  test("a machine without go is told so, for migrate and for build, with no stack", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-migrate-"));
    dirs.push(dir);
    for (const args of [["migrate", "status"], ["build"]]) {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), ...args], {
        cwd: dir,
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: dir },
        stdout: "pipe",
        stderr: "pipe",
      });
      const said = await new Response(child.stderr).text();
      // migrate's 1 is "up would refuse" and its 2 a misuse: borgo's own
      // failure to build or run the app has a code of its own
      expect(await child.exited).toBe(args[0] === "migrate" ? 4 : 1);
      expect(said).toContain("go is not on PATH");
      expect(said).not.toContain("migrate-cli.ts");
    }
  }, 30_000);

  test("the app's binary is run with migrate and the arguments, and its exit code is borgo's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "borgo-migrate-"));
    dirs.push(dir);
    writeFileSync(join(dir, "go.mod"), "module m\n\ngo 1.27.5\n");
    writeFileSync(
      join(dir, "main.go"),
      'package main\n\nimport (\n\t"os"\n\t"strings"\n)\n\nfunc main() {\n\tos.WriteFile("args.txt", []byte(strings.Join(os.Args[1:], " ")), 0o644)\n\tos.Exit(3)\n}\n',
    );
    const code = await migrateCommand(["up", "--dry-run"], dir);
    expect(code).toBe(3);
    expect(await Bun.file(join(dir, "args.txt")).text()).toBe("migrate up --dry-run");
  }, 120_000);
});
