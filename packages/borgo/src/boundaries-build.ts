// "use client" boundaries at `borgo build` with BORGO_ENGINE=2: the files read and written around the pure parts
// of boundaries.ts. Nothing here is reached by a build without the switch, except forgetBoundaries.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BoundaryBuildError, boundaryEntryName, boundaryEntrySource, classifyPages, serverManifestSource, WAIT, type Classified, type EntryImages, type ParseSync } from "./boundaries";

const MANIFEST = "boundaries.gen.ts";
const INDEX = "boundaries.json";
const ENTRY = /^b-[A-Za-z0-9-]+\.tsx$/;

// what the server reads of a build's boundaries: per page file, its entry and the chunks that entry imports
// (waits: the page asks for them when one of its client components is near, by the script under the name WAIT)
export type BoundaryIndex = Record<string, { entry: string; preload: string[]; waits?: true }>;

// a build without the switch leaves nothing of an earlier one that had it
export function forgetBoundaries(genDir: string) {
  rmSync(join(genDir, MANIFEST), { force: true });
  rmSync(join(genDir, INDEX), { force: true });
  if (existsSync(genDir)) for (const name of readdirSync(genDir)) if (ENTRY.test(name)) rmSync(join(genDir, name), { force: true });
}

const slashes = (path: string) => path.replaceAll("\\", "/");

export type BoundaryPlan = {
  classified: Classified;
  // the entry file of each page that has one, as the bundler is given it: page file -> ".borgo/b-<page>.tsx"
  entries: Map<string, string>;
};

// Reads the graph of each server page from disk, writes the server's manifest and one entry per page that has a
// boundary. `pages`: each server page with the files it is rendered from (itself, its layouts, its slots),
// relative to the app's root. `islands`: whether the app has islands - false, and no entry asks for them. `ordered`: the
// entries are one on every system (navigation-build.ts). `runtime`: one entry more, of no page and under no name (""): what
// a tab that began with a hydrated page draws a server page with. `places`: the pages where another may be shown over them
// (navigation-place.ts): one client component more, which no module of theirs imports
export async function planBoundaries(root: string, genDir: string, pages: readonly { file: string; roots: readonly string[] }[], options: { theme?: string | null; images?: EntryImages; dev?: boolean; islands?: boolean; ordered?: boolean; runtime?: boolean; places?: readonly string[] } = {}): Promise<BoundaryPlan> {
  forgetBoundaries(genDir);
  let parse: ParseSync;
  try {
    parse = ((await import("oxc-parser")) as unknown as { parseSync: ParseSync }).parseSync;
  } catch (error) {
    throw new BoundaryBuildError(`BORGO_ENGINE=2 reads the app's modules with oxc-parser, which could not be loaded here (${error instanceof Error ? error.message.split("\n")[0] : String(error)}) - install with optional dependencies, or build without BORGO_ENGINE`);
  }
  const scanner = new Bun.Transpiler({ loader: "js" });
  const where = (file: string) => slashes(relative(root, file));
  const classified = classifyPages(
    pages.map((page) => ({ file: page.file, roots: page.roots.map((r) => resolve(root, r)) })),
    {
      read: (file) => readFileSync(file, "utf8"),
      resolve: (request, from) => {
        try {
          const found = Bun.resolveSync(request, dirname(from));
          return isAbsolute(found) ? found : null;
        } catch {
          // what cannot be found is the bundler's to say, or the runtime's, with the line that asks for it
          return null;
        }
      },
      parse,
      ...(options.ordered ? { order: where } : {}),
      requires: (source) => {
        try {
          return scanner.scanImports(source).map((i) => i.path);
        } catch {
          return [];
        }
      },
    },
    where,
  );
  const genAbs = resolve(root, genDir);
  // by a path from .borgo/: the same file the page's own import reaches, so the same module at run time
  const specifier = (file: string) => {
    const rel = slashes(relative(genAbs, file));
    return isAbsolute(rel) || /^[A-Za-z]:/.test(rel) ? slashes(file) : rel.startsWith(".") ? rel : `./${rel}`;
  };
  const own = (file: string) => fileURLToPath(new URL(file, import.meta.url));
  for (const file of options.places ?? []) {
    const page = (classified.pages[file] ??= { modules: [], borgo: false });
    page.modules.push({ file: own("./navigation-place.ts"), names: ["Place"] });
    // (a link that opens over the page is React's from the start)
    delete page.waits;
  }
  const runtime = readFileSync(own("./boundary-runtime.js"), "utf8").replaceAll("\r\n", "\n");
  mkdirSync(genAbs, { recursive: true });
  writeFileSync(join(genAbs, MANIFEST), serverManifestSource(classified.pages, specifier));
  const entries = new Map<string, string>();
  const taken = new Set<string>();
  for (const file of Object.keys(classified.pages).sort()) {
    const name = boundaryEntryName(file, taken);
    writeFileSync(join(genAbs, `${name}.tsx`), boundaryEntrySource(classified.pages[file]!, runtime, specifier, { theme: options.theme, images: options.images, islands: options.islands, elements: true, stopped: own("./route-boundary.ts"), navigation: options.ordered, ...(options.dev ? { devReport: own("./dev-report.ts") } : {}) }));
    entries.set(file, `${genDir}/${name}.tsx`);
  }
  if (Object.values(classified.pages).some((page) => page.waits)) {
    const name = boundaryEntryName(WAIT, taken);
    const dev = options.dev ? [`import { attachDevOverlay } from ${JSON.stringify(specifier(own("./dev-report.ts")))};`, "if (window.__BORGO_DEV__) attachDevOverlay();"] : [];
    writeFileSync(join(genAbs, `${name}.tsx`), ["// @ts-nocheck", "// generated by borgo - do not edit", `import { waitForNear } from ${JSON.stringify(specifier(own("./boundary-wait.ts")))};`, ...dev, "waitForNear();", ""].join("\n"));
    entries.set(WAIT, `${genDir}/${name}.tsx`);
  }
  if (options.runtime) {
    const name = boundaryEntryName("runtime", taken);
    writeFileSync(join(genAbs, `${name}.tsx`), boundaryEntrySource({ modules: [], borgo: false }, runtime, specifier, { islands: options.islands, elements: true, stopped: own("./route-boundary.ts"), navigation: true }));
    entries.set("", `${genDir}/${name}.tsx`);
  }
  return { classified, entries };
}

// Whether the entries of the server pages' boundaries are built WITH the pages' bundle, so that there is one React
// in /assets/: a page with an island and a boundary runs one, and a visitor who goes from a hydrated page to a
// server page fetches it once. Only in an app that has a hydrated page or an island beside its boundaries: one of
// server pages alone has no second React to save, and would be given the pages' loader for nothing. Not under
// borgo dev (fast refresh is the pages' own, and its prelude is not on the way of a boundary entry), and not where
// client.config.ts gives the pages' bundle shared files or plugins of its own: there the entries are a bundle
// apart, with a React of their own, and an island and a boundary of one page are still each a root that works -
// what they cannot share there is a module that holds state (a store both import is two stores)
export const boundariesJoinPages = (app: { dev: boolean; entries: number; islands: boolean; hydratedPages: boolean; shared: boolean; islandPlugins: boolean }): boolean =>
  !app.dev && app.entries > 0 && (app.islands || app.hydratedPages) && !app.shared && !app.islandPlugins;

// the source maps of the entries' own bundle, as the pages' bundle has them: asked for in production, always under
// `borgo dev` - where the error overlay reads one to name the line of the app's own source - and "external", so
// nothing in a served file names a map
export const boundarySourceMaps = (dev: boolean, wanted: boolean): { sourcemap?: "external" } => (wanted || dev ? { sourcemap: "external" } : {});

// ...and a map is never left where it is served: moved to `kept` (beside the pages' maps) under its own name, which
// is <the file as served>.map. What is returned is the outputs without the maps; a bundle without any writes nothing
export function keepBoundaryMaps<T extends { path: string; kind: string }>(outputs: readonly T[], kept: string): T[] {
  const isMap = (output: T) => output.kind === "sourcemap" || output.path.endsWith(".map");
  for (const output of outputs) {
    if (!isMap(output)) continue;
    mkdirSync(kept, { recursive: true });
    renameSync(output.path, join(kept, basename(output.path)));
  }
  return outputs.filter((output) => !isMap(output));
}

// After the bundle: which file each page's entry became, and what it imports statically, from the bundler's graph
export function indexBoundaries(plan: Pick<BoundaryPlan, "entries"> & Partial<BoundaryPlan>, metafile: unknown, renamed: (name: string) => string = (name) => name): BoundaryIndex {
  const parsed = (typeof metafile === "string" ? JSON.parse(metafile) : metafile) as { outputs?: Record<string, { imports?: { path: string; kind: string }[]; entryPoint?: string }> } | null;
  const base = (p: string) => slashes(p).split("/").pop()!;
  const graph = new Map<string, { imports: string[]; entryPoint: string }>();
  for (const [path, output] of Object.entries(parsed?.outputs ?? {})) {
    graph.set(base(path), { imports: (output.imports ?? []).filter((i) => i.kind === "import-statement").map((i) => base(i.path)), entryPoint: slashes(output.entryPoint ?? "").replace(/^\.\//, "") });
  }
  const plain = (name: string) => /^[A-Za-z0-9._-]+\.js$/.test(name);
  const index: BoundaryIndex = {};
  for (const [file, entry] of plan.entries) {
    const output = [...graph].find(([, o]) => o.entryPoint === slashes(entry))?.[0];
    if (!output) throw new BoundaryBuildError(`the bundle has no file for ${entry}, the entry of pages/${file}`);
    const reached = new Set<string>();
    const reach = (from: string) => {
      if (reached.has(from) || !graph.has(from)) return;
      reached.add(from);
      for (const next of graph.get(from)!.imports) reach(next);
    };
    reach(output);
    reached.delete(output);
    index[file] = { entry: renamed(output), preload: [...reached].map(renamed).filter(plain), ...(plan.classified?.pages[file]?.waits ? { waits: true } : {}) };
  }
  return index;
}

export const writeBoundaryIndex = (genDir: string, index: BoundaryIndex) => writeFileSync(join(genDir, INDEX), JSON.stringify(index) + "\n");

// the build's record, read as the other records are: anything that is not a plain name of a script is dropped
export function readBoundaryIndex(genDir: string): BoundaryIndex {
  const index: BoundaryIndex = {};
  try {
    const parsed = JSON.parse(readFileSync(join(genDir, INDEX), "utf8")) as Record<string, { entry?: unknown; preload?: unknown; waits?: unknown }>;
    const plain = (name: unknown): name is string => typeof name === "string" && /^[A-Za-z0-9._-]+\.js$/.test(name);
    for (const [file, one] of Object.entries(parsed)) {
      if (one && plain(one.entry)) index[file] = { entry: one.entry, preload: Array.isArray(one.preload) ? one.preload.filter(plain) : [], ...(one.waits === true ? { waits: true } : {}) };
    }
  } catch {}
  return index;
}
