// `borgo compiler`: which components of the app React Compiler pays for, read
// off the source. It proposes, with why; react-compiler.json is written with
// --write alone, and a name that is in it already is never taken out.
//
// What pays (docs/react-compiler.md has the numbers): the component that holds
// state above a list, which without it draws the list again at every letter
// typed. Its rows go in memo and are not compiled: each would carry a cache.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parseSync } from "oxc-parser";
import { useClientDirective } from "./boundaries";
import { parseHydrate } from "./build";
import { banner, c, g } from "./colors";
import { COMPILER_PACKAGE, compilerProblem, COMPILER_VERSION, type Found, functionsOf, programOf, REACT_COMPILER_FILE, ReactCompiler, readSelection, type Selection, unfit, walk } from "./react-compiler";

type Node = { type: string; start: number; end: number; [key: string]: any };
type Module = { path: string; file: string; source: string; program: Node; functions: Map<string, Found>; imports: Map<string, { from: string; name: string }>; client: boolean };
type Named = { module: Module; found: Found };

export type Proposed = { how: "compile" | "memo"; file: string; name: string; why: string; slots?: number };
export type Proposal = {
  proposed: Proposed[];
  // looked at and not proposed, with why it would do nothing
  passed: Array<{ file: string; name: string; why: string }>;
  components: number;
  still: number;
};

const STATE = new Set(["useState", "useReducer", "useOptimistic", "useActionState", "useSyncExternalStore", "useTransition", "useDeferredValue"]);
// of React's, and none of these draws a component again by itself
const INERT = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect", "useEffectEvent", "useRef", "useId", "useContext", "useMemo", "useCallback", "useImperativeHandle", "useDebugValue", "use"]);
const posix = (path: string) => path.replaceAll("\\", "/");
// a list of one short element a row is drawn faster than it is compared
const ROW = 3;
// borgo's own source, which a workspace links in: imported, and no more the app's than react is
const BORGO = `${posix(import.meta.dir)}/`;

class Sources {
  private readonly modules = new Map<string, Module | null>();
  constructor(readonly root: string) {}

  at(path: string): Module | null {
    const known = this.modules.get(path);
    if (known !== undefined) return known;
    let module: Module | null = null;
    try {
      const source = readFileSync(path, "utf8");
      const program = /\.tsx?$/.test(path) ? programOf(source, path) : null;
      if (program) {
        const client = useClientDirective(parseSync(basename(path), source) as unknown as Parameters<typeof useClientDirective>[0], source);
        module = { path, file: posix(relative(this.root, path)), source, program, functions: functionsOf(program), imports: new Map(), client };
        for (const one of program.body as Node[]) {
          if (one.type !== "ImportDeclaration" || one.importKind === "type") continue;
          for (const spec of one.specifiers as Node[]) {
            if (spec.importKind === "type") continue;
            const name = spec.type === "ImportDefaultSpecifier" ? "default" : spec.type === "ImportSpecifier" ? (spec.imported.name ?? spec.imported.value) : "*";
            module.imports.set(spec.local.name, { from: one.source.value, name });
          }
        }
      }
    } catch {}
    this.modules.set(path, module);
    return module;
  }

  // the app's own file behind a specifier; a package's is not ours to propose
  resolve(from: Module, specifier: string): Module | null {
    let path: string;
    try {
      path = Bun.resolveSync(specifier, dirname(from.path));
    } catch {
      return null;
    }
    return posix(path).includes("/node_modules/") || posix(path).startsWith(BORGO) || !/\.tsx?$/.test(path) ? null : this.at(path);
  }

  exported(module: Module | null, name: string, depth = 0): Named | null {
    if (!module || depth > 8) return null;
    for (const one of module.program.body as Node[]) {
      if (one.type === "ExportDefaultDeclaration" && name === "default") {
        const inner = one.declaration as Node;
        return this.local(module, inner.type === "Identifier" ? inner.name : (inner.id?.name ?? "default"), depth + 1);
      }
      if (one.type === "ExportAllDeclaration" && !one.exported && name !== "default") {
        const found = this.exported(this.resolve(module, one.source.value), name, depth + 1);
        if (found) return found;
      }
      if (one.type !== "ExportNamedDeclaration") continue;
      for (const spec of (one.specifiers ?? []) as Node[]) {
        if ((spec.exported.name ?? spec.exported.value) !== name) continue;
        const local = spec.local.name ?? spec.local.value;
        return one.source ? this.exported(this.resolve(module, one.source.value), local, depth + 1) : this.local(module, local, depth + 1);
      }
    }
    const found = name === "default" ? null : module.functions.get(name);
    return found ? { module, found } : null;
  }

  // what a name of this module's is: its own function, or the one it imports
  local(module: Module, name: string, depth = 0): Named | null {
    const own = module.functions.get(name);
    if (own) return { module, found: own };
    const from = module.imports.get(name);
    return from && from.name !== "*" ? this.exported(this.resolve(module, from.from), from.name, depth + 1) : null;
  }

  // the modules an entry brings with it. `until` stops at a module and hands it over
  graph(entries: readonly string[], until: (module: Module) => boolean = () => false): { inside: Set<Module>; met: Set<Module> } {
    const inside = new Set<Module>();
    const met = new Set<Module>();
    const queue = entries.flatMap((path) => this.at(path) ?? []);
    for (const module of queue) {
      if (inside.has(module) || met.has(module)) continue;
      if (until(module)) {
        met.add(module);
        continue;
      }
      inside.add(module);
      walk(module.program, (node) => {
        const from = node.type === "ImportExpression" || ((node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") && node.importKind !== "type" && node.exportKind !== "type") ? node.source?.value : null;
        const next = typeof from === "string" ? this.resolve(module, from) : null;
        if (next) queue.push(next);
      });
    }
    return { inside, met };
  }
}

type Row = { name: string; loose: string | null };
type Read = { hooks: string[]; children: string[]; elements: number; list: { elements: number; rows: Row[] } | null };

const tag = (node: Node): string | null => (node.name.type === "JSXIdentifier" ? node.name.name : null);

function read(fn: Node): Read {
  const out: Read = { hooks: [], children: [], elements: 0, list: null };
  walk(fn, (node) => {
    if (node.type === "JSXOpeningElement") {
      out.elements++;
      const name = tag(node);
      if (name && /^[A-Z]/.test(name)) out.children.push(name);
    }
    if (node.type !== "CallExpression") return;
    const callee = node.callee as Node;
    const called = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && !callee.computed ? callee.property.name : "";
    if (/^use([A-Z0-9]|$)/.test(called)) out.hooks.push(called);
    if (callee.type !== "MemberExpression" || !["map", "flatMap", "from"].includes(called)) return;
    const made = (node.arguments as Node[]).find((one) => one.type === "ArrowFunctionExpression" || one.type === "FunctionExpression");
    if (!made) return;
    let elements = 0;
    const rows: Row[] = [];
    walk(made, (inner) => {
      if (inner.type !== "JSXElement") return;
      elements++;
      const name = tag(inner.openingElement);
      if (!name || !/^[A-Z]/.test(name)) return;
      // a prop made anew for each row is never the one of the last time: memo would compare it and draw all the same
      const fresh = (inner.openingElement.attributes as Node[]).find((one) => {
        const value = one.type === "JSXAttribute" && one.value?.type === "JSXExpressionContainer" ? one.value.expression : null;
        return value && ["ArrowFunctionExpression", "FunctionExpression", "ObjectExpression", "ArrayExpression", "JSXElement", "JSXFragment"].includes(value.type);
      });
      const inside = (inner.children as Node[]).some((one) => one.type === "JSXElement" || one.type === "JSXFragment" || (one.type === "JSXExpressionContainer" && one.expression.type !== "JSXEmptyExpression"));
      rows.push({ name, loose: fresh ? String(fresh.name.name) : inside ? "children" : null });
    });
    if (!elements) return;
    out.list ??= { elements: 0, rows: [] };
    out.list.elements += elements;
    for (const row of rows) if (!out.list.rows.some((one) => one.name === row.name)) out.list.rows.push(row);
  });
  return out;
}

const long = (one: Read) => !!one.list && (one.list.rows.length > 0 || one.list.elements >= ROW);

export function propose(root: string): Proposal {
  const sources = new Sources(root);
  const scan = (pattern: string, dir: string) => (existsSync(join(root, dir)) ? [...new Bun.Glob(pattern).scanSync(join(root, dir))].map(posix).sort().map((file) => ({ file, path: join(root, dir, file) })) : []);
  const pages = scan("**/*.tsx", "pages");
  const isPage = (file: string) => !basename(file).startsWith("_");
  const still = pages.filter(({ file, path }) => isPage(file) && parseHydrate(readFileSync(path, "utf8")) === "false");
  const drawn = pages.filter((page) => isPage(page.file) && !still.includes(page));
  const under = (layout: string) => drawn.some(({ file }) => dirname(layout) === "." || file.startsWith(`${dirname(layout)}/`));
  const entries = [...drawn, ...pages.filter(({ file }) => !isPage(file) && under(file)), ...scan("*.tsx", "islands")];
  const browser = sources.graph(entries.map((one) => one.path)).inside;
  // a server page ships its "use client" modules and what those bring
  const shipped = sources.graph(still.map((one) => one.path), (module) => module.client).met;
  for (const module of sources.graph([...shipped].map((one) => one.path)).inside) browser.add(module);

  const reads = new Map<Found, Read>();
  const readOf = (one: Found) => {
    if (!reads.has(one)) reads.set(one, read(one.fn));
    return reads.get(one)!;
  };
  // whether a hook draws the component again: React's, one of the app's that has one inside, or a library's
  const stateful = (module: Module, hooks: readonly string[], seen = new Set<Found>()): string[] =>
    hooks.filter((hook) => {
      if (STATE.has(hook)) return true;
      if (INERT.has(hook)) return false;
      const own = sources.local(module, hook);
      if (!own) return module.imports.has(hook);
      if (seen.has(own.found)) return false;
      seen.add(own.found);
      return stateful(own.module, readOf(own.found).hooks, seen).length > 0;
    });

  const proposed = new Map<string, Proposed>();
  const passed = new Map<string, { file: string; name: string; why: string }>();
  const add = (how: Proposed["how"], { module, found }: Named, why: string) => {
    const key = `${how} ${module.file} ${found.name}`;
    if (proposed.has(key)) return;
    const no = unfit(module.program, found, how);
    if (!no) proposed.set(key, { how, file: module.file, name: found.name, why });
    else if (!found.memoed) passed.set(key, { file: module.file, name: found.name, why: `${found.name} ${no}` });
  };
  const hooksOf = (owner: string, module: Module, hooks: readonly string[], seen = new Set<Found>()) => {
    for (const hook of hooks) {
      const own = sources.local(module, hook);
      if (!own || seen.has(own.found)) continue;
      seen.add(own.found);
      add("compile", own, `${owner} calls it, and what it gives back would be new each time`);
      hooksOf(owner, own.module, readOf(own.found).hooks, seen);
    }
  };

  let components = 0;
  for (const module of [...browser].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    for (const found of module.functions.values()) {
      if (/^use[A-Z0-9]/.test(found.name) || !/^([A-Z]|default$)/.test(found.name)) continue;
      const own = readOf(found);
      if (!own.elements) continue;
      components++;
      const state = [...new Set(stateful(module, own.hooks))];
      if (!state.length) continue;
      // the list it draws itself, or that a component it draws does
      const lists: Array<{ where: Module; list: NonNullable<Read["list"]>; via: string | null }> = [];
      if (long(own)) lists.push({ where: module, list: own.list!, via: null });
      for (const child of new Set(own.children)) {
        if (own.list?.rows.some((row) => row.name === child)) continue;
        const one = sources.local(module, child);
        // one with a state of its own is proposed by itself, and then skips its list whoever draws it
        if (one && long(readOf(one.found)) && !stateful(one.module, readOf(one.found).hooks).length) lists.push({ where: one.module, list: readOf(one.found).list!, via: child });
      }
      if (!lists.length) continue;
      const via = lists.find((one) => one.via)?.via;
      add("compile", { module, found }, `holds state (${state.join(", ")}) above a list${!long(own) && via ? `, the one of ${via}` : ""}`);
      hooksOf(found.name, module, own.hooks);
      for (const { where, list } of lists) {
        for (const row of list.rows) {
          const one = sources.local(where, row.name);
          if (!one) continue;
          if (row.loose) passed.set(`memo ${one.module.file} ${one.found.name}`, { file: one.module.file, name: one.found.name, why: `drawn in the list with ${row.loose === "children" ? "children" : `a ${row.loose} made for each row`}, so memo would never hold: ${row.loose === "children" ? "give it what it draws as props" : "give every row the same one, and the row's id beside it"}` });
          else add("memo", one, `drawn once for each row of ${found.name}'s list`);
        }
      }
    }
  }
  for (const key of proposed.keys()) passed.delete(key);
  return { proposed: [...proposed.values()], passed: [...passed.values()], components, still: still.length };
}

// what the compiler itself says of them: how much each costs, and which it does not take
async function tried(root: string, proposal: Proposal): Promise<Proposal> {
  const selection = selectionOf(proposal.proposed.filter((one) => one.how === "compile"));
  const compiler = new ReactCompiler(selection, root);
  for (const file of Object.keys(selection.compile)) await compiler.run(join(root, file), readFileSync(join(root, file), "utf8"), file);
  const fates = compiler.fates;
  const fate = (one: Proposed) => fates.find((at) => at.file === one.file && at.name === one.name);
  const out: Proposal = { ...proposal, proposed: [], passed: [...proposal.passed] };
  for (const one of proposal.proposed) {
    const is = one.how === "compile" ? fate(one) : undefined;
    if (is?.what === "left") out.passed.push({ file: `${one.file}:${is.line}`, name: one.name, why: `${one.why}, and the compiler does not take it: ${is.why}` });
    else out.proposed.push(is ? { ...one, slots: is.slots } : one);
  }
  return out;
}

export function selectionOf(proposed: readonly Proposed[], onto: Selection = { compile: {}, memo: {} }): Selection {
  const out: Selection = { compile: { ...onto.compile }, memo: { ...onto.memo } };
  for (const { how, file, name } of proposed) if (!out[how][file]?.includes(name)) out[how][file] = [...(out[how][file] ?? []), name];
  return out;
}

export const COMPILER_USAGE = "borgo compiler [--write]";
// gzipped bytes of one slot of a component's cache, as measured: docs/react-compiler.md
const SLOT = 12;

export async function compilerCommand(argv: readonly string[], root = process.cwd()): Promise<number> {
  const refuse = (line: string) => {
    console.error(`\n  ${banner("compiler")}\n\n  ${c.red(g.err)} ${line}\n`);
    return 1;
  };
  const wrong = argv.find((one) => one !== "--write");
  if (wrong !== undefined) return refuse(`${wrong} is not one of its options\n  usage: ${COMPILER_USAGE}`);
  if (!existsSync(join(root, "pages"))) return refuse("no pages/ directory here - run borgo compiler from the app's root");
  let before: Selection | null;
  try {
    before = readSelection(root);
  } catch (error) {
    return refuse((error as Error).message);
  }
  const missing = compilerProblem(root);
  const found = propose(root);
  const proposal = missing ? found : await tried(root, found);

  console.log(`\n  ${banner("compiler")}\n`);
  console.log(`  ${proposal.components} component${proposal.components === 1 ? "" : "s"} that a browser runs${proposal.still ? `, ${proposal.still} page${proposal.still === 1 ? "" : "s"} it is sent as html alone` : ""}`);
  const is = (one: Proposed) => before?.[one.how][one.file]?.includes(one.name) ?? false;
  for (const how of ["compile", "memo"] as const) {
    const here = proposal.proposed.filter((one) => one.how === how);
    if (!here.length) continue;
    console.log(`\n  ${c.bold(how)}`);
    for (const one of here) console.log(`    ${one.file} ${c.bold(one.name)} - ${one.why}${one.slots ? c.dim(` (about ${one.slots * SLOT} bytes gzipped)`) : ""}${is(one) ? c.dim(" - in the file already") : ""}`);
  }
  if (proposal.passed.length) {
    console.log(`\n  ${c.bold("not proposed")}`);
    for (const one of proposal.passed) console.log(`    ${one.file} ${c.bold(one.name)} - ${one.why}`);
  }
  if (!proposal.proposed.length) {
    console.log(`\n  nothing to propose: no component of this app holds state above a list. React Compiler would add bytes here, and no speed\n`);
    return 0;
  }
  const news = proposal.proposed.filter((one) => !is(one));
  if (!news.length) console.log(`\n  ${c.sage(g.ok)} all of it is in ${REACT_COMPILER_FILE} already\n`);
  else if (!argv.includes("--write")) console.log(`\n  \`borgo compiler --write\` puts ${news.length === 1 ? "it" : "them"} in ${REACT_COMPILER_FILE}. Measure before and after: this is read off the code, not off the page\n`);
  else {
    writeFileSync(join(root, REACT_COMPILER_FILE), `${JSON.stringify(selectionOf(news, before ?? undefined), null, 2)}\n`);
    console.log(`\n  ${c.sage(g.ok)} ${REACT_COMPILER_FILE}: ${news.length} name${news.length === 1 ? "" : "s"} added\n`);
  }
  if (missing && proposal.proposed.some((one) => one.how === "compile")) console.log(`  it needs the compiler, a dev dependency of the app's: bun add -d ${COMPILER_PACKAGE}@${COMPILER_VERSION}\n`);
  return 0;
}
