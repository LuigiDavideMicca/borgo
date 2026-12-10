// Client entries: the scripts of an app that are not React. Each file directly
// inside client/ is one entry, named after the file - client/widgets.ts is
// "widgets" - bundled by the build on its own, apart from the pages, with the
// plugins of client.config.ts, and loaded only by the documents of the pages
// and layouts that name it in their `scripts` export. A Vue, Solid or Svelte
// widget, or plain DOM code, on a page React renders on the server.
//
// What the build writes is recorded in the build's inventory, so `borgo start`
// on a built tree, the render service and the exporter read one answer.
import { existsSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { BunPlugin } from "bun";
import { checkClientConfig, packageOf, type ClientConfig } from "./client-config";
import { c, g } from "./colors";

export const CLIENT_DIR = "client";
export const CLIENT_CONFIG = "client.config.ts";

const ENTRY_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);
// a url-safe stem: it becomes the start of a file name under /assets/
const ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// borgo's own entries are found by these prefixes - by the runtime (its own
// build), the dev shell and the exporter - so an entry may not start with one
const OWN_PREFIXES = ["client", "islands-client", "refresh"];

export type ClientEntrySource = { name: string; file: string };

// the files directly inside client/: a file named with a leading _ or . is a
// module the entries import, and so is everything in a folder below
export function listClientEntries(dir = CLIENT_DIR): ClientEntrySource[] {
  let names: string[];
  try {
    if (!statSync(dir).isDirectory()) return [];
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found = new Map<string, string>();
  for (const file of names.sort()) {
    const ext = extname(file);
    if (!ENTRY_EXT.has(ext) || file.endsWith(".d.ts")) continue;
    if (file.startsWith("_") || file.startsWith(".")) continue;
    if (!statSync(join(dir, file)).isFile()) continue;
    const name = basename(file, ext);
    const refusal = entryNameRefusal(name);
    if (refusal) throw new Error(`${dir}/${file}: ${refusal}`);
    const other = found.get(name);
    if (other) throw new Error(`${dir}/${other} and ${dir}/${file} are both the client entry "${name}" - rename one`);
    found.set(name, file);
  }
  return [...found].map(([name, file]) => ({ name, file: `${dir}/${file}` }));
}

export function entryNameRefusal(name: string): string | null {
  if (!ENTRY_NAME.test(name)) {
    return `"${name}" is not a name a client entry can have - letters, digits, - and _, starting with a letter or a digit`;
  }
  const lower = name.toLowerCase();
  const own = OWN_PREFIXES.find((prefix) => lower.startsWith(prefix));
  if (own) return `a client entry's name may not start with "${own}", which borgo's own scripts are found by - rename the file`;
  return null;
}

// client.config.ts, imported here, in the process that builds: its plugins
// are functions, which no process of its own could hand back. A dev edit to
// it restarts the render service, which builds with a fresh module graph
export async function readClientConfig(dir = process.cwd()): Promise<ClientConfig | null> {
  const file = join(dir, CLIENT_CONFIG);
  if (!existsSync(file)) return null;
  let module: Record<string, unknown>;
  try {
    module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${CLIENT_CONFIG} did not load: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (module.client === undefined) {
    throw new Error(`${CLIENT_CONFIG} must export const client = defineClient({ ... }) from "borgo-framework"`);
  }
  return checkClientConfig(module.client);
}

// what a document needs to run one entry, as file names under /assets/: the
// entry itself, the chunks it imports (preloaded, so the browser does not
// discover them one round trip at a time) and the stylesheets it imported
export type BuiltClientEntry = { js: string; preload: string[]; css: string[] };
export type ClientEntryIndex = Record<string, BuiltClientEntry>;

type MetaOutput = { imports?: Array<{ path: string; kind: string }>; entryPoint?: string; cssBundle?: string; inputs?: Record<string, unknown> };
type MetaInput = { imports?: Array<{ path: string; kind: string; external?: boolean }> };

const fileName = (path: string) => path.replaceAll("\\", "/").split("/").pop()!;

// the bundler's metafile, read into the index. Only static imports are
// preloaded: a dynamic one is the entry's own decision to load it later
export function entryIndexFromMeta(
  entries: readonly ClientEntrySource[],
  outputs: Record<string, MetaOutput>,
  renamed: (file: string) => string = (file) => file,
): ClientEntryIndex {
  const index: ClientEntryIndex = Object.create(null);
  const byName = new Map(Object.entries(outputs).map(([path, meta]) => [fileName(path), meta]));
  const staticImports = (file: string, seen: Set<string>) => {
    for (const imported of byName.get(file)?.imports ?? []) {
      if (imported.kind !== "import-statement") continue;
      const name = fileName(imported.path);
      if (!byName.has(name) || seen.has(name)) continue;
      seen.add(name);
      staticImports(name, seen);
    }
    return seen;
  };
  for (const { name, file } of entries) {
    const isEntry = (point: string | undefined) => {
      const p = point?.replaceAll("\\", "/");
      return !!p && (p === file || p.endsWith(`/${file}`));
    };
    const at = [...byName].find(([out, meta]) => isEntry(meta.entryPoint) && out.endsWith(".js"));
    if (!at) throw new Error(`the bundler wrote no script for ${file}`);
    const [js, meta] = at;
    const preload = [...staticImports(js, new Set([js]))].filter((f) => f !== js && f.endsWith(".js"));
    index[name] = {
      js: renamed(js),
      preload: preload.map(renamed).sort(),
      css: meta.cssBundle ? [renamed(fileName(meta.cssBundle))] : [],
    };
  }
  return index;
}

export type ClientBuild = {
  index: ClientEntryIndex;
  // every file written, maps excluded: kept or swept with the rest of the build
  outputs: Array<{ path: string; kind: string; hash: string | null; size: number }>;
};

// What `shared` of client.config.ts was built into: each package named there
// as a file of /assets/ of its own, which the pages' bundle and the entries'
// both import - one module in the browser, where each bundle had its copy
export type SharedBuild = {
  // specifier -> the file it was built into, a name under /assets/
  files: Map<string, string>;
  // every file written, maps included: recorded and swept with the entries'
  outputs: ClientBuild["outputs"];
  // the bundler's chunk graph of them, for the preloads of whoever imports one
  meta: Record<string, MetaOutput>;
  // sends every import of a shared package, in a bundle it is given to, to its file
  plugin: BunPlugin;
  // an import of a part of a shared package that `shared` does not name, met
  // by a bundle the plugin was given to: that part would be bundled with the
  // package's own modules inside it, a second copy of what is shared
  unnamed: string[];
};

// A bundle's chunk graph with the shared files in it. The bundler was told to
// leave their addresses alone, so its outputs name no import of them: they
// are read from the sources each output was made of, and the shared files'
// own graph is put beside the bundle's
export function graphWithShared(metafile: unknown, shared: SharedBuild | null | undefined): Record<string, MetaOutput> {
  const parsed = (typeof metafile === "string" ? JSON.parse(metafile) : metafile) as { inputs?: Record<string, MetaInput>; outputs?: Record<string, MetaOutput> } | null;
  const outputs = parsed?.outputs ?? {};
  if (!shared) return outputs;
  const names = new Set(shared.files.values());
  const merged: Record<string, MetaOutput> = { ...shared.meta };
  for (const [path, output] of Object.entries(outputs)) {
    const extra: Array<{ path: string; kind: string }> = [];
    for (const source of Object.keys(output.inputs ?? {})) {
      for (const imported of parsed?.inputs?.[source]?.imports ?? []) {
        if (imported.external && names.has(fileName(imported.path)) && !extra.some((e) => e.path === imported.path && e.kind === imported.kind)) {
          extra.push({ path: imported.path, kind: imported.kind });
        }
      }
    }
    merged[path] = extra.length ? { ...output, imports: [...(output.imports ?? []), ...extra] } : output;
  }
  return merged;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The packages of `shared`, built once, before the bundles that import them.
// Each specifier is an entry of one Bun.build with splitting, so two of them
// that reach one module - "pkg" and "pkg/extra" - hold it once between them.
// The files are named by their content like every other, and the two bundles
// import them by that name from the folder they are all served from: one url,
// so one module, whichever bundle asked first
export async function buildSharedModules(
  specifiers: readonly string[],
  options: { dev: boolean; outDir: string; define: Record<string, string>; sourceMaps: boolean; root?: string },
  format: (log: unknown) => string = String,
): Promise<SharedBuild> {
  const root = options.root ?? process.cwd();
  const resolved = new Map<string, string>();
  const missing: string[] = [];
  for (const specifier of specifiers) {
    try {
      resolved.set(specifier, Bun.resolveSync(specifier, root));
    } catch {
      missing.push(`${CLIENT_CONFIG}: shared names "${specifier}", which this app cannot import - bun add ${packageOf(specifier)}`);
    }
  }
  if (missing.length) throw new ClientBundleFailed(missing);
  // a module that needs react needs the pages' one copy of it: bundled here,
  // it would bring a second, and every hook under it would throw
  const refused: string[] = [];
  const noSecondReact: BunPlugin = {
    name: "borgo-shared-react",
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom|borgo-framework)(\/|$)/ }, (args) => {
        if (!args.importer) return undefined;
        const line =
          `${CLIENT_CONFIG}: a package of shared imports ${args.path} (${args.importer.replaceAll("\\", "/").split("/node_modules/").pop()}) - ` +
          `the pages hold the one copy of it, and what needs it stays in their bundle: share what the islands and the entries both read instead, the store beneath the adapter`;
        if (!refused.includes(line)) refused.push(line);
        return { path: args.path, external: true };
      });
    },
  };
  const entrypoints = [...new Set(resolved.values())];
  const result = await Bun.build({
    entrypoints,
    outdir: options.outDir,
    target: "browser",
    format: "esm",
    splitting: true,
    minify: !options.dev,
    naming: { entry: "shared-[hash].[ext]", chunk: "shared-[hash].[ext]", asset: "[name]-[hash].[ext]" },
    publicPath: "/assets/",
    define: options.define,
    plugins: [noSecondReact],
    metafile: true,
    ...(options.dev ? { sourcemap: "inline" as const } : options.sourceMaps ? { sourcemap: "external" as const } : {}),
    throw: false,
  } as Parameters<typeof Bun.build>[0] & { metafile: boolean });
  const outputs = result.outputs.map((o) => ({ path: o.path, kind: o.kind, hash: o.hash, size: o.size }));
  const discard = () => {
    for (const output of result.outputs) rmSync(output.path, { force: true });
  };
  if (refused.length) {
    discard();
    throw new ClientBundleFailed(refused);
  }
  if (!result.success) {
    discard();
    throw new ClientBundleFailed(result.logs.map(format));
  }
  const meta = (result as unknown as { metafile?: { outputs?: Record<string, MetaOutput> } }).metafile?.outputs;
  if (!meta) throw new Error("the bundler returned no metafile for the shared modules - borgo needs bun 1.4.5 or later");
  const slashed = (path: string) => path.replaceAll("\\", "/");
  const files = new Map<string, string>();
  for (const [specifier, file] of resolved) {
    const at = Object.entries(meta).find(([out, m]) => {
      const point = m.entryPoint ? slashed(m.entryPoint).replace(/^\.\//, "") : "";
      return out.endsWith(".js") && point !== "" && (slashed(file) === point || slashed(file).endsWith(`/${point}`));
    });
    if (!at) {
      discard();
      throw new Error(`the bundler wrote no file for the shared module "${specifier}"`);
    }
    files.set(specifier, fileName(at[0]));
  }
  // every import of a shared package, whole or in part: "pkg", "pkg/sub"
  const packages = [...new Set([...files.keys()].map(packageOf))];
  const ofShared = new RegExp(`^(?:${packages.map(escapeRegExp).join("|")})(?:/.*)?$`);
  const unnamed: string[] = [];
  const plugin: BunPlugin = {
    name: "borgo-shared-modules",
    setup(build) {
      build.onResolve({ filter: ofShared }, (args) => {
        if (!args.importer) return undefined;
        // relative, from a file of /assets/ to its neighbour: the same address
        // from the pages' bundle and from the entries', and under an asset origin
        const file = files.get(args.path);
        if (file) return { path: `./${file}`, external: true };
        // "pkg/sub" beside a shared "pkg": bundled, it would carry the modules
        // of pkg it imports with it - the copy `shared` is there to prevent
        const from = args.importer.replaceAll("\\", "/");
        const line =
          `${from.includes("/node_modules/") ? from.split("/node_modules/").pop() : relative(root, args.importer).replaceAll("\\", "/")} imports ${args.path}, ` +
          `a part of the shared package ${packageOf(args.path)} that ${CLIENT_CONFIG} does not name - add "${args.path}" to shared, or it is bundled with a second copy of what ${packageOf(args.path)} holds`;
        if (!unnamed.includes(line)) unnamed.push(line);
        return undefined;
      });
    },
  };
  return { files, outputs, meta, plugin, unnamed };
}

export type ClientBuildOptions = {
  dev: boolean;
  outDir: string;
  define: Record<string, string>;
  // env.ts replaced by its schema-less shim, as in the pages' bundle
  envSwap: { path: string; contents: string } | null;
  sourceMaps: boolean;
  // renames what the bundler named with a bracket or a leading dot
  rename: (paths: string[]) => Promise<Map<string, string>>;
  config?: ClientConfig | null;
  entries?: ClientEntrySource[];
  // the files of the last build that worked, which a refused build leaves
  previous?: readonly string[] | null;
  // what `shared` of client.config.ts was built into, when it names any
  shared?: SharedBuild | null;
};

// borgo's modules a browser may run: what its browser entry points - the
// root, /internal, /runtime, /router, /refresh-runtime - reach, and nothing
// else. Every other module of borgo runs on the server, or in tests, and an
// entry that reaches one would ship it. A list of what is allowed, so a
// server module added tomorrow is refused without being named here; a test
// holds it to what those entry points actually reach
export const BROWSER_MODULES = new Set([
  "api", "asset-origin", "card", "client-config", "content", "csp", "env", "feeds", "fonts", "forms", "go-call", "href", "i18n", "images",
  "images-config", "index", "internal", "isr", "llms", "messages", "page-middleware", "redirects", "refresh-runtime",
  "robots", "router", "runtime", "sitemap", "sites", "theme", "view-transition",
]);

const realPath = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

// Why an import of an entry is refused, or null. The pages' bundle strips a
// page's loader and action before it is bundled; nothing strips anything in
// client/'s, so a page, middleware.ts or a file of api/ reached from an
// entry would ship whole, server code and all
export function serverCodeRefusal(file: string, roots: readonly string[], borgoSrc: string): string | null {
  const real = realPath(file);
  const inBorgo = relative(borgoSrc, real);
  if (inBorgo && !inBorgo.startsWith("..") && !isAbsolute(inBorgo)) {
    const module = inBorgo.replaceAll("\\", "/").replace(/\.tsx?$/, "");
    if (BROWSER_MODULES.has(module)) return null;
    return `borgo's ${module}.ts runs on the server alone`;
  }
  for (const root of roots) {
    const rel = relative(root, real).replaceAll("\\", "/");
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    if (rel.startsWith("node_modules/")) return null;
    if (rel.startsWith("pages/")) return `${rel} is a page, whose loader and action are stripped only from the pages' bundle`;
    if (rel === "middleware.ts" || rel === "middleware.tsx") return `${rel} runs on the server alone`;
    if (rel.startsWith("api/")) return `${rel} is a file of the api, which runs on the server alone`;
    return null;
  }
  return null;
}

// watches every import of the entries' bundle, and names each one refused
// with the chain of imports that reached it. Collected rather than thrown:
// a throw inside onResolve is swallowed by bun 1.4.5 and the build succeeds
// (measured)
export function serverCodeGuard(roots: string[] = [process.cwd(), realPath(process.cwd())], borgoSrc = realPath(import.meta.dir)) {
  const refused: string[] = [];
  const parent = new Map<string, string>();
  const shown = (path: string) => {
    const real = realPath(path);
    for (const root of roots) {
      const rel = relative(root, real);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replaceAll("\\", "/");
    }
    return real.replaceAll("\\", "/");
  };
  const chain = (file: string) => {
    const steps = [shown(file)];
    let at = parent.get(realPath(file));
    while (at && steps.length < 20) {
      steps.unshift(shown(at));
      at = parent.get(realPath(at));
    }
    return steps.join(" -> ");
  };
  const plugin: BunPlugin = {
    name: "borgo-server-code-guard",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer || args.namespace !== "file") return undefined;
        let to: string;
        try {
          to = Bun.resolveSync(args.path, dirname(args.importer));
        } catch {
          // a specifier only a plugin answers: the plugin's business
          return undefined;
        }
        const key = realPath(to);
        if (!parent.has(key)) parent.set(key, args.importer);
        const why = args.path === "borgo-framework/testing" ? "borgo-framework/testing runs in tests alone" : serverCodeRefusal(to, roots, borgoSrc);
        if (why) {
          const line = `${chain(args.importer)} imports ${args.path}: ${why} - an entry of client/ may not reach it`;
          if (!refused.includes(line)) refused.push(line);
        }
        return undefined;
      });
    },
  };
  return { plugin, refused };
}

export class ClientBundleFailed extends Error {
  readonly details: string[];
  constructor(details: string[]) {
    super(`the client entries failed to build${details.length ? `:\n${details.join("\n")}` : ""}`);
    this.name = "ClientBundleFailed";
    this.details = details;
  }
}

// null when client/ holds no entry: nothing is built and nothing is said
export async function buildClientEntries(options: ClientBuildOptions, format: (log: unknown) => string = String): Promise<ClientBuild | null> {
  const entries = options.entries ?? listClientEntries();
  const config = options.config === undefined ? await readClientConfig() : options.config;
  if (!entries.length) {
    if (config) console.warn(`  ${c.terracotta(g.change)} ${CLIENT_CONFIG} configures the entries of client/, and client/ holds none`);
    return null;
  }
  const define = { ...(config?.define ?? {}), ...options.define };
  const envShim: BunPlugin | null = options.envSwap
    ? {
        name: "borgo-env-shim",
        setup(build) {
          const swap = options.envSwap!;
          build.onLoad({ filter: /[\\/]env\.ts$/ }, (args) => (args.path === swap.path ? { contents: swap.contents, loader: "ts" } : undefined));
        },
      }
    : null;
  const guard = serverCodeGuard();
  const result = await Bun.build({
    entrypoints: entries.map((entry) => entry.file),
    outdir: options.outDir,
    target: "browser",
    format: "esm",
    splitting: true,
    minify: !options.dev,
    // the names are looked up per render, never written into index.html:
    // hashed in dev too, so an entry can never take a name the pages' build uses
    naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
    // a chunk, an image or a font an entry imports is named from /assets/,
    // not from the document: the import resolves on every page
    publicPath: "/assets/",
    define,
    // the env shim first: a plugin of the app must not get env.ts as written
    // the guard before everything: it watches every import, the plugins' own
    // a shared package is sent to its file before a plugin of the app can load it
    plugins: [guard.plugin, ...(options.shared ? [options.shared.plugin] : []), ...(envShim ? [envShim] : []), ...((config?.plugins ?? []) as BunPlugin[])],
    metafile: true,
    // dev reads the source in the browser's tools; production writes a map
    // only on request, and it is taken out of what is served
    ...(options.dev ? { sourcemap: "inline" as const } : options.sourceMaps ? { sourcemap: "external" as const } : {}),
    throw: false,
  } as Parameters<typeof Bun.build>[0] & { metafile: boolean });
  // before the bundler's own verdict: a build that compiled is refused all the
  // same, and its files are never recorded or served
  if (guard.refused.length) {
    // a file of the last build that worked, written again with the same bytes, stays
    const kept = new Set(options.previous ?? []);
    for (const output of result.outputs) if (!kept.has(fileName(output.path))) rmSync(output.path, { force: true });
    throw new ClientBundleFailed(guard.refused);
  }
  if (!result.success) throw new ClientBundleFailed(result.logs.map(format));
  // an entry took a part of a shared package the config does not name
  if (options.shared?.unnamed.length) {
    const kept = new Set(options.previous ?? []);
    for (const output of result.outputs) if (!kept.has(fileName(output.path))) rmSync(output.path, { force: true });
    throw new ClientBundleFailed(options.shared.unnamed);
  }
  const metafile = (result as unknown as { metafile?: { outputs?: Record<string, MetaOutput> } }).metafile;
  if (!metafile?.outputs) throw new Error("the bundler returned no metafile for the client entries - borgo needs bun 1.4.5 or later");
  const renamed = await options.rename(result.outputs.filter((o) => !o.path.endsWith(".map")).map((o) => o.path));
  const after = (path: string) => renamed.get(path) ?? path;
  const renamedNames = new Map([...renamed].map(([from, to]) => [fileName(from), fileName(to)]));
  // with the shared files in the graph: an entry that imports one preloads it, and what it imports
  const index = entryIndexFromMeta(entries, graphWithShared(metafile, options.shared), (file) => renamedNames.get(file) ?? file);
  const outputs = result.outputs.map((o) => ({ path: after(o.path), kind: o.kind, hash: o.hash, size: o.size }));
  return { index, outputs };
}

// a source map written for a production build goes where the pages' maps go
// (dist/sourcemaps), out of what is served; called after keepSourceMaps
// emptied that directory for this build
export function moveClientMaps(outputs: ClientBuild["outputs"], kept: string): void {
  for (let i = outputs.length - 1; i >= 0; i--) {
    const output = outputs[i]!;
    if (output.kind !== "sourcemap" && !output.path.endsWith(".map")) continue;
    renameSync(output.path, join(kept, fileName(output.path)));
    outputs.splice(i, 1);
  }
}

// `eval(` and `new Function` in code, a string's or a comment's text aside:
// the default Content-Security-Policy refuses both, so a bundle that calls
// either breaks in the browser and nowhere else. Vue's template compiler is
// the usual cause: its full build compiles templates at run time
export function evaluatesCode(masked: string): boolean {
  return /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(/.test(masked);
}

// the inventory's record, checked: a name with a slash would be a path
export function readClientEntryIndex(raw: unknown): ClientEntryIndex {
  const index: ClientEntryIndex = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return index;
  // a file of /assets/ the build named: no path, no leading dot, a script or a stylesheet
  const plain = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|css)$/.test(v);
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!ENTRY_NAME.test(name) || !entry || typeof entry !== "object") continue;
    const { js, preload, css } = entry as Record<string, unknown>;
    if (!plain(js)) continue;
    const list = (v: unknown) => (Array.isArray(v) ? v.filter(plain) : []);
    index[name] = { js, preload: list(preload), css: list(css) };
  }
  return index;
}

// the entries a route's document loads: its layouts', outermost first, then
// the page's own, each once
type ScriptsModule = { scripts?: unknown };

export function routeScripts(route: { module: ScriptsModule; layouts: readonly ScriptsModule[] }): string[] {
  const names: string[] = [];
  for (const module of [...route.layouts, route.module]) {
    const scripts = module.scripts;
    if (!Array.isArray(scripts)) continue;
    for (const name of scripts) if (typeof name === "string" && !names.includes(name)) names.push(name);
  }
  return names;
}

// refused at boot, naming the file: a typo in `scripts` is a widget that
// silently never mounts
export function checkRouteScripts(
  routes: ReadonlyArray<{ file: string; module: ScriptsModule; layouts: readonly ScriptsModule[] }>,
  index: ClientEntryIndex,
): void {
  const problems = new Set<string>();
  for (const route of routes) {
    for (const module of [...route.layouts, route.module]) {
      const scripts = module.scripts;
      if (scripts === undefined) continue;
      const where = module === route.module ? `pages/${route.file}` : `a layout of pages/${route.file}`;
      if (!Array.isArray(scripts) || scripts.some((s) => typeof s !== "string")) {
        problems.add(`${where}: scripts is a list of the names of client entries, as ["widgets"] for client/widgets.ts`);
        continue;
      }
      for (const name of scripts as string[]) {
        if (Object.hasOwn(index, name)) continue;
        const known = Object.keys(index);
        problems.add(
          `${where} asks for the client entry "${name}", and ${known.length ? `client/ holds ${known.map((k) => `"${k}"`).join(", ")}` : "client/ holds none"}`,
        );
      }
    }
  }
  if (problems.size) throw new Error(`borgo: ${[...problems].join("\n  ")}`);
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// the head of a document that loads these entries. `base` is where the
// build's files are served from, /assets/ on this origin
// `preloaded`: the urls the page's own modulepreload links already name,
// which are not named twice
export function clientEntryTags(
  names: readonly string[],
  index: ClientEntryIndex,
  nonceAttr: string,
  base = "/assets/",
  preloaded: ReadonlySet<string> = new Set(),
): string {
  if (!names.length) return "";
  const url = (file: string) => escapeAttr(base + file);
  const styles: string[] = [];
  const preloads: string[] = [];
  const scripts: string[] = [];
  const own = new Set(names.map((name) => (Object.hasOwn(index, name) ? index[name]!.js : undefined)).filter(Boolean));
  for (const name of names) {
    if (!Object.hasOwn(index, name)) continue;
    const entry = index[name]!;
    for (const css of entry.css) if (!styles.includes(css)) styles.push(css);
    for (const chunk of entry.preload) if (!own.has(chunk) && !preloads.includes(chunk) && !preloaded.has(base + chunk)) preloads.push(chunk);
    scripts.push(`<script type="module" src="${url(entry.js)}" data-borgo-entry="${escapeAttr(name)}"${nonceAttr}></script>`);
  }
  return (
    styles.map((css) => `<link rel="stylesheet" href="${url(css)}">`).join("") +
    preloads.map((chunk) => `<link rel="modulepreload" href="${url(chunk)}"${nonceAttr}>`).join("") +
    scripts.join("")
  );
}
