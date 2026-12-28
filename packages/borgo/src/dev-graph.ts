// What `borgo dev` knows of the browser's bundle, so that a save replaces on
// the page what it changed and nothing else.
//
// The entry of the pages, client.js, holds the frames of every page: the
// layouts, the slots, the islands. An entry cannot be run twice in a page, so
// an edit of a layout used to be a page load. Under borgo dev the same modules
// have a second way in, .borgo/dev-frames.ts, whose only imports they are: the
// bundler puts what the two share in a file of its own, named by its content,
// and the browser asks for the new one.
//
// Two things have to hold for that, and both are looked at here, in the graph
// of the bundle that was made:
//
//   - that file holds the app's modules alone. One that also held borgo's
//     runtime or React would run a second copy of them. So whatever else the
//     frames reach is given a third way in, .borgo/dev-vendor.ts, which puts
//     it in a file apart; known from the bundle itself, hence a second bundle
//     the first time a layout takes a package.
//   - a name is never a file the page ran before. A file is named by its
//     content, so an edit undone brings an old name back, and a browser hands
//     out the module it already has for a name: the page went on showing the
//     edit. A name that comes back is given a new one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { importedNames } from "./dev-memo";

export const FRAMES_ENTRY = "dev-frames.ts";
export const VENDOR_ENTRY = "dev-vendor.ts";
const VENDOR_LIST = "dev-vendor.json";
const NAMES = "dev-names.json";

type Imports = { path: string; kind: string; original?: string; entryPoint?: string }[];
export type DevMeta = {
  inputs: Record<string, { imports: Imports }>;
  outputs: Record<string, { inputs: Record<string, unknown>; imports: Imports; entryPoint?: string }>;
};

const slashes = (path: string) => path.replaceAll("\\", "/");
// written by the app: under its root, and neither installed nor generated
const isOwn = (path: string) => !/^(?:\.\.\/|\/|[A-Za-z]:|\.borgo\/)/.test(path) && !path.split("/").includes("node_modules");

// what `from` reaches without an import() in between: what runs when it does
function closure(meta: DevMeta, from: string): Set<string> {
  const seen = new Set<string>();
  const walk = [from];
  for (let at = walk.pop(); at !== undefined; at = walk.pop()) {
    if (seen.has(at) || !meta.inputs[at]) continue;
    seen.add(at);
    for (const one of meta.inputs[at]!.imports) if (one.kind !== "dynamic-import") walk.push(one.path);
  }
  return seen;
}

// what the app's files among those the frames reach take from modules that are
// not the app's: by name, so that little comes into the dev bundle by this road
// that was not in it. "*" is all of a module: a default or a namespace import
export type Vendor = { path: string; names: string[] };
export function frameVendors(meta: DevMeta, root = process.cwd(), entry = `.borgo/${FRAMES_ENTRY}`): Vendor[] {
  const taken = new Map<string, Set<string>>();
  for (const file of closure(meta, entry)) {
    if (!isOwn(file)) continue;
    let js = "";
    try {
      const ext = extname(file).slice(1);
      js = new Bun.Transpiler({ loader: ext === "tsx" || ext === "jsx" || ext === "ts" ? ext : "js" }).transformSync(readFileSync(join(root, file), "utf8"));
    } catch {}
    for (const { path, original, kind } of meta.inputs[file]!.imports) {
      if (kind === "dynamic-import" || !meta.inputs[path] || isOwn(path) || path.startsWith(".borgo/")) continue;
      const names = original ? importedNames(js, original) : [];
      const held = taken.get(path) ?? new Set();
      for (const name of names.length ? names : ["*"]) held.add(name);
      taken.set(path, held);
    }
  }
  return [...taken].map(([path, names]) => ({ path, names: names.has("*") ? ["*"] : [...names].sort() })).sort((a, b) => (a.path < b.path ? -1 : 1));
}

// a file the frames are in that holds a module of somebody else's as well: to
// run it again would run that one again
export function mixedFrames(meta: DevMeta, entry = `.borgo/${FRAMES_ENTRY}`): string[] {
  const reached = closure(meta, entry);
  return Object.entries(meta.outputs)
    .filter(([, output]) => {
      const inputs = Object.keys(output.inputs);
      return inputs.some((path) => reached.has(path) && isOwn(path)) && inputs.some((path) => !isOwn(path) && !path.startsWith(".borgo/"));
    })
    .map(([name]) => slashes(name).split("/").pop()!);
}

// .borgo/dev-vendor.ts for those modules; each by where it is, so that it is the one the frames import
export function vendorSource(modules: readonly Vendor[], root = process.cwd()): string {
  const lines = modules.map(({ path, names }, i) => {
    const from = JSON.stringify(slashes(join(root, path)));
    return names.includes("*") ? `export * as m${i} from ${from};` : `export { ${names.map((name, j) => `${name} as m${i}_${j}`).join(", ")} } from ${from};`;
  });
  return ["// @ts-nocheck", "// generated by borgo - do not edit", ...lines, ...(lines.length ? [] : ["export {};"]), ""].join("\n");
}

export function readVendors(genDir: string, root = process.cwd()): Vendor[] {
  try {
    const read = JSON.parse(readFileSync(join(genDir, VENDOR_LIST), "utf8")) as unknown;
    // one uninstalled since would stop the build that would have forgotten it
    if (Array.isArray(read)) return read.filter((one): one is Vendor => typeof one?.path === "string" && Array.isArray(one.names) && existsSync(join(root, one.path)));
  } catch {}
  return [];
}

export const writeVendors = (genDir: string, modules: readonly Vendor[]): void => writeFileSync(join(genDir, VENDOR_LIST), JSON.stringify(modules));

type Names = { session: string; gone: Record<string, string>; now: string[] };

// The names of this build's files that a page of this session may have run
// before other code took their place: each with the one it takes. So does every
// file that names one of them, since its bytes are no longer the ones its name
// was made from, and a browser keeps what such a name answered. `files` are the
// hashed ones alone, with their text; `session` tells one borgo dev from the
// next, whose pages have all been loaded anew
export function returningNames(genDir: string, session: string, files: ReadonlyMap<string, string>, now = Date.now()): { renames: Map<string, string>; save: () => void } {
  const names = [...files.keys()];
  const file = join(genDir, NAMES);
  let held: Names = { session, gone: {}, now: [] };
  try {
    const read = JSON.parse(readFileSync(file, "utf8")) as Names;
    if (read.session === session && read.gone && Array.isArray(read.now)) held = read;
  } catch {}
  const gone: Record<string, string> = { ...held.gone };
  // when each left, which no other life of the name, in this session or another, has
  for (const name of held.now) if (!files.has(name)) gone[name] = now.toString(36);
  const renames = new Map<string, string>();
  const take = (name: string, mark: string) => renames.set(name, name.replace(/\.js$/, `.${mark}.js`));
  for (const name of names) if (Object.hasOwn(gone, name)) take(name, gone[name]!);
  for (let more = renames.size > 0; more; ) {
    more = false;
    for (const [name, text] of files) {
      if (renames.has(name)) continue;
      const by = [...renames.keys()].find((other) => text.includes(other));
      if (by) take(name, now.toString(36)), (more = true);
    }
  }
  return { renames, save: () => writeFileSync(file, JSON.stringify({ session, gone, now: names } satisfies Names)) };
}

// The files client.js itself runs, beside the frames and the pages it opens: a
// language table, a theme, a formatter those read. No update replaces them, so
// an edit of one is a page load
export function entryFiles(meta: DevMeta, entry = ".borgo/client.tsx"): string[] {
  const apart = [".borgo/client-routes.gen.ts", ".borgo/islands.gen.ts"];
  const inputs = Object.fromEntries(Object.entries(meta.inputs).filter(([path]) => !apart.includes(path)));
  return [...closure({ ...meta, inputs }, entry)].filter((path) => isOwn(path) || path.startsWith(".borgo/")).sort();
}

// what the browser is told of a build besides its files and its chunks
export type DevGraph = {
  // this build and the one `moved` is counted from: a page that is of neither
  // has missed one, and is loaded
  id: string;
  since: string;
  // the frames' own entry, by a name that moves with what it holds; "" where
  // they cannot be taken again without a page load
  frames: string;
  // the pages whose file is not the one of the build before
  moved: string[];
  // what the document and client.js are made of, the app's modules aside
  entry: string;
  // the stylesheet's bytes
  css: string;
};
