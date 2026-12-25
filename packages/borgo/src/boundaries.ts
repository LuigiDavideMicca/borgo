// "use client" boundaries (BORGO_ENGINE=2): what of them is pure, so that it is tested without building an app.
//
// A page that exports `hydrate = false` is a server page: its components never reach a browser. With
// BORGO_ENGINE=2 at the build and at the start, a module of its graph that begins with "use client" - the app's
// own or a package's - is a boundary: the server renders its components where they stand, the browser gets the
// module in a bundle of that page and hydrates each of them as a root of its own. Four parts are here:
//
//   moduleFacts      one source file: has it the directive, what it imports, what it exports
//   classifyPages    the graph of each server page, cut at its client modules; the table of what can cross
//   serverManifestSource / boundaryEntrySource   the two generated files: the server's table, the page's entry
//   crossProps       what a server component hands a client component, as the browser will read it back
//
// Nothing here runs without the switch: build.ts and server.ts ask for it behind islandScopeBuild.
import { BorgoError } from "./errors";
import { OnlyIfDrawn } from "./only-if-drawn";

// ---------------------------------------------------------------- one module

// what an import or a re-export takes from the module it names: these names, or every one ("*"). A re-export
// also says under which name the module hands it on (`as`): "*" for `export * from`, which hands on each name as
// it is. What a module only hands on is taken from it when somebody asks for that name, and not before
export type ModuleEdge = { request: string; names: string[] | "*"; as?: string };
export type ModuleFacts = {
  // "use client" in the directive prologue: the literal text, before any statement
  client: boolean;
  // import/export syntax; a CommonJS file has none, and its exports cannot be read from its source
  esm: boolean;
  edges: ModuleEdge[];
  // the names it exports itself ("default" among them), and the modules whose names it exports again with `export *`
  exports: string[];
  stars: string[];
};

type ParsedName = { kind: string; name: string | null };
type Parsed = {
  program: { body: { type: string; directive?: unknown }[] };
  module: {
    hasModuleSyntax: boolean;
    staticImports: { moduleRequest: { value: string }; entries: { importName: ParsedName; isType: boolean }[] }[];
    staticExports: { entries: { moduleRequest: { value: string } | null; importName: ParsedName; exportName: ParsedName; isType: boolean }[] }[];
    dynamicImports: { moduleRequest: { start: number; end: number } }[];
  };
};
export type ParseSync = (file: string, source: string) => Parsed;

// a cheap no: a file without these bytes cannot carry the directive
const MAY_BE_CLIENT = "use client";

export function useClientDirective(parsed: Pick<Parsed, "program">, source: string): boolean {
  if (!source.includes(MAY_BE_CLIENT)) return false;
  // the prologue: the expression statements made of one string that come before anything else. The parser gives
  // each its text as written, so "use\x20client" is not the directive, as it is not for a bundler
  for (const node of parsed.program.body) {
    if (node.type !== "ExpressionStatement" || typeof node.directive !== "string") return false;
    if (node.directive === "use client") return true;
  }
  return false;
}

// `requires`: what a CommonJS file asks for, which the parser's module record does not list
export function moduleFacts(file: string, source: string, parse: ParseSync, requires: (source: string) => string[] = () => []): ModuleFacts {
  const parsed = parse(file, source);
  const record = parsed.module;
  const edges: ModuleEdge[] = [];
  const exports = new Set<string>();
  const stars: string[] = [];
  for (const one of record.staticImports) {
    // `import type`, and an import whose every name is a type, are gone before anything runs
    if (one.entries.length && one.entries.every((e) => e.isType)) continue;
    const names: string[] = [];
    let all = false;
    for (const e of one.entries) {
      if (e.isType) continue;
      if (e.importName.kind === "Name") names.push(e.importName.name!);
      else if (e.importName.kind === "Default") names.push("default");
      else all = true;
    }
    edges.push({ request: one.moduleRequest.value, names: all ? "*" : names });
  }
  for (const one of record.staticExports) {
    for (const e of one.entries) {
      if (e.isType) continue;
      if (e.moduleRequest) {
        const taken = e.importName.kind === "Name" ? [e.importName.name!] : "*";
        edges.push({ request: e.moduleRequest.value, names: taken, as: e.exportName.kind === "Name" ? e.exportName.name! : e.exportName.kind === "Default" ? "default" : "*" });
        // `export * from`: its names are that module's; `export * as ns from` and `export { a as b } from` have one
        if (e.exportName.kind === "None") stars.push(e.moduleRequest.value);
      }
      if (e.exportName.kind === "Name") exports.add(e.exportName.name!);
      else if (e.exportName.kind === "Default") exports.add("default");
    }
  }
  for (const one of record.dynamicImports) {
    // import("./x") with its address written out; a computed one names nothing a build can follow
    const text = source.slice(one.moduleRequest.start, one.moduleRequest.end);
    const literal = /^(["'])((?:(?!\1)[^\\\n])*)\1$/.exec(text);
    if (literal) edges.push({ request: literal[2]!, names: "*" });
  }
  if (!record.hasModuleSyntax) for (const request of requires(source)) edges.push({ request, names: "*" });
  return { client: useClientDirective(parsed, source), esm: record.hasModuleSyntax, edges, exports: [...exports].sort(), stars };
}

// ---------------------------------------------------------------- the graph

export type GraphIo = {
  read: (file: string) => string;
  // the file a request names from a file, as the runtime resolves it; null for what is no file (a built-in)
  resolve: (request: string, from: string) => string | null;
  parse: ParseSync;
  requires?: (source: string) => string[];
};

export type ClientModule = { file: string; names: string[] };
export type PageBoundaries = {
  // the client modules the page's server components reach, by path, and of each the exports that can cross.
  // The table of the page is these, flattened in this order: a reference is an index into it
  modules: ClientModule[];
  // whether any of what those modules import is borgo-framework: the page's entry then registers what
  // borgo's own components read in a browser
  borgo: boolean;
};
export type Classified = {
  pages: Record<string, PageBoundaries>;
  // every module a server component reaches without passing a boundary: none of them is in a browser bundle
  // because of these pages
  server: string[];
  client: string[];
  // what the build says and does not refuse (BORGO_E4155)
  warnings: string[];
};

export class BoundaryBuildError extends BorgoError {
  constructor(message: string, code = "BORGO_E4150") {
    super(code, `${message} [${code}]`);
  }
}

// what is read as a module: scripts. A stylesheet, a picture or a JSON file imported by a component is not walked
const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
// never walked: React is the same module on both sides and has no boundary in it; borgo's own modules are not
// server components of the app
const OPAQUE = /^(?:react|react-dom|scheduler|borgo-framework)(?:\/|$)/;
const BORGO = /^borgo-framework(?:\/|$)/;

export function classifyPages(pages: readonly { file: string; roots: readonly string[] }[], io: GraphIo, where: (file: string) => string = (file) => file): Classified {
  const facts = new Map<string, ModuleFacts>();
  const factsOf = (file: string): ModuleFacts => {
    let known = facts.get(file);
    if (!known) facts.set(file, (known = moduleFacts(file, io.read(file), io.parse, io.requires)));
    return known;
  };
  const target = (request: string, from: string): string | null => {
    if (OPAQUE.test(request)) return null;
    const file = io.resolve(request, from);
    return file && SCRIPT.test(file) ? file : null;
  };
  // every name a module exports, through `export *` (which never carries a default)
  const namesOf = (file: string, seen = new Set<string>()): string[] => {
    if (seen.has(file)) return [];
    seen.add(file);
    const own = factsOf(file);
    const names = new Set(own.exports);
    for (const request of own.stars) {
      const from = target(request, file);
      if (from) for (const name of namesOf(from, seen)) if (name !== "default") names.add(name);
    }
    return [...names].sort();
  };
  // does anything a client module brings with it ask for borgo-framework. An <Island> is a component hydrated
  // alone on a page that is not: what a client module draws is hydrated already, and the page's entry registers
  // no islands, so the module that imports it by name is refused (BORGO_E4156)
  const borgoBelow = new Map<string, boolean>();
  const usesBorgo = (file: string): boolean => {
    const known = borgoBelow.get(file);
    if (known !== undefined) return known;
    borgoBelow.set(file, false);
    let uses = false;
    for (const edge of factsOf(file).edges) {
      if (BORGO.test(edge.request)) {
        if (edge.names !== "*" && edge.names.includes("Island")) {
          throw new BoundaryBuildError(`${where(file)} imports Island from ${edge.request} and is a client component of a server page: inside a client component the component is rendered directly, without <Island> - it is hydrated with the component that draws it`, "BORGO_E4156");
        }
        uses = true;
      } else {
        const next = target(edge.request, file);
        if (next && usesBorgo(next)) uses = true;
      }
      // no stopping at the first yes: every module below is looked at for the <Island>
    }
    borgoBelow.set(file, uses);
    return uses;
  };

  const server = new Set<string>();
  const client = new Set<string>();
  const warnings = new Set<string>();
  const out: Record<string, PageBoundaries> = {};
  for (const page of pages) {
    const taken = new Map<string, Set<string> | "*">();
    // of each server module, the names asked of it so far; walked again when more are asked
    const asked = new Map<string, Set<string> | "*">();
    const queue: [string, readonly string[] | "*"][] = page.roots.map((root) => [root, "*"]);
    const take = (file: string, names: readonly string[] | "*") => {
      const had = taken.get(file);
      if (names === "*" || had === "*") taken.set(file, "*");
      else {
        const all = had ?? new Set<string>();
        for (const name of names) all.add(name);
        taken.set(file, all);
      }
    };
    while (queue.length) {
      const [file, names] = queue.pop()!;
      const before = asked.get(file);
      // the names not asked of it before: what it hands on is followed for these only
      let fresh: readonly string[] | "*";
      if (before === "*") continue;
      if (names === "*") {
        fresh = "*";
        asked.set(file, "*");
      } else {
        const known = before ?? new Set<string>();
        fresh = names.filter((name) => !known.has(name));
        if (before && !fresh.length) continue;
        for (const name of fresh) known.add(name);
        asked.set(file, known);
      }
      const own = factsOf(file);
      if (own.client) throw new BoundaryBuildError(`${where(file)} begins with "use client" and is a page, a layout or a slot of a page that says hydrate = false: a server page is a server component, and what a browser runs of it is in the modules it imports - move the directive there, or let the page hydrate`);
      server.add(file);
      for (const edge of own.edges) {
        // what the module imports for itself is asked the first time it is reached, and only then
        if (edge.as === undefined && before !== undefined) continue;
        const next = target(edge.request, file);
        if (!next) continue;
        let wanted: readonly string[] | "*" = edge.names;
        if (edge.as === "*" && edge.names === "*") {
          // `export * from`: the names asked of this module that it does not export itself, never the default
          wanted = fresh === "*" ? "*" : fresh.filter((name) => name !== "default" && !own.exports.includes(name));
          if (wanted !== "*" && !wanted.length) continue;
          if (factsOf(next).client) {
            const has = namesOf(next);
            take(next, wanted === "*" ? has.filter((name) => name !== "default") : wanted.filter((name) => has.includes(name)));
            continue;
          }
        } else if (edge.as !== undefined && fresh !== "*" && !fresh.includes(edge.as)) continue;
        if (factsOf(next).client) take(next, wanted);
        else queue.push([next, wanted]);
      }
    }
    const modules: ClientModule[] = [];
    let borgo = false;
    for (const file of [...taken.keys()].sort()) {
      client.add(file);
      if (!factsOf(file).esm) {
        throw new BoundaryBuildError(`${where(file)} begins with "use client" and has no import or export statement (a CommonJS file): which components it exports cannot be read from it, so it cannot be a boundary - import the package's ES module build, or wrap what you use of it in a "use client" module of the app`);
      }
      const all = namesOf(file);
      const asked = taken.get(file)!;
      // a name asked for that the module does not export is the runtime's error to say, with its line
      const names = asked === "*" ? all : all.filter((name) => asked.has(name));
      if (names.length) modules.push({ file, names });
      if (usesBorgo(file)) borgo = true;
    }
    if (modules.length) out[page.file] = { modules, borgo };
    // A client module that exports again what a module WITHOUT the directive wrote makes that value a client
    // component of the page - and it is one value: where a server module of the page imports it from the module
    // that wrote it, it is a boundary too, and what it is passed there is sent. Said, since nothing in that
    // server module's own imports shows it
    for (const [file, names] of [...taken].sort(([a], [b]) => (a < b ? -1 : 1))) {
      for (const edge of factsOf(file).edges) {
        if (edge.as === undefined) continue;
        const from = target(edge.request, file);
        if (!from || factsOf(from).client || !asked.has(from)) continue;
        // the names of `from` this edge hands on that the page takes: [its name there, the name it is taken by]
        const handed: [string, string][] =
          edge.as === "*" && edge.names === "*"
            ? namesOf(from).filter((name) => name !== "default" && (names === "*" || names.has(name))).map((name) => [name, name])
            : edge.names !== "*" && (names === "*" || names.has(edge.as))
              ? edge.names.map((name): [string, string] => [name, edge.as!])
              : [];
        for (const [name] of handed) {
          const by = [...asked.keys()].sort().find((importer) => factsOf(importer).edges.some((e) => (e.names === "*" || e.names.includes(name)) && !(e.as === "*" && e.names === "*") && target(e.request, importer) === from));
          if (!by) continue;
          warnings.add(
            `${where(page.roots[0] ?? page.file)}: ${name} of ${where(from)} is a client component of this page because ${where(file)} ("use client") exports it again, and ${where(by)} imports it from ${where(from)} as well: it is one value, so there too it is rendered as a boundary and its props are sent to the browser - import it from the client module everywhere, or write "use client" in ${where(from)} [BORGO_E4155]`,
          );
        }
      }
    }
  }
  return { pages: out, server: [...server].sort(), client: [...client].sort(), warnings: [...warnings] };
}

// ---------------------------------------------------------------- the two generated files

// The table of a page: one entry per name of each client module, in the order of PageBoundaries. The server's
// manifest and the page's entry are written from the same list, so index i is the same component on both sides.
export const boundaryTable = (page: PageBoundaries): { file: string; name: string }[] => page.modules.flatMap((m) => m.names.map((name) => ({ file: m.file, name })));

const member = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

// .borgo/boundaries.gen.ts: for each server page, the values of its table, imported when the page is first
// rendered. `specifier` turns a file into what the generated module imports it by
export function serverManifestSource(pages: Record<string, PageBoundaries>, specifier: (file: string) => string): string {
  const lines = ["// generated by borgo - do not edit", "export const boundaries: Record<string, () => Promise<unknown[]>> = {"];
  for (const file of Object.keys(pages).sort()) {
    const page = pages[file]!;
    const loads = page.modules.map((m) => `import(${JSON.stringify(specifier(m.file))}).then((m) => [${m.names.map((name) => `m${member(name)}`).join(", ")}])`);
    lines.push(`  ${JSON.stringify(file)}: () => Promise.all([${loads.join(", ")}]).then((found) => found.flat()),`);
  }
  lines.push("};", "");
  return lines.join("\n");
}

// how boundary-runtime.js asks the islands' entry for the islands among server children shown later
// (islandsShownLater, below): the statement an app without islands is not sent
export const ISLANDS_ASK = "if (m.i) try { m.i = self.__bi?.(); } catch {}";

// how boundary-runtime.js names boundary-nest.js, beside it
export const NEST_IMPORT = "./boundary-nest.js";

// .borgo/b-<page>.tsx: the entry of one server page. The runtime is written INTO it (it is small, and a module of
// its own would be one more request on every such page), then the page's client modules by the names of its
// table, then the call. `runtime` is the text of boundary-runtime.js
// `islands: false`: the app has no island, so nothing answers the runtime's question about the islands shown later
// (ISLANDS_ASK), and the entry is written without it
export function boundaryEntrySource(page: PageBoundaries, runtime: string, specifier: (file: string) => string, options: { theme?: string | null; nest?: string; islands?: boolean } = {}): string {
  // The one file the runtime may ask for later, boundary-nest.js, by the name the build gave it (`nest`): beside
  // the entry, wherever that is served from. The bundler is told to leave that import as it is written (the
  // build's `external`): following it, it would add its own loader for such imports to the chunk every page
  // shares, more bytes than the file itself
  if (options.islands === false && !runtime.includes(ISLANDS_ASK)) throw new Error(`boundary-runtime.js no longer asks for the islands shown later as boundaries.ts names it (${ISLANDS_ASK})`);
  const asked = options.islands === false ? runtime.replace(ISLANDS_ASK, () => "") : runtime;
  const body = asked.replace(/^export /gm, "").replace(`import("${NEST_IMPORT}")`, () => `import(${JSON.stringify(options.nest ? `./${options.nest}` : NEST_IMPORT)})`);
  const imports: string[] = [];
  const table: string[] = [];
  page.modules.forEach((m, i) => {
    const locals = m.names.map((name, j) => {
      table.push(`c${i}_${j}`);
      return `${name === "default" ? "default" : /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)} as c${i}_${j}`;
    });
    imports.push(`import { ${locals.join(", ")} } from ${JSON.stringify(specifier(m.file))};`);
  });
  // what borgo's own components read in a browser, as the islands' entry registers it: only on a page one of
  // whose client modules imports borgo-framework
  const borgo = page.borgo
    ? [
        'import { Fragment, createContext, useContext, useSyncExternalStore } from "react";',
        'import { preload } from "react-dom";',
        `import { ${options.theme ? "configureTheme, " : ""}registerCsrf, registerImageRuntime } from "borgo-framework/internal";`,
        'import { wrapBoundary } from "borgo-framework/boundary";',
        'import { imagesRuntime } from "./images-runtime.gen";',
        "registerImageRuntime(imagesRuntime);",
        "registerCsrf({ createElement: h, createContext, useContext, useSyncExternalStore, Fragment, preload });",
        ...(options.theme ? [`configureTheme(${options.theme});`] : []),
      ]
    : [];
  return ["// @ts-nocheck", "// generated by borgo - do not edit", body.trimEnd(), ...imports, ...borgo, `boot([${table.join(", ")}]${page.borgo ? ", wrapBoundary" : ""});`, ""].join("\n");
}

// What the islands' entry (.borgo/islands-client.tsx) ends with in an app whose server pages have boundaries, in
// place of its one call of mountIslands. An island among the server children a client component did not draw waits
// in a <template>, where the entry does not find it; when the component shows them, the page's runtime asks the
// islands' entry to look again (self.__bi, boundary-runtime.js), and no island is hydrated a second time. A global
// and not an import: the two entries may be two bundles (borgo dev), and either may run first.
// `hydrate`: the name the entry hydrates an island by
export const islandsShownLater = (hydrate: string): string[] => [
  "// an island among server children that a client component of the page shows later: the page's boundaries ask",
  "// for it when they show them, and no island is hydrated twice",
  "const mounted = new WeakSet<Element>();",
  `const once = ((el: Element, tree: Parameters<typeof hydrateRoot>[1]) => (mounted.has(el) ? undefined : (mounted.add(el), ${hydrate}(el, tree)))) as typeof hydrateRoot;`,
  "const mountAll = () => mountIslands({ createElement, hydrateRoot: once, islands });",
  "mountAll();",
  "(self as unknown as { __bi?: () => void }).__bi = mountAll;",
];

// the name of a page's entry: of the page's file, and unlike any other page's
export function boundaryEntryName(file: string, taken: Set<string>): string {
  const stem = file.replace(/\.tsx$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  let name = `b-${stem}`;
  for (let i = 2; taken.has(name); i++) name = `b-${stem}-${i}`;
  taken.add(name);
  return name;
}

// ---------------------------------------------------------------- what crosses

// A reference: which entry of the page's table a boundary's component is - the entry itself, or a component held
// by it under a name (Tabs.List, where Tabs is what the module exports)
export type BoundaryRef = number | [number, string];

const ELEMENT = Symbol.for("react.transitional.element");
const hasOwn = Object.prototype.hasOwnProperty;

// The table of a page as the server reads it: a component -> its reference, by identity. No name and no path
// comes from a request: a reference is found only for a value the page's own modules exported
export function referenceTable(values: readonly unknown[]): WeakMap<object, BoundaryRef> {
  const table = new WeakMap<object, BoundaryRef>();
  const holds = (v: unknown): v is object => v !== null && (typeof v === "function" || typeof v === "object");
  values.forEach((value, i) => {
    if (holds(value) && !table.has(value)) table.set(value, i);
  });
  // then what each holds under a name of its own: <Dialog.Title>, <Tabs.List>. After every export, so that a
  // component exported by itself is found as itself
  values.forEach((value, i) => {
    if (!holds(value) || (value as { $$typeof?: unknown }).$$typeof !== undefined) return;
    for (const key of Object.keys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      const inner = desc && "value" in desc ? desc.value : undefined;
      if (!holds(inner) || table.has(inner)) continue;
      if (typeof inner === "function" || (inner as { $$typeof?: unknown }).$$typeof !== undefined) table.set(inner, [i, key]);
    }
  });
  return table;
}

// What is loaded once for the life of a process, and asked for by every request: the promise is kept, except one
// that was rejected - the request that met it has its error, and the next one tries again
export function onceLoaded<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () =>
    (kept ??= load().catch((error) => {
      kept = undefined;
      throw error;
    }));
}

export class BoundaryPropError extends BorgoError {
  readonly path: string;
  constructor(what: string, path: string, component: string) {
    super("BORGO_E4151", `${what} cannot be passed from a server component to a client component: ${path} of <${component}> [BORGO_E4151]`);
    this.name = "BoundaryPropError";
    this.path = path;
  }
}

// how deep below props a list or an object may stand
const MAX_DEPTH = 64;

const at = (path: string, key: string | number) => (typeof key === "number" ? `${path}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);

export type Crossed = {
  // what is written in the document for the browser: JSON and nothing else. undefined when there are no props
  wire: Record<string, unknown> | undefined;
  // where in `wire` a server child stands: [its number, ...the keys down to it]. The browser puts the slot
  // there: under a key `wire` has nothing at that place, in a list it has 0
  slots: (string | number)[][];
  // what the component is given on the server: the same values the browser reads back, each server child the
  // element `slot` made for it
  local: Record<string, unknown>;
};

// What a server component hands a client component. JSON crosses: strings, finite numbers, booleans, null, arrays
// and plain objects of those. A React element crosses as a slot: server-rendered HTML the client component places.
// Nothing else does, and what does not is refused by name - a function, a symbol, a bigint, a number JSON cannot
// write, an instance of a class (a Date, a Map, a promise), undefined in a list, an object that holds itself.
// `slot(node, guarded)` registers a server child and answers [its number, the element that stands for it on the
// server]. guarded: the child was wrapped in <OnlyIfDrawn>, and is what that held: sent only where it is drawn.
export function crossProps(props: unknown, slot: (node: unknown, guarded?: boolean) => [number, unknown], component = "Component"): Crossed {
  const slots: (string | number)[][] = [];
  const open = new Set<object>();
  const refuse = (what: string, path: string): never => {
    throw new BoundaryPropError(what, path, component);
  };
  const out = { w: undefined as unknown, l: undefined as unknown };
  // 0: nothing there (undefined); 1: a value; 2: a server child, which the wire names in `slots` and not in place
  const walk = (v: unknown, path: string, keys: (string | number)[], inList: boolean): 0 | 1 | 2 => {
    switch (typeof v) {
      case "string":
      case "boolean":
        out.w = out.l = v;
        return 1;
      case "number":
        if (!Number.isFinite(v)) refuse(`${v} (a number JSON cannot write)`, path);
        out.w = out.l = v;
        return 1;
      case "undefined":
        // a prop that is undefined is a prop that is not there, on both sides
        if (inList) refuse("undefined in a list", path);
        return 0;
      case "function":
        return refuse(`a function${(v as { name?: string }).name ? ` (${(v as { name: string }).name})` : ""}`, path);
      case "symbol":
        return refuse("a symbol", path);
      case "bigint":
        return refuse("a bigint", path);
    }
    if (v === null) {
      out.w = out.l = null;
      return 1;
    }
    const o = v as Record<string, unknown>;
    if (o.$$typeof === ELEMENT) {
      const [k, element] = o.type === OnlyIfDrawn ? slot((o.props as { children?: unknown } | null)?.children, true) : slot(v);
      slots.push([k, ...keys]);
      // in a list its place is kept (0); under a key nothing is written
      out.w = 0;
      out.l = element;
      return 2;
    }
    if (open.has(o)) refuse("an object that holds itself", path);
    // the walk is one call per level: data deeper than any component is given is refused here, as this request's
    // error, before it could end the walk's stack and read as something the renderer does not take
    if (keys.length > MAX_DEPTH) refuse(`a value nested more than ${MAX_DEPTH} levels deep`, path);
    open.add(o);
    if (Array.isArray(o)) {
      const w = new Array(o.length);
      const l = new Array(o.length);
      for (let i = 0; i < o.length; i++) {
        // a hole is undefined when it is read
        walk(o[i], at(path, i), [...keys, i], true);
        w[i] = out.w;
        l[i] = out.l;
      }
      open.delete(o);
      out.w = w;
      out.l = l;
      return 1;
    }
    const proto = Object.getPrototypeOf(o);
    if (proto !== Object.prototype && proto !== null) {
      const name = (proto as { constructor?: { name?: unknown } } | null)?.constructor?.name;
      refuse(typeof name === "string" && name ? `an instance of ${name}` : "an object that is not a plain object", path);
    }
    // without a prototype: a key of the data cannot be one of Object.prototype's, here or where JSON writes it
    const w: Record<string, unknown> = Object.create(null);
    const l: Record<string, unknown> = {};
    for (const key of Object.keys(o)) {
      // React copies props by assignment, and an assignment to __proto__ gives the copy a prototype: the one key
      // that would make what the component reads differ from what was written
      if (key === "__proto__") refuse("a key named __proto__", at(path, key));
      const got = walk(o[key], at(path, key), [...keys, key], false);
      if (got === 1) w[key] = out.w;
      if (got) l[key] = out.l;
    }
    open.delete(o);
    out.w = w;
    out.l = l;
    return 1;
  };
  if (props === null || typeof props !== "object") return { wire: undefined, slots, local: {} };
  walk(props, "props", [], false);
  const wire = out.w as Record<string, unknown>;
  return { wire: Object.keys(wire).length ? wire : undefined, slots, local: out.l as Record<string, unknown> };
}

// What a document's markers carry after their number, and its script first: 8 characters of 0-9a-z drawn for one
// render (41 bits). It is not the nonce and is not made from it: a copy kept by the page cache is replayed with
// another nonce in place of the render's wherever those bytes stand, and a nonce in a comment could be read by
// markup that cannot run a script. A kept copy keeps its token: what its HTML holds was written before it was drawn
export function boundaryToken(): string {
  // 252 is seven whole runs of the 36 letters: a byte from there up would make the first four more likely, and is
  // drawn again
  let token = "";
  while (token.length < 8) {
    for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
      if (byte < 252 && token.length < 8) token += (byte % 36).toString(36);
    }
  }
  return token;
}

export class BoundaryGuardError extends BorgoError {
  constructor() {
    super("BORGO_E4152", "<OnlyIfDrawn> guards the children a server component passes to a client component, and stands directly in the prop: <Gate><OnlyIfDrawn>...</OnlyIfDrawn></Gate>. Here it is drawn by a server component, where it would guard nothing and what it holds would be sent [BORGO_E4152]");
    this.name = "BoundaryGuardError";
  }
}

// what borgo dev says, once per component and page, when a client component left server children undrawn
export const undrawnNotice = (component: string, file: string) =>
  `borgo: <${component}> in pages/${file} did not draw the server children it was given. They were rendered and sent all the same, hidden in a <template>, for when it shows them: if a visitor must not receive them, decide on the server what to pass, or wrap them in <OnlyIfDrawn> [BORGO_E4153]`;

// what a server says, once per page and reason, when react-dom/server rendered a page with boundaries in place
// of borgo's renderer
export const boundariesByReactNotice = (file: string, why: string) =>
  `borgo: pages/${file} has "use client" boundaries and was rendered by react-dom/server (${why === "off" ? "the page renderer is off" : why === "BORGO_SSR=react" ? why : "the page renderer does not take it"}): the page is the same and answers the same, but the browser renders each boundary anew instead of hydrating it [BORGO_E4154]`;

const componentName = (type: unknown): string => {
  const named = type as { displayName?: unknown; name?: unknown } | null;
  return typeof named?.displayName === "string" && named.displayName ? named.displayName : typeof named?.name === "string" && named.name ? named.name : "Component";
};

// What the renderer is handed with a server page that has boundaries (engine.js, layers): the token of this
// document, and what to do with a component it meets in the server layer. `records` is emptied and becomes
// [token, record of boundary 1, ...]. `table`: the page's client components (referenceTable). `on.nested`: a
// boundary of this document stands among the server children of another - the one thing the browser needs
// boundary-nest.js for, so the document names that file only then
export function boundaryLayers(
  table: WeakMap<object, BoundaryRef>,
  records: (string | BoundaryRecord | 0)[],
  on: { undrawn?: (component: string) => void; nested?: () => void } = {},
) {
  const token = boundaryToken();
  records.length = 0;
  records.push(token);
  return {
    token,
    // is it a client component of the page
    has: (type: unknown): boolean => type !== null && (typeof type === "function" || typeof type === "object") && table.has(type),
    // a client component of the page's table: recorded with what crosses, and rendered with what the browser
    // will read back. Anything else is a server component (null)
    bound(type: unknown, props: unknown, slot: (node: unknown, guarded?: boolean) => [number, unknown], inside = false): { n: number; props: Record<string, unknown> } | null {
      // (one that stood directly in a prop of a client component never comes here: crossProps took it)
      if (type === OnlyIfDrawn) throw new BoundaryGuardError();
      if (type === null || (typeof type !== "function" && typeof type !== "object")) return null;
      const ref = table.get(type);
      if (ref === undefined) return null;
      const crossed = crossProps(props, slot, componentName(type));
      if (inside) on.nested?.();
      return { n: records.push(boundaryRecord(ref, crossed)) - 1, props: crossed.local };
    },
    // a Suspense that failed took these boundaries' markup with it: their props are not written either. The
    // place is kept, so that the ones after them keep their numbers
    unbound(numbers: readonly number[]): void {
      for (const n of numbers) records[n] = 0;
    },
    // a client component did not draw server children it was given: they were sent all the same, in a template
    undrawn(type: unknown): void {
      on.undrawn?.(componentName(type));
    },
  };
}

// One boundary of a document, as the page's script carries it: [reference, props?, slots?], shortest first
export type BoundaryRecord = [BoundaryRef] | [BoundaryRef, Record<string, unknown>] | [BoundaryRef, Record<string, unknown> | 0, (string | number)[][]];

export function boundaryRecord(ref: BoundaryRef, crossed: Pick<Crossed, "wire" | "slots">): BoundaryRecord {
  if (crossed.slots.length) return [ref, crossed.wire ?? 0, crossed.slots];
  return crossed.wire ? [ref, crossed.wire] : [ref];
}
