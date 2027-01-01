// `borgo routes`: every address the app answers, and what answers it. Pages
// with their file, how they are served (rendered for each request, or kept
// and revalidated), whether `borgo export` writes them as files, their
// layouts, what guards them and the client JavaScript a visit downloads; the
// Go routes with their handler and what they ask of a session; the entries of
// client/.
//
// Nothing here is worked out a second time. The pages are the route table the
// build wrote (.borgo/routes.gen.tsx), read the way `borgo start` reads it;
// the Go routes are borgogen's record (.borgo/api-routes.json); the guards
// are middleware.ts as the render service resolves it and api/middleware.go's
// Matcher as borgogen read it (.borgo/middleware.json); the bytes are the
// build's own inventory (.borgo/build-output.json). So the command needs a
// build, or a `borgo dev` session, to have run - and says so when none has.
//
// --json prints the report below and nothing else on stdout. Its shape is
// documented in docs/dev-experience.md and carries a version: keys are added
// without moving it, and a key that changes meaning or goes moves it.
import { terminalSafe } from "./packages-conventions";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { banner, c, g } from "./colors";
import { WAIT } from "./boundaries";
import type { BoundaryIndex } from "./boundaries-build";
import type { ClientEntryIndex } from "./client-entries";
import { goGuard, planExport } from "./export";
import { isrPolicyTable } from "./isr";
import { resolvePageMiddleware } from "./page-middleware";
import { slotFolder, type HydrateMode, type Route } from "./router";
import type { AssetNames } from "./util";
import { packagesData, type PackageReport } from "./packages-report";

export const ROUTES_VERSION = 1;

export type RouteGuard = {
  // the file that decides: middleware.ts runs in the render service before a
  // page's data, api/middleware.go in the Go front before anything; (2.0) or
  // a file of pages/ with a guard export - a layout above the page, or the
  // page - which runs after middleware.ts and before the route's loaders
  file: string;
  // the matcher entry that covers the address; null when the file has no
  // matcher, and so covers every address
  matcher: string | null;
  // "guard": the file is a layout's or a page's, and guards by its guard export
  export?: "guard";
};

export type ShippedFile = { file: string; bytes: number; gzip: number };

// What a visit downloads. `js` is known from a production build's record and
// null without one. This object is where what else a route ships will be
// said - keys are added to it, and a reader ignores the ones it does not know
export type Ships = {
  js: { bytes: number; gzip: number; files: ShippedFile[] } | null;
};

export type PageRow = {
  // the address pattern, as the router has it: /tasks/:id
  path: string;
  // from the app's root: pages/tasks/[id].tsx
  file: string;
  // (packages) the package that mounts the page, for one that is not the app's
  // own; `file` is then the page's file inside the package's folder of pages
  package?: string;
  // "ssr": rendered for each request. "isr": kept by the front and rendered
  // again when `revalidate` says
  mode: "ssr" | "isr";
  // isr only: the seconds a copy stays fresh, or "manual"
  revalidate?: number | "manual";
  tags?: string[];
  // the page's `hydrate` export: false ships no JavaScript of the page
  hydrate: HydrateMode;
  // outermost first, from the app's root
  layouts: string[];
  // (2.0) the slot pages the route shows, by layout: the layout's file, the
  // slot's name and the slot page's file. Absent in an app without slots
  slots?: Array<{ layout: string; name: string; file: string }>;
  // (2.0) the interceptors above the page: a client navigation from it to the
  // page of `target` is shown by `file` in the slot `slot` of `layout`
  intercepts?: Array<{ layout: string; slot: string; file: string; target: string }>;
  guards: RouteGuard[];
  // whether `borgo export` writes the page as a file, and why not
  static: { exportable: boolean; reason?: string };
  // a route of pages/[lang]/ in an app with i18n.ts: its language
  lang?: string;
  ships: Ships;
  // what the page asked for and does not get, in words: an opt-in to isr
  // that is no policy, or one a guard takes away
  notes: string[];
};

export type ApiRow = {
  method: string;
  path: string;
  // package.Name of the Go function, "" for a closure
  handler: string;
  // (packages) the package whose Mount registered the route, for one that is not the app's own
  package?: string;
  // "ts" for a route written in api/*.ts, which the render service runs; not there for Go's
  runtime?: "ts";
  // the import path of the Go package whose code registers the route, as
  // borgogen read it: the app's own api package, or a mounted package. The
  // boot refuses a registration by anything else (BORGO_E9067)
  owner?: string;
  // where the handler is written, from the app root: what an editor opens
  source?: { file: string; line: number };
  doc?: string;
  // the limit=N/duration of the route's directive; per as Go prints a
  // duration ("1h0m0s"), by and store the names the directive gives
  limit?: { most: number; per: string; by?: string; store?: string };
  // "required", "optional" or "none": what the handler itself does with a session
  session: string;
  auth: string[];
  query: string[];
  status: number[];
  crossSite?: true;
  guards: RouteGuard[];
};

export type ClientEntryRow = { name: string; js: string; preload: string[]; css: string[]; ships: Ships };

export type RoutesReport = {
  version: typeof ROUTES_VERSION;
  // the build the bytes were read from: null when there is no record of one
  build: { mode: "dev" | "production" | "export" | null };
  pages: PageRow[];
  notFound: { file: string; hydrate: HydrateMode; layouts: string[] } | null;
  // null: no .borgo/api-routes.json, or one written in a shape this borgo does not know
  api: ApiRow[] | null;
  clientEntries: ClientEntryRow[];
  // (2.0) what each package adds, as the build on record wrote it down: the
  // pages above say their package by their file, this says the rest
  packages: PackageReport[];
  middleware: {
    // matcher null: the file has none, and covers every address
    pages: { file: "middleware.ts"; matcher: string[] | null } | null;
    // unread: its Matcher is not a list of string literals, so every address is taken as covered
    api: { file: "api/middleware.go"; matcher: string[] | null; unread?: true } | null;
  };
};

export type RoutesInput = {
  packages?: readonly PackageReport[];
  routes: Route[];
  notFound: Route | null;
  // the module of middleware.ts, or null
  pageMiddleware: unknown;
  // page file -> its layout files, outermost first, as the build chained them
  layoutFiles: Record<string, string[]> | undefined;
  // page file -> per layout of its chain, slot name -> slot file (2.0); absent without slots
  slotFiles?: Record<string, Array<Record<string, string>>>;
  // page file -> the interceptors of the layouts above it (2.0); absent without one
  interceptFiles?: Record<string, Array<{ layout: number; slot: string; file: string; target: string }>>;
  // (packages) the files of the pages packages mount: which package, and the file inside it
  packageFiles?: Record<string, { package: string; file: string }>;
  // i18n.ts with localePrefix "never": a page keeps a copy only per language
  localePrefixNever: boolean;
  // .borgo/api-routes.json, parsed, or null
  apiRoutes: unknown;
  // .borgo/middleware.json as text, or null
  goCover: string | null;
  preloads: { entry: string[]; pages: Record<string, string[]> };
  assetNames: AssetNames;
  // Intarsio's build: the script of each server page with a "use client" component, by the page's file
  boundaries?: BoundaryIndex;
  clientEntries: ClientEntryIndex;
  buildMode: "dev" | "production" | "export" | null;
  // a file of the build's output directory: its bytes, and gzipped
  size: (name: string) => { bytes: number; gzip: number } | null;
};

const API_ROUTES_VERSION = 1;

type GoCover = { matcher: string[] | null; unread: boolean };

function readGoCover(text: string | null): GoCover | null {
  if (text === null) return null;
  let covers: unknown;
  try {
    covers = (JSON.parse(text) as { covers?: unknown }).covers;
  } catch {
    return { matcher: null, unread: true };
  }
  if (covers === "all") return { matcher: null, unread: false };
  if (!Array.isArray(covers)) return { matcher: null, unread: true };
  const matcher = covers.filter((m): m is string => typeof m === "string");
  return matcher.length ? { matcher, unread: false } : { matcher: null, unread: false };
}

// the entry of api/middleware.go's Matcher that covers a path, by the one
// reading of its grammar there is: goGuard's
function goGuardOf(cover: GoCover | null, path: string): RouteGuard[] {
  if (!cover) return [];
  if (!cover.matcher) return [{ file: "api/middleware.go", matcher: null }];
  const entry = cover.matcher.find((m) => goGuard(JSON.stringify({ covers: [m] }))!(path));
  return entry === undefined ? [] : [{ file: "api/middleware.go", matcher: entry }];
}

function shipped(names: readonly string[], size: RoutesInput["size"]): Ships["js"] {
  const files: ShippedFile[] = [];
  for (const file of [...new Set(names)]) {
    const s = size(file);
    // a file the record names and the disk does not hold: nothing true can be summed
    if (!s) return null;
    files.push({ file, bytes: s.bytes, gzip: s.gzip });
  }
  return { bytes: files.reduce((n, f) => n + f.bytes, 0), gzip: files.reduce((n, f) => n + f.gzip, 0), files };
}

// the limit of a route as .borgo/api-routes.json records it, when it is one
const limitOf = (raw: unknown): { limit?: NonNullable<ApiRow["limit"]> } => {
  if (!raw || typeof raw !== "object") return {};
  const l = raw as Record<string, unknown>;
  if (typeof l.most !== "number" || typeof l.per !== "string") return {};
  return {
    limit: {
      most: l.most,
      per: l.per,
      ...(typeof l.by === "string" && l.by ? { by: l.by } : {}),
      ...(typeof l.store === "string" && l.store ? { store: l.store } : {}),
    },
  };
};

// 5/1h as the directive writes it: Go prints an hour "1h0m0s", and the units
// that are zero say nothing
const limitText = (limit: ApiRow["limit"]): string => {
  if (!limit) return "-";
  const per = limit.per.replace(/(?<=[a-zµ])0(?:m|s)(?=\d|$)/g, "");
  return `${limit.most}/${per || limit.per}${limit.by ? ` by ${limit.by}` : ""}${limit.store ? ` in ${limit.store}` : ""}`;
};

export function routeTable(input: RoutesInput): RoutesReport {
  const pageMw = resolvePageMiddleware(input.pageMiddleware ?? null);
  const goCover = readGoCover(input.goCover);
  // a file of a package is named by the package and its own path in it
  const pageFile = (file: string) => {
    const mounted = input.packageFiles?.[file];
    return mounted ? `${mounted.package}: ${mounted.file}` : `pages/${file}`;
  };
  const layoutsOf = (file: string) => (input.layoutFiles?.[file] ?? []).map(pageFile);

  // the same table the render service hands the front, with what it would
  // have printed at boot kept per page
  const notes = new Map<string, string[]>();
  let noting = "";
  const policies = input.routes.map((route) => {
    noting = route.pattern;
    return isrPolicyTable(
      [route as never],
      (line) => notes.set(noting, [...(notes.get(noting) ?? []), line.replace(`${noting}: `, "")]),
      (pattern) => pageMw?.guardsRoute(pattern) ?? false,
      (r) =>
        input.localePrefixNever && !(Array.isArray(r.module.languages) && r.module.languages.length)
          ? `i18n.ts chooses the language per request (localePrefix: "never") and the page keeps one copy for every language`
          : null,
    )[0]!;
  });

  const plan = planExport(input.routes, null, (pattern) => pageMw?.guardOfRoute(pattern) ?? null, null);
  const skipped = new Map(plan.skipped.map((s) => [s.pattern, s.reason]));

  // a production build's record names what the entry and each page load; a
  // dev build's files are not what a visitor downloads
  const built = input.buildMode !== "dev" && input.buildMode !== null;
  const entry = input.assetNames["client.js"];
  const jsOf = (route: Route): Ships["js"] => {
    if (!built) return null;
    // (an app of server pages alone has no client.js)
    if (route.module.hydrate === false) {
      const own = input.boundaries?.[route.file];
      return shipped(own ? [...(own.waits ? [input.boundaries![WAIT]!.entry] : []), own.entry, ...own.preload] : [], input.size);
    }
    if (!entry) return null;
    return shipped([entry, ...input.preloads.entry, ...(input.preloads.pages[route.file] ?? [])], input.size);
  };

  const pages: PageRow[] = input.routes.map((route, i) => {
    const policy = policies[i]!;
    const guard = pageMw?.guardOfRoute(route.pattern) ?? null;
    const guards: RouteGuard[] = [
      ...goGuardOf(goCover, route.pattern),
      ...(guard ? [{ file: "middleware.ts" as const, matcher: "entry" in guard ? guard.entry : null }] : []),
      // the guard exports of the route, in the order they run: the layouts', outermost first, then the page's
      ...route.layouts.flatMap((layout, at) =>
        layout.guard !== undefined && layout.guard !== null
          ? [{ file: layoutsOf(route.file)[at] ?? "pages/(a layout)", matcher: null, export: "guard" as const }]
          : [],
      ),
      ...(route.module.guard !== undefined && route.module.guard !== null ? [{ file: pageFile(route.file), matcher: null, export: "guard" as const }] : []),
    ];
    const goGuarded = guards.some((gd) => gd.file === "api/middleware.go");
    const reason = skipped.get(route.pattern) ?? (goGuarded ? "guarded by api/middleware.go - a static host would serve the file without running it" : undefined);
    const lang = (route as { i18n?: { lang?: unknown } }).i18n?.lang;
    const mountedBy = input.packageFiles?.[route.file];
    return {
      path: route.pattern,
      file: mountedBy ? mountedBy.file : pageFile(route.file),
      ...(mountedBy ? { package: mountedBy.package } : {}),
      mode: policy.seconds === null ? "ssr" : "isr",
      ...(policy.seconds !== null ? { revalidate: policy.seconds, tags: policy.tags } : {}),
      hydrate: route.module.hydrate ?? true,
      layouts: layoutsOf(route.file),
      ...(input.slotFiles?.[route.file]
        ? {
            slots: input.slotFiles[route.file]!.flatMap((layer, at) =>
              Object.entries(layer).map(([name, file]) => ({ layout: layoutsOf(route.file)[at] ?? "", name, file: pageFile(file) })),
            ),
          }
        : {}),
      ...(input.interceptFiles?.[route.file]
        ? {
            intercepts: input.interceptFiles[route.file]!.map((one) => ({
              layout: layoutsOf(route.file)[one.layout] ?? "",
              slot: one.slot,
              file: pageFile(one.file),
              target: pageFile(one.target),
            })),
          }
        : {}),
      guards,
      static: reason === undefined ? { exportable: true } : { exportable: false, reason },
      ...(typeof lang === "string" ? { lang } : {}),
      ships: { js: jsOf(route) },
      notes: notes.get(route.pattern) ?? [],
    };
  });

  let api: ApiRow[] | null = null;
  const file = input.apiRoutes as { version?: unknown; routes?: unknown } | null;
  if (file && file.version === API_ROUTES_VERSION && Array.isArray(file.routes)) {
    api = (file.routes as Array<Record<string, unknown>>).map((r) => {
      const path = String(r.path ?? "");
      return {
        method: String(r.method ?? ""),
        path,
        handler: String(r.handler ?? ""),
        ...(typeof r.package === "string" && r.package ? { package: r.package } : {}),
        ...(r.runtime === "ts" ? { runtime: "ts" as const } : {}),
        ...(typeof r.owner === "string" && r.owner ? { owner: r.owner } : {}),
        ...(typeof r.file === "string" && r.file && typeof r.line === "number" ? { source: { file: r.file, line: r.line } } : {}),
        ...limitOf(r.limit),
        ...(typeof r.doc === "string" && r.doc ? { doc: r.doc } : {}),
        session: String(r.session ?? "none"),
        auth: Array.isArray(r.auth) ? r.auth.map(String) : [],
        query: Array.isArray(r.query) ? r.query.map(String) : [],
        status: Array.isArray(r.status) ? r.status.filter((s): s is number => typeof s === "number") : [],
        ...(r.crossSite === true ? { crossSite: true as const } : {}),
        guards: goGuardOf(goCover, path),
      };
    });
  }

  const known = input.buildMode === "production" || input.buildMode === "export";
  const clientEntries: ClientEntryRow[] = Object.keys(input.clientEntries)
    .sort()
    .map((name) => {
      const built = input.clientEntries[name]!;
      return { name, js: built.js, preload: built.preload, css: built.css, ships: { js: known ? shipped([built.js, ...built.preload], input.size) : null } };
    });

  const matcher = (input.pageMiddleware as { matcher?: unknown } | null)?.matcher;
  return {
    version: ROUTES_VERSION,
    build: { mode: input.buildMode },
    pages,
    notFound: input.notFound
      ? { file: pageFile(input.notFound.file), hydrate: input.notFound.module.hydrate ?? true, layouts: layoutsOf(input.notFound.file) }
      : null,
    api,
    clientEntries,
    packages: [...(input.packages ?? [])],
    middleware: {
      pages: pageMw ? { file: "middleware.ts", matcher: Array.isArray(matcher) ? (matcher as string[]) : null } : null,
      api: goCover ? { file: "api/middleware.go", matcher: goCover.matcher, ...(goCover.unread ? { unread: true as const } : {}) } : null,
    },
  };
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} kB`;

function table(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) => "  " + row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ").trimEnd());
}

const guardText = (guards: RouteGuard[]) =>
  guards.length
    ? guards.map((gd) => (gd.export ? `${gd.file} ${gd.export}` : `${gd.file} ${gd.matcher === null ? "[every address]" : `[${gd.matcher}]`}`)).join(", ")
    : "-";

// the slots of a layout for a page, after the layout's file, each as its file
// from the layout's folder: [(@activity)/default.tsx]. In brackets: the
// folder's own parentheses inside a pair of parentheses read as nothing
function slotsText(page: PageRow, layout: string): string {
  const own = (page.slots ?? []).filter((slot) => slot.layout === layout);
  if (!own.length) return "";
  const folder = layout.slice(0, -"_layout.tsx".length);
  const inSlot = (name: string, file: string) => file.slice(`${folder}${slotFolder(name)}/`.length);
  // and the pages shown over this one in the slot, by the interceptor's file
  const over = (name: string) => {
    const files = (page.intercepts ?? []).filter((one) => one.layout === layout && one.slot === name).map((one) => inSlot(name, one.file).replace(/^\(\.+\)+/, ""));
    return files.length ? `, over it: ${files.join(" ")}` : "";
  };
  return ` [${own.map((slot) => `${slotFolder(slot.name)}/${inSlot(slot.name, slot.file)}${over(slot.name)}`).join(", ")}]`;
}

export function pageMode(page: PageRow): string {
  const served = page.mode === "isr" ? `ISR ${page.revalidate === "manual" ? "manual" : `${page.revalidate}s`}` : "SSR";
  return [served, ...(page.static.exportable ? ["static"] : []), ...(page.hydrate === true ? [] : [`hydrate=${page.hydrate}`])].join(", ");
}

// the lines of the report; `dim` is the one colour it uses
export function formatRoutes(report: RoutesReport, dim: (s: string) => string = c.dim): string[] {
  const lines: string[] = [];
  lines.push(`  Pages (${report.pages.length})`, "");
  if (report.pages.length) {
    lines.push(
      ...table([
        ["ADDRESS", "FILE", "MODE", "LAYOUTS", "GUARDS", "CLIENT JS"].map(dim),
        ...report.pages.map((p) => [
          p.path,
          p.package ? `${p.package}: ${p.file}` : p.file,
          pageMode(p),
          p.layouts.map((layout) => layout + slotsText(p, layout)).join(" > ") || "-",
          guardText(p.guards),
          p.ships.js ? (p.ships.js.files.length ? `${kb(p.ships.js.gzip)} gzip, ${p.ships.js.files.length} files` : "none") : "?",
        ]),
      ]),
    );
  }
  if (report.notFound) lines.push("", `  ${dim("no page answers:")} ${report.notFound.file}${report.notFound.hydrate === true ? "" : `, hydrate=${report.notFound.hydrate}`}`);
  for (const p of report.pages) for (const note of p.notes) lines.push(`  ${dim(`${p.path}: ${note}`)}`);

  lines.push("");
  if (report.api === null) {
    lines.push(`  API routes ${dim("- no .borgo/api-routes.json here: borgo build, or borgo dev, writes it")}`);
  } else {
    lines.push(`  API routes (${report.api.length})`, "");
    if (report.api.length) {
      lines.push(
        ...table([
          ["METHOD", "ADDRESS", "HANDLER", "OWNER", "SOURCE", "SESSION", "LIMIT", "GUARDS"].map(dim),
          ...report.api.map((r) => [
            r.method,
            r.path,
            (r.package ? `${r.package}: ` : "") + (r.handler || "(closure)") + (r.runtime ? " (ts)" : ""),
            // who registers it: the app, or the Go package of a mounted package by its import path
            r.package ? terminalSafe(r.owner ?? `package ${r.package}`, 120) : "app",
            r.source ? `${r.source.file}:${r.source.line}` : "-",
            `session ${r.session}`,
            limitText(r.limit),
            guardText(r.guards),
          ]),
        ]),
      );
    }
  }

  if (report.clientEntries.length) {
    lines.push("", `  Client entries (${report.clientEntries.length})`, "");
    lines.push(
      ...table(
        report.clientEntries.map((e) => [e.name, `/assets/${e.js}`, e.ships.js ? `${kb(e.ships.js.gzip)} gzip, ${e.ships.js.files.length} files` : "?"]),
      ),
    );
  }

  lines.push("");
  lines.push(
    `  ${dim(`static: borgo export writes it as a file ${g.dot} client js: the entry, what it imports and the page's own chunks, gzipped`)}`,
  );
  if (report.pages.some((p) => p.ships.js === null)) {
    lines.push(`  ${dim(`client js is "?" without a production build on record ${g.dot} borgo build writes one`)}`);
  }
  return lines;
}

export type RoutesArgv = { ok: true; json: boolean } | { ok: false; reason: string };

export function parseRoutesArgv(argv: readonly string[]): RoutesArgv {
  let json = false;
  for (const arg of argv) {
    if (arg === "--tailwind" || arg === "--debug") continue;
    if (arg === "--json") json = true;
    else if (arg.startsWith("-")) return { ok: false, reason: `unknown option "${arg}"` };
    else return { ok: false, reason: `unexpected argument "${arg}"` };
  }
  return { ok: true, json };
}

export const ROUTES_USAGE = "borgo routes [--json]";

// reads what the build left in .borgo/ and public/assets/; builds nothing
export async function routesCommand(argv: readonly string[], dir = process.cwd()): Promise<number> {
  const parsed = parseRoutesArgv(argv);
  if (!parsed.ok) {
    console.error(`\n  ${banner("routes")}\n\n  ${c.red(g.err)} ${parsed.reason}\n  usage: ${ROUTES_USAGE}\n`);
    return 1;
  }
  const refuse = (line: string) => {
    if (!parsed.json) console.error(`\n  ${banner("routes")}\n`);
    console.error(`  ${c.red(g.err)} ${line}\n`);
    return 1;
  };
  const manifestPath = join(dir, ".borgo/routes.gen.tsx");
  if (!existsSync(manifestPath)) {
    return refuse(
      existsSync(join(dir, "pages"))
        ? "no route table here yet (.borgo/routes.gen.tsx) - run `borgo build`, or `borgo dev` once, and ask again"
        : "no pages/ directory and no route table here - run borgo routes from the app root, after `borgo build`",
    );
  }

  const { readAssetNames, readBuildClientEntries, readBuildImages, readBuildMode, readBuildOutputs, readModulePreloads } = await import("./build");
  const { registerImageImports } = await import("./images-build");
  // as `borgo start` does before a page is imported: an image is a module
  registerImageImports(readBuildImages);
  let manifest: {
    routes: Route[];
    notFound: Route | null;
    pageMiddleware?: unknown;
    layoutFiles?: Record<string, string[]>;
    slotFiles?: Record<string, Array<Record<string, string>>>;
    interceptFiles?: Record<string, Array<{ layout: number; slot: string; file: string; target: string }>>;
    packageFiles?: Record<string, { package: string; file: string }>;
    i18n?: { localePrefix?: string };
  };
  try {
    manifest = await import(pathToFileURL(manifestPath).href);
  } catch (error) {
    return refuse(`the route table could not be read: ${(error as Error).message}\n  it imports every page, so a page that does not load stops it - \`borgo build\` names the file`);
  }

  const read = (path: string) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null);
  let apiRoutes: unknown = null;
  try {
    const text = read(".borgo/api-routes.json");
    apiRoutes = text === null ? null : JSON.parse(text);
  } catch {
    apiRoutes = null;
  }
  const outputs = readBuildOutputs();
  const outDir = outputs.dir || "public/assets";
  const sizes = new Map<string, { bytes: number; gzip: number } | null>();
  const size = (name: string) => {
    if (!sizes.has(name)) {
      let found: { bytes: number; gzip: number } | null = null;
      try {
        const path = join(dir, outDir, name);
        if (statSync(path).isFile()) {
          const bytes = readFileSync(path);
          found = { bytes: bytes.length, gzip: Bun.gzipSync(bytes).length };
        }
      } catch {}
      sizes.set(name, found);
    }
    return sizes.get(name)!;
  };

  let report: RoutesReport;
  try {
    report = routeTable({
      routes: manifest.routes,
      notFound: manifest.notFound ?? null,
      pageMiddleware: manifest.pageMiddleware ?? null,
      layoutFiles: manifest.layoutFiles,
      slotFiles: manifest.slotFiles,
      interceptFiles: manifest.interceptFiles,
      packageFiles: manifest.packageFiles,
      localePrefixNever: manifest.i18n?.localePrefix === "never",
      apiRoutes,
      goCover: read(".borgo/middleware.json"),
      preloads: readModulePreloads(),
      assetNames: readAssetNames(),
      boundaries: (await import("./boundaries-build")).readBoundaryIndex(join(dir, ".borgo")),
      clientEntries: readBuildClientEntries(),
      packages: packagesData(),
      buildMode: readBuildMode().mode,
      size,
    });
  } catch (error) {
    return refuse((error as Error).message);
  }

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  console.log(`\n  ${banner("routes")}\n`);
  for (const line of formatRoutes(report)) console.log(line);
  console.log("");
  return 0;
}
