// `borgo <package> <command>`: a command a package of the app adds, under the
// package's name. Its TypeScript commands (the record's `commands`) run here;
// the ones its Go half registered with Mounter.Command run in the app's own
// binary, built and started as `borgo migrate` builds and starts it:
// `./app package <name> <command> ...`, which main.go hands to
// borgo.PackageCommand.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { banner, c, g } from "./colors";
import { GO_MISSING, goBuildEnv, hasGo } from "./go-build";
import { readGoPackages, readPackages } from "./packages-build";
import type { PackageRecord } from "./packages";

export type PackageCommands = { name: string; ts: string[]; go: string[] };

// every package of the app that has a command, with them
export function packageCommands(list: readonly PackageRecord[] | null, go: ReturnType<typeof readGoPackages>): PackageCommands[] {
  const names = [...new Set([...(list ?? []).map((pkg) => pkg.name), ...(go ?? []).map((pkg) => pkg.name)])];
  return names.map((name) => ({
    name,
    ts: Object.keys(list?.find((pkg) => pkg.name === name)?.commands ?? {}),
    go: go?.find((pkg) => pkg.name === name)?.commands ?? [],
  }));
}

// null: `name` is no package of this app, and the caller prints its usage
export async function packageCommand(name: string, argv: readonly string[], cwd = process.cwd()): Promise<number | null> {
  let list: readonly PackageRecord[] | null;
  try {
    list = await readPackages(cwd);
  } catch (error) {
    console.error(`\n  ${banner(name)}\n\n  ${c.red(g.err)} ${(error as Error).message}\n`);
    return 1;
  }
  const all = packageCommands(list, readGoPackages(cwd));
  const found = all.find((pkg) => pkg.name === name);
  if (!found) return null;
  const rest = argv.filter((arg) => arg !== "--tailwind" && arg !== "--debug");
  const [sub, ...args] = rest;
  const known = [...found.ts, ...found.go];
  if (!sub || !known.includes(sub)) {
    console.error(`\n  ${banner(name)}\n`);
    console.error(
      `  ${c.red(g.err)} ${sub ? `package ${name} has no command "${sub}"` : `which command of package ${name}?`} ${g.dot} ` +
        (known.length ? `it has ${known.map((k) => `borgo ${name} ${k}`).join(", ")}` : "it has none") +
        (found.go.length || found.ts.length ? "" : ` ${g.dot} a command of its Go half is known once \`borgo build\` or \`borgo dev\` has run`) +
        " [BORGO_E9016]\n",
    );
    return 2;
  }
  if (found.ts.includes(sub)) {
    const run = list!.find((pkg) => pkg.name === name)!.commands![sub]!;
    const code = await run(args);
    return typeof code === "number" ? code : 0;
  }
  if (!hasGo()) {
    console.error(`  ${c.red(g.err)} ${GO_MISSING}`);
    return 1;
  }
  mkdirSync(join(cwd, ".borgo"), { recursive: true });
  const bin = join(cwd, ".borgo", process.platform === "win32" ? "package.exe" : "package");
  const build = Bun.spawn(["go", "build", "-o", bin, "."], { windowsHide: true, cwd, env: goBuildEnv(), stdout: "inherit", stderr: "inherit" });
  if ((await build.exited) !== 0) {
    console.error(`  ${c.red(g.err)} go build failed`);
    return 1;
  }
  // the app's environment as borgo dev and start see it: bun has read .env
  const child = Bun.spawn([bin, "package", name, sub, ...args], { windowsHide: true, cwd, stdout: "inherit", stderr: "inherit", stdin: "inherit", env: process.env });
  return await child.exited;
}
