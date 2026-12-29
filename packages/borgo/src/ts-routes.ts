// The build's side of the routes written in TypeScript (route.ts): the files
// of api/*.ts read, never run; what borgogen mounts them from; the table the
// render service runs them from; and what a browser's bundle has in their
// place. An app whose api/ declares none is left as it was by all of it.
import type { BunPlugin } from "bun";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { someSource } from "./app-sources";
import { sameFile } from "./client-entries";
import { field, isShape, MAX_BODY, routeLine, SERVER_MARK, shape, type Declared, type Shape } from "./route";
import type { Rule, Rules } from "./rules";

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type ParseSync = (filename: string, source: string) => { program: Node; errors: { message: string }[] };

const MODULE = "borgo-framework/server";
const SERVER_ONLY = join(import.meta.dir, "route.ts");
// whether a source names the module, however the letters are written
const speaksOf = (source: string) =>
  source.includes(MODULE) ||
  (source.includes("\\") &&
    source.replace(/\\(?:u\{0*([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|\r?\n|([^]))/gi, (_, a, b, c, d) => d ?? (a || b || c ? String.fromCharCode(parseInt(a || b || c, 16)) : "")).includes(MODULE));
const isSource = (name: string) => /\.ts$/.test(name) && !/\.(?:d|test|spec)\.ts$/.test(name);

/** One route as borgogen reads it from .borgo/ts-routes.json (cmd/borgogen/tsroutes.go). */
export type TsRoute = {
  pattern: string;
  name: string;
  file: string;
  line: number;
  doc?: string;
  // what the front is built with, and what the render service looks up
  declared: string;
  rules?: Rules;
  // the body as TypeScript, for the readers of api-routes.json
  request?: string;
  maxBody?: number;
  session?: boolean;
  limit?: string;
  by?: string;
  store?: string;
  permit?: string;
  on?: string;
};

const TEXTS = ["limit", "by", "store", "permit", "on"] as const;
const OPTIONS = new Set(["input", "session", "maxBody", "handler", ...TEXTS]);
const METHOD = /^(GET|POST|PUT|PATCH|DELETE) (\/api\/\S*)$/;

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const nameOf = (node: unknown): string => (isNode(node) ? String(node.name ?? node.value ?? "") : "");
const bare = (node: unknown): Node => {
  let at = node as Node;
  while (["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"].includes(at?.type)) at = at.expression as Node;
  return at;
};

// One way to take the module's words, so that what the reader reads is what is
// there: import { route, shape } from "borgo-framework/server", and route in a
// file directly in api/ alone. Every other would be a route that nobody mounts.
function takenPlainly(program: Node, inApi: boolean, refuse: (at: Node, said: string) => never): void {
  const plain = `write import { ${inApi ? "route, shape, field" : "refuse"} } from "${MODULE}"`;
  const named = (node: unknown) => isNode(node) && (node.value === MODULE || (node.type === "TemplateLiteral" && ((node.quasis as Node[])[0]!.value as { cooked: string }).cooked === MODULE));
  const sources = new Set<unknown>();
  const visit = (node: Node) => {
    sources.add(node.source);
    const types = node.importKind === "type" || node.exportKind === "type" || node.type === "TSImportType";
    if (named(node.source) && !types) {
      if (node.type !== "ImportDeclaration") refuse(node, `${MODULE} is imported by name, and not handed on or asked for as the code runs: ${plain}`);
      for (const one of node.specifiers as Node[]) {
        if (one.importKind === "type") continue;
        if (one.type !== "ImportSpecifier" || nameOf(one.imported) !== nameOf(one.local)) refuse(one, `the words of ${MODULE} are taken by their own names: ${plain}`);
        if (!inApi && nameOf(one.imported) === "route") refuse(one, "a route is declared at the top of a .ts file directly in api/, and one written anywhere else is served by nobody");
      }
    }
    if ((node.type === "CallExpression" && (node.arguments as Node[]).some(named) && /require|import|resolve/i.test(nameOf(node.callee) + nameOf((node.callee as Node).property))) || (node.type === "TSExternalModuleReference" && named(node.expression)))
      refuse(node, `${MODULE} is imported by name, and not required: ${plain}`);
    // in api/, the name as a text is somebody's way to ask for it as the code runs
    if (inApi && named(node) && !sources.has(node)) refuse(node, `${MODULE} is written in an import and nowhere else here: ${plain}`);
    for (const value of Object.values(node)) for (const one of Array.isArray(value) ? value : [value]) if (isNode(one)) visit(one);
  };
  visit(program);
}

/** The routes one file of api/ declares, or an error that names the line. */
export function readRoutes(file: string, source: string, parse: ParseSync): TsRoute[] {
  const { program, errors } = parse(file, source);
  const refuse = (at: Node, said: string): never => {
    throw new Error(`${file}:${source.slice(0, at.start).split("\n").length}: ${said} [BORGO_E7017]`);
  };
  if (errors.length) refuse(program, `it does not parse: ${errors[0]!.message}`);
  takenPlainly(program, true, refuse);

  const body = program.body as Node[];
  const words = new Set<string>();
  const consts = new Map<string, Node>();
  for (const node of body) {
    if (node.type === "ImportDeclaration" && nameOf(node.source) === MODULE)
      for (const one of node.specifiers as Node[]) words.add(nameOf(one.local));
    const declaration = node.type === "ExportNamedDeclaration" ? (node.declaration as Node | null) : node;
    if (declaration?.type === "VariableDeclaration" && declaration.kind === "const")
      for (const one of declaration.declarations as Node[]) if (nameOf(one.id) && isNode(one.init)) consts.set(nameOf(one.id), one.init);
  }
  if (!words.has("route")) return [];

  // what a declaration may say: literals, and shape and field, which are run
  // here on them - the very functions the app's module runs when it is loaded
  const valueOf = (written: unknown, depth = 0): unknown => {
    const node = bare(written);
    const called = node.type === "CallExpression" ? bare(node.callee) : node;
    if (depth > 64) refuse(node, "this goes round in a circle");
    switch (node.type) {
      case "Literal":
        if (!node.regex && !node.bigint) return node.value;
        break;
      case "TemplateLiteral":
        if (!(node.expressions as Node[]).length) return ((node.quasis as Node[])[0]!.value as { cooked: string }).cooked;
        break;
      case "UnaryExpression":
        if (node.operator === "-" && bare(node.argument).type === "Literal") return -(valueOf(node.argument) as number);
        break;
      case "Identifier":
        if (consts.has(nameOf(node))) return valueOf(consts.get(nameOf(node)), depth + 1);
        break;
      case "ArrayExpression":
        if ((node.elements as unknown[]).every((one) => isNode(one) && one.type !== "SpreadElement")) return (node.elements as Node[]).map((one) => valueOf(one, depth + 1));
        break;
      case "ObjectExpression":
        return Object.fromEntries(membersOf(node).map(([name, value]) => [name, valueOf(value, depth + 1)]));
      case "CallExpression": {
        const given = () => (node.arguments as Node[]).map((one) => valueOf(one, depth + 1));
        const own = called.type === "MemberExpression" && !called.computed && nameOf(called.object) === "field" ? nameOf(called.property) : "";
        try {
          if (words.has("shape") && called.type === "Identifier" && nameOf(called) === "shape") return shape(...(given() as [never]));
          if (words.has("field") && own && Object.hasOwn(field, own)) return (field as unknown as Record<string, (...args: unknown[]) => unknown>)[own]!(...given());
        } catch (error) {
          if (/\[BORGO_E7017\]$/.test((error as Error).message)) throw error;
          refuse(node, `${source.slice(called.start, called.end)}: ${(error as Error).message}`);
        }
      }
    }
    return refuse(node, "a route is read and not run: its pattern, its shape and its guards are written out - texts, numbers, true and false, shape() and field - and only the handler is code");
  };
  const membersOf = (node: Node): [string, Node][] => {
    const seen = new Set<string>();
    return (node.properties as Node[]).map((one) => {
      const name = nameOf(one.key);
      if (one.type !== "Property" || one.computed || one.kind !== "init") refuse(one, "each is written by its name here: no ...spread, no [computed] name, no getter");
      if (name === "__proto__" || seen.has(name)) refuse(one, name === "__proto__" ? "__proto__ is no name for a field" : `${name} is written twice`);
      seen.add(name);
      return [name, one.value as Node];
    });
  };

  const routes: TsRoute[] = [];
  const declaring = new Set<Node>();
  for (const node of body) {
    if (node.type === "ExportAllDeclaration" || node.type === "ExportDefaultDeclaration") {
      if (node.exportKind !== "type") refuse(node, "a file of routes exports its routes and types, and nothing else: what others share belongs in lib/");
      continue;
    }
    if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") continue;
    const declaration = node.declaration as Node | null;
    if (declaration?.type.startsWith("TS") && declaration.type !== "TSEnumDeclaration" && declaration.type !== "TSModuleDeclaration") continue;
    const all = declaration?.type === "VariableDeclaration" && declaration.kind === "const" ? (declaration.declarations as Node[]) : [];
    if (!all.length) refuse(node, "a file of routes exports its routes and types, and nothing else: export const name = route(...). What others share belongs in lib/");
    for (const one of all) {
      const call = isNode(one.init) ? one.init : one;
      if (one.id && (one.id as Node).type !== "Identifier") refuse(one, "a route is exported by a name of its own");
      if (call.type !== "CallExpression" || nameOf(call.callee) !== "route") refuse(one, `${nameOf(one.id)} is exported from a file of routes and is not one: export const name = route(...). What others share belongs in lib/`);
      declaring.add(call.callee as Node);
      const [first, second, ...more] = call.arguments as Node[];
      if (!first || !second || more.length || bare(second).type !== "ObjectExpression") refuse(call, 'route takes a pattern and what it declares, written there: route("POST /api/notes", { ..., handler })');
      const pattern = valueOf(first);
      const matched = typeof pattern === "string" ? METHOD.exec(pattern) : null;
      if (!matched) refuse(first!, `${JSON.stringify(pattern)} is no pattern of a route: "METHOD /api/path", with GET, POST, PUT, PATCH or DELETE`);
      const members = new Map(membersOf(bare(second)));
      const options: Record<string, unknown> = {};
      for (const [name, value] of members) {
        if (!OPTIONS.has(name)) refuse(value, `${name} is not something a route declares: ${[...OPTIONS].join(", ")}`);
        if (name !== "handler") options[name] = valueOf(value);
        if (TEXTS.includes(name as never) && (typeof options[name] !== "string" || !/^[^\s=]+$/.test(options[name] as string))) refuse(value, `${name} is a text with no spaces in it`);
      }
      if (!members.has("handler")) refuse(call, "a route has a handler");
      if (options.session !== undefined && options.session !== "required") refuse(members.get("session")!, 'session is "required", or is left out');
      const input = options.input as Shape<unknown> | undefined;
      if (input !== undefined && !isShape(input)) refuse(members.get("input")!, "input is a shape({ ... })");
      if (input && matched![1] === "GET") refuse(members.get("input")!, "a GET has no body: an id goes in the path");
      const maxBody = options.maxBody as number | undefined;
      if (maxBody !== undefined && (!input || !Number.isInteger(maxBody) || maxBody < 1 || maxBody > 8 << 20)) refuse(members.get("maxBody")!, "maxBody is the largest input in bytes, a whole number up to 8 MiB");
      const comment = (source.slice(0, node.start).match(/\/\*\*((?:(?!\*\/)[^])*)\*\/\s*$/)?.[1] ?? "").replace(/^\s*\* ?/gm, "").trim();
      routes.push({
        pattern: pattern as string,
        name: nameOf(one.id),
        file,
        line: source.slice(0, one.start).split("\n").length,
        ...(comment ? { doc: comment } : {}),
        declared: routeLine(pattern as string, options as Partial<Declared["options"]>),
        ...(input ? { rules: input.rules, request: typeOf(input.rules), maxBody: maxBody ?? MAX_BODY } : {}),
        ...(options.session ? { session: true } : {}),
        ...Object.fromEntries(TEXTS.filter((name) => options[name] !== undefined).map((name) => [name, options[name]])),
      });
    }
  }

  // route anywhere else - in a function, in a list, under another name - is a
  // route nobody mounts, or one made while a request is answered
  const visit = (node: Node, parent?: Node) => {
    const named = parent && !parent.computed && (parent.property === node || parent.key === node);
    if (node.type === "Identifier" && node.name === "route" && !declaring.has(node) && !named && parent?.type !== "ImportSpecifier")
      refuse(node, "route() is called at the top of the file, as export const name = route(...), and nowhere else: what a route needs from a page is sent as input");
    for (const [key, value] of Object.entries(node)) if (key !== "parent") for (const one of Array.isArray(value) ? value : [value]) if (isNode(one)) visit(one, node);
  };
  visit(program);
  return routes;
}

// the type of a body, as borgogen writes one
function typeOf(rules: Rules): string {
  const one = (rule: Rule): string => {
    if (rule.oneof) return rule.oneof.map((text) => JSON.stringify(text)).join(" | ");
    if (rule.kind === "object") return typeOf(rule.fields!);
    if (rule.kind === "objects") return `Array<${typeOf(rule.fields!)}>`;
    if (rule.kind === "list") return `Array<${one({ kind: rule.of! })}>`;
    return rule.kind === "text" ? "string" : rule.kind === "bool" ? "boolean" : "number";
  };
  return `{ ${Object.entries(rules).map(([name, rule]) => `${JSON.stringify(name)}${rule.optional && !rule.required ? "?" : ""}: ${one(rule)}`).join("; ")} }`;
}

const names = (root: string) => (existsSync(join(root, "api")) ? readdirSync(join(root, "api")).filter(isSource).sort() : []);

/** Every route api/*.ts declares. Nothing is parsed in an app that names the module nowhere. */
export async function appRoutes(root = process.cwd()): Promise<TsRoute[]> {
  const own = names(root).map((name) => `api/${name}`);
  // the same files by their own address, where api/ is a link to another folder of the app
  const linked = own.length ? relative(realpathSync.native(root), realpathSync.native(join(root, "api"))).replaceAll("\\", "/") : "";
  const ours = new Set([...own, ...names(root).map((name) => `${linked}/${name}`)]);
  const files = own.map((file) => ({ file, source: readFileSync(join(root, file), "utf8") })).filter(({ source }) => speaksOf(source));
  const others: typeof files = [];
  someSource(root, (source, path) => {
    const file = path.slice(root.length + 1);
    if (!ours.has(file) && speaksOf(source)) others.push({ file, source });
    return false;
  });
  if (!files.length && !others.length) return [];
  const { parseSync } = (await import("oxc-parser")) as unknown as { parseSync: ParseSync };
  for (const { file, source } of others) {
    const { program, errors } = parseSync(file, source);
    // one that does not parse is the bundler's to say
    if (!errors.length)
      takenPlainly(program, false, (at, said) => {
        throw new Error(`${file}:${source.slice(0, at.start).split("\n").length}: ${said} [BORGO_E7017]`);
      });
  }
  return files.flatMap(({ file, source }) => readRoutes(file, source, parseSync));
}

/** Writes what borgogen and the render service read, or takes away what a route that is gone has left. */
export async function writeRoutes(root = process.cwd()): Promise<void> {
  const routes = await appRoutes(root);
  const [list, table] = ["ts-routes.json", "ts-routes.gen.ts"].map((name) => join(root, ".borgo", name)) as [string, string];
  if (!routes.length) return [list, table].forEach((path) => rmSync(path, { force: true }));
  const by = new Map<string, TsRoute[]>();
  for (const one of routes) by.set(one.file, [...(by.get(one.file) ?? []), one]);
  const files = [...by];
  const write = (path: string, text: string) => {
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  };
  mkdirSync(join(root, ".borgo"), { recursive: true });
  write(list, JSON.stringify({ version: 1, routes }, null, 2) + "\n");
  write(
    table,
    [
      "// generated by borgo - do not edit",
      "//",
      "// The routes of api/*.ts, each by the line the front was built with: what the",
      "// render service runs, and all it runs (packages/borgo/src/route-serve.ts).",
      ...files.map(([file], i) => `import * as file${i} from ${JSON.stringify(`../${file.replace(/\.ts$/, "")}`)};`),
      "",
      "export const routes: [declared: string, route: unknown, rules?: unknown][] = [",
      ...files.flatMap(([, all], i) => all.map((one) => `  [${JSON.stringify(one.declared)}, file${i}.${one.name}${one.rules ? `, ${JSON.stringify(one.rules)}` : ""}],`)),
      "];",
      "",
    ].join("\n"),
  );
}

// What a browser is sent of api/: for a file of routes a call for each of
// them, for any other file nothing - the build stops, as it does at the module
// of route() itself, routes or none. By the file on disk, so through whatever
// imports it. And, whatever the way in, what comes out is searched: a bundle
// that holds a route() as the server runs it is no bundle.
export function serverRoutes(root = process.cwd()): BunPlugin[] {
  const list = join(root, ".borgo", "ts-routes.json");
  const routes = existsSync(list) ? (JSON.parse(readFileSync(list, "utf8")) as { routes: TsRoute[] }).routes : [];
  const api = join(root, "api");
  // api/ may be a link to a folder of another name, which is the one the bundler says
  const real = existsSync(api) ? realpathSync.native(api).replace(/[^\w]/g, "\\$&") : "";
  const filter = new RegExp(`[\\\\/]route\\.ts$${routes.length ? `|[\\\\/]api[\\\\/]|^${real}` : ""}`, "i");
  const refused = (path: string, why: string) => new Error(`${relative(root, path).replaceAll("\\", "/")} ${why} [BORGO_E4159]`);
  return [
    {
      name: "borgo-server-routes",
      setup(build) {
        build.onEnd(async (result) => {
          const held = await Promise.all(result.outputs.map(async (one) => /\.js$/.test(one.path) && (await one.text()).includes(SERVER_MARK) && basename(one.path)));
          const files = held.filter(Boolean);
          if (!files.length) return;
          (result as { success: boolean }).success = false;
          (result.logs as unknown[]).push(new Error(`${files.join(", ")} would hold a route of api/ as the server runs it, handler and all: code for the browser reaches ${MODULE} by a way the build cannot follow. Import the route itself, from its file in api/ [BORGO_E4159]`));
        });
        build.onLoad({ filter }, (args) => {
          if (sameFile(args.path, SERVER_ONLY)) throw new Error(`code for the browser imports ${MODULE}, where the routes of api/*.ts are declared: import the route itself, from its file in api/ [BORGO_E4159]`);
          if (!routes.length) return undefined;
          let dir = dirname(args.path);
          if (!sameFile(dir, api)) {
            while (dir !== dirname(dir) && !sameFile(dir, api)) dir = dirname(dir);
            if (dir === dirname(dir)) return undefined;
            throw refused(args.path, "is a file of the api, and is reached by code for the browser: what both share belongs in lib/");
          }
          const own = routes.filter((one) => one.file === `api/${basename(args.path)}`);
          if (!own.length) throw refused(args.path, "is a file of the api that declares no route, and is reached by code for the browser: what both share belongs in lib/");
          return {
            contents: `import { api } from "borgo-framework";\n${own.map((one) => `export const ${one.name} = ${one.rules ? `(body, options) => api(${JSON.stringify(one.pattern)}, { ...options, body })` : `(options) => api(${JSON.stringify(one.pattern)}, options)`};`).join("\n")}\n`,
            loader: "js",
          };
        });
      },
    },
  ];
}
