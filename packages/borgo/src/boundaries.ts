// "use client" boundaries (BORGO_ENGINE=2): what of them is pure, so that it is tested without building an app.
//
// A page that exports `hydrate = false` is a server page: its components never reach a browser. With
// BORGO_ENGINE=2 at the build and at the start, a module of its graph that begins with "use client" - the app's
// own or a package's - is a boundary: the server renders its components where they stand, the browser gets the
// module in a bundle of that page and hydrates each of them where it stands, all in one React tree. Four parts are here:
//
//   moduleFacts      one source file: has it the directive, what it imports, what it exports
//   classifyPages    the graph of each server page, cut at its client modules; the table of what can cross
//   serverManifestSource / boundaryEntrySource   the two generated files: the server's table, the page's entry
//   crossProps       what a server component hands a client component, as the browser will read it back
//
// Nothing here runs without the switch: build.ts and server.ts ask for it behind islandScopeBuild.
import { BorgoError } from "./errors";
import { Kept } from "./kept";
import { nestingWatch, type NestingWatch } from "./nesting";
import { OnlyIfDrawn } from "./only-if-drawn";
// @ts-ignore javascript
import { inside } from "./ssr-string/drawing.js";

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
  // of a client module: `export const hydrate = "visible"`, or null for any other export of that name
  hydrate?: "visible" | null;
};

type ParsedName = { kind: string; name: string | null };
type Statement = { type: string; directive?: unknown; kind?: string; declaration?: { type: string; kind?: string; id?: { name?: string } | null; declarations?: { id: { name?: string }; init: Expression | null }[] } | null };
type Expression = { type: string; value?: unknown; expression?: Expression };
type Parsed = {
  program: { body: Statement[] };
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

// `export const hydrate = "visible"`, read from the source and never run: null for an export of that name that says it any
// other way, undefined where there is none
function hydrateWord(parsed: Pick<Parsed, "program">, exported: boolean): "visible" | null | undefined {
  if (!exported) return undefined;
  for (const { type, declaration } of parsed.program.body) {
    if (type !== "ExportNamedDeclaration" || declaration?.type !== "VariableDeclaration") continue;
    const own = declaration.declarations!.find((one) => one.id.name === "hydrate");
    if (!own) continue;
    let init = own.init;
    // ("visible" as const, and satisfies)
    while (init?.expression && /^TS(?:As|Satisfies)Expression$/.test(init.type)) init = init.expression;
    return declaration.kind === "const" && init?.type === "Literal" && init.value === "visible" ? "visible" : null;
  }
  return null;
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
  const client = useClientDirective(parsed, source);
  const hydrate = client ? hydrateWord(parsed, exports.has("hydrate")) : undefined;
  // (a word for the build, and nobody's component)
  if (hydrate) exports.delete("hydrate");
  return { client, esm: record.hasModuleSyntax, edges, exports: [...exports].sort(), stars, ...(hydrate === undefined ? {} : { hydrate }) };
}

// ---------------------------------------------------------------- the graph

export type GraphIo = {
  read: (file: string) => string;
  // the file a request names from a file, as the runtime resolves it; null for what is no file (a built-in)
  resolve: (request: string, from: string) => string | null;
  parse: ParseSync;
  requires?: (source: string) => string[];
  // a navigation by data (navigation-build.ts): the client modules of a page in the order of these names, which is the
  // same on every system. Their paths are not: what comes between a folder and a file sorts before the capitals on one
  // and after them on another, and the order is the order of the bundle, and in its name
  order?: (file: string) => string;
};

export type ClientModule = { file: string; names: string[] };
export type PageBoundaries = {
  // the client modules the page's server components reach, by path, and of each the exports that can cross.
  // The table of the page is these, flattened in this order: a reference is an index into it
  modules: ClientModule[];
  // whether any of what those modules import is borgo-framework: the page's entry then registers what
  // borgo's own components read in a browser
  borgo: boolean;
  // every one of them says `export const hydrate = "visible"`: the page asks for its files when one is near
  waits?: true;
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
    const { order } = io;
    for (const file of order ? [...taken.keys()].sort((a, b) => (order(a) < order(b) ? -1 : 1)) : [...taken.keys()].sort()) {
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
    // (what a package exports under that name is its own; in the app it is a word that is misspelt)
    for (const { file } of modules) {
      if (/[\\/]node_modules[\\/]/.test(file)) continue;
      const nearly = factsOf(file).hydrate === undefined && namesOf(file).find((name) => /^hydrat/.test(name));
      if (nearly) warnings.add(`${where(file)} begins with "use client" and exports ${nearly}, which borgo does not read: a component that waits to be near says export const hydrate = "visible"`);
      if (factsOf(file).hydrate !== null) continue;
      throw new BoundaryBuildError(`${where(file)} begins with "use client" and exports hydrate as something else than the one thing it may say: write export const hydrate = "visible", as a statement of its own and with the value written out, or take the export away - the build reads it without running the file`);
    }
    const awake = modules.filter(({ file }) => factsOf(file).hydrate !== "visible").map(({ file }) => where(file));
    if (modules.length) out[page.file] = { modules, borgo, ...(awake.length ? {} : { waits: true }) };
    if (awake.length && awake.length < modules.length) {
      const [first, ...others] = awake;
      warnings.add(`${where(page.roots[0] ?? page.file)}: its client components do not wait to be near, and React comes with the page: ${first}${others.length ? ` (and ${others.length} more)` : ""} does not say export const hydrate = "visible"`);
    }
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
// (ISLANDS_DOOR, below): the statement an app without islands is not sent
export const ISLANDS_ASK = "if (m.i) try { m.i = self.__bi?.(); } catch {}";

// what an entry holds for a navigation by data, and an entry built without BORGO_NAVIGATION nothing of
export const NAVIGATION = /^[ \t]*\/\/ <navigation>\n[^]*?\/\/ <\/navigation>\n/gm;
// what boundary-runtime.js holds only for server children that cross as elements: whole lines, between two marks
export const ELEMENTS = /^[ \t]*\/\/ <elements>\n[^]*?^[ \t]*\/\/ <\/elements>\n/m;

// .borgo/b-<page>.tsx: the entry of one server page. The runtime is written INTO it (it is small, and a module of
// its own would be one more request on every such page), then the page's client modules by the names of its
// table, then the call. `runtime` is the text of boundary-runtime.js
// `islands: false`: the app has no island, so nothing answers the runtime's question about the islands shown later
// (ISLANDS_ASK), and the entry is written without it
// `elements: true`: the server of this app sends server children as elements (boundaryLayers, elements), and the
// entry holds what makes elements of them (ELEMENTS). Without it that part of the runtime is not written
// `stopped`: the file of router.ts - the page is rendered in the boundary a hydrated page is rendered in
// (makeRouteBoundary), whose notice stands for an error no error boundary of the app caught. `devReport`: the
// file of dev-report.ts, under borgo dev - that error is shown in the overlay, and one nothing caught as on a
// hydrated page. (By their files, as the client modules are: the same modules the app's own imports reach)
// `page.waits`: the components of a document are drawn in one that says when they are in the page, which the script that
// waited for them hears (boundary-wait.ts)
export type EntryImages = { runtime: boolean; remote: boolean };

export function boundaryEntrySource(page: PageBoundaries, runtime: string, specifier: (file: string) => string, options: { theme?: string | null; images?: EntryImages; islands?: boolean; elements?: boolean; stopped?: string; devReport?: string; navigation?: boolean } = {}): string {
  if (options.islands === false && !runtime.includes(ISLANDS_ASK)) throw new Error(`boundary-runtime.js no longer asks for the islands shown later as boundaries.ts names it (${ISLANDS_ASK})`);
  const of = options.navigation ? runtime : runtime.replace(NAVIGATION, "");
  const asked = options.islands === false ? of.replace(ISLANDS_ASK, () => "") : of;
  if (options.elements && !ELEMENTS.test(asked)) throw new Error("boundary-runtime.js no longer marks what makes elements of server children as boundaries.ts reads it (// <elements> ... // </elements>)");
  const body = (options.elements ? asked : asked.replace(new RegExp(ELEMENTS, "gm"), "")).replace(/^export /gm, "");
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
        // (Fragment and useSyncExternalStore are the runtime's own imports, above)
        'import { createContext, useContext } from "react";',
        'import { preload } from "react-dom";',
        `import { ${options.theme ? "configureTheme, " : ""}${options.navigation ? "csrfRuntime, " : ""}registerCsrf${options.images?.runtime ? ", registerImageRuntime" : ""}${options.images?.remote ? ", registerImageRemote" : ""}${options.stopped ? ", reportClientError" : ""} } from "borgo-framework/internal";`,
        `import { ${options.navigation ? "tellPage, " : ""}wrapBoundary } from "borgo-framework/boundary";`,
        // (what images.ts turned on, as the entry of a hydrated page has it, and nothing of what it did not)
        ...(options.images?.runtime ? ['import { imagesRuntime } from "./images-runtime.gen";', "registerImageRuntime(imagesRuntime);"] : []),
        ...(options.images?.remote ? ["registerImageRemote(imagesRuntime);"] : []),
        // (once in a tab: contexts made again by the entry of another page would take the state of what a layout keeps)
        `${options.navigation ? "csrfRuntime() || " : ""}registerCsrf({ createElement: h, createContext, useContext, useSyncExternalStore, Fragment, preload });`,
        ...(options.theme ? [`configureTheme(${options.theme});`] : []),
      ]
    : [];
  // the boundary a hydrated page is rendered in, and its notice: one implementation for both kinds of page
  const dev = options.stopped && options.devReport;
  const stopped = options.stopped
    ? [
        `import { makeRouteBoundary } from ${JSON.stringify(specifier(options.stopped))};`,
        ...(dev ? [`import { attachDevOverlay, reportBoundaryError } from ${JSON.stringify(specifier(options.devReport!))};`, "if (window.__BORGO_DEV__) attachDevOverlay();"] : []),
      ]
    : [];
  // who is told of an error the page's boundary caught: the app's onClientError, where a client module of the page
  // imports borgo-framework and so may have set one (the same call a hydrated page makes), and in borgo dev the overlay
  const tells = [...(page.borgo ? ["reportClientError(e, i)"] : []), ...(dev ? ["window.__BORGO_DEV__ && reportBoundaryError(e, i)"] : [])];
  const live = page.waits
    ? ["let came = () => {};", "export const live = (then) => void (came = then);", "const Live = ({ children }) => (useLayoutEffect(() => came(), []), children);"]
    : [];
  const wraps = page.waits ? `(one) => ${page.borgo ? "wrapBoundary(h(Live, null, one))" : "h(Live, null, one)"}` : page.borgo ? "wrapBoundary" : "";
  const more = options.stopped ? `, ${wraps || "undefined"}, makeRouteBoundary${tells.length ? `, (e, i) => void (${tells.join(", ")})` : ""}` : wraps && `, ${wraps}`;
  // (an entry of a navigation is asked for its client components too, by an answer that draws them in a tab that runs the
  // entry of another page already: that one's runtime is the tab's, and this one starts nothing)
  const start = options.navigation
    ? [`export const nav = [[${table.join(", ")}], ${page.borgo ? "wrapBoundary" : "undefined"}, kit];`, ...(page.borgo ? ["self.__bl = tellPage;"] : []), `if (self.__bv !== 1) (self.__bv = 1), boot(nav[0]${more}), travel(nav);`]
    : [`boot([${table.join(", ")}]${more});`];
  return ["// @ts-nocheck", "// generated by borgo - do not edit", body.trimEnd(), ...imports, ...borgo, ...stopped, ...live, ...start, ""].join("\n");
}

// What the islands' entry (.borgo/islands-client.tsx) does with the answer of its one call of mountIslands in an app
// whose server pages have boundaries. An island among the server children a client component did not draw waits
// in a <template>, where the entry does not find it; when the component shows them, the page's runtime asks the
// islands' entry to look again (self.__bi, boundary-runtime.js), and no island is hydrated a second time. A global
// and not an import: the two entries may be two bundles (borgo dev), and either may run first.
// A navigation by data tells it of the islands an answer drew too (islands-runtime.ts, AskIslands)
export const ISLANDS_DOOR = "(self as unknown as { __bi?: unknown }).__bi = ";

// the script of the pages that wait (boundary-wait.ts), in the build's records: no page has this name
export const WAIT = "wait";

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
// - or, under no entry (""), the tag of an element (raw, below)
export type BoundaryRef = number | [number | "", string];

const ELEMENT = Symbol.for("react.transitional.element");
const hasOwn = Object.prototype.hasOwnProperty;

// The table of a page as the server reads it: a component -> its reference, by identity. No name and no path
// comes from a request: a reference is found only for a value the page's own modules exported
// `list`: told of each reference as it is given
export function referenceTable(values: readonly unknown[], list: BoundaryRef[] = []): WeakMap<object, BoundaryRef> {
  const table = new WeakMap<object, BoundaryRef>();
  const holds = (v: unknown): v is object => v !== null && (typeof v === "function" || typeof v === "object");
  values.forEach((value, i) => {
    if (holds(value) && !table.has(value)) table.set(value, i), list.push(i);
  });
  // then what each holds under a name of its own: <Dialog.Title>, <Tabs.List>. After every export, so that a
  // component exported by itself is found as itself
  values.forEach((value, i) => {
    if (!holds(value) || (value as { $$typeof?: unknown }).$$typeof !== undefined) return;
    for (const key of Object.keys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      const inner = desc && "value" in desc ? desc.value : undefined;
      if (!holds(inner) || table.has(inner)) continue;
      if (typeof inner === "function" || (inner as { $$typeof?: unknown }).$$typeof !== undefined) table.set(inner, [i, key]), list.push([i, key]);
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

// how deep below props a list or an object may stand. Not without end: the records are one literal in one script,
// and a browser refuses a script whose literal nests too deep - Chromium at 988 levels, Firefox near 1,000
// (measured, 27/12) - which is every client component of the page dead. 128 for the data of one prop, NEST for
// what is written of server children around it: together under half of what a browser reads
// (NEST counts a client component among children as one level and it is written as three: the two limits do not
// keep the literal under what a browser reads. What does is util.ts, recordsLiteral, which measures what was
// written and hands a deep one to JSON.parse)
const MAX_DEPTH = 128;
const NEST = 300;
// how many server components may call one another before the renderer is left the rest
const MAX_CALLS = 64;

// (watch: a development server's, on the react-dom/server path - told of the elements that are described here,
// which that path's own walk never comes to: see describeIn, a host element)
type SlotFn = ((node: unknown, guarded?: boolean) => [number, unknown]) & { watch?: NestingWatch };
const watched = new WeakSet<object>();
// an element that crosses as one: what is written of it (JSON), and what the component is given on the server
type Described = { w: unknown; l: unknown };

const at = (path: string, key: string | number) => (typeof key === "number" ? `${path}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);

export type Crossed = {
  // what is written in the document for the browser: JSON and nothing else. undefined when there are no props
  wire: Record<string, unknown> | undefined;
  // where in `wire` a server child stands: [its number, ...the keys down to it]. The browser puts the slot
  // there: under a key `wire` has nothing at that place, in a list it has 0
  slots: (string | number)[][];
  // where in `wire` a server child that crosses as an element stands: [its description, ...the keys down to it]
  // (describer, below). Empty unless crossProps was given a describer
  els: unknown[][];
  // what the component is given on the server: the same values the browser reads back, each server child the
  // element `slot` made for it
  local: Record<string, unknown>;
  // a key named __proto__ stood in the props and was left out (an element of the server's whose own props hold one
  // is then markup and nothing else: what the renderer wrote of that key nobody can say)
  dropped?: boolean;
};

// What a server component hands a client component. JSON crosses: strings, finite numbers, booleans, null, arrays
// and plain objects of those. A React element crosses as a slot: server-rendered HTML the client component places.
// Nothing else does, and what does not is refused by name - a function, a symbol, a bigint, a number JSON cannot
// write, an instance of a class (a Date, a Map, a promise), undefined in a list, an object that holds itself.
// `slot(node, guarded)` registers a server child and answers [its number, the element that stands for it on the
// server]. guarded: the child was wrapped in <OnlyIfDrawn>, and is what that held: sent only where it is drawn.
// `describe`: an element crosses as an element (describer, below) and not as one slot.
export function crossProps(props: unknown, slot: SlotFn, component = "Component", describe?: (node: unknown, slot: SlotFn) => Described): Crossed {
  const slots: (string | number)[][] = [];
  const els: unknown[][] = [];
  const open = new Set<object>();
  // (the keys down to where the walk stands: one list, a key put on it and taken off again - a list made anew for
  // every value, and the path as a string beside it, was 7 to 13 times the walk itself on a large array, S4-3. The
  // path is made when something is refused, and a place is copied where a server child is noted)
  const keys: (string | number)[] = [];
  let dropped = false;
  const refuse = (what: string, last?: string | number): never => {
    throw new BoundaryPropError(what, (last === undefined ? keys : [...keys, last]).reduce(at, "props"), component);
  };
  const out = { w: undefined as unknown, l: undefined as unknown };
  // 0: nothing there (undefined); 1: a value; 2: a server child, which the wire names in `slots` and not in place
  const walk = (v: unknown, inList: boolean): 0 | 1 | 2 => {
    switch (typeof v) {
      case "string":
      case "boolean":
        out.w = out.l = v;
        return 1;
      case "number":
        // (-0, among the children: JSON writes it 0, and a component is handed -0 - [12, "-0"]. In a prop of a
        // client component it is written 0, as before)
        const minus = Object.is(v, -0) && describe !== undefined && keys[0] === "children";
        if (!Number.isFinite(v) || minus) {
          // among the children React draws it as its name, and a component is handed the number: [12, its name]
          if (!describe || keys[0] !== "children") refuse(`${v} (a number JSON cannot write)`);
          els.push([[12, minus ? "-0" : String(v)], ...keys]);
          out.w = 0;
          out.l = v;
          return 2;
        }
        out.w = out.l = v;
        return 1;
      case "undefined":
        // a prop that is undefined is a prop that is not there, on both sides
        // (but `children` that are undefined are children a component can see are there: <Box>{undefined}</Box>)
        if (!inList && !(describe && keys.length === 1 && keys[0] === "children")) return 0;
        // in a list it is a place of the list, and JSON has no word for it: where elements cross it is written
        // beside the props as one of them ([5]: nothing there), and the browser's list holds undefined at that place
        // as the server's does - what React.Children counts and skips the same on both sides
        if (!describe) refuse("undefined in a list");
        els.push([[5], ...keys]);
        out.w = 0;
        out.l = undefined;
        return 2;
      case "function":
        return refuse(`a function${(v as { name?: string }).name ? ` (${(v as { name: string }).name})` : ""}`);
      case "symbol":
        return refuse("a symbol");
      case "bigint":
        return refuse("a bigint");
    }
    if (v === null) {
      out.w = out.l = null;
      return 1;
    }
    const o = v as Record<string, unknown>;
    // (<Kept>: what it holds is one slot, as where no element crosses as one - the author's word)
    if (o.$$typeof === ELEMENT && describe && o.type !== OnlyIfDrawn && o.type !== Kept) {
      // the element itself crosses: the browser makes an element of what is written of it
      const d = describe(v, slot);
      // (React's development build asks the elements of a list for keys unless the list was written out, child by
      // child, which it notes on each: what stands here for such a child was written out as it was)
      const noted = (o as { _store?: { validated?: unknown } })._store;
      const stands = (d.l as { _store?: { validated?: unknown } } | null)?._store;
      if (noted && stands && stands !== noted) stands.validated = noted.validated;
      els.push([d.w, ...keys]);
      out.w = 0;
      out.l = d.l;
      return 2;
    }
    if (o.$$typeof === ELEMENT) {
      const [k, element] = o.type === OnlyIfDrawn ? slot((o.props as { children?: unknown } | null)?.children, true) : o.type === Kept ? slot((o.props as { children?: unknown } | null)?.children) : slot(v);
      slots.push([k, ...keys]);
      // in a list its place is kept (0); under a key nothing is written
      out.w = 0;
      out.l = element;
      return 2;
    }
    // what can be gone through, among the children: React draws what it yields, and a component may count it. It
    // crosses as what it is - a Set a Set, what can be gone through once (a generator's result, a Map's values)
    // something that can be gone through once
    if (describe && keys[0] === "children" && !Array.isArray(o) && typeof (o as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function") {
      const d = describe(v, slot);
      els.push([d.w, ...keys]);
      out.w = 0;
      out.l = d.l;
      return 2;
    }
    // children that are a list: one description of the list, not one of each child with its place
    if (describe && Array.isArray(o) && keys.length === 1 && keys[0] === "children" && o.some((one) => one !== null && typeof one === "object")) {
      const d = describe(v, slot);
      els.push([d.w, ...keys]);
      out.w = 0;
      out.l = d.l;
      return 2;
    }
    if (open.has(o)) refuse("an object that holds itself");
    // the walk is one call per level: data deeper than any component is given is refused here, as this request's
    // error, before it could end the walk's stack and read as something the renderer does not take
    if (keys.length > MAX_DEPTH) refuse(`a value nested more than ${MAX_DEPTH} levels deep`);
    open.add(o);
    if (Array.isArray(o)) {
      const w = new Array(o.length);
      const l = new Array(o.length);
      for (let i = 0; i < o.length; i++) {
        // a hole is undefined when it is read
        keys.push(i);
        walk(o[i], true);
        keys.pop();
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
      refuse(typeof name === "string" && name ? `an instance of ${name}` : "an object that is not a plain object");
    }
    // without a prototype: a key of the data cannot be one of Object.prototype's, here or where JSON writes it
    const w: Record<string, unknown> = Object.create(null);
    const l: Record<string, unknown> = {};
    for (const key of Object.keys(o)) {
      // A KEY NAMED __proto__ IS DROPPED, here and so in the browser: React copies props by assignment, and an
      // assignment to that key gives the copy a prototype. It was refused, and data that held one - what
      // JSON.parse makes of {"__proto__":{}} - was a page that answered 500 (S4-1). React's own server components
      // do the same: their client never assigns the key
      if (key === "__proto__") {
        dropped = true;
        continue;
      }
      keys.push(key);
      const got = walk(o[key], false);
      keys.pop();
      if (got === 1) w[key] = out.w;
      if (got) l[key] = out.l;
    }
    open.delete(o);
    out.w = w;
    out.l = l;
    return 1;
  };
  if (props === null || typeof props !== "object") return { wire: undefined, slots, els, local: {} };
  walk(props, false);
  const wire = out.w as Record<string, unknown>;
  return { wire: Object.keys(wire).length ? wire : undefined, slots, els, local: out.l as Record<string, unknown>, dropped };
}

// What a document's markers carry after their number, and its script first: 8 characters of 0-9a-z drawn for one
// render (41 bits). It is not the nonce and is not made from it: a copy kept by the page cache is replayed with
// another nonce in place of the render's wherever those bytes stand, and a nonce in a comment could be read by
// markup that cannot run a script.
// A kept copy keeps its token, and everybody can read it there. What the copy holds was written before the token was
// drawn; what enters its document afterwards could say it, and is kept from passing for a marker where it enters:
// - a live part, drawn for each visitor: the token is taken out of its html and out of the props of its islands, with
//   whatever kept components it holds (island-server.ts, PageIslands);
// - an answer to a navigation, shown in the page's place or over it: nodes made from its lines, under a token of its
//   own, and its live parts lose that one (navigation-writer.ts, navigationPart). Its HTML is never searched for markers;
// - what the app's own scripts, or its islands, put in the page before the page's entry has read its markers, however
//   late that is: the document of a kept page - in the front's cache, a CDN's, a mirror's, a file of borgo export - gives
//   its markers another word with the last script it is parsed with, one that is in no document (util.ts, NEW_WORD).
// WHAT IS NOT CLOSED: HTML with the public word that is in the document before that script has run. In a kept page that is
// what a script of the app's own puts there while the document is still being parsed (an inline one, or an async one
// that is here early); the front and the live parts put nothing there. And the islands' key (island-server.ts) stays
// as it is: markup that says it can have an island of the page not mounted, never one with props of its own.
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
  `borgo: <${component}> in pages/${file} did not draw the server children it was given. They were rendered and sent all the same, hidden in a <template> or in the page's script, for when it shows them: if a visitor must not receive them, decide on the server what to pass, or wrap them in <OnlyIfDrawn> [BORGO_E4153]`;

// what a server says, once per page and reason, when react-dom/server rendered a page with boundaries in place
// of borgo's renderer
export const boundariesByReactNotice = (file: string, why: string) =>
  `borgo: pages/${file} has "use client" boundaries and was rendered by react-dom/server (${why === "off" ? "the page renderer is off" : why === "BORGO_SSR=react" ? why : "the page renderer does not take it"}): the page is the same and the browser hydrates it the same way; what is lost is the speed of borgo's renderer [BORGO_E4154]`;

const componentName = (type: unknown): string => {
  const named = type as { displayName?: unknown; name?: unknown } | null;
  return typeof named?.displayName === "string" && named.displayName ? named.displayName : typeof named?.name === "string" && named.name ? named.name : "Component";
};

// What the renderer is handed with a server page that has boundaries (engine.js, layers): the token of this
// document, and what to do with a component it meets in the server layer. `records` is emptied and becomes
// [token, record of boundary 1, ...]. `table`: the page's client components (referenceTable)
// The page inside its layouts, for the browser: server.ts draws a server page in one (composeElement). Like a
// StrictMode a server component wrote it takes a number among the boundaries and is in the browser's tree around
// the client components that stand in it (<!--~p<n>--> ... <!--~/-->), and its record names no component: [-1],
// or [-1, [the reference of the page's ErrorBoundary export]] where that is a client component of the page. There the browser draws
// the boundary a hydrated page is rendered in (boundary-runtime.js, InPage): an error no error boundary of the app
// caught, thrown by a client component of the page, costs the page - the layouts stay - as on a page that
// hydrates whole. Where the layers are not told of a page (`on.page`) it is a component that draws what it holds
export const PageHolder = ({ children }: { children?: import("react").ReactNode }): import("react").ReactNode => children;
export const isPageHolder = (record: unknown): boolean => Array.isArray(record) && record[0] === -1;

// every slot is told how many client components stand around it (`in`), whoever asks for it: the describer, or crossProps
// for a <Kept> or an <OnlyIfDrawn> that stands in a prop. The renderer makes one before it counts the component it is for
const counting = (slot: SlotFn, deep: { n: number }): SlotFn => {
  const counted: SlotFn = (node, guarded) => {
    const made = slot(node, guarded);
    const held = (made[1] as { props?: { s?: { in?: number } } } | null)?.props?.s;
    if (held && typeof held === "object") held.in = deep.n;
    return made;
  };
  if (slot.watch) counted.watch = slot.watch;
  return counted;
};

export function boundaryLayers(
  table: WeakMap<object, BoundaryRef>,
  records: (string | BoundaryRecord | 0)[],
  // `nest`: told, in development, of markup a parser will move, as the renderer writes it (nesting.ts)
  // (`failed`: told of an error that is not a component's own, as the page's onError is of those)
  on: { undrawn?: (component: string) => void; page?: { fallback?: unknown }; nest?: (message: string) => void } = {},
  // server children cross as elements (describer): `React` is the page's own, `depth` how many levels of host
  // elements are described before what they hold is one slot (1 when not said)
  // `why`: beside a kept child, what it is and why it is kept - for the line a development entry says when a
  // client component reads it. A development server asks for it; a production page holds nothing of it
  elements?: { React: DescriberReact; depth?: number; why?: boolean },
) {
  // how many client components stand around what is described now, itself among them: see DEEPEST
  const deep = { n: 0 };
  const describe = elements ? describer(table, elements.React, elements.depth ?? 1, elements.why === true, deep) : undefined;
  const token = boundaryToken();
  records.length = 0;
  records.push(token);
  const reserved = new WeakMap<object, { n: number; drew: WeakMap<object, unknown> }>();
  return {
    token,
    // called by the renderer for every element it writes, as it opens it and when what it holds is written: a
    // development server is told of a nesting a parser will move. Absent on a production server
    nest: on.nest ? nestingWatch(on.nest) : undefined,
    // is it the guard: what it holds is rendered only where a client component draws it
    guard: (type: unknown): boolean => type === OnlyIfDrawn,
    // is it a client component of the page
    has: (type: unknown): boolean => type !== null && (typeof type === "function" || typeof type === "object") && table.has(type),
    // a client component of the page's table: recorded with what crosses, and rendered with what the browser
    // will read back. Anything else is a server component (null)
    // `reading()`: whether a component's own code is running at that moment, as the renderer knows it; `own`, in
    // the answer: the renderer hands over what registers a server child of this boundary later (looked, below)
    // `depth`: how many client components it is inside of, itself the last
    bound(type: unknown, props: unknown, slot: SlotFn, _inside?: boolean, reading?: () => boolean, depth = 1): { n: number; props: Record<string, unknown>; own?: (late: SlotFn) => void } | null {
      // (one that stood directly in a prop of a client component never comes here: crossProps took it)
      if (type === OnlyIfDrawn) throw new BoundaryGuardError();
      if (type === null || (typeof type !== "function" && typeof type !== "object")) return null;
      const ref = table.get(type);
      if (ref === undefined) return null;
      deep.n = depth;
      slot = counting(slot, deep);
      if (!describe) {
        const crossed = crossProps(props, slot, componentName(type));
        return { n: records.push(boundaryRecord(ref, crossed, depth)) - 1, props: crossed.local };
      }
      let late: SlotFn | undefined;
      // (a renderer that does not say who is reading: every read is taken for the component's)
      const looking: Looking = { reading: reading ?? (() => true), slot: (node, guarded) => (late ?? slot)(node, guarded), lazy: false };
      // (a server component among its children is waited for - describer, WAITED FOR: the promise is thrown to the
      // renderer, which goes on with what follows and comes back. The boundary keeps the number of where it
      // stands: the browser draws the boundaries in the order of their numbers, which is the order of the page)
      const waiting = typeof props === "object" && props !== null ? reserved.get(props) : undefined;
      // (...and what the server components before that one drew is kept for when it comes back: they are not
      // called a second time)
      looking.drew = waiting ? waiting.drew : new WeakMap();
      looking.again = waiting !== undefined;
      let crossed: Crossed;
      try {
        crossed = crossProps(props, slot, componentName(type), watching((node, s) => describe(node, s, looking), slot));
      } catch (thrown) {
        if (waiting === undefined && typeof props === "object" && props !== null && thrown !== null && typeof thrown === "object" && typeof (thrown as { then?: unknown }).then === "function") reserved.set(props, { n: records.push(0) - 1, drew: looking.drew });
        throw thrown;
      }
      let n: number;
      if (waiting === undefined) n = records.push(boundaryRecord(ref, crossed, depth)) - 1;
      else records[(n = waiting.n)] = boundaryRecord(ref, crossed, depth);
      return looking.lazy ? { n, props: crossed.local, own: (given) => void (late = counting(given, deep)) } : { n, props: crossed.local };
    },
    // an element that holds markup the app wrote, among server children that wait (ssr-string/drawing.js, bare): recorded
    // under its tag, with its props but for a function, which the server writes nothing of either
    raw(type: string, props: Record<string, unknown>): number {
      const said = Object.fromEntries(Object.entries(props).filter(([, v]) => typeof v !== "function" && typeof v !== "symbol"));
      const none: SlotFn = () => {
        throw new Error(`<${type}> holds an element where only a text can stand`);
      };
      return records.push(boundaryRecord(["", type], crossProps(said, none, type))) - 1;
    },
    // a number among the boundaries for what is no boundary and is in the browser's tree all the same - a Suspense
    // or a StrictMode a server component wrote. Its record is blank: the number is where it is drawn
    place: (): number => records.push(0) - 1,
    // the number of the page's holder, where `type` is one and the layers were told of a page (PageHolder, above)
    page: on.page
      ? (type: unknown): number | undefined => {
          if (type !== PageHolder) return undefined;
          const fallback = on.page!.fallback;
          const shown = fallback !== null && (typeof fallback === "function" || typeof fallback === "object") ? table.get(fallback) : undefined;
          return records.push((shown === undefined ? [-1] : [-1, [shown]]) as unknown as BoundaryRecord) - 1;
        }
      : undefined,
    // the document is finished, and `has` says which numbers are in it: what was recorded of the others - a Suspense
    // that failed took their markup with it, a fallback was replaced, an attempt was abandoned - is not sent. The
    // place is kept, so that the ones after them keep their numbers
    written(has: (n: number) => boolean): void {
      for (let n = 1; n < records.length; n++) if (!has(n)) records[n] = 0;
    },
    // a client component did not draw server children it was given: they were sent all the same, in a template
    undrawn(type: unknown): void {
      on.undrawn?.(componentName(type));
    },
  };
}

// What crosses to the client components of a page in an answer of a navigation by data (engine.js, wireComponent): what
// crosses in a document, by the same walk, but for the server children, which are described to the end (describer,
// `whole`) - there are no nodes for the browser to make the rest of. Nothing is recorded: each stands in the answer
// `numbers`: what each reference is called there
export function navigationLayers(table: WeakMap<object, BoundaryRef>, React: DescriberReact, numbers: ReadonlyMap<string, number>) {
  const deep = { n: 0 };
  const inner: Inner = new WeakMap();
  const whole: Whole = (l, ref, crossed) => void inner.set(l, { ref: numbers.get(String(ref))!, crossed });
  const describe = describer(table, React, Infinity, false, deep, whole);
  const drew = new WeakMap<object, WeakMap<object, unknown>>();
  return {
    // what an answer calls a client component of the page: null for what is none
    number: (type: unknown): number | null => (type !== null && (typeof type === "function" || typeof type === "object") ? (numbers.get(String(table.get(type))) ?? null) : null),
    has: (type: unknown): boolean => type !== null && (typeof type === "function" || typeof type === "object") && table.has(type),
    bound(type: unknown, props: unknown, slot: SlotFn, _inside?: boolean, _reading?: () => boolean, depth = 1): { ref: number; crossed: Crossed; inner: Inner } | null {
      if (type === OnlyIfDrawn) throw new BoundaryGuardError();
      if (type === null || (typeof type !== "function" && typeof type !== "object")) return null;
      const ref = table.get(type);
      if (ref === undefined) return null;
      // (a server component among its children that waits: see boundaryLayers, WAITED FOR)
      const waited = typeof props === "object" && props !== null ? drew.get(props) : undefined;
      const looking: Looking = { reading: () => true, slot, lazy: false, drew: waited ?? new WeakMap(), again: waited !== undefined };
      deep.n = depth;
      slot = counting(slot, deep);
      looking.slot = slot;
      try {
        return { ref: numbers.get(String(ref))!, crossed: crossProps(props, slot, componentName(type), (node, s) => describe(node, s, looking)), inner };
      } catch (thrown) {
        if (waited === undefined && typeof props === "object" && props !== null && thrown !== null && typeof thrown === "object" && typeof (thrown as { then?: unknown }).then === "function") drew.set(props, looking.drew!);
        throw thrown;
      }
    },
  };
}
// of an element that stands for a client component among server children: what crossed to it
export type Inner = WeakMap<object, { ref: number; crossed: Crossed }>;
type Whole = (element: object, ref: BoundaryRef, crossed: Crossed) => void;

// One boundary of a document, as the page's script carries it: [reference, props?, slots?], shortest first
export type BoundaryRecord =
  | [BoundaryRef]
  | [BoundaryRef, Record<string, unknown>]
  | [BoundaryRef, Record<string, unknown> | 0, (string | number)[][]]
  | [BoundaryRef, Record<string, unknown> | 0, (string | number)[][] | 0, unknown[][]];

// HOW MANY CLIENT COMPONENTS MAY STAND IN ONE ANOTHER. How many do is data's to say - a thread of replies - and React goes
// down its tree by recursion, in every commit: past the end of the browser's stack no component of the page runs. The
// least stack is Chromium's: it held 360 to 430 of the least component there is, 300 in development, and fewer than 200
// of one made of six functions or of a few contexts - the limit counts components, the stack counts all they are made of.
// So it is a hundred, in development too, and the rest is their room: a margin, and no proof. Counted here, where every
// one is seen, a client component drawn as an element of another's children too. One that is deeper is a boundary of its
// own whose record says so (2, in its sixth place), and the browser leaves it as it stands, and says it
export const DEEPEST = 100;
export function boundaryRecord(ref: BoundaryRef, crossed: Pick<Crossed, "wire" | "slots"> & { els?: unknown[][] }, depth = 0): BoundaryRecord {
  if (depth > DEEPEST) return [ref, crossed.wire ?? 0, crossed.slots.length ? crossed.slots : 0, crossed.els ?? [], 0, 2] as unknown as BoundaryRecord;
  if (crossed.els && crossed.els.length) return [ref, crossed.wire ?? 0, crossed.slots.length ? crossed.slots : 0, crossed.els];
  if (crossed.slots.length) return [ref, crossed.wire ?? 0, crossed.slots];
  return crossed.wire ? [ref, crossed.wire] : [ref];
}

// ---------------------------------------------------------------- server children as elements
//
// A client component that is handed server-rendered children reads them as React has them: Children.count/map/
// toArray, cloneElement, a child's type, key and props, drawing some and not others. So an element in a prop does
// not cross as one opaque slot: it is DESCRIBED, and the browser makes a React element of the description
// (boundary-runtime.js, build). What a description is, in JSON - the first place says which:
//   "text" | 12 | null | true | false       a text, a number, an empty child, as they are (an empty one keeps its place)
//   [0, [d, ...]]                           a list of children ([6, ...] a Set, [10, ...] a Map, [7, ...] what is
//                                           gone through once, [11, ...] any other that is gone through; [5] nothing)
//   [1, key|0, d]                           a Fragment
//   [2, k]                                  a slot: server markup the browser places and does not read
//   [3, key|0, ref, props|0, slots|0, els]  a client component of the page's table, with what crosses to it
//   [4, key|0, d, d]                        a Suspense: its fallback, its children
//   ["a", key|0, props|0, d]                a host element
// (the last places are left out when they are empty). A host element's tag is a string and every other kind a
// number, so a text - the one thing here a visitor's data can be - is never read as anything but a text.
// A server component among the described part is called here, before the client component is rendered, and what
// it draws stands in its place, as it would in what React's own server components send. One that cannot be called
// outside the renderer - it is async, it uses a hook, it throws - is one slot, and the renderer renders it as it
// always did; one that throws a promise is waited for. A static segment of the server build (static-runtime.js)
// is a component that can be called: it gives its JSX back, once the module that holds it is loaded.
// `depth` levels of host elements are described; below that what a host element holds is one slot, unless it is
// only text, which is written in place. A component that looks into that slot while the server renders it is
// given one level more (looked into, below). One that looks for the first time IN THE BROWSER - after a click -
// is given elements the browser makes of the slot's own nodes, which are this response's markup: a tag, its
// class, its texts. What the nodes cannot give back is written beside the slot, and nothing else (sidecar):
//   ["a", key|0, props|0, [2, k]]           the slot's nodes say it all: nothing more is written
//   ["a", key|0, props|0, [2, k], [s]]      s: what they do not say, in the shape of a description -
//       [8]                                 one element of the nodes, or one client component, as it stands
//       [8, key]                            a client component that has a key
//       ["a", key|0, props|0, s | [9]]      an element with a key, or a prop that is no attribute of the nodes';
//                                           [9]: everything it holds is as its nodes say
//       "text" | 12 | null | [5] | [0, [...]] | [1, key|0, s]   as in a description
//   ["a", key|0, props|0, [2, k], 0]        not to be made of the nodes (a server component, a Suspense, a
//                                           provider stands in it): the slot stays what the browser is given What is none of these (a context provider, memo, lazy, a class) is a slot.
// The list of a description as it is written out: an element that holds a slot whose number is the one after the
// slot of the element before it is written with [2] for [2, k] (boundary-runtime.js, build)
// ...and, in any list that is written, an element that is the element before it under another key - the same tag,
// the same props, the same things beside its slot, and its own key wherever that one's stood (a link to the row) -
// is written as that: [13, key]; [13] where nothing differs at all. The browser makes it of the element before it
// AS IT IS WRITTEN IN THE RECORD, never of a node: the text of that element as JSON, the one key replaced by the
// other wherever it stands, read as JSON again (boundary-runtime.js, build). It is written only where doing
// exactly that here gives back this element, character for character - and only for keys of letters, digits, -
// and _, which JSON writes as they are
const PLAIN_KEY = /^[\w-]+$/;
function repeats(list: unknown[]): unknown[] {
  let before: string | undefined;
  let from: unknown;
  return list.map((w) => {
    let written = w;
    const text = Array.isArray(w) && (typeof w[0] === "string" || w[0] === 8) ? JSON.stringify(w) : undefined;
    if (text !== undefined && before !== undefined) {
      const to = (w as unknown[])[1];
      if (text === before) written = [13];
      else if (typeof from === "string" && PLAIN_KEY.test(from) && typeof to === "string" && PLAIN_KEY.test(to) && before.split(from).join(to) === text) written = [13, to];
    }
    before = text;
    from = Array.isArray(w) ? w[1] : undefined;
    return written;
  });
}
function repeatsInList(this: unknown[]): unknown[] {
  return repeats(this);
}
function slotsInSequence(this: unknown[]): unknown[] {
  let before = NaN;
  return repeats(this.map((w) => {
    const slot = Array.isArray(w) && typeof w[0] === "string" && Array.isArray(w[3]) && w[3][0] === 2 && w[3].length === 2 && typeof w[3][1] === "number" ? (w[3][1] as number) : NaN;
    const out = slot === before + 1 ? [...(w as unknown[]).slice(0, 3), [2], ...(w as unknown[]).slice(4)] : w;
    before = slot;
    return out;
  }));
}
const keptAlone = (w: unknown): boolean => Array.isArray(w) && w[0] === 2;
const FRAGMENT = Symbol.for("react.fragment");
const SUSPENSE = Symbol.for("react.suspense");
// the attributes the browser reads back from a node as props (boundary-runtime.js has the same list): what a
// string is in both, under one name but for class
export const FROM_NODES = /^(class|id|title|lang|dir|role|(data|aria)-[a-z0-9-]+)$/;
// the attributes a key may be read from, where the element has one that is its key (boundary-runtime.js, KEYS)
const KEY_ATTRIBUTES = ["id", "data-key", "data-id"];
// elements whose nodes are not what was written: raw text, a first line break dropped, content kept apart
// Tags the browser never makes of a node, whatever the document holds by the time it is read (boundary-runtime.js,
// NEVER): each is written beside its slot, so that a page nobody changed reads as it does under React
// how long the texts an element holds may be and still be written with it (see ONCE in describe)
const ONCE = 32;
// whether the texts of `v` - a text, a number, or lists of them - are longer than `n` characters together
const longer = (v: unknown, n: number): boolean => {
  let left = n;
  const walk = (x: unknown): boolean => (Array.isArray(x) ? x.some(walk) : typeof x === "string" || typeof x === "number" ? (left -= String(x).length) < 0 : false);
  return walk(v);
};
const NEVER_OF_NODES = /^(script|style|iframe|object|embed|base|meta|link|form)$/;
const NOT_AS_WRITTEN = /^(script|style|textarea|pre|listing|title|noscript|template|html|head|body|plaintext|xmp|iframe|noembed|noframes)$/;

// Whether a client component drew what it was given is known of a slot: the renderer writes it, or does not. Of a
// child that crossed whole - a text in a tag, a tag that holds nothing, a client component - nothing is written
// that tells, and it is in the document's script either way. So the component is told apart by what it READS:
// each such child is handed over as an element whose props say when they are first read (by the renderer that
// draws it, or by a component that looks inside it), and the boundary has one slot that holds nothing and counts
// as drawn once every one of them was read. A gate that never touches its children leaves that slot undrawn, and
// the renderer says so as it does of any server child sent and not drawn (undrawnNotice), for one empty
// <template> in that document. A component that reads a child's props and then does not draw it is not told
// of: what a visitor must not receive is not passed, or stands in <OnlyIfDrawn>.
function watching(describe: (node: unknown, slot: SlotFn) => Described, slot: SlotFn): (node: unknown, slot: SlotFn) => Described {
  let unread = 0;
  let probe: { gone?: boolean } | undefined;
  const read = () => {
    if (--unread === 0) probe!.gone = true;
  };
  const watch = (l: unknown): unknown => {
    if (Array.isArray(l)) return l.map(watch);
    if (l === null || typeof l !== "object" || (l as { $$typeof?: unknown }).$$typeof !== ELEMENT) return l;
    if (!probe) {
      // (the renderer's own record of a slot is what its element carries: `gone`, nobody's any more)
      const held = (slot(null)[1] as { props?: { s?: unknown } } | null)?.props?.s;
      probe = held !== null && typeof held === "object" ? (held as { gone?: boolean }) : {};
    }
    unread++;
    const props = (l as { props: unknown }).props;
    let seen = false;
    return Object.create(Object.getPrototypeOf(l), {
      ...Object.getOwnPropertyDescriptors(l),
      props: {
        enumerable: true,
        get() {
          if (!seen) {
            seen = true;
            read();
          }
          return props;
        },
      },
    });
  };
  return (node, s) => {
    // (one that holds a slot is told of by that slot)
    let slotted = false;
    const through: SlotFn = (n, guarded) => ((slotted = true), s(n, guarded));
    through.watch = s.watch;
    const d = describe(node, through);
    return slotted ? d : { w: d.w, l: watch(d.l) };
  };
}
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";
export type DescriberReact = { createElement: (type: never, props: never, ...children: never[]) => unknown };

// What one boundary's children are described with, beyond the page's: who is reading an element right now, what
// registers a server child of this boundary after the renderer asked what crosses, and whether any child waits
// to be looked into (lazy)
type Looking = { reading: () => boolean; slot: SlotFn; lazy: boolean; drew?: WeakMap<object, unknown>; again?: boolean };

// LOOKED INTO. Below the levels that are always described, what a host element holds is one slot - until the
// client component READS it. `child.props.children` is then what React gives: the elements the server component
// wrote there, described one level further on the spot, and written in the child's place in the record, so that
// the browser's component reads the same. Each of those is looked into in the same way, to any depth. A component
// that only draws its children never reads them: the renderer does, and is handed the slot, and the document is
// the bytes it was. Who reads is the renderer's to say (`reading`); where it cannot, the read is the component's.
// What is read for the first time in the browser, after the server rendered - by a component that looks only
// after a click - finds the slot's one element: the record holds no more than the server's render read.
// the server components seen to call a hook, for as long as the process has them (describer, ONCE)
const HOOKED = new WeakSet<object>();

// `whole`: described to the end, for an answer that has no nodes to read the rest from (navigationLayers): no text and no
// element is a slot for its length or its depth. A Suspense and markup the app wrote are kept, and drawn by the server
export function describer(table: WeakMap<object, BoundaryRef>, React: DescriberReact, depth: number, why = false, deep = { n: 0 }, whole?: Whole): (node: unknown, slot: SlotFn, looking?: Looking) => Described {
  const h = React.createElement as (type: unknown, props: unknown, ...children: unknown[]) => unknown;
  const internals = (React as unknown as Record<string, { H: unknown } | undefined>)[INTERNALS];
  const text = (v: unknown) => typeof v === "string" || typeof v === "number";
  const empty = (v: unknown) => v === null || v === undefined || typeof v === "boolean";
  const onlyText = (v: unknown): boolean => text(v) || empty(v) || (Array.isArray(v) && v.every(onlyText));
  // One slot: markup the browser places and does not read. What stands for an element - a server component that
  // is the renderer's to render - has that element's key and no other, on both sides: [2, k] where it has none, [2, k, key]
  // (`cause`, written only where the server was asked why - development: "<name>|<letter>", the letter h: it
  // calls a hook; c: it is a class; s: it stands under a Suspense and is waited for there; k: the page wrapped
  // it in <Kept>; o: any other)
  // what the described elements around what is being described say it is an element of - SVG, MathML, HTML - and ""
  // where there is none: the slot is told (`d`), for a renderer that writes it apart (ssr-string/drawing.js)
  let around = "";
  const amid = (element: unknown): void => {
    const held = (element as { props?: { s?: { d?: string } } } | null)?.props?.s;
    if (around && held && typeof held === "object") held.d = around;
  };
  const opaque = (v: unknown, slot: SlotFn, given: unknown = v, cause = "o", guarded?: boolean): Described => {
    const [k, element] = guarded ? slot(given, true) : slot(given);
    amid(element);
    const of = v as { $$typeof?: unknown; key?: unknown; type?: unknown } | null;
    const stands = element as { $$typeof?: unknown; type: unknown; props: object } | null;
    if (of === null || typeof of !== "object" || of.$$typeof !== ELEMENT || stands === null || typeof stands !== "object" || stands.$$typeof !== ELEMENT) return { w: [2, k], l: element };
    const said = why ? [(typeof of.type === "string" ? of.type : of.type === SUSPENSE ? "Suspense" : componentName(of.type)) + "|" + cause] : [];
    if (of.key == null) return { w: said.length ? [2, k, 0, ...said] : [2, k], l: h(stands.type, stands.props) };
    return { w: [2, k, String(of.key), ...said], l: h(stands.type, { ...stands.props, key: String(of.key) }) };
  };
  // what a server component draws, or `opaque` (the function itself, never something a component returns) when
  // it is the renderer's to render. No hook answers here: one that is called throws, and the component is a slot
  // (a dispatcher whose every hook throws, and not none at all: React's development build writes to the console
  // of a hook called with none)
  const noHooks = new Proxy({}, { get() { throw opaque; } });
  // ONCE. A component called here that turns out to be the renderer's to render would be called by the renderer
  // again, and React calls a component once in a render: what a call did must not happen twice. So what the call
  // left is what the renderer is handed in the component's place (`instead`) - the promise it returned, to wait
  // for; the error it threw, to throw - under the component's name. One that called a hook was stopped at the
  // hook and has nothing to hand on: it is known from then on (HOOKED), and never called here again - what it
  // does before its first hook ran twice in the first render of a process that met it, and once in every other
  let instead: unknown;
  let waited: PromiseLike<unknown> | undefined;
  // (what the server components of the boundary being described drew, kept while one of them is waited for, and
  // whether it is being described again after such a wait: see bound)
  let drew: WeakMap<object, unknown> | undefined;
  let again = false;
  // WAITED FOR. A server component that returns a promise - it waits for its data - is called once, here, and what
  // it returns is waited for before the client component is rendered at all: the promise goes to the renderer as
  // one that was thrown (below), the boundary is taken up again when it has settled, and what the component drew
  // is then described like any other child - elements the client component reads on the server and in the
  // browser, as under React's server components. Kept by the element, for this describer (one render): the
  // component is not called a second time. Not under a Suspense the server component wrote among the children:
  // there it is the renderer's, and what it draws comes when it comes, in a kept slot
  const settled = new WeakMap<object, { p: PromiseLike<unknown>; done: 0 | 1 | 2 | 3; value?: unknown }>();
  const named = (type: (props: unknown) => unknown, fn: () => unknown): (() => unknown) => Object.defineProperty(fn, "name", { value: type.name || "Component" });
  const call = (type: (props: unknown) => unknown, props: unknown, of?: object, wait?: boolean): unknown => {
    instead = undefined;
    if (again && of && drew!.has(of)) return drew!.get(of);
    const was0 = of && settled.get(of);
    if (was0) {
      if (was0.done === 1) return was0.value;
      if (was0.done === 3) {
        HOOKED.add(type);
        return opaque;
      }
      // (still waited for by another reader of the same element: this one waits too)
      if (was0.done === 0 && wait) throw was0.p;
      instead = h(named(type, () => was0.p), null);
      return opaque;
    }
    // (an async function is one: its constructor is AsyncFunction)
    const waits = type.constructor !== Function && Object.prototype.toString.call(type) === "[object AsyncFunction]";
    if ((type.constructor !== Function && !(waits && of)) || !internals || HOOKED.has(type)) return opaque;
    const was = internals.H;
    internals.H = noHooks;
    try {
      const out = type(props);
      if (out === null || typeof out !== "object" || typeof (out as { then?: unknown }).then !== "function") {
        if (of && drew) drew.set(of, out);
        return out;
      }
      if (of) {
        const p = out as PromiseLike<unknown>;
        const kept: { p: PromiseLike<unknown>; done: 0 | 1 | 2 | 3; value?: unknown } = { p, done: 0 };
        settled.set(of, kept);
        p.then(
          (value) => void ((kept.done = 1), (kept.value = value)),
          // (stopped at a hook, where an async function calls one: the renderer's to render, from now on)
          (reason) => void (kept.done = reason === opaque ? 3 : 2),
        );
        if (wait) waited = p;
      }
      instead = h(named(type, () => out), null);
      return opaque;
    } catch (thrown) {
      if (thrown === opaque) {
        HOOKED.add(type);
        return opaque;
      }
      // what it waits for is waited for: the promise goes to the renderer, which takes the boundary up again when
      // it has settled, and the component is called anew. A static segment of the server build whose JSX is not
      // loaded yet is the case: it is the same children on the first request of a process and on every other
      if (thrown !== null && typeof thrown === "object" && typeof (thrown as { then?: unknown }).then === "function") throw thrown;
      instead = h(
        named(type, () => {
          throw thrown;
        }),
        null,
      );
      return opaque;
    } finally {
      internals.H = was;
    }
  };
  // d: host elements above this one; calls: server components called on the way to it
  // What the nodes of a slot do not say of what it holds (see above): [what is written, whether the nodes say all]
  const cannot = {};
  // A key that follows the one before it in its list by one (r7, r8: the number a key ends with) is written as
  // the mark 1, and one that an attribute of its own node says (id, data-key, data-id) as 2, 3, 4: what the browser
  // can work out is not sent. The same replace on both sides (boundary-runtime.js), and the mark only where it
  // gives the key
  // (walked back by hand, as the browser walks it: /\d+$/ on a key of digits that ends in a letter tries every
  // start, 4.7 s for 80,001 characters - note 51, D-1. And no mark is tried for a key past 64 characters)
  const next = (k: string): string => { let i = k.length; while (i && (k.charCodeAt(i - 1) - 48) >>> 0 < 10) i--; return i < k.length ? k.slice(0, i) + (+k.slice(i) + 1) : k; };
  const follows = (was: string | undefined, key: string): boolean => was !== undefined && was !== key && was.length <= 64 && next(was) === key;
  const keyMark = (key: string | 0, props?: Record<string, unknown>): unknown => {
    if (key === 0) return 0;
    const at = props && key.length <= 64 && asWritten(key) ? KEY_ATTRIBUTES.findIndex((name) => props[name] === key) : -1;
    return at < 0 ? key : at + 2;
  };
  // [what is written of it, whether that is nothing but "as its node says" (1)]
  // (remembered per element, for this render: a component that looks into every level asks for what stands
  // beside each slot on its way down, and each element under it is walked once, not once per level above it)
  const walked = new WeakMap<object, [unknown, boolean] | 0>();
  // (nest: how deep what is being written stands, a list two levels and anything else one - shared by what is
  // written beside a slot and what is described. Past NEST nothing more is written: the child is kept from there)
  let nest = 0;
  const beside = (v: unknown): [unknown, boolean] => {
    if (v === null || typeof v !== "object") return besideIn(v);
    const levels = Array.isArray(v) ? 2 : 1;
    if (nest + levels > NEST) throw cannot;
    nest += levels;
    try {
      return besideIn(v);
    } finally {
      nest -= levels;
    }
  };
  const besideIn = (v: unknown): [unknown, boolean] => {
    if (v === null || typeof v !== "object") return besideOf(v);
    const known = walked.get(v);
    if (known === 0) throw cannot;
    if (known) return known;
    walked.set(v, 0);
    const made = besideOf(v);
    walked.set(v, made);
    return made;
  };
  // (a list all of whose places are as their nodes say, and that is two or more: what the nodes give back as it is)
  const asNodes = (children: unknown, w: unknown, one: boolean): boolean => one || (Array.isArray(children) && children.length > 1 && (w as [0, unknown[]])[1].every((x) => x === 1));
  // whether a parser leaves a string as it was written, in a text or in an attribute's value
  const asWritten = (s: string): boolean => !/[\r\0]/.test(s) && (s as unknown as { isWellFormed(): boolean }).isWellFormed();
  const besideOf = (v: unknown): [unknown, boolean] => {
    if (v === undefined) return [[5], false];
    if (v === null || typeof v === "boolean") return [v, false];
    // (a parser makes \n of \r\n and drops a NUL, half a surrogate pair is U+FFFD once the page is bytes, and an
    // empty text is no node: those are written, and the browser holds each against its node by what it says)
    if (typeof v === "string") return v !== "" && asWritten(v) ? [1, true] : [v, false];
    if (typeof v === "number") {
      // its text is in the document: the mark says it is a number (2), and nothing of it is written twice
      if (Number.isFinite(v) && !Object.is(v, -0)) return [2, false];
      return [[12, Object.is(v, -0) ? "-0" : String(v)], false];
    }
    if (Array.isArray(v)) {
      // (the mark of a key that follows is the list's to write, on a copy: what is remembered of the element
      // itself says its key, whatever list it stands in)
      let before: string | undefined;
      const list = v.map((one) => {
        let w = beside(one)[0];
        const el = one as { $$typeof?: unknown; key?: unknown } | null;
        if (el !== null && typeof el === "object" && el.$$typeof === ELEMENT && el.key != null) {
          const key = String(el.key);
          if (follows(before, key) && Array.isArray(w)) (w = w.slice())[1] = 1;
          before = key;
        }
        return w;
      });
      Object.defineProperty(list, "toJSON", { value: repeatsInList });
      return [[0, list], false];
    }
    const o = v as { $$typeof?: unknown; type: unknown; key: unknown; props: Record<string, unknown> };
    if (typeof v !== "object" || o.$$typeof !== ELEMENT) throw cannot;
    const key = o.key == null ? 0 : String(o.key);
    const type = o.type;
    if (typeof type === "string") {
      const { children, ...rest } = o.props;
      const crossed = crossProps(rest, () => { throw cannot; }, type);
      if (crossed.dropped) throw cannot;
      const special = NOT_AS_WRITTEN.test(type) || NEVER_OF_NODES.test(type);
      // the props its node does not say: every one but a string under a listed name
      // (a value a parser does not leave as it was written - \r\n, a NUL - is written: the node's would differ)
      let unsaid: Record<string, unknown> | 0 = 0;
      const wire = (crossed.wire ?? {}) as Record<string, unknown>;
      for (const name of Object.keys(wire)) {
        const value = rest[name];
        if (typeof value === "string" && name !== "class" && FROM_NODES.test(name === "className" ? "class" : name) && asWritten(value)) continue;
        (unsaid ||= Object.create(null) as Record<string, unknown>)[name] = wire[name];
      }
      const k = keyMark(key, rest);
      const plain = k === 0 && !unsaid && !special;
      if (children === undefined) {
        // (children that are undefined are there, for a component that asks: <p>{undefined}</p>)
        if ("children" in o.props) return [[type, k, unsaid, [5]], false];
        return plain ? [1, true] : [unsaid ? [type, k, unsaid] : k === 0 ? [type] : [type, k], false];
      }
      if (NOT_AS_WRITTEN.test(type)) {
        // its text as it was written, and nothing but a text
        if (typeof children !== "string") throw cannot;
        return [[type, k, unsaid, children], false];
      }
      const [inner, one] = beside(children);
      const all = asNodes(children, inner, one);
      return plain && all ? [1, true] : [[type, k, unsaid, all ? [9] : inner], false];
    }
    if (type === FRAGMENT) {
      const k = keyMark(key);
      return ["children" in o.props ? [1, k, beside(o.props.children)[0]] : [1, k], false];
    }
    // a client component: its marker is among the nodes, and its record says the rest
    if (type !== null && (typeof type === "function" || typeof type === "object") && table.has(type as object)) return key === 0 ? [1, true] : [[8, keyMark(key)], false];
    throw cannot;
  };
  const sidecar = (children: unknown): unknown => {
    try {
      const [w, one] = beside(children);
      return asNodes(children, w, one) ? undefined : [w];
    } catch {
      return 0;
    }
  };

  // CALLED BEFORE IT IS A SLOT. What a child holds below the level that is described is one slot, and what the
  // nodes do not say of it stands beside the slot - which can only be written of elements. A server component
  // among them is called here, once, and what it drew stands in its place in what the renderer is given: the
  // renderer does not call it again, and the browser is told all of what it drew. One that cannot be called
  // outside the renderer - it calls a hook, it is a class - stays, and its child is a kept slot; so does what a
  // Suspense or a provider holds, which is not looked into
  type El = { $$typeof?: unknown; type: unknown; key: unknown; props: Record<string, unknown>; _store?: { validated?: unknown } };
  const expanded = new WeakMap<object, unknown>();
  const expand = (v: unknown, calls: number, under?: boolean): unknown => {
    if (v === null || typeof v !== "object") return v;
    // (read only where the boundary is described again after a wait: an element that stands in two places is
    // called in both, as React calls it)
    if (again && expanded.has(v)) return expanded.get(v);
    let made: unknown = v;
    if (Array.isArray(v)) {
      let changed = false;
      const items = v.map((one) => {
        const e = expand(one, calls, under) as El | null;
        if (e !== one) {
          changed = true;
          // (the note React made on a child of a list that was written out goes with what stands for it)
          const noted = (one as El | null)?._store;
          if (noted && e !== null && typeof e === "object" && e._store) e._store.validated = noted.validated;
        }
        return e;
      });
      if (changed) made = items;
    } else if ((v as El).$$typeof === ELEMENT) {
      const o = v as El;
      const type = o.type;
      const keyed = o.key == null ? {} : { key: String(o.key) };
      if (typeof type === "string" || type === FRAGMENT) {
        const below = expand(o.props.children, calls, under);
        if (below !== o.props.children) made = h(type as string, { ...o.props, ...keyed, children: below });
      } else if (typeof type === "function" && type !== OnlyIfDrawn && type !== Kept && calls < MAX_CALLS && !table.has(type) && !(type.prototype && (type.prototype as { isReactComponent?: unknown }).isReactComponent)) {
        const out = call(type as (props: unknown) => unknown, o.props, o, !under);
        if (waited) {
          const p = waited;
          waited = undefined;
          throw p;
        }
        if (out === opaque) {
          // (what the call left, where it left something: the renderer does not call the component again)
          const left = instead as El | undefined;
          if (left !== undefined) made = o.key == null ? left : h(left.type as () => unknown, keyed);
        } else {
          const drew = expand(out, calls + 1, under) as El | null;
          // (its key is the key of the one element it draws; anything else it draws stands under that key)
          made = o.key == null ? drew : drew !== null && typeof drew === "object" && drew.$$typeof === ELEMENT && drew.key == null ? h(drew.type as string, { ...drew.props, ...keyed }) : h(FRAGMENT, keyed, drew);
        }
      }
      if (made !== v && o._store && made !== null && typeof made === "object" && (made as El)._store) (made as El)._store!.validated = o._store.validated;
    }
    expanded.set(v, made);
    return made;
  };

  const describe = (v: unknown, slot: SlotFn, d: number, calls: number, looking?: Looking, under?: boolean): Described => {
    if (v === null || typeof v !== "object") return describeIn(v, slot, d, calls, looking, under);
    const levels = Array.isArray(v) ? 2 : 1;
    // (deeper than a script may hold: kept from here, see NEST)
    if (nest + levels > NEST) return opaque(v, slot);
    nest += levels;
    try {
      return describeIn(v, slot, d, calls, looking, under);
    } finally {
      nest -= levels;
    }
  };
  const describeIn = (v: unknown, slot: SlotFn, d: number, calls: number, looking?: Looking, under?: boolean): Described => {
    if (empty(v)) return { w: v ?? null, l: v };
    if (text(v)) {
      if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) return { w: [12, Object.is(v, -0) ? "-0" : String(v)], l: v };
      return { w: v, l: v };
    }
    if (Array.isArray(v)) {
      const items = v.map((one): Described => (one === undefined ? { w: [5], l: one } : describe(one, slot, d, calls, looking, under)));
      // (the note React made on each child of a list that was written out goes with what stands for it: see crossProps)
      items.forEach((item, i) => {
        const noted = (v[i] as { _store?: { validated?: unknown } } | null)?._store;
        const stands = (item.l as { _store?: { validated?: unknown } } | null)?._store;
        if (noted && stands && stands !== noted) stands.validated = noted.validated;
      });
      // (a key that follows the one before it in the list, or that the element's own props say: the mark, see keyMark)
      let before: string | undefined;
      for (const { w } of items) {
        if (!Array.isArray(w) || !(typeof w[0] === "string" || w[0] === 1 || w[0] === 3 || w[0] === 4) || typeof w[1] !== "string") continue;
        const key: string = w[1];
        const at = typeof w[0] === "string" && w[2] ? KEY_ATTRIBUTES.findIndex((name) => (w[2] as Record<string, unknown>)[name] === key) : -1;
        if (follows(before, key)) w[1] = 1;
        else if (at >= 0) w[1] = at + 2;
        before = key;
      }
      // (and the number of a slot that follows the one of the element before it in the list is not written: [2].
      // Decided when the record is written out, not here: a child that is looked into later is no slot by then)
      const list = items.map((i) => i.w);
      Object.defineProperty(list, "toJSON", { value: slotsInSequence });
      return { w: [0, list], l: items.map((i) => i.l) };
    }
    const o = v as { $$typeof?: unknown; type: unknown; key: unknown; props: Record<string, unknown> };
    // (an object that is no element, an iterator, a promise: the renderer's to render, or to refuse by name)
    if (o.$$typeof !== ELEMENT) {
      const iterator = (v as { [Symbol.iterator]?: () => unknown })[Symbol.iterator];
      if (typeof iterator !== "function" || typeof v === "string") return opaque(v, slot);
      // [6, list]: a Set; [10, list]: a Map, each of the list a key and its value; [7, list]: what is gone through
      // once, as it is on this side from here on (what the component counted the renderer cannot draw after it,
      // under React either); [11, list]: any other, which is gone through as often as it is asked and is no list
      const once = v instanceof Set ? 6 : v instanceof Map ? 10 : iterator.call(v) === v ? 7 : 11;
      const items = Array.from(v as Iterable<unknown>, (one): Described => (one === undefined ? { w: [5], l: one } : describe(one, slot, d, calls, looking, under)));
      const local = items.map((i) => i.l);
      return { w: [once, items.map((i) => i.w)], l: once === 6 ? new Set(local) : once === 10 ? new Map(local as [unknown, unknown][]) : once === 7 ? local.values() : { [Symbol.iterator]: () => local.values() } };
    }
    const key = o.key == null ? 0 : String(o.key);
    const keyed = key === 0 ? {} : { key };
    const type = o.type;
    if (typeof type === "string") {
      // (a development server on the react-dom/server path: the element is described here and what it holds is
      // written later, as a slot - the watcher is told of it around its description, and the slots made
      // meanwhile keep the elements open then: boundaries-react.ts, SlotOut. borgo's renderer writes the
      // element itself, and tells the watcher there)
      const watch = slot.watch;
      if (watch && !watched.has(o)) {
        watched.add(o);
        watch(type, o.props, true);
        try {
          return describeIn(v, slot, d, calls, looking, under);
        } finally {
          watch(type, o.props, false);
          watched.delete(o);
        }
      }
      const { children, ...rest } = o.props;
      // what a host element is given: JSON, as any prop that crosses (a handler, a ref, an element in a prop
      // cannot be written). One that holds what cannot cross is one slot, markup and nothing else, as it was
      let crossed: Crossed;
      try {
        crossed = crossProps(rest, () => { throw opaque; }, type);
      } catch {
        return opaque(v, slot);
      }
      if (crossed.dropped) return opaque(v, slot);
      if (whole && rest.dangerouslySetInnerHTML != null) return opaque(v, slot);
      // (children that are undefined are there, for a component that asks: [5])
      if (children === undefined) return { w: "children" in o.props ? [type, key, crossed.wire ?? 0, [5]] : crossed.wire ? [type, key, crossed.wire] : key !== 0 ? [type, key] : [type], l: v };
      // (dangerouslySetInnerHTML beside children is React's error to say, where it renders the element)
      // (ONCE. Texts that are all an element holds are written with it while they are short: the comment that
      // marks a slot is longer. Past ONCE characters they are the element's slot, which its nodes say whole -
      // the text stands in the markup and not a second time in the script, S4-2. Not where the node is not what
      // was written: a textarea, a pre, a title)
      const texts = onlyText(children);
      if (whole || texts ? NOT_AS_WRITTEN.test(type) || NEVER_OF_NODES.test(type) || !longer(children, ONCE) : d + 1 < depth) {
        const was = around;
        around = inside(type, was);
        let c: Described;
        try {
          c = describe(children, slot, d + 1, calls, looking, under);
        } finally {
          around = was;
        }
        // (KEPT, SAID: an element whose one child turned out a kept slot is written as one that is not to be made
        // of its nodes - the 0. Without it the two are one shape, ["p", 0, 0, [2, k]], and the browser made
        // elements of the nodes of what a hook-calling component drew, which the component on the server had
        // been handed as one kept child: a hydration mismatch, and against the rule)
        return { w: keptAlone(c.w) ? [type, key, crossed.wire ?? 0, c.w, 0] : [type, key, crossed.wire ?? 0, c.w], l: c.l === children ? v : h(type, { ...rest, ...keyed }, c.l) };
      }
      const kids = expand(children, calls, under);
      const [k, standsFor] = slot(kids);
      const within = inside(type, around);
      const outer = around;
      around = within;
      amid(standsFor);
      around = outer;
      const w: unknown[] = [type, key, crossed.wire ?? 0, [2, k]];
      const s = sidecar(kids);
      if (s !== undefined) w.push(s);
      // BUILT OR KEPT. The browser builds a server child as elements only where what is written here is a complete
      // description of it: the nodes say all (nothing written), or the rest stands beside the slot. Wherever it
      // is not - 0: a server component the renderer renders, a Suspense, a provider stands in it - the child is a
      // kept slot: markup React places and never reads, lossless when drawn. The renderer is told which (b), and
      // draws a boundary inside a built slot where it stands and one inside a kept slot from the slot's heap
      const held = (standsFor as { props?: { s?: { b?: boolean } } } | null)?.props?.s;
      if (s !== 0 && held !== null && typeof held === "object") held.b = true;
      // (asked why, in development: the element is read, and what it holds is kept - "i", for what stands in it)
      if (s === 0 && why) w[3] = [2, k, 0, type + "|i"];
      if (!looking) return { w, l: h(type, { ...rest, ...keyed }, standsFor) };
      looking.lazy = true;
      let looked: Described | undefined;
      // (what it holds is described later, when the component reads it: as deep as it stands now)
      const here = nest;
      const hereDeep = deep.n;
      const props = Object.defineProperty({ ...rest }, "children", {
        enumerable: true,
        configurable: true,
        get() {
          if (looked) return looked.l;
          drew = looking.drew;
          again = looking.again === true;
          // (the renderer's own record of the slot is what its element carries: `r`, drawn)
          const held = (standsFor as { props?: { s?: { r?: boolean; gone?: boolean } } } | null)?.props?.s;
          // the renderer draws it; or it is drawn already, and what was written stays what the browser is told
          if (!looking.reading() || (held && held.r)) return standsFor;
          // (what waits - a static segment not loaded yet - is thrown from here, and asked again when it is there)
          const was = nest;
          const wasIn = around;
          const wasDeep = deep.n;
          nest = here;
          around = within;
          deep.n = hereDeep;
          let below: Described;
          try {
            below = describe(kids, looking.slot, d + 1, calls, looking, under);
          } finally {
            nest = was;
            around = wasIn;
            deep.n = wasDeep;
          }
          // the slot is nobody's now: neither drawn nor sent hidden
          if (held) held.gone = true;
          w[3] = below.w;
          w.length = 4;
          // (see KEPT, SAID)
          if (keptAlone(below.w)) w[4] = 0;
          return (looked = below).l;
        },
      });
      const made = h(type, keyed) as object;
      return { w, l: Object.create(Object.getPrototypeOf(made), { ...Object.getOwnPropertyDescriptors(made), props: { value: props, enumerable: true } }) };
    }
    if (type === FRAGMENT) {
      if (!("children" in o.props)) return { w: [1, key], l: v };
      const c = describe(o.props.children, slot, d, calls, looking, under);
      return { w: [1, key, o.props.children === undefined ? [5] : c.w], l: c.l === o.props.children ? v : h(type, key === 0 ? null : keyed, c.l) };
    }
    if (type === SUSPENSE && whole) return opaque(v, slot);
    if (type === SUSPENSE) {
      // (under: what a Suspense of the server's holds, and its fallback, wait for nothing here)
      const f = describe(o.props.fallback, slot, d, calls, looking, true);
      const c = describe(o.props.children, slot, d, calls, looking, true);
      return { w: [4, key, f.w, c.w], l: h(type, { ...keyed, fallback: f.l }, c.l) };
    }
    if (type !== null && (typeof type === "function" || typeof type === "object") && table.has(type as object)) {
      // a client component among the children: an element of its parent's own tree in the browser, as under React
      // (too deep: a boundary of its own, which is left - DEEPEST)
      if (deep.n >= DEEPEST) return opaque(v, slot);
      let inner: Crossed;
      deep.n++;
      try {
        inner = crossProps(o.props, slot, componentName(type), (node, s) => describe(node, s, 0, 0, looking, under));
      } finally {
        deep.n--;
      }
      const w: unknown[] = [3, key, table.get(type as object), inner.wire ?? 0, inner.slots.length ? inner.slots : 0, inner.els];
      if (!inner.els.length) {
        w.pop();
        if (!inner.slots.length) {
          w.pop();
          if (!inner.wire) w.pop();
        }
      }
      const l = h(type, { ...inner.local, ...keyed });
      whole?.(l as object, table.get(type as object)!, inner);
      return { w, l };
    }
    // <Kept>, among the children at any level: what it holds is kept, and nothing of it is called or written here
    if (type === Kept) return opaque(v, slot, o.props.children, "k");
    // <OnlyIfDrawn>, among the children at any level - beside a sibling, in a list, in a Fragment, in an element:
    // what it holds is kept too, and guarded - rendered and sent only where the component draws it on the server
    if (type === OnlyIfDrawn) return opaque(v, slot, o.props.children, "k", true);
    if (typeof type === "function" && type !== OnlyIfDrawn && calls < MAX_CALLS && !(type.prototype && (type.prototype as { isReactComponent?: unknown }).isReactComponent)) {
      const out = call(type as (props: unknown) => unknown, o.props, o, !under);
      // (thrown outside the call: what the call itself throws is the component's own, and is told apart there)
      if (waited) {
        const p = waited;
        waited = undefined;
        throw p;
      }
      if (out !== opaque) {
        if (key === 0) return describe(out, slot, d, calls + 1, looking, under);
        // its key is the key of the one element it draws, as in what React's server components send; anything
        // else it draws stands under that key
        const one = out as { $$typeof?: unknown; type: unknown; key: unknown; props: Record<string, unknown> } | null;
        if (one !== null && typeof one === "object" && one.$$typeof === ELEMENT && one.key == null) return describe(h(one.type, { ...one.props, ...keyed }), slot, d, calls + 1, looking, under);
        const c = describe(out, slot, d, calls + 1, looking, under);
        return { w: [1, key, c.w], l: h(FRAGMENT, keyed, c.l) };
      }
      // (what the call left, where it left something: the renderer does not call the component again)
      const cause = HOOKED.has(type) ? "h" : under ? "s" : "o";
      if (instead !== undefined) return opaque(v, slot, instead, cause);
      return opaque(v, slot, v, cause);
    }
    return opaque(v, slot, v, typeof type === "function" && (type.prototype as { isReactComponent?: unknown } | undefined)?.isReactComponent ? "c" : "o");
  };
  return (node, slot, looking) => {
    drew = looking?.drew;
    again = looking?.again === true;
    return describe(node, slot, 0, 0, looking);
  };
}
