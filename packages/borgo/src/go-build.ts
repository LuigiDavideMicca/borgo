import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { sourceBridge } from "./bridge";
import { parentGone, readParent } from "./parent-watch";
import { exitOnSignals, stopTree } from "./util";

// the environment every `go build` of borgo's runs in. -tags nodynamic is
// added to the tags GOFLAGS already names: package borgo/imagecodec runs its
// AVIF and WebP codecs inside the binary, and without the tag the libraries it
// builds on would look for a libavif or libwebp of the host first - which
// links a linux binary to the C library, and it is no longer one static file.
// An app that does not import the package builds exactly as before.
export const GO_BUILD_TAGS = ["nodynamic"];

// And without the symbol table and the debugger's information: a third of the
// file, read by delve and by nothing that runs. A panic names its functions,
// files and lines as before - those are the runtime's own tables, and stay.
// borgo dev keeps them, for a debugger to attach to; -ldflags of the app's own
// in GOFLAGS is the app's word on it, and an empty one, -ldflags=, keeps them too
export function goBuildEnv(
  env: Record<string, string | undefined> = process.env,
  // the bridge a binary to ship states itself to be of (bridge.go); an app
  // with -ldflags of its own has one that states none
  { symbols = false, bridge = symbols ? "" : sourceBridge() }: { symbols?: boolean; bridge?: string } = {},
): Record<string, string | undefined> {
  const flags = (env.GOFLAGS ?? "").trim();
  const parts = flags ? flags.split(/\s+/) : [];
  const at = parts.findIndex((p) => /^--?tags=/.test(p));
  if (at >= 0) {
    const [flag, value = ""] = parts[at]!.split(/=(.*)/s);
    const tags = value.split(",").filter(Boolean);
    for (const tag of GO_BUILD_TAGS) if (!tags.includes(tag)) tags.push(tag);
    parts[at] = `${flag}=${tags.join(",")}`;
  } else {
    parts.push(`-tags=${GO_BUILD_TAGS.join(",")}`);
  }
  if (!symbols && !/(^|[\s'"])--?ldflags(=|\s|$)/.test(flags)) parts.push(bridge ? `'-ldflags=-s -X=github.com/LuigiDavideMicca/borgo/v2.bridge=${bridge}'` : "-ldflags=-s");
  // and without the commit it was built from: with it the binary is another at
  // every commit, and borgo reload serves new pages only under the binary that
  // is running. An app that reads the commit asks for it: GOFLAGS=-buildvcs=true
  if (!symbols && !/(^|[\s'"])--?buildvcs(=|\s|$)/.test(flags)) parts.push("-buildvcs=false");
  return { ...env, GOFLAGS: parts.join(" ") };
}

// How much of the go side can be built while the assets are: "all" of it, its
// "imports", or "none". A package that embeds what the build is writing would
// compile a file half written, and go would keep that in its cache for the
// file as it was. go:embed reaches the package's own directory and below, and
// never into another module, so with a go.mod here that package is the app's
// root one - what it imports is safe - or lies in what the build writes
export function buildableBeside(root: string): "all" | "imports" | "none" {
  if (!existsSync(join(root, "go.mod"))) return "none";
  for (const dir of ["public", "dist"]) {
    if (existsSync(join(root, dir)) && readdirSync(join(root, dir), { recursive: true }).some((f) => String(f).endsWith(".go"))) return "none";
  }
  const embeds = (file: string) => /^[ \t]*\/\/go:embed\s/m.test(readFileSync(join(root, file), "utf8"));
  return readdirSync(root).some((f) => f.endsWith(".go") && embeds(f)) ? "imports" : "all";
}

const goRun = (args: string[], root: string) => Bun.spawn(["go", ...args], { cwd: root, env: goBuildEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });

// a build killed outright - its terminal closed on windows, no memory left -
// ran nothing on its way out, and what it was writing under its own pid stayed
// for good: the binary's ten megabytes, or every page of an export. `named`
// finds the pid in the name
export function sweepAbandoned(dir: string, named: (name: string) => string | undefined): void {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {}
  for (const name of names) {
    const pid = Number(named(name));
    if (!pid || !parentGone(pid, readParent(pid, false))) continue;
    try {
      rmSync(join(dir, name), { recursive: true, force: true });
    } catch {
      // held a moment longer: the next build's
    }
  }
}

// a build that go refused leaves the last binary beside the new pages, and a
// start after it served the two together without a word
const refusedMark = (bin: string) => `${bin}.refused`;
export const goBuildWasRefused = (bin: string): boolean => existsSync(refusedMark(bin));

// `go build` begun beside the assets, on the cores they leave idle. `finish`
// is asked for once they are written: it puts the binary in its place, which
// until then holds the last one, and says whether there is one
export function goBuildBeside(bin: string, root = process.cwd()): { finish: () => Promise<boolean> } {
  const made = join(root, `${bin}.${process.pid}.new`);
  const target = join(root, bin);
  sweepAbandoned(dirname(target), (name) =>
    name.startsWith(`${basename(target)}.`) ? /^\.(\d+)\.new$/.exec(name.slice(basename(target).length))?.[1] : undefined,
  );
  let running: ReturnType<typeof goRun> | null = null;
  const stopped = () => {
    if (running && running.exitCode === null) stopTree(running);
    rmSync(made, { force: true });
  };
  process.on("exit", stopped);
  const signals = exitOnSignals();

  const run = async (args: string[]) => {
    const proc = (running = goRun(args, root));
    const [out, said, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, said, code };
  };
  const link = () => {
    // go leaves a binary that is what it would make as it is, and links again where there is none
    if (existsSync(target)) copyFileSync(target, made);
    return run(["build", "-o", made, "."]);
  };
  const beside = buildableBeside(root);
  const early = (async () => {
    if (beside === "all") return await link();
    if (beside === "imports") {
      const { out } = await run(["list", "-f", '{{join .Imports "\\n"}}', "."]);
      const imports = out.split(/\s+/).filter((p) => p && p !== "C");
      // only the cache is wanted: what is wrong is said by the build that follows
      if (imports.length) await run(["build", ...imports]);
    }
    return null;
  })();
  // a failure is told by finish, not as a rejection nobody waits for yet
  early.catch(() => {});

  return {
    async finish() {
      try {
        const { said, code } = (await early) ?? (await link());
        if (said.trim()) console.error(said.trimEnd());
        if (code !== 0) {
          if (existsSync(target)) writeFileSync(refusedMark(target), "");
          return false;
        }
        // the program that is there already, and may be running: left alone,
        // which is what a build of new pages under a server comes to
        if (existsSync(target) && readFileSync(made).equals(readFileSync(target))) {
          rmSync(refusedMark(target), { force: true });
          return true;
        }
        try {
          renameSync(made, target);
        } catch {
          // windows does not replace a program that is running, but renames it
          rmSync(`${target}~`, { force: true });
          renameSync(target, `${target}~`);
          renameSync(made, target);
        }
        rmSync(refusedMark(target), { force: true });
        return true;
      } finally {
        process.off("exit", stopped);
        signals();
        rmSync(made, { force: true });
      }
    },
  };
}

// said before anything is run: a spawn of a missing tool throws, and the
// stack it left named borgo's own source
export const GO_MISSING = "go is not on PATH: borgo builds the app's Go side with it - https://go.dev/dl, and borgo doctor checks the rest";
export const hasGo = (): boolean => Bun.which("go", { PATH: process.env.PATH ?? "" }) !== null;
