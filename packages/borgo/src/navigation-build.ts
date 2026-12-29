// The templates of a navigation by data at `borgo build` (docs/design/navigation-format.md, 2.5 and 4): per server
// page a file of the templates every visitor of the page is drawn, and the id of what the two halves of a build must
// agree on. Only with BORGO_ENGINE=2 and BORGO_NAVIGATION=1 (ssr-string/switches.ts), read by navigation-server.ts.
//
// What each module draws is the transform's to say (ssr-string/navigation-templates.js); here it is followed from the
// page and its layouts through the modules they import. The rule is the same: what is not shown to be drawn whatever
// the data is does not go in the file, and travels with the answers that draw it.
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { forgetModules, segmentRuntime, type Compiled } from "./navigation-modules";
import { makeTransform } from "./ssr-string/index";
// @ts-ignore javascript
import { pinReason } from "./ssr-string/pinned.js";

// changed with anything the document says of an answer or of a template: tabs of another number load a document
export const NAVIGATION_FORMAT = 1;
const RECORD = "navigation.json";

export type Template = [number, ...unknown[]];
type Drawn = { templates: Template[]; children: boolean; tags: { name: string; inner: Drawn }[] };
type Named = { local: string } | { from: string; name: string };
export type ModuleDraws = {
  components: Map<string, Drawn>;
  imports: Map<string, { from: string; name: string }>;
  exports: Map<string, Named>;
  stars: string[];
  // every template of the module, by what the transform wrote in its place
  templates: Map<string, Template>;
};
// a page shown over another (`borgo build` calls it an interceptor): where it goes, and for which page
export const overKey = (layout: string, slot: string, target: string): string => `${layout}@${slot} ${target}`;
export type NavigationPage = { file: string; layouts: readonly string[] };
// `module`: what a file draws, null for one that is not a server module of the app; `resolve`: the file a request
// names from another
export type NavigationIo = { module: (file: string) => ModuleDraws | null; resolve: (request: string, from: string) => string | null };

const sha = (text: string) => createHash("sha256").update(text).digest();
// 48 bits: an app's templates are thousands, and two of one name stop the build (named)
export const templateId = (template: Template): string => sha(JSON.stringify(template)).toString("base64url").slice(0, 8);

export function named(templates: Iterable<Template>, name = templateId): Map<string, Template> {
  const byId = new Map<string, Template>();
  for (const template of templates) {
    const id = name(template);
    const had = byId.get(id);
    if (had && JSON.stringify(had) !== JSON.stringify(template)) throw new Error(`two pieces of the server pages' JSX have one name, ${id}: change a word of either. ${JSON.stringify(template).slice(0, 200)}`);
    byId.set(id, template);
  }
  return byId;
}

type Component = { file: string; drawn: Drawn };
function component(io: NavigationIo, file: string, name: string, seen = new Set<string>()): Component | null {
  const at = `${file}\n${name}`;
  if (seen.has(at)) return null;
  seen.add(at);
  const module = io.module(file);
  if (!module) return null;
  const from = (request: string, wanted: string) => {
    const next = io.resolve(request, file);
    return next ? component(io, next, wanted, seen) : null;
  };
  const said = module.exports.get(name);
  if (said && "from" in said) return from(said.from, said.name);
  if (said) {
    const drawn = module.components.get(said.local);
    if (drawn) return { file, drawn };
    // imported, and exported again under a line of its own
    const imported = module.imports.get(said.local);
    return imported ? from(imported.from, imported.name) : null;
  }
  if (name === "default") return null;
  // `export * from`: one of them has it, or it is not known which
  const found = module.stars.map((request) => from(request, name)).filter((one) => one !== null);
  return found.length === 1 ? found[0]! : null;
}
// what the tag <Name> in a module is
function tagged(io: NavigationIo, file: string, name: string): Component | null {
  const module = io.module(file)!;
  const own = module.components.get(name);
  if (own) return { file, drawn: own };
  const imported = module.imports.get(name);
  const next = imported && io.resolve(imported.from, file);
  return next ? component(io, next, imported.name) : null;
}
// whether a component draws what it is given as children, whatever the data is
function drawsChildren(io: NavigationIo, { file, drawn }: Component, open = new Set<Drawn>()): boolean {
  if (drawn.children) return true;
  if (open.has(drawn)) return false;
  open.add(drawn);
  const yes = drawn.tags.some(({ name, inner }) => {
    if (!drawsChildren(io, { file, drawn: inner }, open)) return false;
    const of = tagged(io, file, name);
    return of !== null && drawsChildren(io, of, open);
  });
  open.delete(drawn);
  return yes;
}
function gather(io: NavigationIo, { file, drawn }: Component, into: Set<Template>, seen = new Set<Drawn>()) {
  if (seen.has(drawn)) return;
  seen.add(drawn);
  for (const template of drawn.templates) into.add(template);
  for (const { name, inner } of drawn.tags) {
    const of = tagged(io, file, name);
    if (!of) continue;
    gather(io, of, into, seen);
    if (drawsChildren(io, of)) gather(io, { file, drawn: inner }, into, seen);
  }
}

// the templates everybody who is drawn the page is drawn, by id. The layouts are given from the outermost in: one
// that may draw something else in place of what it holds (a sign-in form) hides everything it is around
export function templatesOf(io: NavigationIo, page: NavigationPage): Record<string, Template> {
  const found = new Set<Template>();
  for (const file of [...page.layouts, page.file]) {
    const one = component(io, file, "default");
    if (one) gather(io, one, found);
    if (file !== page.file && !(one && drawsChildren(io, one))) break;
  }
  return Object.fromEntries([...named(found)].sort(([a], [b]) => (a < b ? -1 : 1)));
}

// The set by its content: what a tab says it has
export const setName = (templates: Record<string, Template>): string => sha(JSON.stringify(templates)).toString("hex").slice(0, 12);

// Equal exactly where two builds may answer each other's tabs: the format, the files of templates, the files of the
// client components. Not the build's own id (random), not client.js (untouched by a server page)
export const navigationBuildId = (templateFiles: Iterable<string>, componentFiles: Iterable<string>, format = NAVIGATION_FORMAT): string =>
  sha(JSON.stringify([format, [...new Set(templateFiles)].sort(), [...new Set(componentFiles)].sort()]))
    .toString("hex")
    .slice(0, 16);

const slashes = (path: string) => path.replaceAll("\\", "/");

// `compiled`: the modules as the render process loads them (navigation-modules.ts), by path
export type NavigationPlan = { routes: Record<string, string>; templates: Record<string, Record<string, Template>>; all: Map<string, Template>; compiled: Map<string, { source: string } & Compiled> };

// Reads the server modules of the pages from disk. `server`: the modules a server component reaches without passing
// a "use client" (classifyPages), and none but these is followed. Null, and said, where the transform is not to be had
export async function planNavigation(root: string, pages: readonly NavigationPage[], server: readonly string[]): Promise<NavigationPlan | null> {
  const appRequire = createRequire(join(root, "package.json"));
  const React = appRequire("react") as { version: string };
  const transform = pinReason(React.version) ?? (await makeTransform(React, appRequire("react-dom")));
  if (typeof transform === "string") {
    console.warn(`  navigation by data is left out of this build: ${transform}`);
    return null;
  }
  const at = (file: string) => slashes(resolve(root, file));
  const followed = new Set(server.map(at));
  const base = `${at(".")}/`;
  const modules = new Map<string, ModuleDraws | null>();
  const compiled: NavigationPlan["compiled"] = new Map();
  const io: NavigationIo = {
    resolve(request, from) {
      try {
        return at(Bun.resolveSync(request, dirname(from)));
      } catch {
        return null;
      }
    },
    module(file) {
      let known = modules.get(file);
      if (known !== undefined) return known;
      known = null;
      // (what the render process loads through the transform, and what leads to it)
      if (followed.has(file) && file.startsWith(base) && !file.includes("/node_modules/")) {
        const source = readFileSync(file, "utf8");
        const made = transform(source, file, segmentRuntime(), null, null, { nav: true });
        if (made.nav) known = made.nav as ModuleDraws;
        compiled.set(file, { source, ...(made as Compiled) });
      }
      modules.set(file, known);
      return known;
    },
  };
  const routes: Record<string, string> = {};
  const templates: NavigationPlan["templates"] = {};
  for (const page of [...pages].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const drawn = templatesOf(io, { file: at(`pages/${page.file}`), layouts: page.layouts.map((f) => at(`pages/${f}`)) });
    templates[(routes[page.file] = setName(drawn))] = drawn;
  }
  // every template of the server's modules: a name is one template in the whole build
  const all = named([...followed].flatMap((file) => [...(io.module(file)?.templates.values() ?? [])]));
  return { routes, templates, all, compiled };
}

// The browser half - what asks for an answer, reads it and draws it: one file for the app, of no app's code, which no
// document loads before its page is drawn. In the id of the build: the tab that has another one loads a document
// `entries`: whether the app has a client entry that stays (client-entries.ts). `overs`: the file of the pages shown over
// another, in an app that has some. `adapters`: whether it has islands of other frameworks
export async function navigationClient(outdir: string, entries = false, overs: string | null = null, adapters = false) {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./navigation-router.ts", import.meta.url))],
    outdir, minify: true, target: "browser", naming: "nav-[hash].[ext]", throw: false,
    define: { ...navigationDefine(true), "globalThis.__BORGO_SLOTS__": `${!!overs}`, "globalThis.__BORGO_OVERS__": JSON.stringify(overs ?? false), "globalThis.__BORGO_ENTRIES__": `${entries}`, "globalThis.__BORGO_ADAPTERS__": `${adapters}`, "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success) throw new Error("the browser half of navigation by data did not build: " + built.logs.join("\n"));
  return built.outputs[0]!;
}
// Which navigations between server pages may open a page over the one on screen: `from` and `to`, the addresses of the
// pages under the layout and of the page that is asked for. The server says whether one does (server.ts, interceptor),
// so what matches too much here is a request and no more
export type Over = { file: string; target: string; layout: string; slot: string; ways: { from: string[]; to: string[] }[] };
export const addressesOf = (patterns: readonly string[]): string =>
  `^(?:${[...new Set(patterns)].map((pattern) => pattern.split("/").filter(Boolean).map((part) => (/^:\w+$/.test(part) ? "/[^/]+" : /^:\w+\+$/.test(part) ? "/.+" : /^:\w+\*$/.test(part) ? "(?:/.*)?" : `/${part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`)).join("")).join("|")})/?$`;
// ...in a file of its own with the code that is for them alone (navigation-over.ts): an app without one has neither
export async function navigationOvers(genDir: string, outdir: string, overs: readonly Over[]) {
  const ways = [...new Set(overs.flatMap((one) => one.ways.map((way) => JSON.stringify([addressesOf(way.from), addressesOf(way.to)]))))].sort();
  const entry = join(genDir, "navigation-overs.ts");
  writeFileSync(entry, `// generated by borgo - do not edit\nimport { overs } from ${JSON.stringify(slashes(fileURLToPath(new URL("./navigation-over.ts", import.meta.url))))};\nexport default overs([${ways.join(", ")}]);\n`);
  const built = await Bun.build({ entrypoints: [entry], outdir, minify: true, target: "browser", naming: "nav-over-[hash].[ext]", throw: false });
  if (!built.success) throw new Error("the pages shown over another did not build: " + built.logs.join("\n"));
  return built.outputs[0]!;
}
// whether the browser's files are of an app that navigates by data (router.ts, __BORGO_NAVIGATION__)
// (`overs`: and has pages shown over another. mutation.ts)
export const navigationDefine = (on: boolean, overs = false): Record<string, string> => ({ "globalThis.__BORGO_NAVIGATION__": `${on}`, "globalThis.__BORGO_OVERS__": `${overs}` });

// `pages`, `islands`, `runtime`: the entry of the hydrated pages, of the islands, and of a server page with no client
// component, where the app has them. `overs`: the file under pages/ that is shown, by overKey
export type NavigationRecord = { build: string; client: string; overs?: Record<string, string>; pages?: string; islands?: string; runtime?: string; routes: Record<string, string>; templates: Record<string, Record<string, unknown>> };
export const forgetNavigation = (genDir: string) => {
  rmSync(join(genDir, RECORD), { force: true });
  forgetModules(genDir);
};
// in .borgo/, which nobody is served: the one place that says which file is whose
export const writeNavigation = (genDir: string, record: NavigationRecord) => writeFileSync(join(genDir, RECORD), JSON.stringify(record) + "\n");
export function readNavigation(genDir: string): NavigationRecord | null {
  try {
    const { build, client, overs, pages, islands, runtime, routes, templates } = JSON.parse(readFileSync(join(genDir, RECORD), "utf8")) as Partial<NavigationRecord>;
    if (typeof build !== "string" || !/^[0-9a-f]{16}$/.test(build) || !routes || typeof routes !== "object" || !templates || typeof templates !== "object" || typeof client !== "string" || !/^nav-[a-z0-9]+\.js$/.test(client)) return null;
    const script = (name: unknown) => typeof name === "string" && /^[\w.-]+\.js$/.test(name);
    return { build, client, ...(overs && typeof overs === "object" ? { overs } : {}), ...(script(pages) ? { pages } : {}), ...(script(islands) ? { islands } : {}), ...(script(runtime) ? { runtime } : {}), routes: Object.fromEntries(Object.entries(routes).filter(([, name]) => typeof name === "string" && Object.hasOwn(templates, name))), templates };
  } catch {
    return null;
  }
}
