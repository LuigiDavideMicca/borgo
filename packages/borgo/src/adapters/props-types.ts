// The type of a component's props out of its <script>: the type written on
// $props() or given to defineProps, with the interfaces, the aliases and the
// type imports of the script it may name. Text in, text out; nothing is
// evaluated, and what is not a type is left behind
import { dirname, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";

type Node = { type: string; start: number; end: number; [key: string]: any };

function find(node: unknown, wanted: (node: Node) => Node | null): Node | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const one of node) {
      const hit = find(one, wanted);
      if (hit) return hit;
    }
    return null;
  }
  const own = typeof (node as Node).type === "string" ? wanted(node as Node) : null;
  if (own) return own;
  for (const value of Object.values(node)) {
    const hit = find(value, wanted);
    if (hit) return hit;
  }
  return null;
}

const calls = (node: Node | undefined, name: string) => node?.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === name;

// `let { a }: Props = $props()`
export const annotated = (call: string) => (node: Node): Node | null =>
  node.type === "VariableDeclarator" && calls(node.init, call) ? (node.id?.typeAnnotation?.typeAnnotation ?? null) : null;
// `defineProps<Props>()`
export const typeArgument = (call: string) => (node: Node): Node | null =>
  calls(node, call) ? ((node.typeArguments ?? node.typeParameters)?.params?.[0] ?? null) : null;

// what a call of one of `names` made at the top of a module
export function madeAtTop(script: string, names: readonly string[]): string[] {
  try {
    const { body } = parseSync("module.ts", script).program as unknown as { body: Node[] };
    return body
      .map((statement) => (statement.type === "ExportNamedDeclaration" ? statement.declaration : statement))
      .filter((inner) => inner?.type === "VariableDeclaration")
      .flatMap((inner) => inner.declarations as Node[])
      .filter((one) => one.id.type === "Identifier" && one.init?.type === "CallExpression" && names.includes(script.slice(one.init.callee.start, one.init.callee.end)))
      .map((one) => one.id.name);
  } catch {
    return [];
  }
}

const DECLARES = new Set(["TSInterfaceDeclaration", "TSTypeAliasDeclaration", "TSEnumDeclaration"]);

// `at`: the component's file, `to`: the folder the module is written in
export function propsTypes(scripts: readonly string[], wanted: (node: Node) => Node | null, at: string, to: string): string | null {
  const text = scripts.join("\n");
  let program: Node;
  try {
    const parsed = parseSync("props.ts", text);
    if (parsed.errors.length) return null;
    program = parsed.program as unknown as Node;
  } catch {
    return null;
  }
  const found = find(program.body, wanted);
  if (!found) return null;
  const lines: string[] = [];
  for (const statement of program.body as Node[]) {
    if (statement.type === "ImportDeclaration") {
      // names alone: a type import of a value is no error, and asks for nothing at run time
      const named = (statement.specifiers as Node[]).filter((s) => s.type === "ImportSpecifier");
      if (!named.length) continue;
      const source = String(statement.source.value);
      if (/\.(?:vue|svelte)$/.test(source)) continue;
      const from = source.startsWith(".") ? relative(to, resolve(dirname(at), source)).replaceAll("\\", "/").replace(/^(?!\.)/, "./") : source;
      const names = named.map((s) => (s.imported.name === s.local.name ? s.local.name : `${s.imported.name ?? JSON.stringify(s.imported.value)} as ${s.local.name}`));
      lines.push(`import type { ${names.join(", ")} } from ${JSON.stringify(from.replace(/\.tsx?$/, ""))};`);
      continue;
    }
    const declared = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declared && DECLARES.has(declared.type)) {
      const said = text.slice(declared.start, declared.end);
      lines.push(declared.type === "TSEnumDeclaration" ? `declare ${said.replace(/^declare\s+/, "")}` : said);
    }
  }
  const type = text.slice(found.start, found.end);
  if (type !== "Props") lines.push(`type Given = ${type};`, "export type { Given as Props };");
  else lines.push("export type { Props };");
  return lines.join("\n");
}

// the <script> blocks of a component, their attributes and their text
export function scriptBlocks(code: string): Array<{ attrs: string; text: string }> {
  return [...code.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi)].map((m) => ({ attrs: m[1]!, text: m[2]! }));
}

// a <style> in a language nothing here compiles
export function styleRefusal(attrs: string): string | null {
  const lang = /\blang\s*=\s*["']?([\w-]+)/i.exec(attrs)?.[1]?.toLowerCase();
  return lang && lang !== "css" && lang !== "postcss" ? `its <style> is written in ${lang}, and an island's is CSS: put the ${lang} in the app's stylesheet, or write the block as CSS` : null;
}
