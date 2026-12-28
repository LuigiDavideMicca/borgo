// The mistakes a type cannot catch in a question to borgo-framework/permissions,
// refused by the build and by borgo check (BORGO_E4158). can() answers a
// promise, and a promise is truthy: `if (!can("x")) return refused` lets
// everybody in, `.filter(() => can("x"))` keeps every row, and tsc says
// nothing of either.
//
// A question is found by what it is called here: an import under another name,
// `import * as permissions`, `const { can } = permissions`, `const ask = can`,
// and a function of the same file that answers with one, `const isAdmin = () =>
// can("admin.open")`. What is wrong is a promise read as a yes, a list read as
// a yes, an answer nobody reads, and a question asked as the module loads. A
// promise kept in a variable is followed to where it is read; one handed to a
// function, a prop or another module is theirs.
//
// Not seen: a function of another file that answers with a question, one put
// in an object, an array or a class, a promise assigned to a variable that was
// declared before, and an answer that is read and then not acted on.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type ParseSync = (filename: string, source: string) => { program: Node; errors: unknown[] };

const MODULE = "borgo-framework/permissions";
const QUESTIONS = new Set(["can", "canEach", "denied"]);
export type PermissionMistake = { file: string; line: number; column: number; said: string };

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const nameOf = (node: unknown): string => (isNode(node) ? String(node.name ?? node.value ?? "") : "");
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const HANDED_ON = new Set(["ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion", "ChainExpression"]);
// these read what their callback returns as a yes or a no, or as an order:
// a promise is always the same to them, an async callback's too
const READ_AT_ONCE = new Set(["filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex", "sort", "toSorted", "forEach", "reject", "partition", "takeWhile", "dropWhile"]);
const LATER = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]);
const WORDS = new Set(["Boolean", "String", "Number"]);
const LISTS = new Set(["all", "allSettled"]);

const bare = (node: unknown): Node | undefined => {
  let at = isNode(node) ? node : undefined;
  while (at && (HANDED_ON.has(at.type) || at.type === "SequenceExpression")) at = at.type === "SequenceExpression" ? (at.expressions as Node[]).at(-1) : (at.expression as Node);
  return at;
};
/** What a call is made of: "filter" of rows.filter(...) and of filter(rows, ...) */
const methodOf = (call: Node): string => {
  const callee = bare(call.callee);
  return callee?.type === "MemberExpression" ? nameOf(callee.property) : callee?.type === "Identifier" ? nameOf(callee) : "";
};
const ofPromise = (call: Node): boolean => {
  const callee = bare(call.callee);
  return callee?.type === "MemberExpression" && nameOf(callee.object) === "Promise";
};

/** The names a pattern declares, each with the node that names it. */
function* namesIn(pattern: unknown): Generator<Node> {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier") yield pattern;
  else if (pattern.type === "ObjectPattern") for (const one of pattern.properties as Node[]) yield* namesIn(one.type === "RestElement" ? one.argument : one.value);
  else if (pattern.type === "ArrayPattern") for (const one of pattern.elements as unknown[]) yield* namesIn(one);
  else if (pattern.type === "AssignmentPattern") yield* namesIn(pattern.left);
  else if (pattern.type === "RestElement") yield* namesIn(pattern.argument);
  else if (pattern.type === "TSParameterProperty") yield* namesIn(pattern.parameter);
}

export function permissionMistakes(file: string, source: string, parse: ParseSync): PermissionMistake[] {
  if (!source.includes(MODULE)) return [];
  const { program } = parse(file, source);
  const parents = new Map<Node, Node>();
  const nodes: Node[] = [];
  const visit = (node: Node) => {
    nodes.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      for (const one of Array.isArray(value) ? value : [value]) {
        if (!isNode(one)) continue;
        parents.set(one, node);
        visit(one);
      }
    }
  };
  visit(program);
  const up = (node: Node): Node | undefined => parents.get(node);

  // what each scope declares: a name of the module's may be another one's here
  const scopes = new Map<Node, Map<string, Node>>();
  const declare = (scope: Node, name: Node) => {
    const names = scopes.get(scope) ?? new Map<string, Node>();
    scopes.set(scope, names);
    if (!names.has(nameOf(name))) names.set(nameOf(name), name);
  };
  const SCOPES = new Set(["Program", "BlockStatement", "ForStatement", "ForOfStatement", "ForInStatement", "SwitchStatement", "CatchClause", "StaticBlock", ...FUNCTIONS]);
  const scopeOf = (node: Node, whole = false): Node => {
    let at = up(node);
    while (at && !(whole ? at.type === "Program" || FUNCTIONS.has(at.type) : SCOPES.has(at.type))) at = up(at);
    return at ?? program;
  };
  for (const node of nodes) {
    if (node.type === "ImportDeclaration") for (const one of (node.specifiers as Node[]) ?? []) declare(program, one.local as Node);
    else if (node.type === "VariableDeclarator") for (const name of namesIn(node.id)) declare(scopeOf(node, up(node)?.kind === "var"), name);
    else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && isNode(node.id)) declare(scopeOf(node), node.id);
    else if (node.type === "CatchClause") for (const name of namesIn(node.param)) declare(node, name);
    if (FUNCTIONS.has(node.type)) {
      for (const param of node.params as Node[]) for (const name of namesIn(param)) declare(node, name);
      if (node.type === "FunctionExpression" && isNode(node.id)) declare(node, node.id);
    }
  }
  /** The node that declares what this identifier names. */
  const meaning = (id: Node): Node | undefined => {
    for (let at: Node | undefined = id; at; at = up(at)) {
      const found = scopes.get(at)?.get(nameOf(id));
      if (found) return found;
    }
    return undefined;
  };
  const isReference = (id: Node): boolean => {
    const parent = up(id)!;
    if (parent.type === "MemberExpression") return parent.object === id || parent.computed === true;
    if (parent.type === "Property") return parent.value === id && up(parent)?.type !== "ObjectPattern";
    if (parent.type === "VariableDeclarator") return parent.init === id;
    if (parent.type === "AssignmentExpression") return parent.right === id;
    return !parent.type.startsWith("TSType") && parent.type !== "LabeledStatement" && meaning(id) !== id;
  };
  const read = (declared: Node): Node[] => nodes.filter((node) => (node.type === "Identifier" || node.type === "JSXIdentifier") && nameOf(node) === nameOf(declared) && node !== declared && isReference(node) && meaning(node) === declared);

  // what a declared name asks: the module's own, and what stands for one
  const asks = new Map<Node, string>();
  const spaces = new Set<Node>();
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration" || nameOf(node.source) !== MODULE) continue;
    for (const one of (node.specifiers as Node[]) ?? []) {
      if (one.type === "ImportNamespaceSpecifier") spaces.add(one.local as Node);
      else if (one.type === "ImportSpecifier") asks.set(one.local as Node, nameOf(one.imported));
    }
  }
  const asked = (value: unknown): string => {
    const node = bare(value);
    if (node?.type === "Identifier") return asks.get(meaning(node)!) ?? "";
    if (node?.type === "MemberExpression" && isNode(node.object) && spaces.has(meaning(node.object)!)) return nameOf(node.property);
    return "";
  };

  const found = new Map<number, PermissionMistake>();
  const say = (at: Node, said: string) => {
    const before = source.slice(0, at.start).split("\n");
    if (!found.has(at.start)) found.set(at.start, { file, line: before.length, column: before.at(-1)!.length + 1, said });
  };
  let newNames = false;
  const stands = (id: unknown, name: string) => {
    if (isNode(id) && id.type === "Identifier" && !asks.has(id)) {
      asks.set(id, name);
      newNames = true;
    }
  };

  type State = { call: Node; name: string; text: string; waited: boolean; list: boolean };
  // whether what a node answers is waited for, by what stands around it
  const judge = (from: Node, state: State): void => {
    const { call, name, text } = state;
    let { waited, list } = state;
    const truthy = `${text} is a promise here, and a promise is always truthy: write await ${text}`;
    const aList = `${text} ${name === "canEach" ? "answers a list, one yes or no for each id," : "is one of a list of answers here,"} and a list is always truthy: read its places${name === "canEach" ? ", or ask can() about one" : ", const [a, b] = await Promise.all([...])"}`;
    let at = from;
    for (let node = up(at); node; node = up(at)) {
      const is = (key: string) => node![key] === at;
      if (
        HANDED_ON.has(node.type) ||
        (node.type === "ConditionalExpression" && !is("test")) ||
        (node.type === "LogicalExpression" && is("right")) ||
        (node.type === "SequenceExpression" && (node.expressions as Node[]).at(-1) === at)
      ) {
        at = node;
        continue;
      }
      if (node.type === "MemberExpression" && is("object")) {
        if (waited) return;
        const chained = up(node);
        if (!["then", "catch", "finally"].includes(nameOf(node.property)) || chained?.type !== "CallExpression" || chained.callee !== node) return say(from, truthy);
        // the promise the chain makes stands where the first one did
        at = chained;
        continue;
      }
      if (node.type === "AwaitExpression") {
        waited = true;
        at = node;
        continue;
      }
      if (node.type === "ReturnStatement" || (node.type === "ArrowFunctionExpression" && is("body"))) {
        // out of the function: to a caller, or to a method that asks for a yes
        let fn = node;
        while (!FUNCTIONS.has(fn.type)) fn = up(fn)!;
        const promise = !waited || fn.async === true;
        let out = fn;
        while (HANDED_ON.has(up(out)!.type)) out = up(out)!;
        const caller = up(out)!;
        if (promise && fn.type === "FunctionDeclaration") return stands(fn.id, name);
        if (promise && caller.type === "VariableDeclarator") return stands(caller.id, name);
        if (caller.type !== "CallExpression") return;
        if (caller.callee === out) {
          // called on the spot: the call answers what it returns
          waited = !promise;
          at = caller;
          continue;
        }
        if (!(caller.arguments as Node[]).includes(out)) return;
        const method = methodOf(caller);
        if (READ_AT_ONCE.has(method) && promise) return say(from, inCallback(text, call, method));
        if (LATER.has(method)) return say(from, `${text} answers ${method}(), and nobody reads it`);
        if (method !== "map" && method !== "flatMap") return;
        // rows.map(() => can(...)) is a list of questions
        waited = !promise;
        list = true;
        at = caller;
        continue;
      }
      if (node.type === "ArrayExpression") {
        list = true;
        at = node;
        continue;
      }
      if (node.type === "SpreadElement") {
        at = node;
        continue;
      }
      if (node.type === "CallExpression" && (node.arguments as Node[]).includes(at)) {
        if (ofPromise(node) && !waited) {
          if (!LISTS.has(methodOf(node))) list = false;
          at = node;
          continue;
        }
        // handed to somebody: use(), a list's push(), a function of the app's
        if (!waited && WORDS.has(methodOf(node))) return say(from, truthy);
        return;
      }
      if (node.type === "VariableDeclarator" && is("init")) {
        if (!isNode(node.id) || node.id.type !== "Identifier") return waited ? undefined : say(from, truthy);
        const uses = read(node.id);
        if (!uses.length) return say(from, unread(name, text));
        for (const use of uses) judge(use, { ...state, text: waited || list ? text : `${nameOf(node.id)}, which is ${text},`, waited, list });
        return;
      }
      if (node.type === "ExpressionStatement" || (node.type === "UnaryExpression" && node.operator === "void")) return from.type === "Identifier" ? undefined : say(from, unread(name, text));
      // a prop of the browser's own element is a yes; a component's is its own
      if (node.type === "JSXExpressionContainer" && up(node)?.type === "JSXAttribute") {
        const element = up(up(node)!)?.name;
        return !waited && isNode(element) && element.type === "JSXIdentifier" && /^[a-z]/.test(nameOf(element)) ? say(from, truthy) : undefined;
      }
      const asOne = is("test") || (node.type === "UnaryExpression" && node.operator === "!") || (node.type === "LogicalExpression" && is("left"));
      if (waited) return (list || name === "canEach") && asOne ? say(from, aList) : undefined;
      if (asOne || ["BinaryExpression", "TemplateLiteral", "UnaryExpression", "SwitchStatement", "ThrowStatement"].includes(node.type)) return say(from, truthy);
      // { may: can("a") } as an answer: a promise in props is a yes, or an empty object
      if (node.type === "Property") {
        let whole = up(node)!;
        while (up(whole) && (HANDED_ON.has(up(whole)!.type) || up(whole)!.type === "Property" || up(whole)!.type === "ObjectExpression")) whole = up(whole)!;
        const holder = up(whole);
        if (holder?.type === "ReturnStatement" || holder?.type === "ArrowFunctionExpression") return say(from, truthy);
      }
      return;
    }
  };
  const inCallback = (text: string, call: Node, method: string) =>
    `${text} is the answer of a callback of .${method}(), which takes a promise for a yes: ask first - const may = await canEach(${JSON.stringify(nameOf((call.arguments as Node[])?.[0]))}, ids) - and .${method}() by the answers`;
  const unread = (name: string, text: string) => `the answer of ${text} is not read, and nothing is refused: ${name === "denied" ? `const no = await ${text}; if (no) return no` : `if (!(await ${text})) ...`}`;

  const question = (call: Node) => {
    let name = asked(call.callee);
    let first = call;
    // requires("a")(ctx) asks as denied("a") does
    const made = bare(call.callee);
    if (made?.type === "CallExpression" && asked(made.callee) === "requires") [name, first] = ["denied", made];
    if (QUESTIONS.has(name)) {
      const callee = bare(first.callee)!;
      const word = callee.type === "Identifier" ? nameOf(callee) : name;
      const about = (first.arguments as Node[])[0];
      const text = first !== call ? `requires(${JSON.stringify(nameOf(about))})(...)` : `${word}(${about?.type === "Literal" ? JSON.stringify(nameOf(about)) : about ? "..." : ""})`;
      const inside: Node[] = [];
      for (let at = up(call); at; at = up(at)) if (FUNCTIONS.has(at.type)) inside.push(at);
      if (!inside.length) return say(call, `${text} is asked as the module loads, for whichever request loaded it first: ask inside the loader, the guard, the action or the component`);
      // forEach waits for nobody: what is thrown in it refuses nothing
      const caller = up(inside[0]!);
      if (inside[0]!.async && caller?.type === "CallExpression" && (caller.arguments as Node[]).includes(inside[0]!) && methodOf(caller) === "forEach") return say(call, `${text} is asked in an async callback of .forEach(), which nobody waits for: what it refuses goes on. Ask in a for...of loop`);
      judge(call, { call: first, name, text, waited: false, list: false });
    } else if (name === "requires") {
      const parent = up(call);
      if (parent && ["ExpressionStatement", "AwaitExpression"].includes(parent.type)) say(call, `requires(...) makes a guard and asks nothing here: export const guard = requires(...), or const no = await denied(...); if (no) return no`);
    }
  };
  // a function that answers with a question is one, and so is one that answers with it
  do {
    newNames = false;
    for (const node of nodes) {
      if (node.type === "VariableDeclarator" && isNode(node.id)) {
        if (node.id.type === "Identifier") {
          const name = asked(node.init);
          if (name) stands(node.id, name);
        } else if (node.id.type === "ObjectPattern" && isNode(node.init) && node.init.type === "Identifier" && spaces.has(meaning(node.init)!)) {
          for (const one of node.id.properties as Node[]) if (one.type === "Property") stands(one.value, nameOf(one.key));
        }
      } else if (node.type === "CallExpression") {
        question(node);
        // rows.filter(mine), whose mine is one of those
        const method = methodOf(node);
        for (const one of node.arguments as Node[]) {
          const name = one.type === "Identifier" ? asked(one) : "";
          if (QUESTIONS.has(name) && READ_AT_ONCE.has(method)) say(one, `${nameOf(one)} asks ${name}(), and .${method}() takes the promise it answers for a yes: ask first - const may = await canEach(..., ids) - and .${method}() by the answers`);
        }
      }
    }
  } while (newNames);
  return [...found.values()].sort((a, b) => a.line - b.line || a.column - b.column);
}

const SKIPPED = new Set(["node_modules", "public", "dist", "api", ".git", ".borgo", "test", "tests", "e2e"]);

function* sourcesOf(dir: string, at = ""): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !(at === "" && SKIPPED.has(entry.name)) && entry.name !== "node_modules") yield* sourcesOf(join(dir, entry.name), `${at}${entry.name}/`);
    } else if ([".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"].includes(extname(entry.name)) && !/\.(d|test|spec)\.[a-z]+$/.test(entry.name)) yield at + entry.name;
  }
}

/** Every mistake in the app's own sources. Nothing is parsed in an app that never names the module. */
export async function appPermissionMistakes(root = process.cwd()): Promise<PermissionMistake[]> {
  const asking: Array<{ file: string; source: string }> = [];
  if (!existsSync(join(root, "pages"))) return [];
  for (const file of sourcesOf(root)) {
    const source = readFileSync(join(root, file), "utf8");
    if (source.includes(MODULE)) asking.push({ file, source });
  }
  if (!asking.length) return [];
  const { parseSync } = (await import("oxc-parser")) as unknown as { parseSync: ParseSync };
  return asking.flatMap(({ file, source }) => permissionMistakes(file, source, parseSync));
}

export const mistakeLine = (m: PermissionMistake): string => `${m.file}:${m.line}:${m.column} ${m.said} [BORGO_E4158]`;
