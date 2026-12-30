// What a page that is never hydrated asks of a browser that never gets it: a call of useState() or useEffect(), a
// function on an element's onClick. React draws the page, the page looks right, and nothing ever happens. borgo dev and
// borgo build name each: the file, the line, the component, and what to do (BORGO_E4180).
//
// It is read from the sources, name by name: from the page's default export to what it uses, through the app's own
// modules. What the browser is sent by another road - a page that hydrates, an island, a "use client" component - is left
// alone: there it runs. So is what is not sure: `onClick={props.onClick}` may be nothing, `const [id] = useState(makeId)`
// never changes, and a package's own components are its author's.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { c, g } from "./colors";
import type { ParseSync } from "./boundaries";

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
const READ = new Set([".tsx", ".jsx", ".ts", ".js", ".mts", ".mjs"]);

type Node = { type: string; start: number; end: number; [key: string]: any };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
type From = { request: string; name: string };
type Found = { at: number; component: string; what: string };
type Part = { uses: Set<string>; loads: string[]; found: Found[] };
type Module = { client: boolean; imports: Map<string, From>; exports: Map<string, string | From>; stars: string[]; parts: Map<string, Part>; text: string };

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

// what one top-level declaration uses, and what of it no server can do
function readPart(name: string, node: Node, imports: Module["imports"], tops: Map<string, boolean>): Part {
  const part: Part = { uses: new Set(), loads: [], found: [] };
  // each function's own names, the innermost last: true where the name is a function for sure
  const scopes: Map<string, boolean>[] = [];
  const functionNamed = (id: string): boolean => {
    for (let at = scopes.length - 1; at >= 0; at--) if (scopes[at]!.has(id)) return scopes[at]!.get(id)!;
    return tops.get(id) ?? false;
  };
  const local = (id: string) => scopes.some((scope) => scope.has(id));
  const hookOf = (callee: any): string | null => {
    const from = (id: string) => (local(id) ? undefined : imports.get(id));
    if (callee?.type === "Identifier") {
      const is = from(callee.name);
      return is && (is.request === "react" ? REACT : BORGO[is.request])?.has(is.name) ? is.name : null;
    }
    if (callee?.type !== "MemberExpression" || callee.computed || callee.object?.type !== "Identifier") return null;
    const is = from(callee.object.name);
    return is?.request === "react" && (is.name === "default" || is.name === "*") && REACT.has(named(callee.property)) ? named(callee.property) : null;
  };
  const surelyFunction = (value: any): boolean => {
    const is = bare(value);
    if (isFunction(is)) return true;
    return is?.type === "Identifier" && functionNamed(is.name);
  };
  const isComponent = (id: string) => /^([A-Z]|use[A-Z])/.test(id);
  const walk = (at: unknown, component: string): void => {
    if (Array.isArray(at)) return at.forEach((one) => walk(one, component));
    if (!isNode(at)) return;
    // (a type is not there when it runs)
    if (/^TS(Type|Interface)|TSEnumDeclaration/.test(at.type)) return;
    switch (at.type) {
      case "Identifier":
      case "JSXIdentifier":
        part.uses.add(at.name);
        return;
      case "MemberExpression":
        walk(at.object, component);
        if (at.computed) walk(at.property, component);
        return;
      case "JSXMemberExpression":
        return walk(at.object, component);
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
        if (at.computed) walk(at.key, component);
        return walk(at.value, component);
      case "ImportExpression":
        if (at.source?.type === "Literal") part.loads.push(String(at.source.value));
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const own = new Set<string>();
        for (const one of at.params) bound(one, own);
        const scope = new Map([...own].map((one) => [one, false]));
        declared(at.body, scope);
        scopes.push(scope);
        const inside = at.id && isComponent(at.id.name) ? at.id.name : component;
        walk(at.params, inside);
        walk(at.body, inside);
        scopes.pop();
        return;
      }
      case "VariableDeclarator": {
        const init = bare(at.init);
        const hook = init?.type === "CallExpression" ? hookOf(init.callee) : null;
        // a value drawn once, whose setter nobody takes, is right as it stands
        if ((hook === "useState" || hook === "useReducer") && at.id.type === "ArrayPattern" && !at.id.elements[1]) return walk(init.arguments, component);
        walk(at.id, component);
        return walk(at.init, at.id.type === "Identifier" && isComponent(at.id.name) ? at.id.name : component);
      }
      case "CallExpression": {
        const hook = hookOf(at.callee);
        if (hook) part.found.push({ at: at.start, component, what: `${hook}()` });
        break;
      }
      case "JSXOpeningElement": {
        const tag = at.name.type === "JSXIdentifier" && /^[a-z]/.test(at.name.name) ? at.name.name : null;
        for (const one of tag ? at.attributes : []) {
          if (one.type !== "JSXAttribute" || one.name.type !== "JSXIdentifier" || !/^on[A-Z]/.test(one.name.name)) continue;
          if (one.value?.type === "JSXExpressionContainer" && surelyFunction(one.value.expression)) part.found.push({ at: one.start, component, what: `${one.name.name} on <${tag}>` });
        }
        if (!tag) walk(at.name, component);
        return walk(at.attributes, component);
      }
      case "JSXClosingElement":
        return;
      case "JSXAttribute":
        return walk(at.value, component);
    }
    for (const [key, value] of Object.entries(at)) if (key !== "type" && typeof value === "object") walk(value, component);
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
    if (isFunction(at)) {
      if (at.type === "FunctionDeclaration" && at.id) into.set(at.id.name, true);
      return;
    }
    if (at.type.startsWith("JSX")) return;
    for (const [key, value] of Object.entries(at)) if (key !== "type" && typeof value === "object") declared(value, into);
  };
  walk(node, name);
  return part;
}

// `const save = () => ...`, `const save = useCallback(() => ...)`
function madeFunction(init: any, imports: Module["imports"]): boolean {
  const value = bare(init);
  if (isFunction(value)) return true;
  if (value?.type !== "CallExpression") return false;
  const { callee } = value;
  const name = callee.type === "Identifier" ? (imports.get(callee.name)?.request === "react" ? imports.get(callee.name)!.name : "") : callee.type === "MemberExpression" && imports.get(named(callee.object))?.request === "react" ? named(callee.property) : "";
  return name === "useCallback" && isFunction(bare(value.arguments[0]));
}

export function readModule(file: string, text: string, parse: ParseSync): Module | null {
  const parsed = parse(file, text) as unknown as { program: Node; errors?: unknown[] };
  // the bundler says what is wrong with it
  if (parsed.errors?.length) return null;
  const module: Module = { client: false, imports: new Map(), exports: new Map(), stars: [], parts: new Map(), text };
  const nodes: [string, Node][] = [];
  const tops = new Map<string, boolean>();
  const declare = (node: Node, exported: boolean) => {
    if (node.type === "VariableDeclaration") {
      for (const one of node.declarations) {
        const names = new Set<string>();
        bound(one.id, names);
        for (const id of names) {
          nodes.push([id, one]);
          tops.set(id, one.id.type === "Identifier" && madeFunction(one.init, module.imports));
          if (exported) module.exports.set(id, id);
        }
      }
    } else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
      nodes.push([node.id.name, node]);
      tops.set(node.id.name, node.type === "FunctionDeclaration");
      if (exported) module.exports.set(node.id.name, node.id.name);
    }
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
  for (const [id, from] of module.imports) if (!tops.has(id)) tops.set(id, /^(\.|@\/|~\/)/.test(from.request) && !/^([A-Z]|\*)/.test(from.name));
  const fallback = basename(file).replace(/\.[^.]+$/, "");
  for (const [id, node] of nodes) module.parts.set(id, readPart(id === DEFAULT ? fallback : id, node, module.imports, tops));
  return module;
}

const kept = new Map<string, { stamp: string; module: Module | null }>();

/** `sent`: the files the browser gets by themselves: pages that hydrate with their layouts, islands, client/. */
export async function notInBrowser(root: string, drawn: readonly DrawnPage[], sent: () => readonly string[], engine2: boolean): Promise<NotRun[]> {
  if (!drawn.length) return [];
  let parse: ParseSync;
  try {
    parse = ((await import("oxc-parser")) as unknown as { parseSync: ParseSync }).parseSync;
  } catch {
    // (borgo doctor says that it is missing)
    return [];
  }
  const read = (file: string): Module | null => {
    if (!READ.has(extname(file)) || /[\\/]node_modules[\\/]/.test(file)) return null;
    const rel = relative(root, file);
    if (rel.startsWith("..") || isAbsolute(rel)) return null;
    try {
      const { mtimeMs, size } = statSync(file);
      const stamp = `${mtimeMs} ${size}`;
      const had = kept.get(file);
      if (had?.stamp === stamp) return had.module;
      const module = readModule(file, readFileSync(file, "utf8"), parse);
      kept.set(file, { stamp, module });
      return module;
    } catch {
      return null;
    }
  };
  const places = new Map<string, string | null>();
  const find = (request: string, from: string): string | null => {
    const key = `${dirname(from)}\0${request}`;
    if (!places.has(key)) {
      let found: string | null = null;
      try {
        const path = Bun.resolveSync(request, dirname(from));
        if (isAbsolute(path)) found = path;
      } catch {}
      places.set(key, found);
    }
    return places.get(key)!;
  };
  // every declaration that is reached from the default exports of these files, as "file\0name"; `cut` at a client module
  const reach = (files: readonly string[], all: boolean, cut: (file: string) => boolean): Set<string> => {
    const seen = new Set<string>();
    const asked = new Set<string>();
    const use = (file: string | null, name: string): void => {
      if (!file || asked.has(`${file}\0${name}`)) return;
      asked.add(`${file}\0${name}`);
      const module = read(file);
      if (!module || (module.client && cut(file))) return;
      const names = name === "*" ? [...module.exports.keys()] : [name];
      for (const one of names) {
        const is = module.exports.get(one);
        if (typeof is === "string") part(file, module, is);
        else if (is) use(find(is.request, file), is.name);
      }
      if (name === "*" || !module.exports.has(name)) for (const star of module.stars) use(find(star, file), name);
    };
    const part = (file: string, module: Module, id: string): void => {
      const from = module.imports.get(id);
      if (from) return use(find(from.request, file), from.name);
      const one = module.parts.get(id);
      if (!one || seen.has(`${file}\0${id}`)) return;
      seen.add(`${file}\0${id}`);
      for (const used of one.uses) part(file, module, used);
      for (const request of one.loads) use(find(request, file), "default");
    };
    for (const file of files) use(file, all ? "*" : "default");
    return seen;
  };
  const clients = new Set<string>();
  const found = new Map<string, NotRun>();
  for (const page of drawn) {
    for (const key of reach(page.roots.map((one) => resolve(root, one)), false, (file) => (engine2 ? !!clients.add(file) : false))) {
      const [file, id] = key.split("\0") as [string, string];
      const module = read(file)!;
      for (const one of module.parts.get(id)!.found) {
        const was = found.get(`${key}\0${one.at}`);
        if (was) was.pages.push(page.file);
        else {
          const before = module.text.slice(0, one.at).split("\n");
          found.set(`${key}\0${one.at}`, { file: relative(root, file).replaceAll("\\", "/"), line: before.length, column: before.at(-1)!.length + 1, component: one.component, what: one.what, pages: [page.file], client: module.client });
        }
      }
    }
  }
  if (!found.size) return [];
  const runs = reach([...sent().map((one) => resolve(root, one)), ...clients], true, () => false);
  return [...found].filter(([key]) => !runs.has(key.slice(0, key.lastIndexOf("\0")))).map(([, one]) => one);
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
  return `${one.file}:${one.line}:${one.column} ${one.component} ${one.what.startsWith("on") ? `has ${one.what}` : `calls ${one.what}`}, and it never runs: ${never}, so the browser is sent no code of it - ${remedy} [BORGO_E4180]`;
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
  return Response.json({ html: overlayPanel(record), text: agentText(record), once: lines.join("\n") }, { headers });
}

const SHOWN = 10;
export function warnNotRun(all: readonly NotRun[], engine2: boolean): void {
  for (const one of all.slice(0, SHOWN)) console.warn(`  ${c.terracotta(g.change)} ${notRunLine(one, engine2)}`);
  if (all.length > SHOWN) console.warn(`  ${c.terracotta(g.change)} and ${all.length - SHOWN} more [BORGO_E4180]`);
}
