// The mistakes a type cannot catch in a question to borgo-framework/permissions,
// refused by the build and by borgo check (BORGO_E4158). can() answers a
// promise, and a promise is truthy: `if (!can("x")) return refused` lets
// everybody in, `.filter(() => can("x"))` keeps every row, and tsc says
// nothing of either.
//
// Also of the can, canEach and denied that are handed over, by the place that
// hands them: the first argument of an exported loader, action, guard and
// each of `actions` in pages/, the second of a component given to keep(), the
// first of a route's handler, what usePermissions() returns, and, whatever the
// function, an argument whose type names one of borgo's contexts and the
// first of what is written to be a Guard or Actions. Taken by name, in the
// pattern or out of it, or as ctx.can.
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
// declared before, and an answer that is read and then not acted on. Nor one
// that was handed on: an argument without its type, a context in an object.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { hookMistakes, mayHook, mayTheme, themeUses, type HookMistake } from "./hook-calls";

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type ParseSync = (filename: string, source: string) => { program: Node; errors: unknown[] };

const MODULE = "borgo-framework/permissions";
const QUESTIONS = new Set(["can", "canEach", "denied"]);
export type PermissionMistake = { file: string; line: number; column: number; said: string };

// what a function is handed one with, by the types that say so
const CONTEXTS = new Set(["LoaderContext", "ActionContext", "GuardContext", "RouteContext", "KeepContext", "GivenPermissions"]);
const MAKERS = new Set(["Guard", "Actions"]);
const HANDED = new Set(["loader", "action", "guard"]);
// (a file that has none of these words asks nothing)
const ASKS = /\b(?:can|canEach|denied)\b/;
export const mayAsk = (file: string, source: string): boolean => source.includes(MODULE) || (ASKS.test(source) && (file.startsWith("pages/") || source.includes("borgo-framework")));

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
// and these take what they are given for a yes: a promise always passes
const ASSERTS = new Set(["assert", "node:assert", "assert/strict", "node:assert/strict", "tiny-invariant", "invariant"]);
// a type made of a context is one
const SAME = new Set(["Pick", "Readonly", "Partial", "Required"]);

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

export const permissionMistakes = (file: string, source: string, parse: ParseSync): PermissionMistake[] => readQuestions(file, source, parse).mistakes;

/** The mistakes of a file, and where it asks with an imported question in a function that is handed its own: no mistake. */
export function readQuestions(file: string, source: string, parse: ParseSync): { mistakes: PermissionMistake[]; imported: PermissionMistake[] } {
  if (!mayAsk(file, source)) return { mistakes: [], imported: [] };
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
  // (after them: a type may have the name of a value, and it is the value that asks)
  for (const node of nodes) if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") declare(scopeOf(node), node.id as Node);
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
  // what has them by name: the module, and a context
  const spaces = new Set<Node>();
  // borgo's functions that hand them over, and the types that say so
  const hands = new Map<Node, string>();
  const contexts = new Set<Node>();
  // the functions that are handed one, and the names that were imported
  const given = new Set<Node>();
  const brought = new Set<Node>();
  const makers = new Set<Node>();
  const asserts = new Set<Node>();
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration") continue;
    const from = nameOf(node.source);
    for (const one of (node.specifiers as Node[]) ?? []) {
      const [local, name] = [one.local as Node, one.type === "ImportSpecifier" ? nameOf(one.imported) : ""];
      if (from === MODULE) brought.add(local);
      if (ASSERTS.has(from) && (!name || name === "default" || name === "ok" || name === "strict")) asserts.add(local);
      if (from === MODULE && one.type === "ImportNamespaceSpecifier") spaces.add(local);
      else if (from === MODULE && name && name !== "usePermissions") asks.set(local, name);
      else if ((from === MODULE && name) || (from === "borgo-framework/keep" && name === "keep") || (from === "borgo-framework/server" && name === "route")) hands.set(local, name);
      if (/^borgo-framework(\/|$)/.test(from)) {
        if (CONTEXTS.has(name) || one.type === "ImportNamespaceSpecifier") contexts.add(local);
        if (MAKERS.has(name)) makers.add(local);
      }
    }
  }
  /** What a pattern, or a name, takes from something that has them. */
  const takes = (pattern: unknown): void => {
    let id = bare(pattern);
    if (id?.type === "AssignmentPattern") id = bare(id.left);
    if (id?.type === "Identifier") spaces.add(id);
    else if (id?.type === "ObjectPattern") {
      for (const one of id.properties as Node[]) {
        if (one.type === "RestElement") takes(one.argument);
        else if (QUESTIONS.has(nameOf(one.key))) for (const name of namesIn(one.value)) asks.set(name, nameOf(one.key));
      }
    }
  };
  /** The function a value is, or that a name of the module stands for. */
  const functionOf = (value: unknown): Node | undefined => {
    const node = bare(value);
    if (!node || FUNCTIONS.has(node.type)) return node;
    const declared = node.type === "Identifier" ? up(meaning(node) ?? node) : undefined;
    return declared?.type === "FunctionDeclaration" ? declared : declared?.type === "VariableDeclarator" ? functionOf(declared.init) : undefined;
  };
  const handed = (value: unknown, place = 0) => {
    const fn = functionOf(value);
    if (!fn) return;
    given.add(fn);
    const params = fn.params as Node[];
    if (params[place]) takes(params[place]);
  };
  const membersOf = (value: unknown): Node[] => {
    let node = bare(value);
    if (node?.type === "Identifier") node = bare(up(meaning(node) ?? node)?.init);
    return node?.type === "ObjectExpression" ? (node.properties as Node[]).filter((one) => one.type === "Property") : [];
  };
  const exported = (name: string, value: unknown) => {
    if (HANDED.has(name)) handed(value);
    else if (name === "actions") for (const one of membersOf(value)) handed(one.value);
  };
  if (file.startsWith("pages/")) {
    for (const node of program.body as Node[]) {
      if (node.type !== "ExportNamedDeclaration") continue;
      const made = node.declaration as Node | null;
      if (made?.type === "FunctionDeclaration") exported(nameOf(made.id), made);
      else for (const one of (made?.declarations as Node[] | undefined) ?? []) exported(nameOf(one.id), one.init);
      for (const one of (node.specifiers as Node[]) ?? []) if (!node.source) exported(nameOf(one.exported), one.local);
    }
  }
  const typed = (node: unknown, by: Set<Node>): boolean =>
    isNode(node) &&
    ((node.type === "Identifier" && by.has(meaning(node)!)) ||
      Object.entries(node).some(([key, value]) => key !== "parent" && (Array.isArray(value) ? value : [value]).some((one) => typed(one, by))));
  // type Ctx = LoaderContext & { user: User }, interface Ctx extends LoaderContext {}: unless it says a can of its own
  const ownsOne = (members: unknown) => (members as Node[]).some((one) => QUESTIONS.has(nameOf(one.key)));
  const isContext = (type: unknown): boolean => {
    if (!isNode(type)) return false;
    if (type.type === "TSParenthesizedType") return isContext(type.typeAnnotation);
    if (type.type === "TSIntersectionType") return (type.types as Node[]).some(isContext) && !(type.types as Node[]).some((one) => one.type === "TSTypeLiteral" && ownsOne(one.members));
    if (type.type !== "TSTypeReference" && type.type !== "TSInterfaceHeritage") return false;
    let name = (type.typeName ?? type.expression) as Node;
    if (SAME.has(nameOf(name))) return isContext(((type.typeArguments as Node | undefined)?.params as Node[] | undefined)?.[0]);
    while (name.type === "TSQualifiedName" || name.type === "MemberExpression") name = (name.left ?? name.object) as Node;
    return contexts.has(meaning(name)!);
  };
  for (let more = contexts.size > 0; more; ) {
    more = false;
    for (const node of nodes) {
      const made =
        node.type === "TSTypeAliasDeclaration" ? isContext(node.typeAnnotation) : node.type === "TSInterfaceDeclaration" && ((node.extends as Node[]) ?? []).some(isContext) && !ownsOne((node.body as Node).body);
      if (made && !contexts.has(node.id as Node)) more = !!contexts.add(node.id as Node);
    }
  }
  // const admin: Guard = ..., { ... } satisfies Actions
  const madeAs = (value: unknown) => {
    handed(value);
    for (const one of membersOf(value)) handed(one.value);
  };
  for (const node of nodes) {
    if (FUNCTIONS.has(node.type)) {
      for (const param of node.params as Node[]) {
        const said = param.typeAnnotation ?? (param.type === "AssignmentPattern" ? (param.left as Node).typeAnnotation : undefined);
        if (!contexts.size || !typed(said, contexts)) continue;
        given.add(node);
        takes(param);
      }
    } else if (makers.size && node.type === "VariableDeclarator") {
      if (typed((node.id as Node).typeAnnotation, makers)) madeAs(node.init);
    } else if (makers.size && (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression")) {
      if (typed(node.typeAnnotation, makers)) madeAs(node.expression);
    } else if (node.type === "CallExpression") {
      const callee = bare(node.callee);
      const by = callee?.type === "Identifier" ? hands.get(meaning(callee)!) : undefined;
      const passed = node.arguments as Node[];
      if (by === "keep") handed(passed[2], 1);
      else if (by === "route") for (const one of membersOf(passed[1])) if (nameOf(one.key) === "handler") handed(one.value);
    }
  }
  const has = (value: unknown): boolean => {
    const node = bare(value);
    if (node?.type === "Identifier") return spaces.has(meaning(node)!);
    const callee = node?.type === "CallExpression" ? bare(node.callee) : undefined;
    if (callee?.type === "Identifier") return hands.get(meaning(callee)!) === "usePermissions";
    return callee?.type === "MemberExpression" && nameOf(callee.property) === "usePermissions" && has(callee.object);
  };
  const asked = (value: unknown): string => {
    const node = bare(value);
    if (node?.type === "Identifier") return asks.get(meaning(node)!) ?? "";
    if (node?.type === "MemberExpression" && has(node.object)) return nameOf(node.property);
    return "";
  };

  const found = new Map<number, PermissionMistake>();
  const imported = new Map<number, PermissionMistake>();
  const place = (at: Node, said: string): PermissionMistake => {
    const before = source.slice(0, at.start).split("\n");
    return { file, line: before.length, column: before.at(-1)!.length + 1, said };
  };
  const say = (at: Node, said: string) => {
    if (!found.has(at.start)) found.set(at.start, place(at, said));
  };
  let newNames = false;
  const stands = (id: unknown, name: string) => {
    if (isNode(id) && id.type === "Identifier" && !asks.has(id)) {
      asks.set(id, name);
      newNames = true;
    }
  };

  // invariant(...), assert(...), assert.ok(...): those of the packages, and no function of the app's by that name
  const isAssert = (callee: unknown): boolean => {
    const node = bare(callee);
    if (node?.type === "MemberExpression") return ["ok", "strict"].includes(nameOf(node.property)) && isAssert(node.object);
    return node?.type === "Identifier" && asserts.has(meaning(node)!);
  };

  // what .then() is given: a function that uses its argument, or one written elsewhere
  const hears = (told: Node | undefined): boolean => {
    if (!told || !FUNCTIONS.has(told.type)) return told?.type === "MemberExpression" || (told?.type === "Identifier" && nameOf(told) !== "undefined");
    const first = (told.params as Node[])[0];
    return !!first && (first.type !== "Identifier" || read(first).length > 0);
  };

  // what that function gives back, or throws, which goes to nobody where nobody waits for the .then():
  // (no) => { if (no) return no }, and what stands after it is done all the same
  const gives = (told: Node, kind: "ReturnStatement" | "ThrowStatement"): boolean => {
    const within = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(within);
      if (!isNode(node) || FUNCTIONS.has(node.type)) return false;
      return (node.type === kind && !!node.argument) || Object.values(node).some(within);
    };
    if (!FUNCTIONS.has(told.type)) return false;
    const body = told.body as Node;
    return body.type === "BlockStatement" ? within(body.body) : kind === "ReturnStatement" && ["Identifier", "Literal", "UnaryExpression"].includes(bare(body)!.type);
  };

  type State = { call: Node; name: string; text: string; waited: boolean; list: boolean };
  // whether what a node answers is waited for, by what stands around it
  const judge = (from: Node, state: State): void => {
    const { call, name, text } = state;
    let { waited, list } = state;
    const truthy = `${text} is a promise here, and a promise is always truthy: write await ${text}`;
    const aList = `${text} ${name === "canEach" ? "answers a list, one yes or no for each id," : "is one of a list of answers here,"} and a list is always truthy: read its places${name === "canEach" ? ", or ask can() about one" : ", const [a, b] = await Promise.all([...])"}`;
    // by the first .then() of the chain: whether what it calls is given the answer and reads it
    let told: boolean | null = null;
    let lost = false;
    let thrown = false;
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
        const [then, no] = chained.arguments as Node[];
        if (thrown && (nameOf(node.property) === "catch" ? then : nameOf(node.property) === "then" && no)) thrown = false;
        if (told === null && nameOf(node.property) === "then") {
          told = hears(then);
          lost = !!then && gives(then, "ReturnStatement");
          thrown = !!then && gives(then, "ThrowStatement");
        }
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
        if (!waited && (node.arguments as Node[])[0] === at && isAssert(node.callee)) return say(from, truthy);
        return;
      }
      if (node.type === "VariableDeclarator" && is("init")) {
        if (!isNode(node.id) || node.id.type !== "Identifier") return waited ? undefined : say(from, truthy);
        const uses = read(node.id);
        if (!uses.length) return say(from, unread(name, text));
        for (const use of uses) judge(use, { ...state, text: waited || list ? text : `${nameOf(node.id)}, which is ${text},`, waited, list });
        return;
      }
      if (node.type === "ExpressionStatement" || (node.type === "UnaryExpression" && node.operator === "void")) return (told && !lost && (waited || !thrown)) || from.type === "Identifier" ? undefined : say(from, unread(name, text));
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
      const root = callee.type === "MemberExpression" ? bare(callee.object) : callee;
      if (first === call && root?.type === "Identifier" && brought.has(meaning(root)!) && inside.some((fn) => given.has(fn))) imported.set(call.start, place(call, `${text} is the imported one, which has to find out whose request is running, and this function is handed its own: take ${name} from its argument`));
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
          else if (has(node.init) && !spaces.has(node.id)) newNames = !!spaces.add(node.id);
        } else if (node.id.type === "ObjectPattern" && has(node.init)) {
          for (const one of node.id.properties as Node[]) {
            if (one.type === "RestElement") {
              if (!spaces.has(one.argument as Node)) newNames = !!spaces.add(one.argument as Node);
            } else for (const name of namesIn(one.value)) stands(name, nameOf(one.key));
          }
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
  const inOrder = (all: Map<number, PermissionMistake>) => [...all.values()].sort((a, b) => a.line - b.line || a.column - b.column);
  return { mistakes: inOrder(found), imported: inOrder(imported) };
}

const SKIPPED = new Set(["node_modules", "public", "dist", ".git", ".borgo", "test", "tests", "e2e"]);

// what goes away between the listing and the reading - a scratch folder, a
// checkout under borgo dev - and what this user may not read are no source of
// the app: whatever does need one says so itself
const readable = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

function* sourcesOf(dir: string, at = ""): Generator<string> {
  for (const entry of readable(() => readdirSync(dir, { withFileTypes: true }), [])) {
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !(at === "" && SKIPPED.has(entry.name)) && entry.name !== "node_modules") yield* sourcesOf(join(dir, entry.name), `${at}${entry.name}/`);
    } else if ([".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"].includes(extname(entry.name)) && !/\.(d|test|spec)\.[a-z]+$/.test(entry.name)) yield at + entry.name;
  }
}

/** Every mistake in the app's own sources. */
export const appPermissionMistakes = async (root = process.cwd()): Promise<PermissionMistake[]> => (await appQuestions(root)).mistakes;

/** The lines the build refuses the app's own sources with, and to `warn` what it only says: each file is read once for all of them. */
export async function appSourceRefusals(root = process.cwd(), warn: (line: string) => void = () => {}): Promise<string[]> {
  const { mistakes, hooks, themes } = await appQuestions(root);
  for (const one of themes) warn(themeLine(one));
  const said = (why: string, lines: string[]) => (lines.length ? [`${why}:\n${lines.map((line) => `    ${line}`).join("\n")}`] : []);
  return [...said("a permission is asked and its answer is not used", mistakes.map(mistakeLine)), ...said("useApi() is called where it cannot be said whose page it is", hooks.map((m) => `${m.file}:${m.line}:${m.column} ${m.said} [BORGO_E4217]`))];
}

/** What readQuestions says of the app's own sources. Nothing is parsed in an app where nothing asks. */
export async function appQuestions(root = process.cwd()): Promise<ReturnType<typeof readQuestions> & { hooks: HookMistake[]; themes: HookMistake[] }> {
  const said: Awaited<ReturnType<typeof appQuestions>> = { mistakes: [], imported: [], hooks: [], themes: [] };
  const asking: Array<{ file: string; source: string }> = [];
  if (!existsSync(join(root, "pages"))) return said;
  const themed = existsSync(join(root, "theme.ts"));
  for (const file of sourcesOf(root)) {
    const source = readable(() => readFileSync(join(root, file), "utf8"), "");
    if (mayAsk(file, source) || mayHook(source) || (!themed && mayTheme(source))) asking.push({ file, source });
  }
  if (!asking.length) return said;
  const { parseSync } = (await import("oxc-parser")) as unknown as { parseSync: ParseSync };
  for (const { file, source } of asking) {
    const one = readQuestions(file, source, parseSync);
    said.mistakes.push(...one.mistakes);
    said.imported.push(...one.imported);
    said.hooks.push(...hookMistakes(file, source, parseSync));
    if (!themed) said.themes.push(...themeUses(file, source, parseSync));
  }
  return said;
}

export const themeLine = (one: HookMistake): string => `${one.file}:${one.line}:${one.column} ${one.said}`;
export const mistakeLine = (m: PermissionMistake): string => `${m.file}:${m.line}:${m.column} ${m.said} [BORGO_E4158]`;
