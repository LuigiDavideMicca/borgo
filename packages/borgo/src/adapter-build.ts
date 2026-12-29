// The islands of other frameworks, built: islands/Chart.svelte and its like,
// with the adapters client.config.ts lists (borgo-framework/adapters). Three
// things come of them: one file for the server with every server half in it, a
// stylesheet per island, and a bundle for the browser of a small loader and
// a file per island. docs/design/adapter-islands.md says why each.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BunPlugin } from "bun";
import type { IslandAdapter } from "./adapters";
import { ADAPTERS_INDEX, ADAPTERS_SERVER, type AdapterIndex } from "./adapter-server";
import { buildClientEntries, ClientBundleFailed, sameFile, serverCodeGuard, type ClientBuild, type SharedBuild } from "./client-entries";
import { c, g } from "./colors";
import { rulesTable } from "./rules-table";
import { serverRoutes } from "./ts-routes";

export type AdapterIslandFile = { name: string; file: string; adapter: IslandAdapter };

const failed = (message: string) => Object.assign(new Error(`${message} [BORGO_E4160]`), { code: "BORGO_E4160" });
const slashes = (path: string) => path.replaceAll("\\", "/");

// the kinds of file React's islands, the pages and borgo's own loaders read
const TAKEN = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".json", ".css", ".scss", ".html", ".go"];
const EXTENSION = /^(?:\.[a-z0-9]+)+$/;

export function checkAdapters(adapters: readonly IslandAdapter[]): readonly IslandAdapter[] {
  const names = new Set<string>();
  const extensions = new Map<string, string>();
  adapters.forEach((adapter, i) => {
    const at = `client.config.ts: adapters[${i}]`;
    if (!adapter || typeof adapter !== "object" || typeof adapter.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(adapter.name)) {
      throw failed(`${at} is not an adapter - call it, as in adapters: [svelte()], and import it from "borgo-framework/adapters/svelte"`);
    }
    if (names.has(adapter.name)) throw failed(`${at} is a second adapter named "${adapter.name}"`);
    names.add(adapter.name);
    const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every((one) => typeof one === "string" && EXTENSION.test(one));
    if (!strings(adapter.extensions) || !adapter.extensions.length || !strings(adapter.modules ?? [])) throw failed(`${at} (${adapter.name}) has extensions or modules that are not a list of file endings, as [".svelte"]`);
    if (typeof adapter.compile !== "function" || typeof adapter.client !== "string" || typeof adapter.server !== "string" || !adapter.needs || typeof adapter.needs !== "object") {
      throw failed(`${at} (${adapter.name}) lacks one of compile, client, server and needs`);
    }
    for (const extension of [...adapter.extensions, ...(adapter.modules ?? [])]) {
      if (TAKEN.includes(extension)) throw failed(`${at} (${adapter.name}) claims every ${extension} file, which are the app's own - an ending of its own, .${adapter.name}${extension}`);
      const other = extensions.get(extension);
      if (other) throw failed(`the adapters ${other} and ${adapter.name} both compile ${extension} files`);
      extensions.set(extension, adapter.name);
    }
  });
  return adapters;
}

const claims = (file: string, extensions: readonly string[]) => extensions.filter((one) => file.endsWith(one)).sort((a, b) => b.length - a.length)[0];

// the files directly inside islands/ that an adapter answers for
export function listAdapterIslands(adapters: readonly IslandAdapter[], dir = "islands"): AdapterIslandFile[] {
  if (!adapters.length || !existsSync(dir)) return [];
  const files = readdirSync(dir).filter((file) => statSync(join(dir, file)).isFile()).sort();
  const found = new Map<string, AdapterIslandFile>();
  for (const file of files) {
    for (const adapter of adapters) {
      const extension = claims(file, adapter.extensions);
      if (!extension) continue;
      const name = file.slice(0, -extension.length);
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw failed(`${dir}/${file}: "${name}" is not a name an island can have - letters, digits, - and _`);
      const other = found.get(name)?.file ?? (files.includes(`${name}.tsx`) ? `${dir}/${name}.tsx` : undefined);
      if (other) throw failed(`${other} and ${dir}/${file} are both the island "${name}" - rename one`);
      found.set(name, { name, file: `${dir}/${file}`, adapter });
    }
  }
  return [...found.values()];
}

// the package as the app has it, from the app's root up
function installed(name: string, root: string): string | null {
  for (let dir = root; ; dir = dirname(dir)) {
    try {
      return (JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8")) as { version?: string }).version ?? null;
    } catch {}
    if (dirname(dir) === dir) return null;
  }
}

export function checkNeeds(adapter: IslandAdapter, root = process.cwd()): void {
  const missing: string[] = [];
  for (const [name, wanted] of Object.entries(adapter.needs)) {
    const version = installed(name, root);
    if (!version) {
      missing.push(name);
      continue;
    }
    const [major, minor = 0] = wanted.split(".").map(Number);
    const [m, n] = version.split(".").map(Number);
    if (m !== major || n! < minor) throw failed(`the ${adapter.name} islands of this app need ${name} ${wanted} or later within ${major}, and it has ${version}`);
  }
  if (missing.length) throw failed(`the ${adapter.name} islands of this app need ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not installed - bun add -d ${missing.join(" ")}`);
}

// ---------------------------------------------------------------- the types

const PROPS_DIR = "island-props";

// `interface Islands` of borgo-framework, for .borgo/page-routes.d.ts, and
// the files it names: what <Island name="Chart"> takes as props
export function writeIslandTypes(islands: readonly AdapterIslandFile[], genDir: string, write: (path: string, text: string) => void): string[] {
  const dir = join(genDir, PROPS_DIR);
  const kept = new Set<string>();
  const lines = islands.map(({ name, file, adapter }) => {
    if (file.endsWith(".tsx")) return `    ${JSON.stringify(name)}: PropsOfIsland<typeof import(${JSON.stringify(`../${file.replace(/\.tsx$/, "")}`)}).default>;`;
    const text = adapter.props?.({ path: resolve(file), code: readFileSync(file, "utf8"), to: resolve(dir) });
    if (!text) return `    ${JSON.stringify(name)}: Record<string, unknown>;`;
    mkdirSync(dir, { recursive: true });
    write(slashes(join(dir, `${name}.d.ts`)), `// generated by borgo - do not edit\n// the props of ${file}\n${text}\n`);
    kept.add(`${name}.d.ts`);
    return `    ${JSON.stringify(name)}: import("./${PROPS_DIR}/${name}").Props;`;
  });
  if (existsSync(dir)) for (const file of readdirSync(dir)) if (!kept.has(file)) rmSync(join(dir, file), { force: true });
  return lines.length ? ["  interface Islands {", ...lines, "  }"] : [];
}

// ---------------------------------------------------------- state of a module

type Node = { type: string; [key: string]: any };
const MAKERS: Record<string, readonly string[]> = {
  vue: ["ref", "shallowRef", "reactive", "shallowReactive", "customRef"],
  "@vue/reactivity": ["ref", "shallowRef", "reactive", "shallowReactive"],
  "svelte/store": ["writable"],
  "solid-js": ["createSignal"],
  "solid-js/store": ["createStore", "createMutable"],
};

/**
 * What stands at the top of a module and can change: a `let` a function of it
 * assigns, a store or a signal. In a process that renders for everybody it is
 * one value for everybody. Read off the code the server runs; what a
 * framework makes by another name is not seen, which is why this is a warning.
 */
export async function moduleState(code: string): Promise<string[]> {
  const { parseSync } = await import("oxc-parser");
  const program = parseSync("module.js", code).program as unknown as { body: Node[] };
  const makers = new Set<string>();
  const lets = new Set<string>();
  const found = new Set<string>();
  const declared: Node[] = [];
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      const known = MAKERS[String(statement.source.value)];
      for (const s of statement.specifiers as Node[]) if (known?.includes(s.imported?.name)) makers.add(s.local.name);
      continue;
    }
    const inner = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (inner?.type === "VariableDeclaration") declared.push(inner);
  }
  const names = (id: Node): string[] =>
    id.type === "Identifier" ? [id.name] : id.type === "ArrayPattern" ? id.elements.filter(Boolean).flatMap(names) : id.type === "ObjectPattern" ? id.properties.flatMap((p: Node) => names(p.value ?? p.argument)) : id.type === "AssignmentPattern" ? names(id.left) : [];
  for (const { kind, declarations } of declared) {
    for (const one of declarations as Node[]) {
      if (one.init?.type === "CallExpression" && makers.has(one.init.callee?.name)) found.add(names(one.id)[0] ?? "");
      if (kind !== "const") for (const name of names(one.id)) lets.add(name);
    }
  }
  if (lets.size) {
    // assigned inside a function: a `let` the module itself fills while it loads is a constant by the time a page is drawn
    const walk = (node: unknown, within: boolean) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return void node.forEach((one) => walk(one, within));
      const { type } = node as Node;
      const target = type === "AssignmentExpression" ? (node as Node).left : type === "UpdateExpression" ? (node as Node).argument : null;
      if (within && target) for (const name of names(target)) if (lets.has(name)) found.add(name);
      const deeper = within || type === "FunctionDeclaration" || type === "FunctionExpression" || type === "ArrowFunctionExpression";
      for (const value of Object.values(node)) walk(value, deeper);
    };
    walk(program.body, false);
  }
  found.delete("");
  return [...found];
}

// ---------------------------------------------------------------- the build

const DIR = "adapters";
// not one a file of client/ can have: entryNameRefusal keeps borgo's own scripts' prefixes
const LOADER = "islands-adapters";

// commit: what the server reads of it, written once the rest of the build has worked
export type AdapterBuild = { outputs: ClientBuild["outputs"]; loader: string; commit: () => void };

export function forgetAdapters(genDir: string): void {
  for (const name of [DIR, PROPS_DIR, ADAPTERS_INDEX, ADAPTERS_SERVER, "adapters.gen.ts"]) rmSync(join(genDir, name), { recursive: true, force: true });
}

type MetaInput = { imports?: Array<{ path: string; kind: string; external?: boolean }> };

// a compiled stylesheet leaves its component's folder: what it names beside it is named whole
const absoluteUrls = (css: string, dir: string) =>
  css.replace(/url\(\s*(["']?)(?!["']|[a-z][a-z0-9+.-]*:|\/|#)([^"')]+)\1\s*\)/gi, (_, _quote, path) => `url("${slashes(resolve(dir, path.trim()))}")`);

export async function buildAdapterIslands(
  islands: readonly AdapterIslandFile[],
  adapters: readonly IslandAdapter[],
  options: {
    genDir: string;
    dev: boolean;
    outDir: string;
    define: Record<string, string>;
    // client.config.ts's own
    configDefine?: Readonly<Record<string, string>>;
    envSwap: { path: string; contents: string } | null;
    sourceMaps: boolean;
    rename: (paths: string[]) => Promise<Map<string, string>>;
    previous?: readonly string[] | null;
    shared?: SharedBuild | null;
    warn?: (line: string) => void;
  },
  format: (log: unknown) => string = String,
): Promise<AdapterBuild> {
  const { genDir, dev, outDir, envSwap } = options;
  const root = process.cwd();
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const used = [...new Set(islands.map((island) => island.adapter))];
  for (const adapter of used) checkNeeds(adapter, root);
  const dir = join(genDir, DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "css"), { recursive: true });
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const loads = new Map<string, Promise<unknown>>();
  // from the app, never from borgo's own folder: the app's version is the one that is meant
  const load = (specifier: string) => {
    let asked = loads.get(specifier);
    if (!asked) loads.set(specifier, (asked = import(pathToFileURL(Bun.resolveSync(specifier, root)).href)));
    return asked;
  };

  const sheets = new Map<string, string>();
  const compiled = new Map<string, string>();
  const stated = new Map<string, readonly string[]>();
  const problems: string[] = [];
  const shown = (path: string) => slashes(relative(root, path));
  const compiler = (target: "client" | "server"): BunPlugin => ({
    name: `borgo-adapters-${target}`,
    setup(build) {
      for (const adapter of adapters) {
        const all = [...adapter.extensions, ...(adapter.modules ?? [])];
        const filter = new RegExp(`(?:${all.map((one) => one.replaceAll(".", "\\.")).join("|")})$`);
        build.onLoad({ filter }, async ({ path }) => {
          try {
            const done = await adapter.compile({
              path: slashes(path),
              code: await Bun.file(path).text(),
              target,
              dev,
              root: slashes(root),
              load,
              // said once, for the half that is compiled first
              warn: (message) => target === "server" && !slashes(path).includes("/node_modules/") && warn(`  ${c.terracotta(g.change)} ${shown(path)}: ${message}`),
            });
            if (target === "server") {
              if (done.css?.trim()) sheets.set(slashes(path), absoluteUrls(done.css, dirname(path)));
              stated.set(slashes(path), done.state ?? []);
              compiled.set(slashes(path), done.loader === "ts" || done.loader === "tsx" ? new Bun.Transpiler({ loader: done.loader }).transformSync(done.code) : done.code);
            }
            return { contents: done.code, loader: done.loader ?? "js" };
          } catch (error) {
            const line = `${shown(path)}: ${(error instanceof Error ? error.message : String(error)).replace(path, "").replace(slashes(path), "").replace(/^[:\s]+/, "")}`;
            if (!problems.includes(line)) problems.push(line);
            return { contents: "export default undefined;", loader: "js" };
          }
        });
      }
      // a stylesheet an island's file imports goes with those of its components
      build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
        if (target === "server") sheets.set(slashes(path), `@import ${JSON.stringify(slashes(path))};`);
        return { contents: "export default undefined;", loader: "js" };
      });
    },
  });
  const define = Object.assign({}, ...used.map((adapter) => adapter.define ?? {}), options.configDefine, options.define) as Record<string, string>;

  for (const adapter of used) {
    put(`${adapter.name}.client.js`, adapter.client);
    put(`${adapter.name}.server.js`, adapter.server);
  }
  const from = (file: string) => JSON.stringify(slashes(relative(dir, resolve(file))));

  // ---- the server's file: the islands' server halves and all they need, by the browser's rules
  put(
    "server.ts",
    [
      "// @ts-nocheck",
      "// generated by borgo - do not edit",
      ...used.map((adapter, i) => `import draw${i} from "./${adapter.name}.server.js";`),
      ...islands.map((island, i) => `import Island${i} from ${from(island.file)};`),
      "export const islands = {",
      ...islands.map((island, i) => `  ${JSON.stringify(island.name)}: (props, options) => draw${used.indexOf(island.adapter)}(Island${i}, props, options),`),
      "};",
      "",
    ].join("\n"),
  );
  const guard = serverCodeGuard(undefined, undefined, "an island may not reach it");
  const envShim: BunPlugin = {
    name: "borgo-env-shim",
    setup(build) {
      build.onLoad({ filter: /[\\/]env\.ts$/ }, (args) => (envSwap && sameFile(args.path, envSwap.path) ? { contents: envSwap.contents, loader: "ts" } : undefined));
    },
  };
  const server = await Bun.build({
    entrypoints: [join(dir, "server.ts")],
    target: "bun",
    format: "esm",
    development: dev,
    minify: !dev,
    define,
    // a file an island imports is written by the browser's build: here it has the same address
    publicPath: "/assets/",
    naming: { asset: "[name]-[hash].[ext]" },
    plugins: [guard.plugin, ...serverRoutes(), ...rulesTable(), envShim, compiler("server")],
    metafile: true,
    ...(dev ? { sourcemap: "inline" as const } : {}),
    throw: false,
  });
  const inputs = (server.metafile as { inputs?: Record<string, MetaInput> } | undefined)?.inputs ?? {};
  guard.inspect(inputs as never);
  const wrong = problems.length ? problems : guard.refused.length ? guard.refused : server.success ? [] : server.logs.map(format);
  if (wrong.length) throw new ClientBundleFailed(wrong, "the islands of other frameworks failed to build");

  // the server's graph, by absolute paths: whose stylesheets are whose, and which modules are the app's
  const graph = new Map<string, string[]>();
  for (const [path, input] of Object.entries(inputs)) {
    graph.set(slashes(resolve(path)), (input.imports ?? []).filter((one) => !one.external).map((one) => slashes(resolve(one.path))));
  }
  for (const path of graph.keys()) {
    if (path.includes("/node_modules/") || path.includes(`/${slashes(genDir)}/`) || !/^[^.]/.test(relative(root, path)) || isAbsolute(relative(root, path))) continue;
    const code = compiled.get(path) ?? (/\.tsx?$/.test(path) ? new Bun.Transpiler({ loader: path.endsWith("x") ? "tsx" : "ts" }).transformSync(readFileSync(path, "utf8")) : /\.m?js$/.test(path) ? readFileSync(path, "utf8") : "");
    const state = [...new Set([...(stated.get(path) ?? []), ...(code ? await moduleState(code) : [])])];
    if (state.length) {
      warn(
        `  ${c.terracotta(g.change)} ${shown(path)}: ${state.join(", ")} ${state.length === 1 ? "stands" : "stand"} at the top of the module, and on the server a module is one for every visitor - what one page writes there, the next reads. Make it inside the component, or pass it as a prop [BORGO_E4163]`,
      );
    }
  }

  // ---- the stylesheets, one per island
  const cssOf = new Map<string, string[]>();
  const styled: string[] = [];
  islands.forEach((island) => {
    const seen = new Set<string>();
    const own: string[] = [];
    const visit = (path: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      for (const next of graph.get(path) ?? []) visit(next);
      if (sheets.has(path)) own.push(path);
    };
    visit(slashes(resolve(island.file)));
    cssOf.set(island.name, []);
    if (!own.length) return;
    const lines = own.map((path) => {
      const name = `css/${Bun.hash(path).toString(16)}.css`;
      put(name, sheets.get(path)!);
      return `@import ${JSON.stringify(`./${name}`)};`;
    });
    put(`${island.name}.css`, `${lines.join("\n")}\n`);
    styled.push(island.name);
  });
  const written: ClientBuild["outputs"] = [];
  const kept = new Set(options.previous ?? []);
  const undo = () => {
    for (const { path } of written) if (!kept.has(slashes(path).split("/").pop()!)) rmSync(path, { force: true });
  };
  if (styled.length) {
    const css = await Bun.build({
      entrypoints: styled.map((name) => join(dir, `${name}.css`)),
      outdir: outDir,
      minify: !dev,
      naming: { entry: "island-[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
      publicPath: "/assets/",
      throw: false,
    });
    written.push(...css.outputs.map((o) => ({ path: o.path, kind: o.kind, hash: o.hash, size: o.size })));
    if (!css.success) {
      undo();
      throw new ClientBundleFailed(css.logs.map(format), "the stylesheets of the islands failed to build");
    }
    for (const name of styled) {
      const file = css.outputs.map((o) => slashes(o.path).split("/").pop()!).find((one) => one.startsWith(`island-${name}-`) && one.endsWith(".css") && !one.slice(`island-${name}-`.length).includes("-"));
      if (!file) throw new Error(`the bundler wrote no stylesheet for the island ${name}`);
      cssOf.set(name, [file]);
    }
  }

  // ---- the browser's files
  for (const { name, file, adapter } of islands) {
    put(`${name}.ts`, ["// @ts-nocheck", "// generated by borgo - do not edit", `import Component from ${from(file)};`, `import start from "./${adapter.name}.client.js";`, "export const island = (el, props, options) => start(el, Component, props, options);", ""].join("\n"));
  }
  put(
    `${LOADER}.ts`,
    [
      "// @ts-nocheck",
      "// generated by borgo - do not edit",
      'import { startAdapterIslands } from "borgo-framework/adapter-islands";',
      "const loader = startAdapterIslands({",
      ...islands.map(({ name }) => `  ${JSON.stringify(name)}: { load: () => import("./${name}"), css: ${JSON.stringify(cssOf.get(name))} },`),
      "}, import.meta.url);",
      "export const mount = loader.mount;",
      "",
    ].join("\n"),
  );
  let client: ClientBuild;
  try {
    client = (await buildClientEntries(
      {
        dev,
        outDir,
        define: options.define,
        envSwap,
        sourceMaps: options.sourceMaps,
        rename: options.rename,
        previous: options.previous ?? null,
        entries: [{ name: LOADER, file: slashes(join(dir, `${LOADER}.ts`)) }],
        config: { define, plugins: [compiler("client")] },
        shared: options.shared ?? null,
        failing: { title: "the islands of other frameworks failed to build", who: "an island may not reach it", problems },
      },
      format,
    ))!;
  } catch (error) {
    undo();
    throw error;
  }
  written.push(...client.outputs);

  const index: AdapterIndex = {
    js: client.index[LOADER]!.js,
    preload: client.index[LOADER]!.preload,
    islands: Object.fromEntries(islands.map(({ name }) => [name, { js: client.filesOf(slashes(join(dir, `${name}.ts`))), css: cssOf.get(name)! }])),
  };
  // the server's file last but one, the index last: a boot that finds the index finds what it names
  const artifact = server.outputs.find((o) => o.kind === "entry-point")!;
  const text = await artifact.text();
  return {
    outputs: written,
    loader: index.js,
    commit() {
      writeFileSync(join(genDir, `${ADAPTERS_SERVER}.tmp`), text);
      renameSync(join(genDir, `${ADAPTERS_SERVER}.tmp`), join(genDir, ADAPTERS_SERVER));
      writeFileSync(join(genDir, ADAPTERS_INDEX), `${JSON.stringify(index, null, 1)}\n`);
    },
  };
}

// .borgo/adapters.gen.ts: what the pages' entries register <Island> with, in an app with islands of an adapter
export const adaptersSource = (names: readonly string[], loader: string): string =>
  [
    "// @ts-nocheck",
    "// generated by borgo - do not edit",
    'import { createElement, useEffect, useId, useRef } from "react";',
    'import { adapterElement } from "borgo-framework/adapter-islands";',
    "",
    `const names = ${JSON.stringify(names)};`,
    "let asked;",
    "// the loader stands beside this file, wherever the build's files are served from",
    `const load = () => (asked ??= import(new URL(${JSON.stringify(loader)}, import.meta.url).href));`,
    "export const adapters = Object.fromEntries(names.map((name) => [name, () => null]));",
    "export const islandElement = adapterElement({ createElement, useEffect, useId, useRef }, names, load);",
    "",
  ].join("\n");
