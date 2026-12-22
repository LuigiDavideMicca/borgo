// `borgo migrate status|up`: the app's own binary asked about its database.
// The migrations and the driver are compiled into it, so borgo builds it and
// runs it with `migrate ...` and its main hands the arguments to
// migrate.Command (github.com/LuigiDavideMicca/borgo/migrate). Nothing here
// reads the database or the files: a deployment with no Go toolchain runs
// its binary the same way, `./app migrate up`.
//
// Built, then run, and not `go run`: go run answers 1 for any exit code but
// 0, and migrate status's 1 and a misuse's 2 are what a script branches on.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { banner, c, g } from "./colors";
import { GO_MISSING, goBuildCommand, goBuildEnv, hasGo } from "./go-build";

export const MIGRATE_USAGE = "borgo migrate status | borgo migrate up [--dry-run]";

export type MigrateArgv = { ok: true; args: string[] } | { ok: false; reason: string };

export function parseMigrateArgv(argv: readonly string[]): MigrateArgv {
  // read off the whole argv by cli.ts, legal after any command
  const rest = argv.filter((arg) => arg !== "--tailwind" && arg !== "--debug");
  const [sub, ...flags] = rest;
  if (sub !== "status" && sub !== "up") {
    return { ok: false, reason: sub ? `unknown subcommand "${sub}"` : "missing subcommand" };
  }
  for (const flag of flags) {
    if (sub === "up" && flag === "--dry-run") continue;
    return { ok: false, reason: flag.startsWith("-") ? `unknown option "${flag}"` : `unexpected argument "${flag}"` };
  }
  return { ok: true, args: [sub, ...flags] };
}

export async function migrateCommand(argv: readonly string[], cwd = process.cwd()): Promise<number> {
  const parsed = parseMigrateArgv(argv);
  if (!parsed.ok) {
    console.log(`\n  ${banner("migrate")}\n`);
    console.log(`  ${c.red(g.err)} ${parsed.reason}`);
    console.log(`  usage: ${MIGRATE_USAGE}\n`);
    return 1;
  }
  if (!hasGo()) {
    console.error(`  ${c.red(g.err)} ${GO_MISSING}`);
    return 1;
  }
  mkdirSync(join(cwd, ".borgo"), { recursive: true });
  const bin = join(cwd, ".borgo", process.platform === "win32" ? "migrate.exe" : "migrate");
  const build = Bun.spawn(goBuildCommand(bin), { cwd, env: goBuildEnv(), stdout: "inherit", stderr: "inherit" });
  if ((await build.exited) !== 0) {
    console.error(`  ${c.red(g.err)} go build failed`);
    return 1;
  }
  // the app's environment as borgo dev and start see it: bun has read .env
  const child = Bun.spawn([bin, "migrate", ...parsed.args], {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
    env: process.env,
  });
  return await child.exited;
}
