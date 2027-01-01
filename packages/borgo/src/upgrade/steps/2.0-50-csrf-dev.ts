// The CSRF check is on under `borgo dev` since 2.0. BORGO_CSRF=1, which
// turned it on in 1.x, is taken out; a form with no <CsrfField /> and a
// fetch to /api that changes something are named for a person - both were
// already refused in production. A field drawn by a component of the form is a
// field: the component is looked for in the file and in those it imports.
import { posix } from "node:path";
import { stripJsonc } from "../../packages-types";
import { editScripts, eolOf, lineAt, scriptLine, type Finding, type Step, type UpgradeApp } from "../../upgrade";

const ASSIGNMENT = /(^|\s)BORGO_CSRF=1(?=\s|$)\s*/g;

type Node = { type: string; start: number; [key: string]: any };
type Parse = (file: string, text: string) => { program: Node; errors: unknown[] };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const nodesIn = (node: Node): Node[] => Object.values(node).flatMap((value) => (Array.isArray(value) ? value : [value]).filter(isNode));
const named = (node: any): string => String(node?.name ?? node?.value ?? "");

// what a module declares at its top, imports, and gives to others
type From = { request: string; name: string };
type Module = { program: Node; own: Map<string, Node>; imports: Map<string, From>; exports: Map<string, string | From | Node>; stars: string[] };
function moduleOf(program: Node): Module {
  const module: Module = { program, own: new Map(), imports: new Map(), exports: new Map(), stars: [] };
  const declare = (node: Node): string[] => {
    const all: [string, Node][] = node.type === "VariableDeclaration" ? node.declarations.filter((one: Node) => one.init).map((one: Node) => [named(one.id), one.init]) : node.id ? [[named(node.id), node]] : [];
    for (const [name, value] of all) module.own.set(name, value);
    return all.map(([name]) => name);
  };
  for (const node of program.body as Node[]) {
    const request = named(node.source);
    if (node.type === "ImportDeclaration") {
      for (const one of node.specifiers) if (one.type !== "ImportNamespaceSpecifier") module.imports.set(named(one.local), { request, name: one.type === "ImportDefaultSpecifier" ? "default" : named(one.imported) });
    } else if (node.type === "ExportAllDeclaration") module.stars.push(request);
    else if (node.type === "ExportDefaultDeclaration") module.exports.set("default", node.declaration.type === "Identifier" ? named(node.declaration) : (declare(node.declaration)[0] ?? node.declaration));
    else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration) for (const name of declare(node.declaration)) module.exports.set(name, name);
      for (const one of node.specifiers) module.exports.set(named(one.exported), request ? { request, name: named(one.local) } : named(one.local));
    } else declare(node);
  }
  return module;
}

// Whether a form of the app draws <CsrfField /> through its components. What
// cannot be read - a package's component, a file with a mistake in it - has
// none, and the form is named
function fieldsOf(app: UpgradeApp, parse: Parse) {
  let paths: Record<string, string[]> = {};
  try {
    paths = JSON.parse(stripJsonc(app.read("tsconfig.json") ?? "{}")).compilerOptions?.paths ?? {};
  } catch {}
  const modules = new Map<string, Module | null>();
  const read = (file: string): Module | null => {
    if (!modules.has(file)) {
      const text = app.read(file);
      const parsed = text === null ? null : parse(file, text);
      modules.set(file, parsed && !parsed.errors.length ? moduleOf(parsed.program) : null);
    }
    return modules.get(file)!;
  };
  const fileOf = (request: string, from: string): string | undefined => {
    const bases = request.startsWith(".") ? [posix.join(posix.dirname(from), request)] : [];
    for (const [pattern, places] of Object.entries(paths)) {
      const [before, after = ""] = pattern.split("*");
      if (pattern.includes("*") ? request.length >= before!.length + after.length && request.startsWith(before!) && request.endsWith(after) : request === pattern) for (const place of places) bases.push(posix.normalize(place.replace("*", request.slice(before!.length, request.length - after.length))));
    }
    return bases.flatMap((base) => ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"].map((end) => base + end)).find((file) => /\.[jt]sx?$/.test(file) && app.read(file) !== null);
  };
  // `seen`: components that draw each other end
  const within = (file: string, node: Node, seen: Set<string>): boolean => {
    if (node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier" && /^[A-Z]/.test(named(node.name)) && drawn(file, named(node.name), seen)) return true;
    return nodesIn(node).some((one) => !(one.type === "JSXElement" && named(one.openingElement.name) === "form") && within(file, one, seen));
  };
  const value = (file: string, node: Node, seen: Set<string>): boolean =>
    // memo(Plain): what it is given is what it draws
    within(file, node, seen) || (node.type === "CallExpression" && node.arguments.some((one: Node) => one.type === "Identifier" && drawn(file, named(one), seen)));
  const drawn = (file: string, name: string, seen: Set<string>): boolean => {
    const key = `${file} ${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const module = read(file);
    const from = module?.imports.get(name);
    if (from) return from.request === "borgo-framework" ? from.name === "CsrfField" : given(from, file, seen);
    const own = module?.own.get(name);
    return own !== undefined && value(file, own, seen);
  };
  const given = ({ request, name }: From, by: string, seen: Set<string>): boolean => {
    const file = fileOf(request, by);
    const key = `${file} gives ${name}`;
    if (file === undefined || seen.has(key)) return false;
    seen.add(key);
    const module = read(file);
    const is = module?.exports.get(name);
    if (is === undefined) return name !== "default" && (module?.stars ?? []).some((star) => given({ request: star, name }, file, seen));
    return typeof is === "string" ? drawn(file, is, seen) : isNode(is) ? value(file, is, seen) : given(is, file, seen);
  };
  return (file: string, at: number): boolean => {
    const find = (node: Node): Node | undefined => (node.type === "JSXElement" && node.start === at ? node : nodesIn(node).map(find).find(Boolean));
    const program = read(file)?.program;
    const form = program && find(program);
    return form !== undefined && within(file, form, new Set());
  };
}

// null where the parser could not be installed: every such form is named
async function parser(): Promise<Parse | null> {
  try {
    return ((await import("oxc-parser")) as unknown as { parseSync: Parse }).parseSync;
  } catch {
    return null;
  }
}

const step: Step = {
  id: "2.0/csrf-dev",
  from: "1.0.0",
  to: "2.0.0",
  title: "The CSRF check is on under borgo dev",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  async detect(app) {
    const found: Finding[] = [];
    let drawsField: ((file: string, at: number) => boolean) | undefined;
    const pkg = app.pkg();
    for (const [name, script] of Object.entries((pkg?.json.scripts ?? {}) as Record<string, unknown>)) {
      if (typeof script !== "string" || !/(^|\s)BORGO_CSRF=1(?=\s|$)/.test(script)) continue;
      found.push({
        file: "package.json",
        line: scriptLine(pkg!.text, name),
        manual: false,
        message: `script "${name}": remove BORGO_CSRF=1 (the check is on without it)`,
        data: { script: name },
      });
    }
    for (const file of app.files((name) => /^\.env[^/]*$/.test(name))) {
      const text = app.read(file) ?? "";
      text.split(/\r?\n/).forEach((line, i) => {
        if (/^\s*(export\s+)?BORGO_CSRF\s*=\s*["']?1["']?\s*$/.test(line)) {
          found.push({ file, line: i + 1, manual: false, message: "remove BORGO_CSRF=1 (the check is on without it)", data: { envLine: true } });
        }
      });
    }
    for (const file of app.files((name) => /^(pages|islands|lib)\/.*\.tsx$/.test(name))) {
      const text = app.read(file) ?? "";
      for (const form of text.matchAll(/<form\b[\s\S]*?<\/form>/g)) {
        const open = /^<form\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/.exec(form[0])?.[0] ?? form[0];
        if (!/method\s*=\s*\{?\s*["'`]post["'`]/i.test(open) || form[0].includes("<CsrfField")) continue;
        if (!drawsField) {
          const parse = await parser();
          drawsField = parse ? fieldsOf(app, parse) : () => false;
        }
        if (drawsField(file, form.index!)) continue;
        found.push({
          file,
          line: lineAt(text, form.index!),
          manual: true,
          message: 'this <form method="post"> has no <CsrfField />: put one inside it (import { CsrfField } from "borgo-framework"), or the post answers 403',
        });
      }
    }
    for (const file of app.files((name) => /^(pages|islands|lib|client)\/.*\.tsx?$/.test(name))) {
      const text = app.read(file) ?? "";
      for (const call of text.matchAll(/(?<![.\w])fetch\(\s*["'`]\/api[\s\S]{0,400}?\)/g)) {
        if (!/method\s*:\s*["'`](POST|PUT|PATCH|DELETE)["'`]/i.test(call[0])) continue;
        found.push({
          file,
          line: lineAt(text, call.index!),
          manual: true,
          message: "this fetch changes something on /api and carries no CSRF token: call apiFetch (from borgo-framework) in its place, same arguments",
        });
      }
    }
    return found;
  },
  apply(app, findings) {
    editScripts(app, findings, (script) => script.replace(ASSIGNMENT, "$1").trim());
    for (const file of new Set(findings.filter((f) => (f.data as { envLine?: boolean }).envLine).map((f) => f.file))) {
      const env = app.read(file);
      if (env === null) continue;
      const eol = eolOf(env);
      app.write(file, env.split(/\r?\n/).filter((line) => !/^\s*(export\s+)?BORGO_CSRF\s*=\s*["']?1["']?\s*$/.test(line)).join(eol));
    }
  },
};

export default step;
