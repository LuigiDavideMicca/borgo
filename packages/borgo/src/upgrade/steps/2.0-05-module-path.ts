// The Go module's path carries the major from the second on: 1.x is
// .../borgo, 2.x .../borgo/v2, and Go takes no version of one under the path
// of the other. So path and version move together, in go.mod and in every
// import, the generated files' included: an app moved by halves has two
// borgos in its build, and borgogen refuses it (cmd/borgogen/twoborgos.go).
import { BORGO_GO_MODULE, lineAt, majorSuffix, matchingLines, movedGoPath, parseVersion, scriptLine, type Finding, type Step, type UpgradeApp } from "../../upgrade";

const MODULE = new RegExp(`^${BORGO_GO_MODULE.replaceAll(".", "\\.")}(?:/(?:imagecodec|saml|ldap))?(?:/v\\d+)?$`);
const GO_COMMAND = /\bgo\s+(?:build|doc|get|install|list|mod|run|test|tool|vet)\s[^#]*?github\.com\/LuigiDavideMicca\//;

type Edit = { line: number; from: string; to: string; manual?: string };

// go.mod and go.work, line by line. A line of require or replace that names a
// module of borgo's is rewritten whole, its comment kept; one a rewrite would
// get wrong is a person's
function modEdits(text: string, target: string): Edit[] {
  const suffix = majorSuffix(target);
  const lines = text.split(/\r?\n/);
  const words = (line: string) => line.replace(/\/\/.*$/, "").replaceAll('"', "").trim().split(/\s+/);
  // the modules of this major that are required already
  const required = new Set<string>();
  let verb = "";
  const each = (visit: (verb: string, words: string[], line: string, i: number) => void) => {
    verb = "";
    lines.forEach((line, i) => {
      const all = words(line);
      if (verb && all[0] === ")") verb = "";
      else if (!verb && all[1] === "(") verb = all[0]!;
      else if (verb) visit(verb, all, line, i);
      else visit(all[0]!, all.slice(1), line, i);
    });
  };
  each((verb, [path]) => {
    if (verb === "require" && path && movedGoPath(path, suffix) === path) required.add(path);
  });
  const edits: Edit[] = [];
  each((verb, args, line, i) => {
    const edit = (to: string) => edits.push({ line: i + 1, from: line, to });
    const manual = (why: string) => edits.push({ line: i + 1, from: line, to: line, manual: why });
    const [path, version] = args;
    // the hint a scaffold leaves: a replace line, commented out
    if (verb === "" && /^\s*\/\/\s*replace\s/.test(line)) {
      const to = movedGoPath(line, suffix);
      if (to !== line) edit(to);
      return;
    }
    if (!path || movedGoPath(path, suffix) === path) return;
    const to = movedGoPath(path, suffix);
    if (verb === "tool") return void edit(line.replace(path, to));
    if (!MODULE.test(path)) return;
    if (verb === "require") {
      if (required.has(to)) return void manual(`${path} is still required beside ${to}: a dependency is made for another major of borgo, or \`go mod tidy\` has not run since. \`go mod why -m ${path}\` names it; install a version of it made for borgo ${parseVersion(target)![0]}, or remove it`);
      return void edit(line.replace(path, to).replace(version!, `v${target}`));
    }
    if (verb === "replace") {
      const arrow = args.indexOf("=>");
      const by = args[arrow + 1];
      if (arrow < 0 || !by) return;
      const at = args.length > arrow + 2 && /^v\d/.test(args.at(-1)!) ? args.at(-1) : undefined;
      // a folder: whatever version it stands for, it is the new one's now
      if (at === undefined) return void edit(line.replace(new RegExp(`${path.replaceAll(".", "\\.")}("?)(?:\\s+v\\S+)?(\\s*=>)`), (_, quote: string, rest: string) => `${to}${quote}${rest}`));
      manual(`${path} is replaced by ${by} ${at}, which is made for that path: write the replace for ${to}, with a version of it that is borgo ${parseVersion(target)![0]}, or remove the line`);
    }
  });
  return edits;
}

const MANIFESTS = ["go.mod", "go.work"];

function elsewhere(app: UpgradeApp, suffix: string): Finding[] {
  const found: Finding[] = [];
  const name = (file: string, line: number, text: string) => {
    const to = movedGoPath(text, suffix);
    if (to === text) return;
    const was = /github\.com\/LuigiDavideMicca\/borgo[^\s"'`@,);]*/;
    const old = [...text.matchAll(new RegExp(was, "g"))].map((m) => m[0]).find((path) => movedGoPath(path, suffix) !== path)!;
    found.push({ file, line, manual: true, message: `${old} is the path of another major of borgo: write ${movedGoPath(old, suffix)}, and after an @ a version of ${suffix.slice(1) || "v1"}` });
  };
  for (const file of app.deployFiles()) matchingLines(app.read(file) ?? "", /LuigiDavideMicca\/borgo/).forEach(({ line, text }) => name(file, line, text));
  const pkg = app.pkg();
  for (const [script, text] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
    if (typeof text === "string") name("package.json", scriptLine(pkg!.text, script), text);
  }
  // prose names the repository; a command names the module
  for (const file of app.files((file) => file.endsWith(".md") && !/(^|\/)CHANGELOG\.md$/i.test(file))) {
    matchingLines(app.read(file) ?? "", GO_COMMAND).forEach(({ line, text }) => name(file, line, text));
  }
  for (const file of app.files((file) => file.endsWith(".go"))) {
    matchingLines(app.read(file) ?? "", /^\/\/go:generate\s/).forEach(({ line, text }) => name(file, line, text));
  }
  return found;
}

const step: Step = {
  id: "2.0/module-path",
  from: "1.0.0",
  to: "2.0.0",
  title: "The Go module's path ends in its major",
  docs: "upgrading.md#the-go-path-ends-in-v2",
  async detect(app) {
    if (!app.hasGoFiles()) return [];
    const suffix = majorSuffix(app.target);
    const found: Finding[] = [];
    const vendored = app.exists("vendor/modules.txt");
    for (const file of MANIFESTS) {
      for (const edit of modEdits(app.read(file) ?? "", app.target)) {
        found.push({ file, line: edit.line, manual: edit.manual !== undefined, message: edit.manual ?? `${edit.from.trim()} becomes ${edit.to.trim()}`, data: { vendored } });
      }
    }
    const files = await app.goImports(suffix);
    if (files === null) {
      for (const file of app.files((file) => file.endsWith(".go") && !file.endsWith("borgo.gen.go"))) {
        const text = app.read(file) ?? "";
        const at = [...text.matchAll(/^\s*(?:import\s+)?(?:[\w.]+\s+)?"([^"\n]+)"\s*(?:\/\/.*)?$/gm)].find((m) => movedGoPath(m[1]!, suffix) !== m[1]);
        if (at) found.push({ file, line: lineAt(text, at.index + at[0].indexOf('"')), manual: true, message: `go is not on PATH, so this file was not rewritten: ${at[1]} becomes ${movedGoPath(at[1]!, suffix)}, and so does every other import of borgo in it` });
      }
    }
    for (const file of files ?? []) {
      for (const { path, line } of file.imports) found.push({ file: file.file, line, manual: false, message: `"${path}" becomes "${movedGoPath(path, suffix)}"`, data: { vendored } });
    }
    for (const file of app.files((file) => file.endsWith("/go.mod"))) {
      const first = modEdits(app.read(file) ?? "", app.target)[0];
      if (first) found.push({ file, line: first.line, manual: true, message: "a module of its own, on another major of borgo: run `bunx borgo upgrade --write` in its folder" });
    }
    return [...found, ...elsewhere(app, suffix)];
  },
  async apply(app) {
    for (const file of MANIFESTS) {
      const text = app.read(file);
      if (text === null) continue;
      const edits = modEdits(text, app.target).filter((edit) => edit.manual === undefined);
      if (edits.length === 0) continue;
      // split on the bare \n, so that every line keeps its own ending
      const lines = text.split("\n");
      for (const edit of edits) lines[edit.line - 1] = edit.to + (lines[edit.line - 1]!.endsWith("\r") ? "\r" : "");
      app.write(file, lines.join("\n"));
    }
    await app.goMove(majorSuffix(app.target));
  },
  commands(findings) {
    if (findings.length === 0) return [];
    return ["go mod tidy", ...(findings.some((f) => (f.data as { vendored?: boolean } | undefined)?.vendored) ? ["go mod vendor"] : [])];
  },
};

export default step;
