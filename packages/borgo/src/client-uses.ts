// What an app asks of borgo in the browser that most apps do not: `resume` of
// a subscription or resubscribe(), and `art` or `focus` of <Image>. Where no
// source asks, the build says so (usesDefine), and the bundler folds the code
// that answers out of every page. The question is asked twice: of the app's
// sources before anything is bundled, and then of the modules the bundle was
// made of, which is where a package's own are found (learnUses). A source
// that may ask is taken to: what a wrong yes costs is bytes, and a wrong no
// would be a page that is not the one the server drew - which is why the
// runtime throws, and is not silent, on what it was built without.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { someSource } from "./app-sources";

const RESUME = "globalThis.__BORGO_RESUME__";
const ART = "globalThis.__BORGO_IMAGE_ART__";

// resume as a key, a member or a string: the word alone is in many a page about something else.
// A key follows a brace, a comma or a comment, or is first on its line: a run of comments is
// not walked, which took seconds, and a yes too many costs a page a few bytes
export const asksResume = (text: string): boolean => /\bresubscribe\b|\.\s*resume\b|["'`]resume["'`]|(?:[{,(]|\*\/)\s*resume\s*[:,}=]|^[^\S\r\n]*resume\s*[:,}=]/m.test(text);

type ParseSync = typeof import("oxc-parser").parseSync;
// null where it could not be installed: a file that names <Image> is then taken to ask
function parse(path: string, text: string): ReturnType<ParseSync> | null {
  try {
    return (createRequire(import.meta.url)("oxc-parser") as { parseSync: ParseSync }).parseSync(path, text);
  } catch {
    return null;
  }
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";

// <Image> with art or focus. Every use of it is a tag whose props are all
// written there and are neither of the two, or the answer is yes: a spread,
// the component handed on, a file that is not read as JavaScript
export function asksArt(path: string, text: string): boolean {
  if (!/\bImage\b/.test(text) || !text.includes("borgo-framework")) return false;
  if (!/\.[cm]?[jt]sx?$/.test(path)) return true;
  const read = parse(path, text);
  if (!read || read.errors.length) return true;
  const program = read.program as unknown as Node;
  // what <Image> is called here
  const names = new Set<string>();
  for (const one of program.body as Node[]) {
    const from = String((one.source as Node | null | undefined)?.value ?? "");
    if (from !== "borgo-framework") continue;
    if (one.type !== "ImportDeclaration") return true;
    for (const spec of one.specifiers as Node[]) {
      if (spec.type !== "ImportSpecifier") return true;
      const imported = spec.imported as Node;
      if ((imported.name ?? imported.value) === "Image") names.add(String((spec.local as Node).name));
    }
  }
  let asks = false;
  const walk = (node: unknown): void => {
    if (asks) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isNode(node) || node.type === "ImportDeclaration") return;
    // import("borgo-framework"): what is taken of it is not followed
    if (node.type === "ImportExpression" && (node.source as Node).value === "borgo-framework") return void (asks = true);
    if (node.type === "Identifier" && names.has(String(node.name))) return void (asks = true);
    if (node.type === "JSXOpeningElement" && names.has(String((node.name as Node).name))) {
      asks = (node.attributes as Node[]).some((one) => one.type !== "JSXAttribute" || ["art", "focus"].includes(String((one.name as Node).name)));
      return walk(node.attributes);
    }
    // (a key and a member of that name are not the component)
    for (const [key, value] of Object.entries(node)) {
      if ((key === "key" || key === "property") && !node.computed && !node.shorthand) continue;
      walk(value);
    }
  };
  walk(program.body);
  return asks;
}

// the answers for a build, before its bundle: under dev, where a file may ask at any edit, always yes
export function usesDefine(dev: boolean, root = "."): Record<string, string> {
  return {
    [RESUME]: `${dev || (someSource(root, (text) => /\bsubscribe\b|\bresubscribe\b/.test(text)) && someSource(root, asksResume))}`,
    [ART]: `${dev || someSource(root, (text, path) => asksArt(path, text))}`,
  };
}

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};
const slashed = (path: string) => path.replaceAll("\\", "/");
const OWN = `${slashed(real(import.meta.dir))}/`;

// Whether a module a bundle was made of asks for what `define` says nobody
// does: the answer is then changed there, and the bundle is to be made again.
// A package that does not name borgo-framework in its package.json has none to ask
export function learnUses(define: Record<string, string>, metafile: unknown): boolean {
  const inputs = Object.keys((metafile as { inputs?: Record<string, unknown> } | undefined)?.inputs ?? {});
  const wanted = [RESUME, ART].filter((name) => define[name] === "false");
  const packages = new Map<string, boolean>();
  const names = (root: string): boolean => {
    if (!packages.has(root)) packages.set(root, existsSync(join(root, "package.json")) && readFileSync(join(root, "package.json"), "utf8").includes("borgo-framework"));
    return packages.get(root)!;
  };
  let learned = false;
  for (const input of wanted.length ? inputs : []) {
    const path = slashed(real(resolve(input)));
    if (path.startsWith(OWN)) continue;
    const root = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
    if (root && !names(root)) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      // a module a plugin makes up
      continue;
    }
    for (const name of wanted) {
      if (define[name] === "true" || !(name === RESUME ? asksResume(text) : asksArt(path, text))) continue;
      define[name] = "true";
      learned = true;
    }
  }
  return learned;
}
