// The mistakes a type cannot catch in a question to borgo-framework/permissions,
// refused by the build and by borgo check (BORGO_E4158). can() answers a
// promise, and a promise is truthy: `if (!can("x")) return refused` lets
// everybody in, `.filter(() => can("x"))` keeps every row, and tsc says
// nothing of either.
//
// A question has to be awaited, returned, or be one of a list handed to
// Promise.all. It is found by what the import calls it, `import { can as may }`
// and `import * as permissions` too. Not seen: a function handed on or
// assigned (`const ask = can`), one exported again from another module, and
// whether whoever calls a function that returns a question awaits it.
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
const READ_AT_ONCE = new Set(["filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex", "sort", "toSorted", "forEach"]);
const LATER = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]);

/** The member a call is made of: "filter" of rows.filter(...) */
const methodOf = (call: Node): string => {
  const callee = call.callee;
  return isNode(callee) && callee.type === "MemberExpression" ? nameOf(callee.property) : "";
};

export function permissionMistakes(file: string, source: string, parse: ParseSync): PermissionMistake[] {
  if (!source.includes(MODULE)) return [];
  const { program } = parse(file, source);
  // what the module's names are called here, and the namespaces they are in
  const names = new Map<string, string>();
  const spaces = new Set<string>();
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration" || nameOf(node.source) !== MODULE) continue;
    for (const one of (node.specifiers as Node[]) ?? []) {
      if (one.type === "ImportNamespaceSpecifier") spaces.add(nameOf(one.local));
      else if (one.type === "ImportSpecifier") names.set(nameOf(one.local), nameOf(one.imported));
    }
  }
  const found: PermissionMistake[] = [];
  const say = (at: Node, said: string) => {
    const before = source.slice(0, at.start).split("\n");
    found.push({ file, line: before.length, column: before.at(-1)!.length + 1, said });
  };
  const asked = (call: Node): string => {
    const callee = call.callee;
    if (!isNode(callee)) return "";
    if (callee.type === "Identifier") return names.get(nameOf(callee)) ?? "";
    if (callee.type === "MemberExpression" && isNode(callee.object) && callee.object.type === "Identifier" && spaces.has(nameOf(callee.object))) return nameOf(callee.property);
    return "";
  };

  // whether what a node answers is waited for, by what stands around it
  const judge = (call: Node, name: string, up: Node[]) => {
    const text = `${name}(${JSON.stringify(nameOf((call.arguments as Node[])[0]))})`;
    if (!up.some((node) => FUNCTIONS.has(node.type))) {
      return say(call, `${text} is asked as the module loads, for whichever request loaded it first: ask inside the loader, the guard, the action or the component`);
    }
    let at = call;
    let waited = false;
    // where the answer is read, when nothing above it hands it on
    let read: Node | undefined;
    for (let i = up.length - 1; i >= 0; i--) {
      const node = up[i]!;
      const is = (key: string) => node[key] === at;
      if (HANDED_ON.has(node.type) || (node.type === "ConditionalExpression" && !is("test")) || (node.type === "LogicalExpression" && is("right")) || (node.type === "SequenceExpression" && (node.expressions as Node[]).at(-1) === at)) {
        at = node;
      } else if (node.type === "MemberExpression" && is("object") && !waited && ["then", "catch", "finally"].includes(nameOf(node.property)) && up[i - 1]?.type === "CallExpression" && up[i - 1]!.callee === node) {
        // the promise the chain makes stands where the first one did
        at = up[--i]!;
      } else if (node.type === "AwaitExpression") {
        waited = true;
        at = node;
      } else if (node.type === "ReturnStatement" || (node.type === "ArrowFunctionExpression" && is("body"))) {
        // out of the function: to a caller, or to a method that asks for a yes
        let f = i;
        while (!FUNCTIONS.has(up[f]!.type)) f--;
        const called = up[f - 1];
        if (called?.type !== "CallExpression" || !(called.arguments as Node[]).includes(up[f]!)) return;
        const method = methodOf(called);
        if (READ_AT_ONCE.has(method) && (!waited || up[f]!.async)) {
          return say(call, `${text} is the answer of a callback of .${method}(), which takes a promise for a yes: ask first - const may = await canEach(${JSON.stringify(nameOf((call.arguments as Node[])[0]))}, ids) - and .${method}() by the answers`);
        }
        if (LATER.has(nameOf(called.callee))) return say(call, `${text} answers ${nameOf(called.callee)}(), and nobody reads it`);
        if (method !== "map" && method !== "flatMap") return;
        // rows.map(() => can(...)) is a list of questions
        waited = false;
        at = called;
        i = f - 1;
      } else if (node.type === "ArrayExpression" || node.type === "SpreadElement") {
        at = node;
      } else if (node.type === "CallExpression" && (node.arguments as Node[]).includes(at) && !waited) {
        const callee = node.callee;
        if (isNode(callee) && callee.type === "MemberExpression" && nameOf(callee.object) === "Promise" && ["all", "allSettled", "race", "any"].includes(nameOf(callee.property))) {
          at = node;
        } else {
          read = node;
          break;
        }
      } else if (node.type === "ExpressionStatement" || (node.type === "UnaryExpression" && node.operator === "void")) {
        return say(call, `the answer of ${text} is not read, and nothing is refused: ${name === "denied" ? `const no = await ${text}; if (no) return no` : `if (!(await ${text})) ...`}`);
      } else {
        read = node;
        break;
      }
    }
    // canEach answers a list, and a list is truthy whatever is in it
    const asOne = read && (read.test === at || (read.type === "UnaryExpression" && read.operator === "!") || (read.type === "LogicalExpression" && read.left === at));
    if (waited && name === "canEach" && asOne) return say(call, `${text} answers a list, one yes or no for each id, and a list is always truthy: read its places, or ask can() about one`);
    if (!waited) say(call, `${text} is a promise here, and a promise is always truthy: write await ${text}`);
  };

  const walk = (node: Node, up: Node[]) => {
    if (node.type === "CallExpression") {
      const name = asked(node);
      if (QUESTIONS.has(name)) judge(node, name, up);
      else if (name === "requires") {
        const parent = up.at(-1);
        if (parent && ["ExpressionStatement", "AwaitExpression"].includes(parent.type)) say(node, `requires(...) makes a guard and asks nothing here: export const guard = requires(...), or const no = await denied(...); if (no) return no`);
      }
    }
    up.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      if (Array.isArray(value)) {
        for (const one of value) if (isNode(one)) walk(one, up);
      } else if (isNode(value)) walk(value, up);
    }
    up.pop();
  };
  walk(program, []);
  return found;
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
