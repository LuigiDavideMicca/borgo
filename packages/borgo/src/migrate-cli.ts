// `borgo migrate status|up|check|backup`: the app's own binary asked about its database.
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
import { GO_MISSING, goBuildEnv, hasGo } from "./go-build";

export const MIGRATE_USAGE =
  "borgo migrate status | borgo migrate up [--dry-run] [--fail-on <classes>] | borgo migrate check [--json] [--fail-on <classes>] [--try|--no-try] [--offline [--since <file>]] | borgo migrate backup <file> [--json] [--restore-into <url|env:NAME> [--source <url|env:NAME>] [--allow-not-empty]]";

// what each subcommand takes: a flag alone, or a flag and its value. The app's
// binary reads them again and says what a value may be
const FLAGS: Record<string, { alone: readonly string[]; valued: readonly string[]; file: boolean }> = {
  status: { alone: [], valued: [], file: false },
  up: { alone: ["--dry-run"], valued: ["--fail-on"], file: false },
  check: { alone: ["--json", "--offline", "--try", "--no-try"], valued: ["--fail-on", "--since"], file: false },
  backup: { alone: ["--json", "--allow-not-empty"], valued: ["--restore-into", "--source"], file: true },
};

export type MigrateArgv = { ok: true; args: string[] } | { ok: false; reason: string };

export function parseMigrateArgv(argv: readonly string[]): MigrateArgv {
  // read off the whole argv by cli.ts, legal after any command
  const rest = argv.filter((arg) => arg !== "--tailwind" && arg !== "--debug");
  const [sub, ...flags] = rest;
  const takes = sub === undefined || !Object.hasOwn(FLAGS, sub) ? undefined : FLAGS[sub];
  if (sub === undefined || takes === undefined) {
    return { ok: false, reason: sub ? `unknown subcommand "${sub}"` : "missing subcommand" };
  }
  let file = false;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!;
    if (takes.alone.includes(flag)) continue;
    if (takes.valued.includes(flag)) {
      if (flags[i + 1] === undefined) return { ok: false, reason: `${flag} needs a value` };
      i++;
      continue;
    }
    // the one path a person gives: the file a backup is written to
    if (takes.file && !file && !flag.startsWith("-")) {
      file = true;
      continue;
    }
    return { ok: false, reason: flag.startsWith("-") ? `unknown option "${flag}"` : `unexpected argument "${flag}"` };
  }
  if (takes.file && !file) return { ok: false, reason: `${sub} needs the path of a file to write` };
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
  const build = Bun.spawn(["go", "build", "-o", bin, "."], { cwd, env: goBuildEnv(), stdout: "inherit", stderr: "inherit" });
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
