// `borgo upgrade`: moves an app across a release that breaks something.
//
//   borgo upgrade             the plan: what it would rewrite, what is left for a person. Writes nothing
//   borgo upgrade --write     makes the rewrites, then says what is left
//   borgo upgrade --check     exit 1 while anything is pending (for CI)
//   borgo upgrade --json      the same report as one JSON object, versioned
//   borgo upgrade --to 2.0.0  the release to move to (default: the borgo that is running this command)
//   borgo upgrade --confirm <step>   records that a person did what no file can show (a key set on the
//                                    host, a migration run): the step stops being reported as pending
//
// It is a table of steps, one file each under upgrade/steps/: a step finds
// the old form in the app (detect) and, where the edit is mechanical, makes
// it (apply). Every detect runs on the tree as it was found, before any
// apply; every step can run again on its own result and find nothing. The
// command asks nothing, installs nothing and migrates nothing: it prints the
// commands a person runs.
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { banner, c, g } from "./colors";

export const UPGRADE_REPORT_VERSION = 1;
export const UPGRADE_USAGE = "borgo upgrade [--write] [--check] [--json] [--to <version>] [--confirm <step>]";
export const CONFIRMED_FILE = "borgo-upgrade.json";
export const BORGO_GO_MODULE = "github.com/LuigiDavideMicca/borgo";

// what a major adds to the path of a Go module, from the second on
export function majorSuffix(version: string): string {
  const major = parseVersion(version)?.[0] ?? 0;
  return major >= 2 ? `/v${major}` : "";
}

// Go paths of borgo's in a text, at the major of suffix: borgo and what is in
// it, and the modules beside it, whose major stands after their own name. An
// address of the repository (https://, pkg.go.dev/, a clone's .git) is none
export function movedGoPath(text: string, suffix: string): string {
  return text.replace(
    /(?<![\w./:@-])github\.com\/LuigiDavideMicca\/borgo(\/(?:imagecodec|saml|ldap)(?![\w-]))?(\/v\d+(?![\w-]))?(?![\w-])(?!\.git\b)/g,
    (_, beside: string | undefined) => `${BORGO_GO_MODULE}${beside ?? ""}${suffix}`,
  );
}

export type Finding = {
  // from the app root, with forward slashes
  file: string;
  line: number;
  column?: number;
  message: string;
  // true: for a person. false: `--write` makes the edit
  manual: boolean;
  // nothing in the tree can show it was done (a key on a host, a statement
  // run on a database): pending until `--confirm <step>`
  confirm?: boolean;
  // a step's own notes from detect to apply; never printed
  data?: unknown;
};

export type Step = {
  id: string;
  // the oldest version the step starts from, and the release that needs it:
  // it runs when the app is at `from` or later and the target at `to` or
  // later. "*" as `to`: every upgrade
  from: string;
  to: string;
  title: string;
  // the page and anchor that says it to people
  docs: string;
  detect(app: UpgradeApp): Finding[] | Promise<Finding[]>;
  // all the step's findings that are not manual, at once: a file with two
  // edits is written once
  apply?(app: UpgradeApp, findings: Finding[]): void | Promise<void>;
  // what a person runs after the rewrites (an install, a tidy)
  commands?(findings: Finding[]): string[];
};

export type GoUse = { name: string; line: number; column: number };
export type GoFile = { file: string; alias: string; test: boolean; imports: { path: string; line: number }[]; uses: GoUse[] };

const SKIP_DIRS = new Set(["node_modules", "dist", "vendor", "testdata", ".git", ".borgo", "public"]);

// a version, or a range that begins with one: the whole of the text, so that
// nothing can ride beside the digits into a message or a command
export function parseVersion(text: string | undefined | null): [number, number, number] | null {
  const found = /^\s*(?:\^|~|>=|=)?\s*v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+][0-9A-Za-z.-]{1,64})?\s*$/.exec(text ?? "");
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a) ?? [0, 0, 0];
  const y = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

export const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");
export const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

// the lines of a text that match, 1-based
export function matchingLines(text: string, pattern: RegExp): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (pattern.test(line)) found.push({ line: i + 1, text: line });
  });
  return found;
}

// A file of the app as a path that is the app's once links are followed:
// the nearest part of it that exists is resolved, and has to be inside the
// app's own resolved root. null for a path with .., an absolute one, and one
// a link - a folder's or the file's own - takes elsewhere
export function containedPath(root: string, file: string): string | null {
  if (isAbsolute(file) || /^[a-zA-Z]:/.test(file) || file.split(/[\\/]/).includes("..")) return null;
  let base: string;
  try {
    base = realpathSync(root);
  } catch {
    return null;
  }
  const full = resolve(root, file);
  let existing = full;
  for (;;) {
    try {
      lstatSync(existing);
      break;
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return null;
      existing = parent;
    }
  }
  let real: string;
  try {
    real = realpathSync(existing);
  } catch {
    // a link to nothing
    return null;
  }
  const rel = relative(base, real);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  // the file itself is not a link, whatever it leads to
  try {
    if (existing === full && lstatSync(full).isSymbolicLink()) return null;
  } catch {}
  return full;
}

// Where a run builds its helper: a folder of the user's own, closed to
// everybody else, under the home directory - not the temp folder, whose
// place the environment decides, and an app's .env is read into the
// environment of a command run in it. Checked each time: ours, and nobody else's
export function helperBase(): string {
  // the home the system has on record for the user, not the one HOME or
  // USERPROFILE names: those are the environment's, and so the .env's
  let home = "";
  try {
    home = userInfo().homedir;
  } catch {}
  const dir = join(home || homedir(), ".cache", "borgo", "upgrade");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    const info = statSync(dir);
    if (lstatSync(dir).isSymbolicLink() || info.uid !== process.getuid!()) throw new Error(`borgo upgrade: ${dir} is not this user's own folder`);
    if (info.mode & 0o077) chmodSync(dir, 0o700);
  }
  return dir;
}

export class UpgradeApp {
  readonly root: string;
  current: string;
  target: string;
  #facts = new Map<string, Promise<GoFile[] | null>>();
  #tool: Promise<string | null> | null = null;
  #built: string | null = null;

  constructor(root: string, current: string, target: string) {
    this.root = resolve(root);
    this.current = current;
    this.target = target;
  }

  path(file: string): string {
    return join(this.root, file);
  }
  exists(file: string): boolean {
    return containedPath(this.root, file) !== null && existsSync(this.path(file));
  }
  // null as well for a file that a link takes out of the app
  read(file: string): string | null {
    const path = containedPath(this.root, file);
    if (path === null) return null;
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }
  #mine(file: string): string {
    const path = containedPath(this.root, file);
    if (path === null) throw new Error(`borgo upgrade: ${file} leads outside the app - a link, or a path with .. - and nothing is written there`);
    return path;
  }
  write(file: string, text: string): void {
    const path = this.#mine(file);
    mkdirSync(dirname(path), { recursive: true });
    // asked again: the folders just made are the app's or they are not
    writeFileSync(this.#mine(file), text);
  }
  remove(file: string): void {
    rmSync(this.#mine(file), { force: true });
  }
  // sets a file aside under a name not taken yet; returns the name it got
  setAside(file: string, suffix: string): string {
    let to = `${file}${suffix}`;
    for (let n = 2; existsSync(this.path(to)); n++) to = `${file}${suffix}.${n}`;
    renameSync(this.#mine(file), this.#mine(to));
    return to;
  }
  // removes what a run built; the app is not touched
  dispose(): void {
    const dir = this.#built;
    this.#built = null;
    this.#tool = null;
    if (dir) rmSync(dir, { recursive: true, force: true });
  }

  // package.json as text and as a value; null when there is none to read
  pkg(): { text: string; json: Record<string, any> } | null {
    const text = this.read("package.json");
    if (text === null) return null;
    try {
      return { text, json: JSON.parse(text) };
    } catch {
      return null;
    }
  }

  // every file under the app that a test accepts, from the root, forward
  // slashes; what is installed, built or generated is never read
  files(accept: (file: string) => boolean): string[] {
    const found: string[] = [];
    const walk = (dir: string) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) walk(full);
        } else if (entry.isFile()) {
          const file = relative(this.root, full).replaceAll("\\", "/");
          if (accept(file)) found.push(file);
        }
      }
    };
    walk(this.root);
    return found.sort();
  }

  // where a command line of the app may be written, other than package.json:
  // images, compose files, CI, units, scripts
  deployFiles(): string[] {
    return this.files(
      (file) =>
        /(^|\/)(Dockerfile[^/]*|[^/]*\.dockerfile|(docker-)?compose[^/]*\.ya?ml|fly\.toml|Procfile|Makefile|[^/]+\.service|[^/]+\.sh|\.gitlab-ci\.yml)$/i.test(file) ||
        /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) ||
        /^deploy\//.test(file),
    );
  }

  // the helper, built for this run into a folder made for this run, which
  // dispose() removes: a program is never run from a name that was there
  // before - a name anybody on the machine could have put a file under.
  // null: no go on this machine, or it did not build
  #helper(): Promise<string | null> {
    return (this.#tool ??= (async () => {
      const source = join(import.meta.dir, "upgrade/go-facts.go.txt");
      let dir: string;
      try {
        dir = mkdtempSync(join(helperBase(), "run-"));
      } catch {
        return null;
      }
      this.#built = dir;
      const bin = join(dir, process.platform === "win32" ? "facts.exe" : "facts");
      try {
        cpSync(source, join(dir, "main.go"));
        const proc = Bun.spawn(["go", "build", "-o", bin, "main.go"], { windowsHide: true,
          cwd: dir,
          stdout: "ignore",
          stderr: "pipe",
          // outside any module, whatever the app's own settings say
          env: { ...process.env, GO111MODULE: "off", GOFLAGS: "", GOWORK: "off" },
        });
        const timer = setTimeout(() => proc.kill(), 120_000);
        const code = await proc.exited;
        clearTimeout(timer);
        if (code !== 0 || !existsSync(bin)) return null;
        if (process.platform !== "win32") chmodSync(bin, 0o755);
        return bin;
      } catch {
        return null;
      }
    })());
  }

  async #run(mode: "find" | "rename" | "imports" | "move", args: string[]): Promise<GoFile[] | null> {
    const bin = await this.#helper();
    if (!bin) return null;
    // an argument vector, never a shell: a name is passed as it is
    const proc = Bun.spawn([bin, mode, this.root, ...args], { windowsHide: true, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => proc.kill(), 60_000);
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    if (code !== 0) throw new Error(`borgo upgrade: reading the Go files failed: ${err.trim()}`);
    return (JSON.parse(out) as { files: GoFile[] }).files;
  }

  // what the app's Go files import of borgo, and where they use these names
  // of package borgo. Syntax only: it reads a package that no longer compiles
  goFacts(names: string[]): Promise<GoFile[] | null> {
    const key = [...names].sort().join(",");
    if (!this.#facts.has(key)) this.#facts.set(key, this.#run("find", names));
    return this.#facts.get(key)!;
  }

  // renames selectors on the borgo import, byte for byte
  async goRename(renames: Record<string, string>): Promise<GoFile[] | null> {
    this.#facts.clear();
    return this.#run("rename", Object.entries(renames).map(([from, to]) => `${from}=${to}`));
  }

  // the imports of a borgo that is not at this major ("/v2"), of every Go
  // file of the app, the generated ones too
  goImports(suffix: string): Promise<GoFile[] | null> {
    return this.#run("imports", [suffix]);
  }

  // moves them there, byte for byte
  async goMove(suffix: string): Promise<GoFile[] | null> {
    this.#facts.clear();
    return this.#run("move", [suffix]);
  }

  hasGoFiles(): boolean {
    return this.exists("go.mod");
  }
}

// replaces one script of package.json in its text, so the file keeps its
// order, indentation and line endings
export function replaceScript(text: string, name: string, from: string, to: string): string {
  const scripts = /"scripts"\s*:\s*\{/.exec(text);
  if (!scripts) return text;
  const needle = `${JSON.stringify(name)}`;
  const at = text.indexOf(needle, scripts.index);
  if (at < 0) return text;
  const value = text.indexOf(JSON.stringify(from), at + needle.length);
  if (value < 0) return text;
  return text.slice(0, value) + JSON.stringify(to) + text.slice(value + JSON.stringify(from).length);
}

export function scriptLine(text: string, name: string): number {
  const scripts = /"scripts"\s*:\s*\{/.exec(text);
  const at = scripts ? text.indexOf(JSON.stringify(name), scripts.index) : -1;
  return at < 0 ? 1 : lineAt(text, at);
}

// a flag taken out of every script of package.json that has it: the findings
// of detect, and the edit of apply. The edit is worked out again on the
// script as apply finds it: another step may have changed the same line
export const stripFlag = (flag: string) => (script: string) =>
  script.replace(new RegExp(`(^|\\s+)${flag}(?=\\s|$)`, "g"), "").trim();

export function flagInScripts(app: UpgradeApp, flag: string, why: string): Finding[] {
  const pkg = app.pkg();
  const found: Finding[] = [];
  const has = new RegExp(`(^|\\s)${flag}(?=\\s|$)`);
  for (const [name, script] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
    if (typeof script !== "string" || !has.test(script)) continue;
    found.push({
      file: "package.json",
      line: scriptLine(pkg!.text, name),
      message: `script "${name}": remove ${flag} (${why})`,
      manual: false,
      data: { script: name },
    });
  }
  return found;
}

export function editScripts(app: UpgradeApp, findings: Finding[], edit: (script: string) => string): void {
  const pkg = app.pkg();
  if (!pkg) return;
  let text = pkg.text;
  for (const finding of findings) {
    const name = (finding.data as { script?: string } | undefined)?.script;
    const script = name === undefined ? undefined : pkg.json.scripts?.[name];
    if (finding.file !== "package.json" || typeof script !== "string") continue;
    text = replaceScript(text, name!, script, edit(script));
  }
  if (text !== pkg.text) app.write("package.json", text);
}

export function flagElsewhere(app: UpgradeApp, flag: string, message: string, skip: RegExp | null = null): Finding[] {
  const found: Finding[] = [];
  const has = new RegExp(`(^|[\\s"'\`\\[,])${flag}(?=[\\s"'\`\\],]|$)`);
  for (const file of app.deployFiles()) {
    for (const { line, text } of matchingLines(app.read(file) ?? "", has)) {
      if (skip?.test(text)) continue;
      found.push({ file, line, message, manual: true });
    }
  }
  return found;
}

// a dependency range of package.json rewritten in its text
export function replaceDependency(text: string, name: string, to: string): string {
  return text.replace(new RegExp(`(${JSON.stringify(name).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*:\\s*)"[^"]*"`), `$1${JSON.stringify(to)}`);
}

export function dependencyLine(text: string, name: string): number {
  const at = text.indexOf(JSON.stringify(name));
  return at < 0 ? 1 : lineAt(text, at);
}

// the steps: every file of upgrade/steps/, in the order of its name. A later
// release adds its own by adding a file
export async function loadSteps(dir = join(import.meta.dir, "upgrade/steps")): Promise<Step[]> {
  const steps: Step[] = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts")).sort()) {
    const module = (await import(join(dir, name))) as { default?: Step | Step[] };
    if (!module.default) throw new Error(`borgo upgrade: ${name} exports no step as default`);
    steps.push(...(Array.isArray(module.default) ? module.default : [module.default]));
  }
  const seen = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) throw new Error(`borgo upgrade: two steps are named ${step.id}`);
    seen.add(step.id);
  }
  return steps;
}

export function stepApplies(step: Step, current: string, target: string): boolean {
  if (compareVersions(current, step.from) < 0) return false;
  return step.to === "*" || compareVersions(target, step.to) >= 0;
}

// the version the app is written for: the range of borgo-framework in
// package.json, or else the go module's
export function currentVersion(root: string): string | null {
  const read = (file: string) => {
    try {
      return readFileSync(join(root, file), "utf8");
    } catch {
      return null;
    }
  };
  try {
    const pkg = JSON.parse(read("package.json") ?? "{}");
    const range = pkg.dependencies?.["borgo-framework"] ?? pkg.devDependencies?.["borgo-framework"];
    const version = parseVersion(range);
    if (version) return version.join(".");
  } catch {}
  const required = new RegExp(`${BORGO_GO_MODULE.replaceAll(".", "\\.")}(?:/v\\d+)?\\s+v(\\d+\\.\\d+\\.\\d+)`).exec(read("go.mod") ?? "");
  return required ? required[1]! : null;
}

export function ownVersion(): string {
  return (JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string }).version;
}

export function readConfirmed(root: string): Record<string, string> {
  try {
    const path = containedPath(root, CONFIRMED_FILE);
    if (path === null) return {};
    const value = JSON.parse(readFileSync(path, "utf8")) as { confirmed?: Record<string, string> };
    return value.confirmed && typeof value.confirmed === "object" ? value.confirmed : {};
  } catch {
    return {};
  }
}

export type StepReport = {
  id: string;
  title: string;
  docs: string;
  findings: { file: string; line: number; column?: number; message: string; kind: "rewrite" | "manual" | "confirm"; code?: string }[];
};

export type UpgradeReport = {
  version: typeof UPGRADE_REPORT_VERSION;
  current: string;
  target: string;
  wrote: boolean;
  // what --write changed, by file and line as they were before the change
  applied: StepReport[];
  // what is still to do: rewrites (when nothing was written) and what is a person's
  steps: StepReport[];
  commands: string[];
  pending: { rewrites: number; manual: number; total: number };
  ok: boolean;
};

async function detectAll(app: UpgradeApp, steps: Step[], confirmed: Record<string, string>): Promise<Map<Step, Finding[]>> {
  const found = new Map<Step, Finding[]>();
  for (const step of steps) {
    const findings = (await step.detect(app)).filter((finding) => !(finding.confirm && confirmed[step.id]));
    findings.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
    if (findings.length > 0) found.set(step, findings);
  }
  return found;
}

const reportOf = (found: Map<Step, Finding[]>, keep: (finding: Finding) => boolean): StepReport[] =>
  [...found]
    .map(([step, findings]) => ({
      id: step.id,
      title: step.title,
      docs: step.docs,
      findings: findings.filter(keep).map(({ file, line, column, message, manual, confirm }) => ({
        file,
        line,
        ...(column === undefined ? {} : { column }),
        message,
        kind: (manual ? (confirm ? "confirm" : "manual") : "rewrite") as "rewrite" | "manual" | "confirm",
      })),
    }))
    .filter((step) => step.findings.length > 0);

export async function upgrade(
  root: string,
  options: { write?: boolean; to?: string; steps?: Step[] } = {},
): Promise<UpgradeReport> {
  const current = currentVersion(root);
  if (!current) {
    throw new Error(
      "borgo upgrade: this is not the root of a borgo app - no borgo-framework in package.json and no github.com/LuigiDavideMicca/borgo in go.mod [BORGO_E5001]",
    );
  }
  const target = options.to ?? ownVersion();
  if (!parseVersion(target)) throw new Error(`borgo upgrade: --to takes a version such as 2.0.0, not "${target}"`);
  const app = new UpgradeApp(root, current, target);
  const disposable: UpgradeApp[] = [app];
  try {
    return await planned();
  } finally {
    for (const one of disposable) one.dispose();
  }
  async function planned(): Promise<UpgradeReport> {
  const steps = (options.steps ?? (await loadSteps())).filter((step) => stepApplies(step, current!, target));
  const confirmed = readConfirmed(app.root);

  let found = await detectAll(app, steps, confirmed);
  const commands = new Set<string>();
  let applied: StepReport[] = [];
  if (options.write) {
    for (const [step, findings] of found) {
      const mechanical = findings.filter((finding) => !finding.manual);
      if (mechanical.length === 0 || !step.apply) continue;
      await step.apply(app, mechanical);
      for (const command of step.commands?.(mechanical) ?? []) commands.add(command);
    }
    applied = reportOf(found, (finding) => !finding.manual);
    // read again: what is reported as left is what the tree says now
    const after = new UpgradeApp(root, currentVersion(root) ?? current!, target);
    disposable.push(after);
    found = await detectAll(after, steps, confirmed);
  } else {
    for (const [step, findings] of found) {
      for (const command of step.commands?.(findings.filter((finding) => !finding.manual)) ?? []) commands.add(command);
    }
  }
  const left = reportOf(found, () => true);
  const rewrites = left.reduce((n, step) => n + step.findings.filter((f) => f.kind === "rewrite").length, 0);
  const manual = left.reduce((n, step) => n + step.findings.filter((f) => f.kind !== "rewrite").length, 0);
  return {
    version: UPGRADE_REPORT_VERSION,
    current: current!,
    target,
    wrote: options.write === true,
    applied,
    steps: left,
    commands: [...commands],
    pending: { rewrites, manual, total: rewrites + manual },
    ok: rewrites + manual === 0,
  };
  }
}

export type UpgradeArgv =
  | { ok: true; write: boolean; check: boolean; json: boolean; to?: string; confirm: string[] }
  | { ok: false; reason: string };

export function parseUpgradeArgv(argv: readonly string[]): UpgradeArgv {
  const parsed = { ok: true as const, write: false, check: false, json: false, to: undefined as string | undefined, confirm: [] as string[] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--write") parsed.write = true;
    else if (arg === "--dry-run") parsed.write = parsed.write || false;
    else if (arg === "--check") parsed.check = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--tailwind" || arg === "--debug") continue;
    else if (arg === "--to" || arg === "--confirm") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) return { ok: false, reason: `${arg} needs a value` };
      if (arg === "--to") parsed.to = value.replace(/^v/, "");
      else parsed.confirm.push(value);
    } else if (arg.startsWith("--to=")) parsed.to = arg.slice(5).replace(/^v/, "");
    else if (arg.startsWith("--confirm=")) parsed.confirm.push(arg.slice(10));
    else return { ok: false, reason: arg.startsWith("-") ? `unknown option "${arg}"` : `unexpected argument "${arg}"` };
  }
  if (argv.includes("--dry-run") && parsed.write) return { ok: false, reason: "--dry-run and --write cannot both be given" };
  if (parsed.to !== undefined && !/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.]{1,64})?$/.test(parsed.to)) return { ok: false, reason: `--to takes a version such as 2.0.0, not "${parsed.to.slice(0, 40)}"` };
  return parsed;
}

function printSteps(steps: StepReport[], mark: (kind: string) => string): void {
  for (const step of steps) {
    console.log(`  ${c.bold(step.title)} ${c.dim(`${step.id} - docs/${step.docs}`)}`);
    for (const finding of step.findings) {
      const where = `${finding.file}:${finding.line}${finding.column === undefined ? "" : `:${finding.column}`}`;
      console.log(`    ${mark(finding.kind)} ${where}: ${finding.message}`);
    }
    console.log("");
  }
}

// exit code: 0, 1 when --check finds anything pending or the command cannot run
export async function upgradeCommand(argv: readonly string[], root = process.cwd()): Promise<number> {
  const args = parseUpgradeArgv(argv);
  if (!args.ok) {
    console.log(`\n  ${banner("upgrade")}\n`);
    console.log(`  ${c.red(g.err)} ${args.reason}`);
    console.log(`  usage: ${UPGRADE_USAGE}\n`);
    return 1;
  }
  let report: UpgradeReport;
  try {
    if (args.confirm.length > 0) {
      const known = new Set((await loadSteps()).map((step) => step.id));
      const unknown = args.confirm.find((id) => !known.has(id));
      if (unknown) throw new Error(`borgo upgrade: no step is named "${unknown}" - the names are the ones the plan prints`);
      const confirmed = readConfirmed(root);
      for (const id of args.confirm) confirmed[id] ??= new Date().toISOString().slice(0, 10);
      const path = containedPath(root, CONFIRMED_FILE);
      if (path === null) throw new Error(`borgo upgrade: ${CONFIRMED_FILE} is a link that leads outside the app, and nothing is written through it`);
      writeFileSync(path, `${JSON.stringify({ version: 1, confirmed }, null, 2)}\n`);
    }
    report = await upgrade(root, { write: args.write, to: args.to });
  } catch (error) {
    const message = (error as Error).message;
    const code = /\bBORGO_E\d{4}\b/.exec(message)?.[0];
    if (args.json) console.log(JSON.stringify({ version: UPGRADE_REPORT_VERSION, ok: false, error: message, ...(code ? { code } : {}) }, null, 2));
    else console.log(`\n  ${banner("upgrade")}\n\n  ${c.red(g.err)} ${message}\n`);
    return 1;
  }
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return args.check && !report.ok ? 1 : 0;
  }
  console.log(`\n  ${banner("upgrade")} ${c.dim(`${report.current} ${g.arrow} ${report.target}`)}\n`);
  if (report.applied.length > 0) {
    console.log(`  ${c.sage(g.ok)} rewritten:\n`);
    printSteps(report.applied, () => c.sage(g.ok));
  }
  if (report.steps.length === 0) {
    console.log(`  ${c.sage(g.ok)} nothing ${report.wrote ? "left" : "to do"}: the app is in the shape ${report.target} asks for\n`);
  } else {
    if (report.pending.rewrites > 0) {
      console.log(`  ${report.pending.rewrites} edit${report.pending.rewrites === 1 ? "" : "s"} this command makes with ${c.bold("--write")}, marked ${c.terracotta(g.change)}`);
    }
    if (report.pending.manual > 0) {
      console.log(`  ${report.pending.manual} thing${report.pending.manual === 1 ? "" : "s"} left for a person, marked ${c.red(g.err)}; one that no file can show, marked ?, is closed with ${c.bold("--confirm <step>")}`);
    }
    console.log("");
    printSteps(report.steps, (kind) => (kind === "rewrite" ? c.terracotta(g.change) : kind === "confirm" ? c.red("?") : c.red(g.err)));
  }
  if (report.commands.length > 0) {
    console.log(`  ${report.wrote ? "run now" : "after --write, run"}:\n`);
    for (const command of report.commands) console.log(`    ${command}`);
    console.log("");
    if (report.commands.includes("go mod tidy")) {
      console.log("  go vet and go test come after the build: until then api/borgo.gen.go is the one 1.x wrote, and Go stops on a name");
      console.log(`  that 2.0 no longer has (${c.bold("undefined: borgo.…")}). ${c.bold("go tool borgogen")} writes it too, without the rest of the build\n`);
    }
  }
  return args.check && !report.ok ? 1 : 0;
}
