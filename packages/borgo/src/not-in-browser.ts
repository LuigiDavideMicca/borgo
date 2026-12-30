// What a page that is never hydrated asks of a browser that never gets it: a call of useState() or useEffect(), a
// function on an element's onClick. React draws the page, the page looks right, and nothing ever happens. borgo dev and
// borgo build name each: the file, the line, the component, and what to do (BORGO_E4180).
//
// It is read from the sources, name by name: from the page's default export to what it uses, through the app's own
// modules. A wrong line costs the trust in the right ones, so the two sides are not weighed alike: a page draws what it
// draws for sure, and the browser is sent whatever it may be sent - by a page that hydrates, an island, a "use client"
// component. So `onClick={props.onClick}`, which may be nothing, is not told, nor `const [id] = useState(makeId)`, which
// never changes, nor a package's own components, which are its author's.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join as path, relative, resolve } from "node:path";
import { c, g } from "./colors";

export type NotRun = {
  file: string;
  line: number;
  column: number;
  component: string;
  // "useState()", "onClick on <button>"
  what: string;
  // the pages it is drawn by, relative to pages/
  pages: string[];
  // it stands in a "use client" module, which only Intarsio sends to the browser
  client: boolean;
};
export type DrawnPage = { file: string; roots: readonly string[] };

const REACT = new Set(["useState", "useReducer", "useEffect", "useLayoutEffect", "useInsertionEffect", "useSyncExternalStore", "useTransition", "useOptimistic", "useActionState", "useImperativeHandle", "useEffectEvent"]);
const BORGO: Record<string, Set<string>> = { "borgo-framework/mutation": new Set(["useMutation"]) };
// what is given to these runs in the browser alone
const EFFECTS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect", "useImperativeHandle", "useEffectEvent"]);
const LIVES = new Set(["componentDidMount", "componentDidUpdate", "componentWillUnmount"]);
const READ = new Set([".tsx", ".jsx", ".ts", ".js", ".mts", ".mjs"]);

type Node = { type: string; start: number; end: number; [key: string]: any };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
type From = { request: string; name: string };
// `ask`: the handler is an import, and is one where that name is a function
type Found = { line: number; column: number; component: string; what: string; ask?: string };
type Part = {
  // what is drawn with it for sure: the name, and which members of it ("" for the name itself)
  uses: Map<string, Set<string>>;
  // every name that is written in it, sure or not
  names: Set<string>;
  // lazy(() => import("./x")), and every import() there is
  lazy: string[];
  loads: string[];
  found: Found[];
  isFunction: boolean;
  // { Tab: ..., } of an object, Menu.Tab = ... of a component: drawn where that member is
  members: Map<string, Part>;
};
type Module = {
  client: boolean;
  imports: Map<string, From>;
  exports: Map<string, string | From>;
  stars: string[];
  parts: Map<string, Part>;
  // what its own statements name, and what it imports for its effect alone
  names: Set<string>;
  loads: string[];
};

const named = (node: any): string => String(node?.name ?? node?.value ?? "");
const DEFAULT = "*default*";

// the names a pattern gives: { a, b: [c] }, ...rest, x = 1
function bound(pattern: any, into: Set<string>): void {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier") into.add(pattern.name);
  else if (pattern.type === "ObjectPattern") for (const one of pattern.properties) bound(one.type === "Property" ? one.value : one.argument, into);
  else if (pattern.type === "ArrayPattern") for (const one of pattern.elements) bound(one, into);
  else if (pattern.type === "AssignmentPattern") bound(pattern.left, into);
  else if (pattern.type === "RestElement") bound(pattern.argument, into);
  else if (pattern.type === "TSParameterProperty") bound(pattern.parameter, into);
}
const isFunction = (node: any): boolean => isNode(node) && /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(node.type);
const bare = (node: any): any => (isNode(node) && /^(TSAsExpression|TSNonNullExpression|TSSatisfiesExpression|ParenthesizedExpression)$/.test(node.type) ? bare(node.expression) : node);
const isComponent = (id: string) => /^([A-Z]|use[A-Z])/.test(id);
// a.b, a["b"], a[0]: the name of the member, where it is written
const memberOf = (node: any): string | null => (node.computed ? (node.property?.type === "Literal" ? String(node.property.value) : null) : named(node.property));

type Scope = { imports: Module["imports"]; tops: Map<string, boolean>; at: (offset: number) => { line: number; column: number } };
// `React.useState`, or a name that was imported from "react" or taken out of it
function ofReact(node: any, imports: Module["imports"], local: (id: string) => boolean): string | null {
  if (node?.type === "Identifier") {
    const is = local(node.name) ? undefined : imports.get(node.name);
    return is?.request === "react" && is.name !== "default" && is.name !== "*" ? is.name : null;
  }
  if (node?.type !== "MemberExpression" || node.computed || node.object?.type !== "Identifier" || local(node.object.name)) return null;
  const is = imports.get(node.object.name);
  return is?.request === "react" && (is.name === "default" || is.name === "*") ? named(node.property) : null;
}

// what one top-level declaration uses, and what of it no server can do
function readPart(name: string, node: Node, scope: Scope): Part {
  const { imports, tops } = scope;
  const part: Part = { uses: new Map(), names: new Set(), lazy: [], loads: [], found: [], isFunction: false, members: new Map() };
  // each function's own names, the innermost last: true where the name is a function for sure
  const scopes: Map<string, boolean>[] = [];
  const local = (id: string) => scopes.some((one) => one.has(id));
  // the methods of the class component that is being read
  const classes: Set<string>[] = [];
  const tell = (at: Node, component: string, what: string, ask?: string) => void part.found.push({ ...scope.at(at.start), component, what, ...(ask ? { ask } : {}) });
  const use = (id: string, member: string, dead: boolean) => {
    part.names.add(id);
    if (dead || local(id)) return;
    const members = part.uses.get(id);
    if (members) members.add(member);
    else part.uses.set(id, new Set([member]));
  };
  const hookOf = (callee: any): string | null => {
    const react = ofReact(callee, imports, local);
    if (react) return REACT.has(react) ? react : null;
    if (callee?.type !== "Identifier" || local(callee.name)) return null;
    const is = imports.get(callee.name);
    return is && BORGO[is.request]?.has(is.name) ? is.name : null;
  };
  // true, false, or the name of an import that has to be looked up
  const surely = (value: any): boolean | string => {
    const is = bare(value);
    if (isFunction(is)) return true;
    if (is?.type === "CallExpression" && is.callee.type === "MemberExpression" && named(is.callee.property) === "bind") return surely(is.callee.object);
    if (is?.type === "MemberExpression" && is.object.type === "ThisExpression" && !is.computed) return classes.at(-1)?.has(named(is.property)) ?? false;
    if (is?.type !== "Identifier") return false;
    for (let at = scopes.length - 1; at >= 0; at--) if (scopes[at]!.has(is.name)) return scopes[at]!.get(is.name)!;
    return tops.get(is.name) ?? (imports.has(is.name) ? is.name : false);
  };
  // `dead`: in a function that is an effect or a handler: what is in it was told with it, and is not drawn
  const walk = (at: unknown, component: string, dead: boolean): void => {
    if (Array.isArray(at)) return at.forEach((one) => walk(one, component, dead));
    if (!isNode(at)) return;
    // (a type is not there when it runs)
    if (/^TS(Type|Interface)|TSEnumDeclaration/.test(at.type)) return;
    switch (at.type) {
      case "Identifier":
      case "JSXIdentifier":
        return use(at.name, "", dead);
      case "MemberExpression":
      case "JSXMemberExpression": {
        const member = memberOf(at);
        // useState(makeId)[0]: a value drawn once, as below
        const call = bare(at.object);
        if (member === "0" && call.type === "CallExpression" && /^use(State|Reducer)$/.test(hookOf(call.callee) ?? "")) return walk(call.arguments, component, dead);
        if (/Identifier$/.test(at.object.type) && member !== null) use(at.object.name, member, dead);
        else walk(at.object, component, dead);
        if (at.computed) walk(at.property, component, dead);
        return;
      }
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
        if (at.computed) walk(at.key, component, dead);
        return walk(at.value, component, dead);
      case "ImportExpression":
        if (at.source?.type === "Literal") part.loads.push(String(at.source.value));
        return;
      case "ClassDeclaration":
      case "ClassExpression": {
        walk(at.superClass, component, dead);
        const inside = at.id ? at.id.name : component;
        const elements = at.body.body as Node[];
        const base = ofReact(at.superClass, imports, local);
        if (base !== "Component" && base !== "PureComponent") return walk(elements, inside, dead);
        classes.push(new Set(elements.filter((one) => !one.computed && isFunction(bare(one.value))).map((one) => named(one.key))));
        for (const one of elements) {
          const lives = !one.static && !one.computed && LIVES.has(named(one.key));
          if (lives && !dead) tell(one, inside, `${named(one.key)}()`);
          walk(one, inside, dead || lives);
        }
        classes.pop();
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const own = new Set<string>();
        for (const one of at.params) bound(one, own);
        const names = new Map([...own].map((one) => [one, false]));
        if (at.type === "FunctionExpression" && at.id) names.set(at.id.name, true);
        declared(at.body, names);
        scopes.push(names);
        const inside = at.id && isComponent(at.id.name) ? at.id.name : component;
        walk(at.params, inside, dead);
        walk(at.body, inside, dead);
        scopes.pop();
        return;
      }
      case "VariableDeclarator": {
        const init = bare(at.init);
        const hook = init?.type === "CallExpression" ? hookOf(init.callee) : null;
        // a value drawn once, whose setter nobody takes, is right as it stands
        if ((hook === "useState" || hook === "useReducer") && at.id.type === "ArrayPattern" && !at.id.elements[1]) return walk(init.arguments, component, dead);
        walk(at.id, component, dead);
        return walk(at.init, at.id.type === "Identifier" && isComponent(at.id.name) ? at.id.name : component, dead);
      }
      case "CallExpression": {
        const hook = hookOf(at.callee);
        if (hook && !dead) tell(at, component, `${hook}()`);
        if (at.callee.type === "MemberExpression" && at.callee.object.type === "ThisExpression" && named(at.callee.property) === "setState" && classes.length && !dead) tell(at, component, "setState()");
        if (ofReact(at.callee, imports, local) === "lazy") {
          const made = bare(at.arguments[0]);
          const loaded = isFunction(made) ? bare(made.body.type === "BlockStatement" ? made.body.body[0]?.argument : made.body) : null;
          if (!dead && loaded?.type === "ImportExpression" && loaded.source?.type === "Literal") part.lazy.push(String(loaded.source.value));
        }
        walk(at.callee, component, dead);
        return walk(at.arguments, component, dead || (hook !== null && EFFECTS.has(hook)));
      }
      case "JSXOpeningElement": {
        const tag = at.name.type === "JSXIdentifier" && /^[a-z]/.test(at.name.name) ? at.name.name : null;
        if (!tag) walk(at.name, component, dead);
        for (const one of at.attributes) {
          let told = false;
          if (tag && one.type === "JSXAttribute" && one.name.type === "JSXIdentifier" && /^on[A-Z]/.test(one.name.name) && one.value?.type === "JSXExpressionContainer") {
            const sure = surely(one.value.expression);
            told = sure !== false;
            if (told && !dead) tell(one, component, `${one.name.name} on <${tag}>`, sure === true ? undefined : (sure as string));
          }
          walk(one, component, dead || told);
        }
        return;
      }
      case "JSXClosingElement":
        return;
      case "JSXAttribute":
        return walk(at.value, component, dead);
    }
    for (const [key, value] of Object.entries(at)) if (key !== "type" && typeof value === "object") walk(value, component, dead);
  };
  // the names a function declares, blocks included, not those of the functions in it
  const declared = (at: unknown, into: Map<string, boolean>): void => {
    if (Array.isArray(at)) return at.forEach((one) => declared(one, into));
    if (!isNode(at)) return;
    if (at.type === "VariableDeclarator") {
      const names = new Set<string>();
      bound(at.id, names);
      for (const one of names) into.set(one, at.id.type === "Identifier" && madeFunction(at.init, imports));
    }
    if (at.type === "CatchClause") {
      const names = new Set<string>();
      bound(at.param, names);
      for (const one of names) into.set(one, false);
    }
    if (at.type === "ClassDeclaration" && at.id) into.set(at.id.name, false);
    if (isFunction(at)) {
      if (at.type === "FunctionDeclaration" && at.id) into.set(at.id.name, true);
      return;
    }
    if (at.type.startsWith("JSX") || at.type.startsWith("Class")) return;
    for (const [key, value] of Object.entries(at)) if (key !== "type" && typeof value === "object") declared(value, into);
  };
  let value = node.type === "VariableDeclarator" ? bare(node.init) : bare(node);
  part.isFunction = isFunction(value) || (node.type === "VariableDeclarator" && madeFunction(node.init, imports));
  // Object.freeze({ ... }) is that object, and Object.assign(Menu, { Tab }) is Menu with members
  let whole: any = null;
  if (value?.type === "CallExpression" && value.callee.type === "MemberExpression" && named(value.callee.object) === "Object") {
    if (named(value.callee.property) === "freeze") value = bare(value.arguments[0]);
    else if (named(value.callee.property) === "assign") [whole, value] = [value.arguments[0], bare(value.arguments.at(-1))];
  }
  if (value?.type !== "ObjectExpression" || (node.type === "VariableDeclarator" && node.id.type !== "Identifier")) {
    walk(node, name, false);
    return part;
  }
  // an object is drawn member by member: `<UI.Tab />` draws nothing of UI.Menu
  walk(whole, name, false);
  for (const one of value.properties) {
    if (one.type !== "Property" || one.computed) walk(one, name, true);
    else join(part, named(one.key), readPart(isComponent(named(one.key)) ? named(one.key) : name, one.value, scope));
  }
  return part;
}

// a member of `part`: what is written in it is written in the whole
function join(part: Part, name: string, member: Part): void {
  part.members.set(name, member);
  for (const one of member.names) part.names.add(one);
  part.loads.push(...member.loads);
}

// `const save = () => ...`, `const save = useCallback(() => ...)`
function madeFunction(init: any, imports: Module["imports"]): boolean {
  const value = bare(init);
  if (isFunction(value)) return true;
  return value?.type === "CallExpression" && ofReact(value.callee, imports, () => false) === "useCallback" && isFunction(bare(value.arguments[0]));
}

type Parsed = { program: Node; errors?: unknown[] };
export function readModule(file: string, text: string, parsed: Parsed): Module | null {
  // the bundler says what is wrong with it
  if (parsed.errors?.length) return null;
  const module: Module = { client: false, imports: new Map(), exports: new Map(), stars: [], parts: new Map(), names: new Set(), loads: [] };
  const nodes: [string, Node][] = [];
  const statements: Node[] = [];
  const tops = new Map<string, boolean>();
  const declare = (node: Node, exported: boolean) => {
    if (node.type === "VariableDeclaration") {
      for (const one of node.declarations) {
        // const { useEffect } = React, const useEffect = React.useEffect: as if it were imported so
        const init = bare(one.init);
        const from = init?.type === "Identifier" ? module.imports.get(init.name) : undefined;
        const react = ofReact(init, module.imports, () => false);
        if (one.id.type === "Identifier" && react) module.imports.set(one.id.name, { request: "react", name: react });
        else if (one.id.type === "ObjectPattern" && from?.request === "react" && /^(default|\*)$/.test(from.name)) {
          for (const property of one.id.properties) if (property.type === "Property" && property.value.type === "Identifier") module.imports.set(property.value.name, { request: "react", name: named(property.key) });
        } else {
          const names = new Set<string>();
          bound(one.id, names);
          for (const id of names) {
            nodes.push([id, one]);
            tops.set(id, one.id.type === "Identifier" && madeFunction(one.init, module.imports));
            if (exported) module.exports.set(id, id);
          }
        }
      }
    } else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
      nodes.push([node.id.name, node]);
      tops.set(node.id.name, node.type === "FunctionDeclaration");
      if (exported) module.exports.set(node.id.name, node.id.name);
    } else if (!node.type.startsWith("TS")) statements.push(node);
  };
  let prologue = true;
  for (const node of parsed.program.body as Node[]) {
    if (prologue && node.type === "ExpressionStatement" && typeof node.directive === "string") {
      if (node.directive === "use client") module.client = true;
      continue;
    }
    prologue = false;
    if (node.type === "ImportDeclaration") {
      if (node.importKind === "type") continue;
      if (!node.specifiers.length) module.loads.push(node.source.value);
      for (const one of node.specifiers) {
        if (one.importKind === "type") continue;
        const name = one.type === "ImportDefaultSpecifier" ? "default" : one.type === "ImportNamespaceSpecifier" ? "*" : named(one.imported);
        module.imports.set(one.local.name, { request: node.source.value, name });
      }
    } else if (node.type === "ExportAllDeclaration") {
      if (node.exportKind === "type") continue;
      if (node.exported) module.exports.set(named(node.exported), { request: node.source.value, name: "*" });
      else module.stars.push(node.source.value);
    } else if (node.type === "ExportNamedDeclaration") {
      if (node.exportKind === "type") continue;
      if (node.declaration) declare(node.declaration, true);
      for (const one of node.specifiers ?? []) module.exports.set(named(one.exported), node.source ? { request: node.source.value, name: named(one.local) } : named(one.local));
    } else if (node.type === "ExportDefaultDeclaration") {
      const what = node.declaration as Node;
      if (what.type === "Identifier") module.exports.set("default", what.name);
      else if ((what.type === "FunctionDeclaration" || what.type === "ClassDeclaration") && what.id) {
        declare(what, false);
        module.exports.set("default", what.id.name);
      } else {
        nodes.push([DEFAULT, what]);
        module.exports.set("default", DEFAULT);
      }
    } else declare(node, false);
  }
  // where each line begins, counted for a file that has something to say
  let lines: number[] | null = null;
  const at = (offset: number) => {
    lines ??= [0, ...Array.from(text.matchAll(/\n/g), (one) => one.index + 1)];
    let line = lines.length;
    while (lines[line - 1]! > offset) line--;
    return { line, column: offset - lines[line - 1]! + 1 };
  };
  const scope: Scope = { imports: module.imports, tops, at };
  const fallback = basename(file).replace(/\.[^.]+$/, "");
  for (const [id, node] of nodes) module.parts.set(id, readPart(id === DEFAULT ? fallback : id, node, scope));
  // Menu.Tab = Tab, registry.set("tab", Tab), start(): what a statement names is the module's, and of the names it is about
  for (const node of statements) {
    const { left, right } = (node.type === "ExpressionStatement" && node.expression.type === "AssignmentExpression" ? node.expression : {}) as { left?: any; right?: any };
    const of = left?.type === "MemberExpression" && left.object.type === "Identifier" ? module.parts.get(left.object.name) : undefined;
    const member = of ? memberOf(left) : null;
    if (of && member) join(of, member, readPart(isComponent(member) ? member : left.object.name, right, scope));
    const said = readPart("", node, scope);
    for (const one of said.names) {
      module.names.add(one);
      const about = module.parts.get(one);
      if (about) for (const other of said.names) about.names.add(other);
    }
    module.loads.push(...said.loads);
  }
  return module;
}

export type Disk = { stat: (path: string) => string; read: (file: string) => string; readAhead: (file: string) => Promise<string>; resolve: (request: string, dir: string) => string };
export const disk: Disk = {
  stat: (path) => {
    const one = statSync(path, { throwIfNoEntry: false });
    return one ? `${one.mtimeMs} ${one.isDirectory() ? "" : one.size}` : "";
  },
  read: (file) => readFileSync(file, "utf8"),
  readAhead: (file) => Bun.file(file).text(),
  resolve: (request, dir) => Bun.resolveSync(request, dir),
};
// from one save to the next: what a file says, until it is written again, and where an import leads, until a file comes
// or goes in the folders it was looked for in
const kept = new Map<string, { stamp: string; module: Module | null }>();
const places = new Map<string, { stamp: string; file: string | null }>();

type Oxc = { parseSync: (file: string, text: string) => Parsed; parse: (file: string, text: string) => Promise<Parsed> };
type Place = { file: string; module: Module; id: string };
// a declaration or a member of one, and what it leads to
type Spot = { place: Place; part: Part; found: Found[]; at: string; next?: { spots: Spot[]; clients: string[] }; page?: number };

// The app as its files name each other. One of these is made for each build: a file is asked for once in it, and a name
// is looked for once, whoever asks
function graphOf(root: string, oxc: Oxc, disk: Disk) {
  const once = <T>(memory: Map<string, T>, key: string, make: () => T): T => {
    if (!memory.has(key)) memory.set(key, make());
    return memory.get(key)!;
  };
  const stats = new Map<string, string>();
  const stat = (path: string) => once(stats, path, () => disk.stat(path));
  const ofApp = (file: string) => {
    const rel = relative(root, file);
    return !rel.startsWith("..") && !isAbsolute(rel) && !/(^|[\\/])node_modules[\\/]/.test(rel);
  };
  const modules = new Map<string, Module | null>();
  const read = (file: string): Module | null =>
    once(modules, file, () => {
      if (!READ.has(extname(file)) || !ofApp(file)) return null;
      const stamp = stat(file);
      const had = kept.get(file);
      if (had && had.stamp === stamp) return had.module;
      let module: Module | null = null;
      try {
        const text = disk.read(file);
        module = readModule(file, text, oxc.parseSync(file, text));
      } catch {}
      if (stamp) kept.set(file, { stamp, module });
      return module;
    });
  // what the answer hangs on: the folders a relative import is looked for in, and for the others what names them
  const settings = () => `${stat(path(root, "tsconfig.json"))} ${stat(path(root, "package.json"))}`;
  const stampOf = (request: string, dir: string, file: string | null) => {
    if (request.startsWith(".")) return `${stat(dirname(resolve(dir, request)))} ${stat(resolve(dir, request))}`;
    return file && ofApp(file) ? `${settings()} ${stat(dirname(file))} ${stat(dirname(dirname(file)))}` : settings();
  };
  const led = new Map<string, string | null>();
  const lead = (request: string, from: string): string | null =>
    once(led, `${dirname(from)}\0${request}`, () => {
      const dir = dirname(from);
      const key = `${dir}\0${request}`;
      const had = places.get(key);
      if (had && had.stamp === stampOf(request, dir, had.file)) return had.file;
      let file: string | null = null;
      try {
        const path = disk.resolve(request, dir);
        if (isAbsolute(path)) file = path;
      } catch {}
      if (file || request.startsWith(".")) places.set(key, { stamp: stampOf(request, dir, file), file });
      else places.delete(key);
      return file;
    });
  // the files that will be asked for in any case, read and parsed on other threads: the bundler's own plugins wait for this one
  const ahead = (files: readonly string[]) =>
    Promise.all(
      [...new Set(files)].map(async (file) => {
        const stamp = stat(file);
        if (!stamp || kept.get(file)?.stamp === stamp || !READ.has(extname(file)) || !ofApp(file)) return;
        try {
          const text = await disk.readAhead(file);
          kept.set(file, { stamp, module: readModule(file, text, await oxc.parse(file, text)) });
        } catch {}
      }),
    );
  // every file `export *` reaches from this one, itself first, with the first client module on the way
  const stars = new Map<string, [string, string | null][]>();
  const starred = (file: string) =>
    once(stars, file, () => {
      const all = new Map<string, string | null>();
      const visit = (one: string, client: string | null) => {
        const module = all.has(one) ? null : read(one);
        if (!module) return;
        const by = client ?? (module.client ? one : null);
        all.set(one, by);
        for (const request of module.stars) {
          const next = lead(request, one);
          if (next) visit(next, by);
        }
      };
      visit(file, null);
      return [...all];
    });
  // the files that give each name to `export *` of this one: a table for all of its names, not a search for each
  const tables = new Map<string, Map<string, [string, string | null][]>>();
  const givers = (file: string) =>
    once(tables, file, () => {
      const table = new Map<string, [string, string | null][]>();
      for (const one of starred(file).slice(1)) for (const name of read(one[0])!.exports.keys()) if (name !== "default") table.has(name) ? table.get(name)!.push(one) : table.set(name, [one]);
      return table;
    });
  type Target = { place: Place | null; all: string | null; client: string | null };
  const targets = new Map<string, Target | null>();
  // where the name that `file` exports is declared; "*" is all of the file. `client`: the first "use client" on the way
  const target = (file: string | null, name: string): Target | null => {
    if (!file) return null;
    const key = `${file}\0${name}`;
    if (targets.has(key)) return targets.get(key)!;
    // (a name that leads back to itself leads nowhere)
    targets.set(key, null);
    const module = read(file);
    if (!module) return null;
    const client = module.client ? file : null;
    let found: Target | null = null;
    if (name === "*") found = { place: null, all: file, client };
    else {
      const is = module.exports.get(name);
      const from = typeof is === "string" ? module.imports.get(is) : is;
      if (from) found = target(lead(from.request, file), from.name);
      else if (is !== undefined) found = { place: { file, module, id: is as string }, all: null, client };
      else for (const [giver, by] of givers(file).get(name) ?? []) if ((found = target(giver, name))) {
        found = { ...found, client: by ?? found.client };
        break;
      }
      if (found && client) found = { ...found, client };
    }
    targets.set(key, found);
    return found;
  };
  const spots = new Map<string, Spot>();
  const spot = (place: Place, member: string, part: Part): Spot => {
    const at = `${place.file}\0${place.id}\0${member}`;
    return once(spots, at, () => ({ place, part, at, found: part.found.filter((one) => !one.ask || functionAt(place, one.ask)) }));
  };
  const functionAt = ({ file, module }: Place, id: string) => {
    const from = module.imports.get(id);
    const to = from ? target(lead(from.request, file), from.name)?.place : null;
    return to?.module.parts.get(to.id)?.isFunction === true;
  };
  // what is drawn with one of them for sure, and the client modules it stops at
  const next = (one: Spot, cut: boolean) => {
    if (one.next) return one.next;
    const out = { spots: [] as Spot[], clients: [] as string[] };
    const { file, module } = one.place;
    const go = (to: Target | null, member: string): void => {
      if (cut && to?.client) {
        out.clients.push(to.client);
        return;
      }
      if (to?.all) return member ? go(target(to.all, member), "") : undefined;
      if (to?.place) draws(to.place, member);
    };
    const draws = (place: Place, member: string) => {
      const part = place.module.parts.get(place.id);
      const inside = member ? part?.members.get(member) : part;
      if (inside) out.spots.push(spot(place, member, inside));
    };
    for (const [id, members] of one.part.uses) {
      const from = module.imports.get(id);
      const to = from ? target(lead(from.request, file), from.name) : null;
      for (const member of members) from ? go(to, member) : draws({ file, module, id }, member);
    }
    for (const request of one.part.lazy) go(target(lead(request, file), "default"), "");
    return (one.next = out);
  };
  const drawnBy = (file: string, cut: boolean) => {
    const to = target(file, "default");
    const part = to?.place?.module.parts.get(to.place.id);
    return cut && to?.client ? { spots: [], clients: [to.client] } : { spots: part ? [spot(to!.place!, "", part)] : [], clients: [] };
  };
  // everything these files may bring to the browser: whatever is named, in all of its members
  const sentWith = (files: readonly string[]): Set<string> => {
    const sent = new Set<string>();
    const files_ = new Set<string>();
    const whole = new Set<string>();
    const queue: (() => void)[] = [];
    const file = (one: string | null) => {
      const module = one && !files_.has(one) ? read(one) : null;
      if (!one || !module) return;
      files_.add(one);
      queue.push(() => {
        for (const id of module.names) name(one, module, id);
        for (const request of module.loads) all(lead(request, one));
      });
    };
    const all = (one: string | null) => {
      if (!one || whole.has(one)) return;
      whole.add(one);
      if (!ofApp(one)) return;
      file(one);
      if (!read(one)) return foreign(one);
      for (const [giver] of starred(one)) for (const id of read(giver)!.exports.keys()) queue.push(() => reached(target(giver, id)));
    };
    // .svelte, .vue, .mdx: not read as a module here, so what they import is all sent
    const foreign = (one: string) => {
      if (READ.has(extname(one)) || !/^\.(svelte|vue|mdx?|astro)$/.test(extname(one))) return;
      let text = "";
      try {
        text = disk.read(one);
      } catch {}
      for (const [, , request] of text.matchAll(/\b(?:from|import)\s*\(?\s*(["'])([^"'\n]+)\1/g)) all(lead(request!, one));
    };
    const reached = (to: Target | null) => {
      if (to?.all) all(to.all);
      else if (to?.place) declared(to.place);
    };
    const name = (from: string, module: Module, id: string) => {
      const is = module.imports.get(id);
      if (!is) return declared({ file: from, module, id });
      const led = lead(is.request, from);
      file(led);
      if (led && !READ.has(extname(led))) all(led);
      reached(target(led, is.name));
    };
    const declared = (place: Place) => {
      const key = `${place.file}\0${place.id}`;
      const part = place.module.parts.get(place.id);
      if (!part || sent.has(key)) return;
      sent.add(key);
      file(place.file);
      queue.push(() => {
        for (const id of part.names) name(place.file, place.module, id);
        for (const request of part.loads) all(lead(request, place.file));
      });
    };
    for (const one of files) all(one);
    while (queue.length) queue.pop()!();
    return sent;
  };
  return { ahead, next, drawnBy, sentWith };
}

/** `sent`: the files the browser gets by themselves: pages that hydrate with their layouts, islands, client/. */
export async function notInBrowser(root: string, drawn: readonly DrawnPage[], sent: () => readonly string[], engine2: boolean, on: Disk = disk): Promise<NotRun[]> {
  if (!drawn.length) return [];
  let oxc: Oxc;
  try {
    oxc = (await import("oxc-parser")) as unknown as Oxc;
  } catch {
    // (borgo doctor says that it is missing)
    return [];
  }
  const graph = graphOf(root, oxc, on);
  await graph.ahead(drawn.flatMap((page) => page.roots.map((one) => resolve(root, one))));
  const clients = new Set<string>();
  const told = new Map<Spot, string[]>();
  let since = performance.now();
  for (const [n, page] of drawn.entries()) {
    // the bundler's own plugins wait for this thread: they go first
    if (performance.now() - since > 4) {
      await new Promise((go) => setImmediate(go));
      since = performance.now();
    }
    const queue: { spots: Spot[]; clients: string[] }[] = page.roots.map((one) => graph.drawnBy(resolve(root, one), engine2));
    for (let one = queue.pop(); one; one = queue.pop()) {
      for (const client of one.clients) clients.add(client);
      for (const spot of one.spots) {
        if (spot.page === n) continue;
        spot.page = n;
        if (spot.found.length) told.has(spot) ? told.get(spot)!.push(page.file) : told.set(spot, [page.file]);
        queue.push(graph.next(spot, engine2));
      }
    }
  }
  if (!told.size) return [];
  const runs = graph.sentWith([...sent().map((one) => resolve(root, one)), ...clients]);
  const found = new Map<string, NotRun>();
  for (const [{ place, found: all }, pages] of told) {
    if (runs.has(`${place.file}\0${place.id}`)) continue;
    const file = relative(root, place.file).replaceAll("\\", "/");
    // (two names of one declaration are read twice: `const [A, B] = ...`)
    for (const { ask: _, ...one } of all) found.set(`${file}:${one.line}:${one.column}`, { file, ...one, pages, client: place.module.client });
  }
  return [...found.values()];
}

const list = (all: readonly string[]) => (all.length > 2 ? `${all[0]} and ${all.length - 1} more pages` : all.join(" and "));

/** One of them, said whole. */
export function notRunLine(one: NotRun, engine2: boolean): string {
  const pages = one.pages.map((page) => `pages/${page}`);
  const own = pages.includes(one.file);
  const error = one.pages.every((page) => page === "_500.tsx");
  const never = error ? "the error page is never hydrated" : `${own ? "this page says" : `${list(pages)} ${pages.length > 1 ? "say" : "says"}`} hydrate = false`;
  const remedy = error
    ? "an <a> or a <form> does it with no script"
    : one.client
      ? 'its "use client" takes effect with Intarsio alone: borgo dev --intarsio and borgo build --intarsio, or let the page hydrate (delete hydrate = false)'
      : engine2
        ? `move ${own ? "that part" : "it"} to a file that begins with "use client"${own ? " and render it from here" : ""}, or let the page hydrate (delete hydrate = false)`
        : "make that part an island (islands/), or let the page hydrate (delete hydrate = false)";
  return `${one.file}:${one.line}:${one.column} ${one.component} ${/^(on|component)/.test(one.what) ? `has ${one.what}` : `calls ${one.what}`}, and it never runs: ${never}, so the browser is sent no code of it - ${remedy} [BORGO_E4180]`;
}

export const UNSENT_PATH = "/__borgo/dev/unsent.json";

// GET /__borgo/dev/unsent.json?page=<path and query>, asked by the developer's own pages where the build found some: 204,
// or what there is of that page, to be shown once in a tab. For whom the other dev tools are (dev-errors.ts)
export async function unsentAnswer(req: Request, url: URL, all: readonly NotRun[], engine2: boolean, options: { fileAt: (address: string) => string | null; behindFront?: boolean; token?: string; root?: string }): Promise<Response | null> {
  if (url.pathname !== UNSENT_PATH) return null;
  const { agentText, devCaller, devToken, recordError, sameSecret } = await import("./dev-errors");
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!devCaller(req, options.behindFront === true)) return Response.json({ error: "the dev tools answer this machine only, by a loopback name, from the app's own pages - and through no proxy" }, { status: 403, headers });
  if (req.method !== "GET") return Response.json({ error: "GET" }, { status: 405, headers });
  if (!sameSecret(req.headers.get("x-borgo-dev"), options.token ?? devToken)) return Response.json({ error: "a page of the running dev session asks: its token in the X-Borgo-Dev header" }, { status: 403, headers });
  const address = url.searchParams.get("page") ?? "";
  const file = options.fileAt(address);
  const here = all.filter((one) => file !== null && one.pages.includes(file));
  if (!here.length) return new Response(null, { status: 204, headers });
  const lines = here.map((one) => notRunLine(one, engine2));
  const error = new Error([lines[0], ...lines.slice(1, SHOWN), ...(lines.length > SHOWN ? [`and ${lines.length - SHOWN} more`] : [])].join("\n\n"));
  error.stack = here.slice(0, SHOWN).map((one) => `    at ${one.component} (${resolve(options.root ?? process.cwd(), one.file)}:${one.line}:${one.column})`).join("\n");
  const record = recordError(error, { kind: "unsent", route: `GET ${address}` }, options.root);
  const { overlayPanel } = await import("./overlay");
  return Response.json({ html: overlayPanel(record), text: agentText(record), once: here.map(sameAs) }, { headers });
}

// one of them after a save that moved its line
const sameAs = (one: NotRun) => `${one.file} ${one.component} ${one.what}`;
const SHOWN = 10;
// what the last build of this process said: borgo dev builds at every save, and says what is new
let before = new Set<string>();
export function warnNotRun(found: readonly NotRun[], engine2: boolean, dev = false): void {
  const all = dev ? found.filter((one) => !before.has(sameAs(one))) : found;
  before = new Set(found.map(sameAs));
  for (const one of all.slice(0, SHOWN)) console.warn(`  ${c.terracotta(g.change)} ${notRunLine(one, engine2)}`);
  if (all.length > SHOWN) console.warn(`  ${c.terracotta(g.change)} and ${all.length - SHOWN} more [BORGO_E4180]`);
}
