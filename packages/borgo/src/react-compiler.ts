// React Compiler as an option, and by selection (docs/react-compiler.md).
//
// react-compiler.json at the app's root turns it on and says which functions
// it is for: `compile`, the components and hooks the compiler rewrites, and
// `memo`, the components wrapped in React.memo instead. A compiled component
// costs bytes once and a cache for each time it is on the page, so what pays
// is the one parent that holds the state above a long list, and not its rows.
// Without the file nothing of this is loaded: build.ts imports this module
// only when it is there.
//
// The compiler is a package of the app's, oxc-transform-react, and runs on the
// SOURCE, before borgo's own transpile: given jsx that was lowered already it
// makes one block of a component, or nothing. The browser's code alone is
// compiled. The server draws a page once and keeps nothing, so it would gain
// nothing, and the markup of the two is the same.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import { BorgoError } from "./errors";

export const REACT_COMPILER_FILE = "react-compiler.json";
export const COMPILER_PACKAGE = "oxc-transform-react";
// the one borgo is tested with. Below 1.0 a minor may change what comes out
export const COMPILER_VERSION = "0.164.0";

export type Selection = { compile: Record<string, string[]>; memo: Record<string, string[]> };

type Node = { type: string; start: number; end: number; [key: string]: any };

const refused = (message: string) => new BorgoError("BORGO_E4170", `${REACT_COMPILER_FILE}${message} [BORGO_E4170]`);
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const posix = (path: string) => path.replaceAll("\\", "/");
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

export function checkSelection(value: unknown): Selection {
  if (!plain(value)) throw refused(` is an object: { "compile": { "lib/table.tsx": ["Table"] }, "memo": { "lib/table.tsx": ["Row"] } }`);
  const out: Selection = { compile: {}, memo: {} };
  for (const [key, files] of Object.entries(value)) {
    if (key !== "compile" && key !== "memo") throw refused(` has "${key}", which is neither "compile" nor "memo"`);
    if (!plain(files)) throw refused(`: ${key} is an object of files, each with a list of names: { "lib/table.tsx": ["Table"] }`);
    for (const [file, names] of Object.entries(files)) {
      if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts") || file.includes("\\") || isAbsolute(file) || posix(join(file)) !== file) {
        throw refused(`: ${key} names "${file}" - a file is its path from the app's root, with / and its .ts or .tsx: "lib/table.tsx"`);
      }
      if (!Array.isArray(names) || !names.every((name) => typeof name === "string" && name !== "")) throw refused(`: ${key}["${file}"] is a list of names: ["Table"]`);
      out[key][file] = [...new Set(names as string[])];
    }
  }
  return out;
}

// null in an app without the file. Read again at every build
export function readSelection(root = process.cwd()): Selection | null {
  const at = join(root, REACT_COMPILER_FILE);
  if (!existsSync(at)) return null;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(at, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw refused(` is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return checkSelection(value);
}

// ------------------------------------------------------- the functions of a file

export type Found = {
  name: string;
  // the function itself, inside whatever wraps it
  fn: Node;
  // the statement it stands in, whole
  statement: Node;
  // `function Row() {}`: the declaration. Else the expression a name is given
  declaration: boolean;
  value: Node;
  // `export default function Row`, or a default with no name ("default")
  isDefault: boolean;
  memoed: boolean;
};

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const AROUND = new Set(["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"]);
const component = (name: string) => name === "default" || /^[A-Z]/.test(name);
const hook = (name: string) => /^use[A-Z0-9]/.test(name);

// the function of an expression, through memo() and forwardRef(), or null
function functionIn(node: Node | null | undefined): { fn: Node; memoed: boolean } | null {
  if (!node) return null;
  if (FUNCTIONS.has(node.type)) return { fn: node, memoed: false };
  if (AROUND.has(node.type)) return functionIn(node.expression);
  if (node.type !== "CallExpression") return null;
  const callee = node.callee as Node;
  const called = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null;
  if (called !== "memo" && called !== "forwardRef") return null;
  const inner = functionIn(node.arguments[0]);
  return inner && { fn: inner.fn, memoed: inner.memoed || called === "memo" };
}

// null where the file does not parse: the bundler says that better
export function programOf(source: string, path: string): Node | null {
  try {
    const parsed = parseSync(basename(path), source);
    return parsed.errors.some((error) => String(error.severity) === "Error") ? null : (parsed.program as unknown as Node);
  } catch {
    return null;
  }
}

// the functions a module has at its top, by the name each is written under
export function functionsOf(program: Node): Map<string, Found> {
  const found = new Map<string, Found>();
  const add = (name: string, value: Node, statement: Node, isDefault: boolean) => {
    const inner = functionIn(value);
    // an overload has no body
    if (!inner?.fn.body) return;
    found.set(name, { name, fn: inner.fn, memoed: inner.memoed, statement, value, declaration: value.type === "FunctionDeclaration", isDefault });
  };
  for (const statement of program.body as Node[]) {
    const isDefault = statement.type === "ExportDefaultDeclaration";
    const inner: Node | null = isDefault || statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (inner?.type === "VariableDeclaration") {
      for (const one of inner.declarations as Node[]) if (one.id.type === "Identifier") add(one.id.name, one.init, statement, false);
    } else if (inner?.type === "FunctionDeclaration") add(inner.id?.name ?? "default", inner, statement, isDefault);
    else if (isDefault && inner) add("default", inner, statement, true);
  }
  return found;
}

export function walk(node: unknown, visit: (node: Node) => boolean | void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return void node.forEach((one) => walk(one, visit));
  if (typeof (node as Node).type === "string" && visit(node as Node) === false) return;
  for (const value of Object.values(node)) if (value && typeof value === "object") walk(value, visit);
}

// why the compiler, or memo, is not for this function; null when it is
export function unfit(program: Node, one: Found, how: "compile" | "memo"): string | null {
  const { name, fn } = one;
  if (!component(name) && !(how === "compile" && hook(name))) {
    return how === "memo" ? "is no component: memo is for one, whose name begins with a capital" : "is neither a component nor a hook: its name begins with a capital, or with use";
  }
  if (fn.async || fn.generator) return `is ${fn.async ? "async" : "a generator"}, which a component of the browser cannot be`;
  if (how === "compile") return null;
  if (one.memoed) return "is in memo already";
  // React.memo gives an object back: it is drawn, never called
  let called = false;
  let early = false;
  walk(program, (node) => {
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === name) called = true;
  });
  if (called) return `is called as a function in its own file, which one in memo cannot be: draw it, <${name} />`;
  // `function Row` can be read above where it is written, `const Row = memo(...)` cannot
  if (one.declaration && name !== "default") {
    for (const statement of program.body as Node[]) {
      if (statement.start >= one.statement.start) break;
      if (statement.type === "ExportNamedDeclaration" && !statement.declaration) continue;
      walk(statement, (node) => {
        // a type is read by nobody at run time
        if (FUNCTIONS.has(node.type) || (node.type.startsWith("TS") && !AROUND.has(node.type) && node.type !== "TSDeclareFunction")) return false;
        if ((node.type === "Identifier" || node.type === "JSXIdentifier") && node.name === name) early = true;
      });
    }
  }
  return early ? "is read, at the top of the file, above the line it is written on: move it up" : null;
}

export type Problem = { file: string; name?: string; how: "compile" | "memo"; why: string };

// what a selection names that is not there, or cannot be what it asks
export function selectionProblems(root: string, selection: Selection): Problem[] {
  const problems: Problem[] = [];
  const top = real(root);
  for (const how of ["compile", "memo"] as const) {
    for (const [file, names] of Object.entries(selection[how])) {
      const at = resolve(root, file);
      if (!existsSync(at) || !statSync(at).isFile()) {
        problems.push({ file, how, why: "there is no such file" });
        continue;
      }
      // a disk that takes either case, and one that does not
      const spelled = posix(relative(top, real(at)));
      if (spelled !== file && spelled.toLowerCase() === file.toLowerCase()) {
        problems.push({ file, how, why: `the file is ${spelled}` });
        continue;
      }
      const program = programOf(readFileSync(at, "utf8"), at);
      if (!program) continue;
      const found = functionsOf(program);
      for (const name of names) {
        const one = found.get(name);
        if (!one) {
          const known = [...found.keys()].filter((key) => component(key) || (how === "compile" && hook(key)));
          problems.push({ file, name, how, why: `the file has no function ${name} at its top${known.length ? `: it has ${known.join(", ")}` : ""}` });
          continue;
        }
        const why = unfit(program, one, how);
        if (why) problems.push({ file, name, how, why: `${name} ${why}` });
      }
    }
  }
  return problems;
}

export const problemLine = ({ file, how, why }: Problem): string => `${how} ${file}: ${why}`;

// -------------------------------------------------------------- the rewriting

type Edit = { at: number; text: string; to?: number };
function edited(source: string, edits: Edit[]): string {
  let out = "";
  let from = 0;
  for (const edit of [...edits].sort((a, b) => a.at - b.at)) {
    out += source.slice(from, edit.at) + edit.text;
    from = Math.max(from, edit.to ?? edit.at);
  }
  return out + source.slice(from);
}

// "use memo" as the first statement of each function: what the compiler's
// annotation mode compiles. No line is added, so its lines are the source's
export function annotate(source: string, functions: readonly Found[]): string {
  return edited(
    source,
    functions.flatMap(({ fn }): Edit[] =>
      fn.body.type === "BlockStatement" || fn.body.type === "FunctionBody"
        ? [{ at: fn.body.start + 1, text: ` "use memo";` }]
        : [
            { at: fn.body.start, text: `{ "use memo"; return ` },
            { at: fn.body.end, text: ` }` },
          ],
    ),
  );
}

const MEMO = "$borgoMemo";

// each function as `const Row = memo(...)`, the way it is written by hand: a
// bundle that does not use it drops it, and fast refresh knows it
export function wrapInMemo(source: string, path: string, names: readonly string[]): string {
  const program = programOf(source, path);
  if (!program) return source;
  const found = functionsOf(program);
  const edits: Edit[] = [];
  let after = "";
  for (const name of names) {
    const one = found.get(name);
    if (!one || unfit(program, one, "memo")) continue;
    const { value, statement } = one;
    const named = one.declaration && name !== "default";
    if (named && one.isDefault) {
      edits.push({ at: statement.start, text: "", to: value.start });
      after += ` export { ${name} as default };`;
    }
    edits.push({ at: value.start, text: `${named ? `const ${name} = ` : ""}/* @__PURE__ */ ${MEMO}(` }, { at: value.end, text: named || name === "default" ? ");" : ")" });
  }
  if (!edits.length) return source;
  // past the directives, "use client" among them, and on the line that is there
  const first = (program.body as Node[]).find((statement) => typeof statement.directive !== "string");
  edits.push({ at: first!.start, text: `import { memo as ${MEMO} } from "react"; ` });
  return edited(source, edits) + (after ? `\n${after.trim()}\n` : "");
}

// the directive did its work: left in, it is shipped
function withoutDirective(code: string): string {
  const program = programOf(code, "module.jsx");
  if (!program) return code;
  const edits: Edit[] = [];
  walk(program, (node) => {
    if (node.directive === "use memo") edits.push({ at: node.start, text: "", to: node.end });
  });
  return edited(code, edits);
}

// --------------------------------------------------------------- the compiler

type Outcome = { start: number; end: number; kind: string; reason: string | null; memoSlots: number | null };
type Engine = {
  transformSync: (
    file: string,
    source: string,
    options: object,
  ) => { fatal?: boolean; code: string; errors: Array<{ message: string; labels: Array<{ start: number }> }>; compilationOutcomes?: Outcome[] };
};

const INSTALL = `bun add -d ${COMPILER_PACKAGE}@${COMPILER_VERSION}`;
const minorOf = (version: string) => version.split(".").slice(0, 2).join(".");

// the package as the app has it, and only the one this borgo knows
export function compilerProblem(root = process.cwd()): string | null {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    let version: string | undefined;
    try {
      version = (JSON.parse(readFileSync(join(dir, "node_modules", COMPILER_PACKAGE, "package.json"), "utf8")) as { version?: string }).version;
    } catch {}
    if (version) return minorOf(version) === minorOf(COMPILER_VERSION) ? null : `React Compiler is ${COMPILER_PACKAGE} ${minorOf(COMPILER_VERSION)}, and this app has ${version} - ${INSTALL} [BORGO_E4173]`;
    if (dirname(dir) === dir) return `React Compiler is the package ${COMPILER_PACKAGE}, which this app does not have - ${INSTALL} [BORGO_E4173]`;
  }
}

async function loadCompiler(root: string): Promise<Engine> {
  const problem = compilerProblem(root);
  if (problem) throw new BorgoError("BORGO_E4173", problem);
  try {
    return (await import(pathToFileURL(Bun.resolveSync(COMPILER_PACKAGE, root)).href)) as Engine;
  } catch (error) {
    // its binary is an optional dependency, one for each platform
    throw new BorgoError("BORGO_E4173", `${COMPILER_PACKAGE} did not load: ${error instanceof Error ? error.message.split("\n")[0] : String(error)} - install with optional dependencies, on this platform [BORGO_E4173]`);
  }
}

// what became of one function
export type Fate = { file: string; name: string; line: number; what: "compiled" | "memo" | "left"; slots?: number; why?: string };

const lineAt = (source: string, at: number) => source.slice(0, at).split("\n").length;
const MARKED = /["']use memo["']/;

export class ReactCompiler {
  private readonly files = new Map<string, { file: string; compile: string[]; memo: string[] }>();
  private readonly root: string;
  private engine: Promise<Engine> | null = null;
  // by file and text: a module may be in two bundles, or bundled twice
  private readonly done = new Map<string, { code: string | null; fates: Fate[] }>();
  private readonly seen = new Set<string>();

  constructor(selection: Selection, root = process.cwd()) {
    this.root = root;
    for (const how of ["compile", "memo"] as const) {
      for (const [file, names] of Object.entries(selection[how])) {
        const at = real(resolve(root, file));
        const own = this.files.get(at) ?? { file, compile: [], memo: [] };
        own[how] = [...new Set([...own[how], ...names])];
        this.files.set(at, own);
      }
    }
  }

  // of the app's own source, or a file the selection names wherever it is
  names(path: string): boolean {
    return this.files.has(real(path));
  }

  // the module with what was asked of it, or null: as it is written
  async run(path: string, source: string, shown: string): Promise<string | null> {
    const at = real(path);
    const own = this.files.get(at);
    if (own) this.seen.add(at);
    if (!own && !MARKED.test(source)) return null;
    const key = `${at}\0${source}`;
    const before = this.done.get(key);
    if (before) return before.code;
    const file = own?.file ?? shown;
    const fates: Fate[] = [];
    let code = await this.compile(source, at, file, own?.compile ?? [], fates);
    if (own?.memo.length) {
      const program = programOf(source, at);
      const found = program ? functionsOf(program) : new Map<string, Found>();
      const names = own.memo.filter((name) => found.has(name) && !unfit(program!, found.get(name)!, "memo"));
      if (names.length) code = wrapInMemo(code ?? source, code === null ? at : at.replace(/\.tsx?$/, ".jsx"), names);
      for (const name of names) fates.push({ file, name, line: lineAt(source, found.get(name)!.fn.start), what: "memo" });
    }
    this.done.set(key, { code, fates });
    return code;
  }

  private async compile(source: string, path: string, file: string, names: readonly string[], fates: Fate[]): Promise<string | null> {
    if (!names.length && !MARKED.test(source)) return null;
    const program = programOf(source, path);
    if (!program) return null;
    const all = functionsOf(program);
    const chosen = names.flatMap((name) => {
      const one = all.get(name);
      return one && !unfit(program, one, "compile") ? [one] : [];
    });
    if (!chosen.length && !MARKED.test(source)) return null;
    this.engine ??= loadCompiler(this.root);
    const { transformSync } = await this.engine;
    const given = annotate(source, chosen);
    // a name of its own: a path with node_modules in it is one the compiler leaves alone
    const result = transformSync(`module${path.endsWith("x") ? ".tsx" : ".ts"}`, given, {
      // the types go, the jsx stays: borgo and bun lower it, as in every other module
      jsx: "preserve",
      reactCompiler: { target: "19", compilationMode: "annotation", outputMode: "client", panicThreshold: "none", reportDiagnostics: true, reportCompilationOutcomes: true },
    });
    if (result.fatal || !result.code) {
      const why = result.errors[0]?.message ?? "the compiler gave nothing back";
      for (const one of chosen) fates.push({ file, name: one.name, line: lineAt(source, one.fn.start), what: "left", why });
      return null;
    }
    // no line was added, so a line of what was given is the source's
    let compiled = 0;
    const lines = [...all.values()].map((one) => ({ name: one.name, line: lineAt(source, one.fn.start), column: one.fn.start - source.lastIndexOf("\n", one.fn.start - 1) }));
    for (const outcome of result.compilationOutcomes ?? []) {
      const line = lineAt(given, outcome.start);
      const here = lines.filter((one) => one.line === line);
      const column = outcome.start - given.lastIndexOf("\n", outcome.start - 1);
      const name = (here.filter((one) => one.column <= column).at(-1) ?? here[0])?.name ?? "a function";
      if (outcome.kind === "compiled") {
        compiled++;
        fates.push({ file, name, line, what: "compiled", slots: outcome.memoSlots ?? 0 });
        continue;
      }
      if (outcome.kind !== "bailout" && outcome.kind !== "optedOut") continue;
      // "use no memo" written in a function nobody named is an answer, not news
      if (outcome.kind === "optedOut" && !chosen.some((one) => one.name === name)) continue;
      const at = result.errors.flatMap((error) => (error.message === outcome.reason ? (error.labels[0] ? [error.labels[0].start] : []) : [])).find((start) => start >= outcome.start && start < outcome.end);
      fates.push({ file, name, line: at === undefined ? line : lineAt(given, at), what: "left", why: outcome.kind === "optedOut" ? `it says "${outcome.reason ?? "use no memo"}"` : (outcome.reason ?? "the compiler does not say why") });
    }
    return compiled ? withoutDirective(result.code) : null;
  }

  get fates(): Fate[] {
    return [...this.done.values()].flatMap((one) => one.fates);
  }

  // files the selection names that no page, island or client component brought to a browser
  unused(): string[] {
    return [...this.files].filter(([at]) => !this.seen.has(at)).map(([, own]) => own.file);
  }
}

// for a build: null in an app without the file. A name that is not there stops
// `borgo build`; under `borgo dev`, where a function has just been renamed, it is said
export async function openReactCompiler(options: { dev: boolean; root?: string; warn?: (line: string) => void }): Promise<ReactCompiler | null> {
  const root = options.root ?? process.cwd();
  const selection = readSelection(root);
  if (!selection) return null;
  const problems = selectionProblems(root, selection);
  if (problems.length) {
    const said = `${REACT_COMPILER_FILE} names what is not there, or what cannot be compiled:\n${problems.map((one) => `    ${problemLine(one)}`).join("\n")}\n  correct the file, or \`borgo compiler\` to see what it would name [BORGO_E4171]`;
    if (!options.dev) throw new BorgoError("BORGO_E4171", said);
    (options.warn ?? console.warn)(said);
  }
  if (Object.values(selection.compile).some((names) => names.length)) {
    const missing = compilerProblem(root);
    if (missing) throw new BorgoError("BORGO_E4173", missing);
  }
  return new ReactCompiler(selection, root);
}

// the lines a build says of it, beyond the count: what was left, and what was named for nothing
export function compilerWarnings(compiler: ReactCompiler): string[] {
  return [
    ...compiler.fates.flatMap((fate) => (fate.what === "left" ? [`${fate.file}:${fate.line} ${fate.name} is not compiled, and stays as it is written: ${fate.why} [BORGO_E4172]`] : [])),
    ...compiler.unused().map((file) => `${REACT_COMPILER_FILE} names ${file}, which is in no page's, island's or client component's bundle: take it out of the file [BORGO_E4174]`),
  ];
}

export type CompilerReport = { compiled: number; memo: number; left: number };
export const compilerReport = (compiler: ReactCompiler): CompilerReport => {
  const count = (what: Fate["what"]) => compiler.fates.filter((fate) => fate.what === what).length;
  return { compiled: count("compiled"), memo: count("memo"), left: count("left") };
};
