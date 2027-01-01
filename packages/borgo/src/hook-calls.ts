// useApi() where it would give another visitor's client, or nobody's: refused
// by the build and by borgo check (BORGO_E4217). In batch.then(() => useApi())
// the function is run by whoever settles the batch, and in the drawing of
// another visitor's component it answers with that one's client; React sees a
// hook of that component, so nothing can tell when it runs. After an await no
// component is being drawn, and it throws.
//
// Found by what it is called here: the import, under any name, and the
// namespace. A mistake is one in a function that is itself an argument of a
// call, and one that an await of the same function comes before on its way.
//
// A function handed to a call may be a component, and that is no mistake:
// observer(() => ...), memo, keep(). So nothing is said of a call that makes
// something where the module loads, of the wrappers known by name, of a method
// of a list, which is done before it returns, and of a function that draws, is
// named as a component or a hook, or takes props apart - unless what it is
// handed to runs it later for certain: a then, a timer, a new Promise.
//
// Not seen: a function of another file that calls the hook for a callback, one
// kept in a variable or an object and handed on, a hook under another name,
// and an await in a loop that comes after it.
type Node = { type: string; start: number; end: number; [key: string]: unknown };
type ParseSync = (filename: string, source: string) => { program: Node; errors: unknown[] };
export type HookMistake = { file: string; line: number; column: number; said: string };

export const mayHook = (source: string): boolean => source.includes("useApi") && source.includes("borgo-framework");
const THEMED = /^(?:useTheme|ThemeToggle)$/;
export const mayTheme = (source: string): boolean => /\b(?:useTheme|ThemeToggle)\b/.test(source) && source.includes("borgo-framework");

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const nameOf = (node: unknown): string => (isNode(node) ? String(node.name ?? node.value ?? "") : "");
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const SAME = new Set(["ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion", "ChainExpression"]);
const LATER = new Set(["then", "catch", "finally", "setTimeout", "setInterval", "setImmediate", "queueMicrotask", "nextTick"]);
const WRAPS = new Set(["memo", "forwardRef", "lazy", "cache", "keep", "live"]);
// over before they return, in the component that calls them: against the rules of hooks, and answered right
const AT_ONCE = new Set(["map", "flatMap", "forEach", "filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex", "reduce", "reduceRight", "sort", "toSorted", "from", "useMemo", "useState", "useReducer"]);
const EXITS = new Set(["ReturnStatement", "ThrowStatement", "BreakStatement", "ContinueStatement"]);

const parts = (node: Node): Node[] => Object.entries(node).flatMap(([key, value]) => (key === "parent" ? [] : (Array.isArray(value) ? value : [value]).filter(isNode)));

/** Whether nothing goes on after it. */
function exits(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(exits);
  if (!isNode(node)) return false;
  if (EXITS.has(node.type)) return true;
  if (node.type === "BlockStatement") return exits(node.body);
  if (node.type === "SwitchCase") return exits(node.consequent);
  if (node.type === "IfStatement") return exits(node.consequent) && exits(node.alternate);
  if (node.type === "TryStatement") return exits(node.finalizer) || (exits(node.block) && (!node.handler || exits((node.handler as Node).body)));
  if (node.type === "SwitchStatement") {
    const cases = node.cases as Node[];
    return cases.some((one) => !one.test) && cases.every((one, i) => exits(one.consequent) || (!(one.consequent as Node[]).length && i < cases.length - 1));
  }
  return false;
}

/**
 * Where a source asks for the theme, for an app with no theme.ts, in which useTheme() throws and so does what draws
 * with it: the first use of each of the two in the file. docs/theme.md promises the throw; a build says it first.
 */
export function themeUses(file: string, source: string, parse: ParseSync): HookMistake[] {
  if (!mayTheme(source)) return [];
  const { program } = parse(file, source);
  // what each is called here
  const names = new Map<string, string>();
  const spaces = new Set<string>();
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration" || nameOf(node.source) !== "borgo-framework" || node.importKind === "type") continue;
    for (const one of (node.specifiers as Node[]) ?? []) {
      if (one.type === "ImportNamespaceSpecifier") spaces.add(nameOf(one.local));
      else if (one.type === "ImportSpecifier" && one.importKind !== "type" && THEMED.test(nameOf(one.imported))) names.set(nameOf(one.local), nameOf(one.imported));
    }
  }
  const asked = (used: unknown): string | undefined => {
    if (!isNode(used)) return undefined;
    if (used.type !== "MemberExpression" && used.type !== "JSXMemberExpression") return names.get(nameOf(used));
    return spaces.has(nameOf(used.object)) && THEMED.test(nameOf(used.property)) ? nameOf(used.property) : undefined;
  };
  const found = new Map<string, HookMistake>();
  const visit = (node: Node) => {
    const name = node.type === "CallExpression" ? asked(node.callee) : node.type === "JSXOpeningElement" ? asked(node.name) : undefined;
    if (name && !found.has(name)) {
      const above = source.slice(0, node.start).split("\n");
      found.set(name, { file, line: above.length, column: above.at(-1)!.length + 1, said: `${name === "useTheme" ? "calls useTheme()" : "draws <ThemeToggle />"}, and this app has no theme.ts: it throws, and a page that draws it answers 500 - write theme.ts at the app root, export const theme = defineTheme({ default: "system" })` });
    }
    parts(node).forEach(visit);
  };
  if (names.size || spaces.size) visit(program);
  return [...found.values()];
}

export function hookMistakes(file: string, source: string, parse: ParseSync): HookMistake[] {
  if (!mayHook(source)) return [];
  const { program } = parse(file, source);
  const parents = new Map<Node, Node>();
  const nodes: Node[] = [];
  const visit = (node: Node) => {
    nodes.push(node);
    for (const one of parts(node)) {
      parents.set(one, node);
      visit(one);
    }
  };
  visit(program);
  const up = (node: Node): Node | undefined => parents.get(node);

  const hooks = new Set<string>();
  const spaces = new Set<string>();
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration" || nameOf(node.source) !== "borgo-framework") continue;
    for (const one of (node.specifiers as Node[]) ?? []) {
      if (one.type === "ImportNamespaceSpecifier") spaces.add(nameOf(one.local));
      else if (one.type === "ImportSpecifier" && nameOf(one.imported) === "useApi") hooks.add(nameOf(one.local));
    }
  }
  const isHook = (callee: Node): boolean =>
    callee.type === "Identifier" ? hooks.has(nameOf(callee)) : callee.type === "MemberExpression" && nameOf(callee.property) === "useApi" && spaces.has(nameOf(callee.object));

  const within = (fn: Node, wanted: (node: Node) => boolean): boolean => parts(fn).some((one) => wanted(one) || (!FUNCTIONS.has(one.type) && within(one, wanted)));
  const around = (node: Node): Node | undefined => {
    let at = up(node);
    while (at && !FUNCTIONS.has(at.type)) at = up(at);
    return at;
  };

  /** What a function is handed to, where that is no wrapper of a component. */
  const calledBack = (fn: Node): string | null => {
    let out = fn;
    while (SAME.has(up(out)?.type ?? "")) out = up(out)!;
    const call = up(out);
    if (!call || !["CallExpression", "NewExpression"].includes(call.type) || !(call.arguments as Node[]).includes(out)) return null;
    let callee = call.callee as Node;
    while (SAME.has(callee.type)) callee = callee.expression as Node;
    const member = callee.type === "MemberExpression";
    const name = nameOf(member ? callee.property : callee);
    const said = call.type === "NewExpression" ? `new ${name}()` : `${member ? "." : ""}${name || "a call"}${name ? "()" : ""}`;
    if (call.type === "NewExpression" ? name === "Promise" : LATER.has(name)) return said;
    if (!around(call) || WRAPS.has(name) || AT_ONCE.has(name)) return null;
    if (/^([A-Z]|use[A-Z])/.test(nameOf(fn.id)) || (fn.params as Node[])[0]?.type === "ObjectPattern") return null;
    return (fn.body as Node).type.startsWith("JSX") || within(fn, (one) => one.type.startsWith("JSX")) ? null : said;
  };

  /** Whether that await, of the same function, is on a way that goes on to the call. */
  const before = (wait: Node, call: Node): boolean => {
    if (wait.end > call.start) return false;
    for (let at = wait; ; at = up(at)!) {
      const over = up(at)!;
      // where the two ways part: an await on one side is not before a call on the other
      if (exits(at)) return false;
      if (over.start <= call.start && over.end >= call.end) return !["IfStatement", "ConditionalExpression"].includes(over.type) || over.test === at;
    }
  };

  const found: HookMistake[] = [];
  for (const node of nodes) {
    if (node.type !== "CallExpression" || !isHook(node.callee as Node)) continue;
    const fn = around(node);
    if (!fn) continue;
    // a name of this file's own, in front of the import
    const hidden = (at: Node | undefined): boolean => !!at && (within(at, (one) => (one.type === "VariableDeclarator" && hooks.has(nameOf(one.id))) || (one.type === "FunctionDeclaration" && hooks.has(nameOf(one.id)))) || (at.params as Node[]).some((one) => hooks.has(nameOf(one))) || hidden(around(at)));
    if ((node.callee as Node).type === "Identifier" && hidden(fn)) continue;
    const say = (said: string) => {
      const above = source.slice(0, node.start).split("\n");
      found.push({ file, line: above.length, column: above.at(-1)!.length + 1, said });
    };
    const by = calledBack(fn);
    if (by) say(`useApi() is called in a function that is handed to ${by}, and answers as the visitor of whoever runs it: const api = useApi() at the top of the component, and use api in there`);
    else if (within(fn, (one) => (one.type === "AwaitExpression" || (one.type === "ForOfStatement" && one.await === true)) && before(one, node))) say(`useApi() is called after an await, where no component is being drawn: const api = useApi() at the top of the component, before the first await`);
  }
  return found;
}
