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
//     runtime or React would run a second copy of them. So whatever the app's
//     files take that is not the app's is given a third way in,
//     .borgo/dev-vendor.ts, which puts it in files apart; known from the
//     bundle itself, hence a second bundle the first time a file takes a package.
//   - none of those modules moved. Which file holds React depends on who takes
//     what of it and of its neighbours, so an import added or dropped can put
//     it in another, and a page that took that file would run a second React
//     beside its own. Where every such module is, is written down for as long
//     as nothing moves; what does begins another era (libraryEra), and a page
//     of the one before is loaded.
//   - a name is never a file the page ran before. A file is named by its
//     content, so an edit undone brings an old name back, and a browser hands
//     out the module it already has for a name: the page went on showing the
//     edit. A name that comes back is given a new one.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { importedNames } from "./dev-memo";
import { linkedPackages } from "./linked-packages";

export const FRAMES_ENTRY = "dev-frames.ts";
export const VENDOR_ENTRY = "dev-vendor.ts";
const VENDOR_LIST = "dev-vendor.json";
const NAMES = "dev-names.json";
const HOMES = "dev-homes.json";
// what is kept between two rebuilds of a session: dev.ts removes them where it
// removes dev.json, and each is its owner's to read
export const SESSION_FILES = [NAMES, HOMES, "dev-memo.json"];

// which borgo dev this is, for the files that are of one session: not its
// secret, which opens the errors of the app to whoever reads it
export const sessionOfDev = (): string => createHash("sha256").update(`session\0${process.env.BORGO_DEV_SECRET ?? ""}`).digest("hex").slice(0, 32);

type Imports = { path: string; kind: string; original?: string; entryPoint?: string }[];
export type DevMeta = {
  inputs: Record<string, { imports: Imports }>;
  outputs: Record<string, { inputs: Record<string, unknown>; imports: Imports; entryPoint?: string }>;
};

const slashes = (path: string) => path.replaceAll("\\", "/");
// written by the app: under its root, and neither installed nor generated - or
// in a package of the workspace it is linked to, which is edited beside it
const linked = new Map<string, string[]>();
function isOwn(path: string): boolean {
  if (path.split("/").includes("node_modules")) return false;
  if (!path.startsWith("../")) return !/^(?:\/|[A-Za-z][\w-]*:|\.borgo\/)/.test(path);
  const app = process.cwd();
  if (!linked.has(app)) linked.set(app, linkedPackages(app));
  return linked.get(app)!.some((dir) => path.startsWith(`${dir}/`));
}
// code that somebody else wrote: what a page must run once
const isLibrary = (path: string) => !isOwn(path) && !path.startsWith(".borgo/") && /\.[cm]?[jt]sx?$/.test(path);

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

// what the app's files take from modules that are not the app's: by name, so
// that little comes into the dev bundle by this road that was not in it. "*" is
// all of a module: a namespace import, or one nothing could be read of
export type Vendor = { path: string; names: string[] };
export function appVendors(meta: DevMeta, root = process.cwd()): Vendor[] {
  const taken = new Map<string, Set<string>>();
  for (const file of Object.keys(meta.inputs)) {
    if (!isOwn(file)) continue;
    let js = "";
    try {
      const ext = extname(file).slice(1);
      js = new Bun.Transpiler({ loader: ext === "tsx" || ext === "jsx" || ext === "ts" ? ext : "js" }).transformSync(readFileSync(join(root, file), "utf8"));
    } catch {}
    for (const { path, original, kind } of meta.inputs[file]!.imports) {
      if (kind === "dynamic-import" || !meta.inputs[path] || !isLibrary(path)) continue;
      let names = original ? importedNames(js, original) : [];
      // a file of routes: what the bundle holds of it is one call of api() (ts-routes.ts)
      if (!names.length && original === "borgo-framework" && /^api\/[^/]+\.ts$/.test(file)) names = ["api"];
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
      return inputs.some((path) => reached.has(path) && isOwn(path)) && inputs.some(isLibrary);
    })
    .map(([name]) => fileOf(name));
}

// the files where a module of the app and a library are together, but for the
// one client.js is: an edit of the first would move the second
export const mixedFiles = (meta: DevMeta): string[] =>
  Object.entries(meta.outputs)
    .filter(([, output]) => !output.entryPoint?.startsWith(".borgo/"))
    .filter(([, output]) => Object.keys(output.inputs).some(isOwn) && Object.keys(output.inputs).some(isLibrary))
    .map(([name]) => fileOf(name));

const fileOf = (name: string) => slashes(name).split("/").pop()!;

// the file each library's module is in, by the name it is served under
export function libraryHomes(meta: DevMeta, servedAs: (file: string) => string = (file) => file): Record<string, string> {
  const homes: Record<string, string> = {};
  for (const [name, output] of Object.entries(meta.outputs)) {
    // only the bundler ever opens it
    if (fileOf(name) === VENDOR_ENTRY.replace(/\.ts$/, ".js")) continue;
    for (const path of Object.keys(output.inputs)) if (isLibrary(path)) homes[path] = servedAs(fileOf(name));
  }
  return homes;
}

// The era a build is of: as long as no module of a library is in another file
// than it was in at any build of the era. A page of this era runs what every
// file of it names; for one of another era that is not known, and it is loaded
export function libraryEra(genDir: string, session: string, homes: Readonly<Record<string, string>>): string {
  const file = join(genDir, HOMES);
  let next = { session, era: crypto.randomUUID().slice(0, 13), homes };
  try {
    const held = JSON.parse(readFileSync(file, "utf8")) as typeof next;
    const stayed = held.session === session && typeof held.era === "string" && Object.entries(homes).every(([path, at]) => !Object.hasOwn(held.homes, path) || held.homes[path] === at);
    if (stayed) next = { ...held, homes: { ...held.homes, ...homes } };
  } catch {}
  writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
  return next.era;
}

// .borgo/dev-vendor.ts for those modules; each by where it is, so that it is the one the frames import
export function vendorSource(modules: readonly Vendor[], root = process.cwd()): string {
  const lines = modules.map(({ path, names }, i) => {
    const from = JSON.stringify(slashes(join(root, path)));
    return names.includes("*") ? `export * as m${i} from ${from};` : `export { ${names.map((name, j) => `${name} as m${i}_${j}`).join(", ")} } from ${from};`;
  });
  return ["// @ts-nocheck", "// generated by borgo - do not edit", ...lines, ...(lines.length ? [] : ["export {};"]), ""].join("\n");
}

type VendorList = { modules: Vendor[]; refused: string };
function vendorList(genDir: string): VendorList {
  try {
    const read = JSON.parse(readFileSync(join(genDir, VENDOR_LIST), "utf8")) as Partial<VendorList>;
    if (Array.isArray(read.modules)) return { modules: read.modules.filter((one) => typeof one?.path === "string" && Array.isArray(one.names)), refused: String(read.refused ?? "") };
  } catch {}
  return { modules: [], refused: "" };
}

// one uninstalled since would stop the build that would have forgotten it
export const readVendors = (genDir: string, root = process.cwd()): Vendor[] => vendorList(genDir).modules.filter((one) => existsSync(join(root, one.path)));

// `refused`: a list no bundle could be made with, not to be tried again
export const writeVendors = (genDir: string, modules: readonly Vendor[], refused: readonly Vendor[] = []): void =>
  writeFileSync(join(genDir, VENDOR_LIST), JSON.stringify({ modules: [...modules], refused: refused.length ? JSON.stringify(refused) : "" } satisfies VendorList));

// the list this bundle asks for, where that is not the one it was made with
export function vendorsAsked(meta: DevMeta, genDir: string, root = process.cwd()): Vendor[] | null {
  if (!mixedFiles(meta).length && !mixedFrames(meta).length) return null;
  const asked = appVendors(meta, root).filter((one) => existsSync(join(root, one.path)));
  const said = JSON.stringify(asked);
  return said === JSON.stringify(readVendors(genDir, root)) || said === vendorList(genDir).refused ? null : asked;
}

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
  return { renames, save: () => writeFileSync(file, JSON.stringify({ session, gone, now: names } satisfies Names), { mode: 0o600 }) };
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
  // what the document and client.js are made of, the app's modules aside, and
  // the era of the libraries' files (libraryEra)
  entry: string;
  // the stylesheet's bytes
  css: string;
};
