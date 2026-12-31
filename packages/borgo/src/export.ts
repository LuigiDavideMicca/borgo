import { sitePayload, type Sites } from "./sites";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { makeApiClient } from "./api";
import { askedInExport, LeftOut } from "./api-context";
import { TENANTS_FILE } from "./tenants-server";
import { buildAssets, readBuildImages, readI18n, reportBuildFailure } from "./build";
import { registerImageImports } from "./images-build";
import { installContent } from "./content-runtime";
import { BUILT_PUBLIC } from "./pwa";
import { banner, c, fmtMs, g } from "./colors";
import { inHiddenDirectory, isHiddenAsset } from "./compress";
import { CSRF_FIELD } from "./index";
import { CSRF_COOKIE } from "./internal";
import { resolvePageMiddleware, type PageGuard } from "./page-middleware";
import { staticHostRedirects, type CompiledRedirect, type TrailingSlash } from "./redirects";
import { LLMS_FULL_PATH, LLMS_PATH, ROBOTS_PATH, SITEMAP_PART_PATTERN, SITEMAP_PATH, runtimeOrigin, siteFilePaths, siteFileRoutes, siteOrigin, sitemapUrls, type SiteFiles } from "./metadata-routes";
import { encodePath, sitemapFiles } from "./metadata-xml";
import type { Feeds } from "./feeds";
import { LANGUAGE_HEADER, type I18n } from "./i18n";
import type { Robots } from "./robots";
import type { Llms } from "./llms";
import { indexNowKeyPath, type Sitemap, type SitemapContext } from "./sitemap";
import { canonicalPath, matchRoute, routeGuards, type PrerenderParams, type Route } from "./router";
import { cardOf, cardPath, CARD_TYPE, isCard } from "./card";
import { fileKeys } from "./island-server";
import { freePorts, frontTopology, goBinName, INTERNAL_KEY_HEADER, renderEnv, runBorgogen, STRICT_RENDER_HEADER, withoutRenderEnv } from "./util";
import { RENDER_ERRORED_HEADER } from "./isr";
import { PRIVATE_RENDER_HEADER } from "./permission-scope";
import { dropDevSwitch } from "./production-env";
import { goBuildEnv, sweepAbandoned } from "./go-build";

type ExportModule = Route["module"];

export type ExportPlan = {
  plans: Array<{ route: Route; dynamic: boolean }>;
  skipped: Array<{ pattern: string; reason: string }>;
  needApi: boolean;
  export404: boolean;
};

// the environment of the api an export runs. No BORGO_RENDER_URL: a plain
// api on apiPort, which is what the loaders of the pages being exported call
// - and on loopback, for those loaders alone: not on the network while the
// export runs (found by the verifier of phase 7)
// Under localePrefix "never" it is also given i18n.ts's languages: no front
// decides one there, and a handler a loader calls reads borgo.Language - the
// language the run writes, which the render service states to it
export function exportApiEnv(env: NodeJS.ProcessEnv, apiPort: number, frontPort: number, i18n: I18n | null = null, render?: { url: string; key: string }): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    ...withoutRenderEnv(env),
    API_PORT: String(apiPort),
    PORT: String(frontPort),
    BORGO_RENDER_URL: "",
    BORGO_API_LOOPBACK: "1",
    // the app's scheduled jobs are the deployment's to run, not the export's
    BORGO_CRON: "0",
  };
  // the shell's own is never passed on: only this export says the rules
  delete out.BORGO_EXPORT_I18N;
  delete out.BORGO_EXPORT_RENDER;
  // in an app with routes of api/*.ts: where the export's own render service runs them
  if (render) Object.assign(out, { BORGO_EXPORT_RENDER: render.url, BORGO_INTERNAL_KEY: render.key });
  if (i18n?.localePrefix === "never") {
    out.BORGO_EXPORT_I18N = JSON.stringify({ i18n: { languages: i18n.languages, defaultLanguage: i18n.defaultLanguage } });
  }
  return out;
}

// which paths api/middleware.go guards, from what borgogen read of its
// Matcher: a page it guards must not become a file a static host serves to
// everyone, and only middleware.ts was asked (found by hunt 3). Go's own
// grammar, as covers() in middleware.go has it: no Matcher covers every
// path. A Matcher borgogen could not read covers every path too - nothing
// can say which pages it leaves alone
export const GO_GUARD_UNREAD =
  "api/middleware.go's Matcher is not a list of string literals - borgo export cannot tell which pages it guards";

// what the render service said of a document it completed as a failure - a
// slot whose loader failed - or of one that is its visitor's alone, or null
export function erroredRender(headers: Headers): string | null {
  // can(), denied() and requires() answer no here: the file would hold what
  // somebody who may nothing sees, for everybody
  if (headers.has(PRIVATE_RENDER_HEADER)) {
    return "it asks for a permission, or a route of the api it calls does: a static host would serve one answer to every visitor - serve it with borgo start";
  }
  const said = headers.get(RENDER_ERRORED_HEADER);
  return said ? `rendered with a failure (${said}): a page is not exported as it failed` : null;
}

export function goGuard(text: string | null): ((path: string) => boolean) | null {
  if (text === null) return null;
  let covers: unknown;
  try {
    covers = (JSON.parse(text) as { covers?: unknown }).covers;
  } catch {
    return () => true;
  }
  if (!Array.isArray(covers)) return () => true;
  const matcher = covers.filter((m): m is string => typeof m === "string");
  if (matcher.length === 0) return () => true;
  return (path) =>
    matcher.some((m) => {
      if (m.endsWith("/*")) {
        const base = m.slice(0, -2);
        return base === "" || path === base || path.startsWith(base + "/");
      }
      if (m.endsWith("*")) return path.startsWith(m.slice(0, -1));
      return path === m;
    });
}

// a path no route can match, for the 404 page's own render: without a
// catch-all, one segment deeper than the deepest route matches
// nothing. A fixed name was matched by any top-level [slug] page, which
// answered 200, and the export of every such app failed (found by hunt 3)
export function notFoundProbe(patterns: string[]): string {
  const depth = Math.max(0, ...patterns.map((p) => p.split("/").filter(Boolean).length)) + 1;
  return "/" + Array.from({ length: depth }, () => "__borgo-export-404-probe").join("/");
}

const quoted = (entry: string) => JSON.stringify(entry);

export function guardedPageReason(guard: PageGuard): string {
  const by =
    "entry" in guard
      ? `middleware.ts guards it, through the matcher entry ${quoted(guard.entry)}`
      : "middleware.ts has no matcher, so it guards every page";
  return `${by}: a static host would serve the file to every visitor without running the guard - serve it with borgo start`;
}

// the 404 page is not guarded itself: an address the guard covers and no
// page answers meets the guard first, under borgo start, and 404.html alone
// on a static host
export function guarded404Reason(guard: PageGuard): string {
  let by = "middleware.ts has no matcher, so it guards every address, those no page answers included";
  let fix = "";
  if ("entry" in guard && guard.entry.includes(":")) {
    by = `middleware.ts's matcher entry ${quoted(guard.entry)} covers addresses that may have no page, or a loader that answers 404`;
  } else if ("entry" in guard) {
    by = `middleware.ts's matcher names ${quoted(guard.entry)}, and no page answers there`;
    fix = `, or take ${quoted(guard.entry)} out of the matcher`;
  }
  return (
    `${by}: borgo start runs the guard before the 404 page there, and a static host would serve 404.html without it. ` +
    `No 404.html is written, so the host's own not-found page answers every missing address - serve the app with borgo start to keep the guard${fix}`
  );
}

export const GO_GUARDED_PAGE = "guarded by api/middleware.go - a static host would serve the file without running it; serve it with borgo start";
export const GO_GUARDED_404 =
  "api/middleware.go's Matcher covers addresses no page answers: borgo start runs it before the 404 page there, and a static host would serve 404.html without it. " +
  "No 404.html is written, so the host's own not-found page answers every missing address - serve the app with borgo start to keep the guard";

// a _404 page exports as 404.html even when no regular page is exportable
// guarded: what puts a page of the pattern behind middleware.ts, if anything;
// guarded404: what puts a path no page answers behind it
export const GUARD_EXPORT_REASON =
  "has a `guard` export, its own or a layout's above it - a static host would serve the file without running it";

export function planExport(
  routes: Route[],
  notFound: Route | null = null,
  guarded: (pattern: string) => PageGuard | null = () => null,
  guarded404: PageGuard | null = null,
): ExportPlan {
  const plan: ExportPlan = { plans: [], skipped: [], needApi: false, export404: false };
  for (const route of routes) {
    const module = route.module as ExportModule;
    const dynamic = route.pattern.includes(":");
    // a static host runs no middleware: the frozen copy would be served to
    // everyone the guard was there to turn away
    const guard = guarded(route.pattern);
    if (guard) {
      plan.skipped.push({ pattern: route.pattern, reason: guardedPageReason(guard) });
      continue;
    }
    // (2.0) nor a guard export: the page's, or a layout's above it
    if (routeGuards(route).length) {
      plan.skipped.push({ pattern: route.pattern, reason: GUARD_EXPORT_REASON });
      continue;
    }
    // a page that asked to be re-rendered on a clock or on invalidation is
    // asking for a server; a frozen copy would honour neither
    if ((module as { revalidate?: unknown }).revalidate !== undefined) {
      plan.skipped.push({ pattern: route.pattern, reason: "exports `revalidate` - serve it with borgo start" });
      continue;
    }
    // a layout's loader is data in the page's document as much as the
    // page's own: frozen only when the page says it may be
    const framed = route.layouts.some((layout) => layout.loader);
    // (2.0) and so is a slot's
    const slotted = (route.slots ?? []).some((slots) => Object.values(slots).some((slot) => slot.loader));
    if (module.loader && module.prerender !== true) {
      plan.skipped.push({ pattern: route.pattern, reason: "has a loader without `export const prerender = true`" });
      continue;
    }
    if (framed && module.prerender !== true) {
      plan.skipped.push({
        pattern: route.pattern,
        reason: "is under a layout with a loader, without `export const prerender = true` in the page",
      });
      continue;
    }
    if (slotted && module.prerender !== true) {
      plan.skipped.push({ pattern: route.pattern, reason: "is shown with a slot with a loader, without `export const prerender = true` in the page" });
      continue;
    }
    if (dynamic && typeof module.prerenderPaths !== "function") {
      plan.skipped.push({ pattern: route.pattern, reason: "dynamic params without `export const prerenderPaths`" });
      continue;
    }
    if (module.loader || framed || slotted || module.prerenderPaths) plan.needApi = true;
    plan.plans.push({ route, dynamic });
  }
  const notFoundModule = notFound?.module as ExportModule | undefined;
  if (notFoundModule && guarded404) {
    plan.skipped.push({ pattern: "404", reason: guarded404Reason(guarded404) });
  } else if (notFoundModule && routeGuards(notFound!).length) {
    plan.skipped.push({ pattern: "404", reason: GUARD_EXPORT_REASON });
  } else if (notFoundModule) {
    const loads =
      Boolean(notFoundModule.loader) ||
      notFound!.layouts.some((layout) => layout.loader) ||
      (notFound!.slots ?? []).some((slots) => Object.values(slots).some((slot) => slot.loader));
    plan.export404 = !loads || notFoundModule.prerender === true;
    if (!plan.export404) {
      plan.skipped.push({
        pattern: "404",
        reason: notFoundModule.loader
          ? "has a loader without `export const prerender = true`"
          : "is under a layout with a loader, without `export const prerender = true` in the page",
      });
    } else if (loads) {
      plan.needApi = true;
    }
  }
  return plan;
}

// every one of these is a legal url character that outputPath decodes straight
// back before mkdir: an ISO timestamp param exports on linux and dies with
// EINVAL on windows
const WINDOWS_ILLEGAL = /["*:<>?|\u0000-\u001f]/;
// reserved with or without an extension
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function unsafeParamReason(raw: string): string | null {
  // an empty param collapses its segment out of the url: /posts/:id became
  // /posts/, the export 404ed with a message naming nothing, and had the
  // router matched trailing-slash it would have silently overwritten a
  // sibling page's index.html
  if (raw === "") return "is empty - the segment would collapse out of the url";
  if (/[\\/]/.test(raw)) return "contains a path separator";
  // a dot segment would climb out of dist/site
  if (raw === "." || raw === "..") return `is the dot segment "${raw}"`;
  const illegal = raw.match(WINDOWS_ILLEGAL);
  if (illegal) {
    const shown = illegal[0] < " " ? `\\u${illegal[0].charCodeAt(0).toString(16).padStart(4, "0")}` : illegal[0];
    return `contains "${shown}", which windows does not allow in a path`;
  }
  if (WINDOWS_RESERVED.test(raw)) return `is "${raw}", a reserved windows device name`;
  // windows strips both silently: the page would 404 on the host that serves it
  if (/[. ]$/.test(raw)) return "ends in a dot or a space, which windows strips from a path";
  return null;
}

// a param that cannot survive the round trip back to a directory name is
// rejected here, where the message can name the route and the param
export function fillPattern(pattern: string, params: PrerenderParams): string {
  const one = (name: string, value: string | number) => {
    const raw = String(value);
    const reason = unsafeParamReason(raw);
    if (reason) {
      throw new Error(`prerenderPaths for ${pattern}: param "${name}" ${reason}`);
    }
    return encodeURIComponent(raw);
  };
  const filled = pattern.replace(/(\/?):(\w+)([+*]?)/g, (_, slash: string, name: string, rest: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new Error(`prerenderPaths for ${pattern}: missing param "${name}"`);
    }
    if (!rest) {
      if (Array.isArray(value)) throw new Error(`prerenderPaths for ${pattern}: param "${name}" is one segment, not a list`);
      return slash + one(name, value);
    }
    if (!Array.isArray(value)) {
      throw new Error(`prerenderPaths for ${pattern}: param "${name}" is a catch-all, give it a list of segments`);
    }
    if (value.length === 0 && rest === "+") {
      throw new Error(`prerenderPaths for ${pattern}: param "${name}" is [...${name}], which takes at least one segment`);
    }
    return value.length ? slash + value.map((v) => one(name, v)).join("/") : "";
  });
  return filled || "/";
}

// segments decode on disk (posts/citt%C3%A0 -> posts/città): static servers
// decode the request path before the filesystem, an encoded dir name would 404
export function outputPath(path: string): string {
  if (path === "/") return "index.html";
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const dir = path.replace(/^\/+/, "").replace(/\/+$/, "").split("/").map(decode).join("/");
  return `${dir}/index.html`;
}

// a card's file, its segments decoded as a page's are: og/blog/città.png
export const cardFile = (address: string): string => outputPath(address).slice(0, -"/index.html".length);

// BORGO_STATIC compiles the ?__borgo=props path out of the bundle: a static
// host answers that url with the html document and a 200, so res.json() throws
// and every link degrades to a full reload. BORGO_CSP off because a csp is a
// header no static host ships, while its nonce would be frozen into every
// <script>: a permanent public nonce allows exactly what an injected script can
// copy off the page. No csp means no nonce minted at all, react's included.
export function markStaticExport(env: NodeJS.ProcessEnv = process.env) {
  env.BORGO_STATIC = "1";
  env.BORGO_CSP = "0";
}

// per-request values that cannot ship as a file: a <CsrfField /> token with
// no cookie to match is a dead form that looks like a working one. Asked of
// the bytes, never of the route module - the tag may come from a layout or a
// component three packages deep. `<` is escaped in text (react) and in props
// (scriptJson), so only a real tag can match.
export type Residue = { what: string; why: string[] };

// named so isr can tell this residue apart: an export is a dead file and must
// refuse a nonce, a live cache can re-mint one per replay
export const NONCE_RESIDUE = "a csp nonce";

const RESIDUE: Array<Residue & { test: RegExp }> = [
  {
    test: new RegExp(`<input\\b[^>]*\\bname="${CSRF_FIELD}"`),
    what: "a <CsrfField /> token",
    why: [
      `the token is only ever checked against a ${CSRF_COOKIE} cookie, and a static host sets none: what ships is one constant, and the form is inert`,
      "<CsrfField /> guards a borgo action, and a static export runs no actions: drop the form, or serve that page with borgo start",
      `a form posting anywhere else needs no <CsrfField /> ${g.dot} check your layouts too, they render into every page`,
    ],
  },
  {
    test: /<(?:script|style)\b[^>]*\snonce="/i,
    what: NONCE_RESIDUE,
    why: [
      "the header that would name the nonce does not ship with the file, so the value is public, permanent, and allows whatever can read the page",
      "borgo export renders with no csp for exactly that reason: set the policy on your static host",
    ],
  },
];

// Whether a document that was written names no script of the build: what `borgo export` calls "zero js" on a
// hydrate = false page. An island anywhere in the page ships the islands' entry, from this origin or from
// BORGO_ASSET_ORIGIN; an entry of client/ is javascript too; and so is the page's own entry when its server
// components draw "use client" boundaries (BORGO_ENGINE=2), which the document names after their props (self.__b)
export const shipsNoScript = (html: string): boolean =>
  !/<script\b[^>]*(?:src="(?:https?:\/\/[^"/]+)?\/assets\/islands-(?:client|adapters)|data-borgo-entry=)/.test(html) && !/<script\b[^>]*>self\.__b=/.test(html);

export function requestResidue(html: string): Residue[] {
  return RESIDUE.filter((r) => r.test.test(html)).map(({ what, why }) => ({ what, why }));
}

export const residueMessage = (residue: Residue[]) =>
  `cannot be exported ${g.dot} it carries ${residue.map((r) => r.what).join(" and ")}`;

// moved to util.ts, where borgo start and borgo dev pick the render port too
export { freePorts };

// the same two predicates as serveAsset: a dotfile borgo start refuses must
// not reach dist/site either, or the 404 masks the exposure
export const isExportedFile = (rel: string): boolean => {
  const url = `/${rel.replaceAll("\\", "/")}`;
  return !isHiddenAsset(url) && !inHiddenDirectory(url);
};

// judged as the prefix it will be: `.git` refused whole, `.well-known` at the
// root goes through
const isExportedDirectory = (rel: string): boolean =>
  rel === "" || !inHiddenDirectory(`/${rel.replaceAll("\\", "/")}/`);

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

// `pages`: the files the pages were written to. The front answers /admin with
// the page whatever public/admin/index.html holds, and here the two are one
// file: the page's stays, and what was left out is returned to be said
export function copyPublic(src: string, dest: string, pages: ReadonlySet<string> = new Set()): string[] {
  const hidden: string[] = [];
  cpSync(src, dest, {
    recursive: true,
    filter: (path) => {
      const rel = relative(src, path);
      if (isDirectory(path)) return isExportedDirectory(rel);
      if (!isExportedFile(rel)) return false;
      const file = rel.replaceAll("\\", "/");
      // a sibling left behind would be served in the page's place too
      if (!pages.has(file.replace(/\.(gz|br)$/, ""))) return true;
      hidden.push(file);
      return false;
    },
  });
  return hidden;
}

// a file plus its .gz/.br siblings is one asset; an orphan .gz/.br is its own
export function countAssets(dir: string): { assets: number; precompressed: number } {
  let assets = 0;
  let precompressed = 0;
  const files = new Set<string>();
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    if (isExportedFile(relative(dir, file))) files.add(file);
  }
  for (const file of files) {
    const m = file.match(/\.(gz|br)$/);
    if (m && files.has(file.slice(0, -m[0].length))) precompressed++;
    else assets++;
  }
  return { assets, precompressed };
}

export function exportSummary(pages: number, wrote404: boolean, assets: number, precompressed: number): string {
  const parts = [`${pages} pages`, ...(wrote404 ? ["404.html"] : []), `${assets} assets`];
  const variants = precompressed ? ` (with ${precompressed} precompressed variants)` : "";
  return `exported ${parts.join(" + ")}${variants}`;
}

// windows releases an image only after the process is gone, which lags its
// exit: retried. Never throws - it runs from a finally, where an exception
// would replace the failure the export was already reporting
export async function removeScratchBin(
  bin: string,
  attempts = 20,
  wait = 50,
  say: (line: string) => void = console.log,
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    try {
      rmSync(bin, { force: true });
      return true;
    } catch {
      await Bun.sleep(wait);
    }
  }
  say(`  ${c.dim(`${g.dot} could not remove ${bin} ${g.dot} it is safe to delete`)}`);
  return false;
}

// redirects.ts as a static host reads it, ahead of a _redirects the app
// ships in public/: the first line that matches wins there too
export function writeStaticRedirects(dir: string, table: readonly CompiledRedirect[]): void {
  const file = join(dir, "_redirects");
  const own = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, staticHostRedirects(table) + own);
}

// sitemap.ts, robots.ts, feeds.ts and llms.ts as files of the export, written by the
// code the render service answers them with. An address the sitemap lists and
// this export has no page for is left out of it, and said, as a skipped page is
export async function writeSiteFiles(
  dir: string,
  files: SiteFiles,
  context: SitemapContext,
  exported: ReadonlySet<string>,
  guarded: (path: string) => string | null,
): Promise<{ written: Array<{ path: string; note: string }>; skipped: Array<{ pattern: string; reason: string }> }> {
  const written: Array<{ path: string; note: string }> = [];
  const skipped: Array<{ pattern: string; reason: string }> = [];
  const write = (path: string, body: string, note: string) => {
    const target = join(dir, ...path.split("/").filter(Boolean).map((s) => decodeURIComponent(s)));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
    written.push({ path, note });
  };
  const routes = siteFileRoutes(files);
  for (const path of siteFilePaths(files)) {
    const reason = guarded(path);
    if (reason) {
      skipped.push({ pattern: path, reason });
      continue;
    }
    if (path === SITEMAP_PART_PATTERN) continue;
    if (path === SITEMAP_PATH) {
      const sitemap = files.sitemap!;
      const origin = siteOrigin(sitemap.origin, files.i18n, files.origin)!;
      const ours = (href: string) => href === origin || href.startsWith(origin + "/");
      // the addresses carry the slash of trailingSlash "always", and the pages exported do not
      const here = (href: string) => exported.has(href.slice(origin.length).replace(/\/$/, "") || "/");
      const listed = sitemapUrls(files, sitemap.entries ? await sitemap.entries(context) : []);
      const missing = listed.filter((u) => !here(u.loc)).map((u) => u.loc.slice(origin.length));
      const urls = listed.filter((u) => here(u.loc)).map((u) => {
        const kept = u.alternates?.filter(([, href]) => !ours(href) || here(href));
        if (!u.alternates || kept!.length === u.alternates.length) return u;
        const { alternates: _, ...rest } = u;
        // one language left has nothing to point to
        return kept!.filter(([lang]) => lang !== "x-default").length > 1 ? { ...rest, alternates: kept! } : rest;
      });
      if (missing.length) {
        skipped.push({
          pattern: SITEMAP_PATH,
          reason: `leaves out ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}: this export has no page there`,
        });
      }
      const { index, parts } = sitemapFiles(urls, (n) => `${origin}/sitemaps/${n}.xml`);
      write(SITEMAP_PATH, index ?? parts[0]!, `${urls.length} address${urls.length === 1 ? "" : "es"}${index ? `, an index of ${parts.length} files` : ""}`);
      if (index) parts.forEach((part, i) => write(`/sitemaps/${i + 1}.xml`, part, "a part of the sitemap"));
      continue;
    }
    const res = await routes.match(path)!(context);
    const note =
      path === ROBOTS_PATH
        ? "robots.ts"
        : path === LLMS_PATH || path === LLMS_FULL_PATH
          ? "llms.ts"
          : files.sitemap?.indexNow && path === indexNowKeyPath(files.sitemap.indexNow.key)
            ? "the IndexNow key of sitemap.ts"
            : "a feed of feeds.ts";
    write(path, await res.text(), note);
  }
  return { written, skipped };
}

// Under localePrefix "never" a page is in the language of its request, and a
// static host has no request to choose by: an export says which language it
// is, or is refused. Anywhere else --language means nothing and is refused too
export function exportLanguageRefusal(i18n: I18n | null, language: string | undefined): string | null {
  if (i18n?.localePrefix === "never") {
    if (language === undefined) {
      return `i18n.ts has localePrefix "never": every page is in the language of its request, and a static host has no request to choose by - name the one language to write, borgo export --language ${i18n.defaultLanguage}`;
    }
    if (!(i18n.languages as readonly string[]).includes(language)) return `--language ${language} is not one of i18n.ts's ${i18n.languages.join(", ")}`;
    return null;
  }
  if (language !== undefined) {
    return i18n
      ? `--language is for an app whose i18n.ts has localePrefix "never" - here every page of pages/[lang]/ is exported in each language`
      : `--language is for an app whose i18n.ts has localePrefix "never", and there is no i18n.ts`;
  }
  return null;
}

// work's answers for items, one per call and in their order, up to `ahead` of
// them being worked out at a time
export function inOrder<T, R>(items: readonly T[], ahead: number, work: (item: T) => Promise<R>): () => Promise<R> {
  const started: Promise<R>[] = [];
  let next = 0;
  const fill = () => {
    while (started.length < ahead && next < items.length) {
      const p = work(items[next++]!);
      // one that fails before its turn is still answered in its turn
      p.catch(() => {});
      started.push(p);
    }
  };
  return async () => {
    fill();
    try {
      return await started[0]!;
    } finally {
      started.shift();
      fill();
    }
  };
}

// written by borgogen, in an app with //borgo:tenant and in no other
export const tenantsRefusal = (file = TENANTS_FILE): string | null =>
  existsSync(file)
    ? "the app has tenants (//borgo:tenant): whose page an address is depends on the host it is asked under, and a folder of files answers every host alike - serve it with borgo start"
    : null;

export async function exportSite(options: { language?: string } = {}): Promise<number> {
  const t0 = performance.now();
  console.log(`\n  ${banner("export")}\n`);
  // borgo dev's switch does not reach the server the export is read from
  const devSet = dropDevSwitch(process.env, "export");
  if (devSet) console.error(`  ${c.yellow("!")} ${devSet}`);
  // before anything is built: a refusal costs nothing
  let languageRefusal: string | null;
  try {
    languageRefusal = exportLanguageRefusal(await readI18n(), options.language);
  } catch (error) {
    reportBuildFailure(error);
    return 1;
  }
  if (languageRefusal) {
    console.log(`  ${c.red(g.err)} ${languageRefusal}\n`);
    return 1;
  }

  if (!(await runBorgogen())) return 1;
  const tenantRefusal = tenantsRefusal();
  if (tenantRefusal) {
    console.log(`  ${c.red(g.err)} ${tenantRefusal}\n`);
    return 1;
  }
  const hadCsp = process.env.BORGO_CSP !== undefined;
  markStaticExport();
  try {
    await buildAssets(false);
  } catch (error) {
    reportBuildFailure(error);
    return 1;
  }

  registerImageImports(readBuildImages);
  // content.ts's entries, read from what the build wrote when a loader first asks
  installContent();
  const manifest = pathToFileURL(join(process.cwd(), ".borgo/routes.gen.tsx")).href;
  const { routes, notFound, pageMiddleware, redirects, trailingSlash, i18n, sitemap, robots, feeds, llms, sites } = (await import(manifest)) as {
    routes: Route[];
    notFound: Route | null;
    pageMiddleware?: unknown;
    redirects?: CompiledRedirect[];
    trailingSlash?: TrailingSlash;
    i18n?: I18n;
    sitemap?: Sitemap;
    robots?: Robots;
    feeds?: Feeds;
    llms?: Llms;
    sites?: Sites;
  };
  // sites.ts: a static host serves one site, so an export is one site's -
  // BORGO_SITE's, or the default's - and the render service reads the same
  const exportSite = sites ? (sites.get(process.env.BORGO_SITE ?? "") ?? sites.get(sites.default)) : null;
  if (sites && process.env.BORGO_SITE && !sites.get(process.env.BORGO_SITE)) {
    throw new Error(`borgo export: BORGO_SITE=${process.env.BORGO_SITE} is not a site of sites.ts - ${sites.ids.join(", ")}`);
  }
  if (exportSite) console.log(`  ${c.dim(`${g.dot} the site ${exportSite.id}, ${exportSite.origin} ${g.dot} BORGO_SITE=<id> exports another`)}`);
  const pageMw = resolvePageMiddleware(pageMiddleware ?? null);
  const planned = planExport(
    routes,
    notFound,
    (pattern) => pageMw?.guardOfRoute(pattern) ?? null,
    pageMw?.guardOfUnknown(routes.map((r) => r.pattern)) ?? null,
  );
  const { skipped, needApi } = planned;
  let { plans, export404 } = planned;
  const cover = existsSync(".borgo/middleware.json") ? readFileSync(".borgo/middleware.json", "utf8") : null;
  const goGuarded = goGuard(cover);
  const unread = cover?.includes('"covers":"unknown"');
  const goReason = unread ? GO_GUARD_UNREAD : GO_GUARDED_PAGE;
  const decode = (path: string) => {
    try {
      return decodeURIComponent(path);
    } catch {
      return path;
    }
  };
  if (goGuarded) {
    plans = plans.filter(({ route, dynamic }) => {
      if (dynamic || !goGuarded(route.pattern)) return true;
      skipped.push({ pattern: route.pattern, reason: goReason });
      return false;
    });
    const probe = notFoundProbe(routes.map((r) => r.pattern));
    if (export404 && goGuarded(probe)) {
      export404 = false;
      skipped.push({ pattern: "404", reason: unread ? GO_GUARD_UNREAD : GO_GUARDED_404 });
    }
  }

  if (plans.length === 0 && !export404) {
    for (const s of skipped) {
      console.log(`  ${c.dim(g.dot)} ${s.pattern.padEnd(16)} ${c.dim(`skipped ${g.dot} ${s.reason}`)}`);
    }
    console.log(`\n  ${c.red(g.err)} nothing is exportable\n`);
    return 1;
  }

  // no front here: an export has no clients, and a file carries the render,
  // not the response - the headers, the cache and the static handler a
  // visitor would have met add nothing to the bytes. This process is the
  // render service and the pages are fetched from it; a go binary is built
  // and started only when a loader needs the api, as a plain api, so an app
  // of pages alone still exports with no go module in sight
  // three ports, and the third is bound by nobody on purpose. PORT is where
  // borgo.Push lands when nothing else names a destination, and a loader
  // that pushes during an export would otherwise publish to the shell's PORT
  // or to :3000 - a dev server that may be running beside this, with a
  // browser attached. A free port nothing listens on makes that push fail
  // here instead of reaching a real page
  const [apiPort, frontPort, renderPort] = await freePorts(3);
  process.env.API_PORT = String(apiPort);
  process.env.PORT = String(frontPort);
  process.env.BORGO_RENDER_PORT = String(renderPort);
  // a shell API_URL would send loaders to the real api mid-export
  delete process.env.API_URL;
  process.env.BORGO_RELOAD = "1"; // quiet startup lines from the servers
  const topology = frontTopology(process.env);
  Object.assign(process.env, renderEnv(topology));
  // what every page fetch below carries: this process answers nothing
  // without the key its own render mode was given
  const renderBase = `http://127.0.0.1:${topology.renderPort}`;
  // and, under localePrefix "never", the language every page is written in:
  // the render service believes it from whoever holds the key, as from the front
  const renderHeaders: Record<string, string> = {
    [INTERNAL_KEY_HEADER]: topology.key,
    // a render that completed as a failure is said, and is no page to write
    [STRICT_RENDER_HEADER]: "1",
    ...(options.language !== undefined ? { [LANGUAGE_HEADER]: options.language } : {}),
  };
  // and nothing that carries it follows a redirect: the key stays on loopback
  // (found by the verifier of hunt 3's fixes)

  let apiProc = null as import("bun").Subprocess | null;
  // named before the build: a build that dies partway still leaves the file
  let apiBin: string | null = null;

  let failures = 0;
  // staged beside dist/site and swapped in only once every page rendered: a
  // run that fails on page four must not publish three pages and a valid
  // index.html, a site with a hole nobody can see from outside
  const outDir = "dist/site";
  const stageDir = `dist/.site-staged-${process.pid}`;
  sweepAbandoned("dist", (name) => /^\.site-staged-(\d+)$/.exec(name)?.[1]);
  try {
    // (begun where it is needed: by a loader, or by the first component that asks with useApi())
    let begun: Promise<boolean> | null = null;
    const startApi = () => (begun ??= bootApi());
    const bootApi = async (): Promise<boolean> => {
      // dist/ may be running under borgo start, and windows locks executing binaries
      apiBin = `.borgo/export-${goBinName()}`;
      const goBuild = Bun.spawn(["go", "build", "-o", apiBin, "."], { windowsHide: true, env: goBuildEnv(), stdout: "inherit", stderr: "inherit" });
      if ((await goBuild.exited) !== 0) {
        console.error(`  ${c.red(g.err)} go build failed`);
        return false;
      }
      // a mutated process.env does not reliably reach children
      apiProc = Bun.spawn([apiBin], { windowsHide: true,
        stdout: "ignore",
        stderr: "inherit",
        env: exportApiEnv(process.env, apiPort, frontPort, i18n ?? null, existsSync(".borgo/ts-routes.json") ? { url: renderBase, key: topology.key } : undefined),
      });
      const probe = `http://127.0.0.1:${apiPort}/`;
      const deadline = Date.now() + 30_000;
      // an api that exits at boot - a database it cannot open, an
      // environment env.gen.go refuses - has said why on stderr already:
      // waiting out the deadline for it said nothing more, thirty seconds
      // later (found by the verifier of phase 6)
      let exited: number | null = null;
      apiProc.exited.then((code) => (exited = code));
      for (;;) {
        if (exited !== null) {
          console.error(`  ${c.red(g.err)} the api exited at boot (${exited}) - its own error is above`);
          return false;
        }
        try {
          await fetch(probe, { signal: AbortSignal.timeout(1_000) });
          return true;
        } catch {}
        if (Date.now() > deadline) {
          console.error(`  ${c.red(g.err)} api never answered on :${apiPort}`);
          return false;
        }
        await Bun.sleep(100);
      }
    };
    if (needApi && !(await startApi())) return 1;

    // the api's internal listener is bound to the v4 loopback address
    const apiUrl = `http://127.0.0.1:${apiPort}/api`;
    const api = makeApiClient(`http://127.0.0.1:${apiPort}`);

    const pages: Array<{ path: string; route: Route }> = [];
    // a prerenderPaths returning the same params twice rendered the same
    // file twice and the summary counted a page that does not exist
    const seenPaths = new Set<string>();
    for (const { route, dynamic } of plans) {
      if (!dynamic) {
        pages.push({ path: route.pattern, route });
        continue;
      }
      const sets = await route.module.prerenderPaths!({ api, apiUrl, ...(route.i18n ? { lang: route.i18n.lang } : {}) });
      for (const params of sets) {
        const path = fillPattern(route.pattern, params);
        if (seenPaths.has(path)) continue;
        if (goGuarded?.(decode(path))) {
          seenPaths.add(path);
          skipped.push({ pattern: path, reason: goReason });
          continue;
        }
        seenPaths.add(path);
        pages.push({ path, route });
      }
    }
    // a disk that takes About and about for one name keeps the page written last
    if (process.platform === "win32" || process.platform === "darwin") {
      const twice = sameButCase(pages.map((p) => p.path));
      if (twice) throw new Error(`${twice.join(" and ")} differ only by case, and this disk holds one file for both - export on Linux, or give one of them another address`);
    }

    // the real front server renders: an export is byte-identical to ssr
    const { serve } = await import("./server");
    await serve({ dev: false });
    // what a component asks with useApi() is data in a file, as a loader's is: only where the page says it may be. No
    // plan can know it, so a page that does not say so is found out as it is drawn, and left out
    const prerendered = new Set(pages.filter(({ route }) => (route.module as ExportModule).prerender === true).map(({ path }) => decode(path)));
    const probe404 = notFoundProbe(routes.map((r) => r.pattern));
    if ((notFound?.module as ExportModule | undefined)?.prerender === true) prerendered.add(probe404);
    const asks = new Set<string>();
    const ASKS = "has a component that asks the api, without `export const prerender = true` in the page";
    // (a kept component has thirty seconds to be drawn in, and may call nothing but the api: the build of it is no part of that)
    const keeps = (globalThis as { [key: symbol]: { declared?: { size: number } } | undefined })[Symbol.for("borgo.keep")]?.declared?.size;
    if (keeps && prerendered.size) await startApi();
    askedInExport(async (at) => {
      const path = decode(at);
      if (!prerendered.has(path)) {
        asks.add(path);
        throw new LeftOut(`the page ${ASKS}`, at);
      }
      if (!(await startApi())) throw new Error("the api of the app did not start");
    });

    rmSync(stageDir, { recursive: true, force: true });
    mkdirSync(stageDir, { recursive: true });

    let written = 0;
    const failed: string[] = [];
    // refused for what they carry, not for failing to render
    const refused: string[] = [];
    // two pages carrying the same residue explain it once
    const refusedWhy = new Map<string, string[]>();
    const noteRefusal = (path: string, residue: Residue[]) => {
      refused.push(path);
      for (const r of residue) refusedWhy.set(r.what, r.why);
      return new Error(residueMessage(residue));
    };
    // several at once, since a page is mostly its loader waiting on the api,
    // and written and said in the order of the pages all the same
    const htmlOf = inOrder(pages, 8, async ({ path }) => {
      const res = await fetch(`${renderBase}${path}`, { headers: renderHeaders, redirect: "manual" });
      if (!res.ok) throw new Error(`responded ${res.status}`);
      const errored = erroredRender(res.headers);
      if (errored) throw new Error(errored);
      return await res.text();
    });
    for (const { path, route } of pages) {
      const target = join(stageDir, outputPath(path));
      try {
        const html = await htmlOf();
        if (asks.has(decode(path))) throw new Error(ASKS);
        const residue = requestResidue(html);
        if (residue.length) throw noteRefusal(path, residue);
        mkdirSync(dirname(target), { recursive: true });
        await Bun.write(target, fileKeys(html));
        written++;
        // what the render drew decides: an island anywhere in the page ships the
        // islands entry, from this origin or from BORGO_ASSET_ORIGIN, and an
        // entry of client/ is javascript too
        const zeroJs = route.module.hydrate === false && shipsNoScript(html);
        const rel = join(outDir, outputPath(path)).replaceAll("\\", "/");
        const note = zeroJs ? ` ${g.dot} zero js` : "";
        console.log(`  ${c.sage(g.ok)} ${path.padEnd(16)} ${c.dim(`${g.arrow} ${rel}${note}`)}`);
      } catch (error) {
        if (asks.has(decode(path))) {
          skipped.push({ pattern: path, reason: ASKS });
          continue;
        }
        failures++;
        failed.push(path);
        console.log(`  ${c.red(g.err)} ${path.padEnd(16)} ${error instanceof Error ? error.message : error}`);
      }
    }
    // (no card and no line of the sitemap for one that was left out)
    for (let i = pages.length; i--; ) if (asks.has(decode(pages[i]!.path))) pages.splice(i, 1);
    // 404.html is what static hosts serve for unknown paths, by name
    let wrote404 = false;
    if (export404) {
      try {
        const res = await fetch(`${renderBase}${notFoundProbe(routes.map((r) => r.pattern))}`, { headers: renderHeaders, redirect: "manual" });
        if (res.status !== 404) {
          const probe = notFoundProbe(routes.map((r) => r.pattern));
          const caught = matchRoute(probe, routes);
          throw new Error(
            caught
              ? `responded ${res.status}: pages/${caught.route.file} answers every address under it, so 404.html is rendered at ${probe} - return notFound() from its loader for an address it does not know`
              : `responded ${res.status}`,
          );
        }
        const errored = erroredRender(res.headers);
        if (errored) throw new Error(errored);
        const html = await res.text();
        if (asks.has(probe404)) throw new Error(ASKS);
        const residue = requestResidue(html);
        if (residue.length) throw noteRefusal("404", residue);
        await Bun.write(join(stageDir, "404.html"), fileKeys(html));
        wrote404 = true;
        console.log(
          `  ${c.sage(g.ok)} ${"404".padEnd(16)} ${c.dim(`${g.arrow} ${outDir}/404.html ${g.dot} wire it as your host's error page`)}`,
        );
      } catch (error) {
        if (asks.has(probe404)) skipped.push({ pattern: "404", reason: ASKS });
        else {
          failures++;
          failed.push("404");
          console.log(`  ${c.red(g.err)} ${"404".padEnd(16)} ${error instanceof Error ? error.message : error}`);
        }
      }
    }
    // the card of every page written, at the address its og:image names
    for (const { path, route } of failures ? [] : pages) {
      if (!isCard(cardOf(route)?.card)) continue;
      const address = cardPath(canonicalPath(encodePath(path)));
      try {
        const res = await fetch(`${renderBase}${address}`, { headers: renderHeaders, redirect: "manual" });
        if (res.status !== 200 || res.headers.get("content-type") !== CARD_TYPE) throw new Error(`responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const target = join(stageDir, cardFile(address));
        mkdirSync(dirname(target), { recursive: true });
        await Bun.write(target, new Uint8Array(await res.arrayBuffer()));
        console.log(`  ${c.sage(g.ok)} ${address.padEnd(16)} ${c.dim(`${g.arrow} ${outDir}${decode(address)} ${g.dot} the card of ${path}`)}`);
      } catch (error) {
        failures++;
        failed.push(address);
        console.log(`  ${c.red(g.err)} ${address.padEnd(16)} ${error instanceof Error ? error.message : error}`);
      }
    }
    if (!failures && (sitemap || robots || feeds || llms)) {
      const exported = new Set(pages.map((p) => canonicalPath(encodePath(p.path))));
      const goWord = (path: string) => (goGuarded?.(path) ? goReason : null);
      const mwWord = (pattern: string) => {
        const guard = pageMw?.guardOfRoute(pattern);
        return guard ? guardedPageReason(guard) : null;
      };
      try {
        const site = await writeSiteFiles(
          stageDir,
          { routes, i18n, sitemap, robots, feeds, llms, redirects, origin: exportSite?.origin ?? runtimeOrigin(), trailingSlash, site: exportSite ? sitePayload(exportSite) : null },
          { api, apiUrl },
          exported,
          (path) => mwWord(path) ?? goWord(path),
        );
        skipped.push(...site.skipped);
        for (const { path, note } of site.written) {
          console.log(`  ${c.sage(g.ok)} ${path.padEnd(16)} ${c.dim(`${g.arrow} ${outDir}${path} ${g.dot} ${note}`)}`);
        }
      } catch (error) {
        failures++;
        failed.push("site files");
        console.log(`  ${c.red(g.err)} ${"site files".padEnd(16)} ${error instanceof Error ? error.message : error}`);
      }
    }
    for (const s of skipped) {
      console.log(`  ${c.dim(g.dot)} ${s.pattern.padEnd(16)} ${c.dim(`skipped ${g.dot} ${s.reason}`)}`);
    }

    let assets = 0;
    let precompressed = 0;
    if (existsSync("public")) {
      ({ assets, precompressed } = countAssets("public"));
      if (!failures) {
        for (const file of copyPublic("public", stageDir, new Set(pages.map((p) => outputPath(p.path))))) {
          if (/\.(gz|br)$/.test(file)) precompressed--;
          else assets--;
          const page = file.replace(/(^|\/)index\.html(\.(gz|br))?$/, "");
          console.log(`  ${c.terracotta(g.change)} public/${file} is left out ${c.dim(`${g.dot} it is the file of the page /${page}, which borgo start answers there`)}`);
        }
      }
    }
    // over public/, as the front looks: the stamped worker, and pwa.ts's manifest
    if (!failures && existsSync(BUILT_PUBLIC)) copyPublic(BUILT_PUBLIC, stageDir);

    if (!failures && redirects?.length) {
      writeStaticRedirects(stageDir, redirects);
      console.log(
        `  ${c.sage(g.ok)} ${"_redirects".padEnd(16)} ${c.dim(`${g.arrow} ${outDir}/_redirects ${g.dot} ${redirects.length} redirect${redirects.length > 1 ? "s" : ""}, for a host that reads the file - see docs/deploy.md#static-export`)}`,
      );
    }

    // only now: what is in dist/site is the last export that rendered whole
    if (!failures) {
      rmSync(outDir, { recursive: true, force: true });
      mkdirSync(dirname(outDir), { recursive: true });
      renameSync(stageDir, outDir);
    }

    const mark = failures ? c.red(g.err) : c.sage(g.ok);
    const where = failures ? `${g.dot} not published` : `${g.arrow} dist/site`;
    console.log(
      `\n  ${mark} ${exportSummary(written, wrote404, assets, precompressed)} ${where} in ${c.bold(fmtMs(performance.now() - t0))}`,
    );
    if (failures) {
      console.log(`  ${c.red(g.err)} ${failures} page(s) failed to export: ${failed.join(", ")}`);
      console.log(
        `  ${c.dim(`${g.dot} nothing was published ${g.dot} dist/site still holds the last export that rendered whole`)}`,
      );
    }
    // once, and only when a page was refused: per page it would bury itself
    if (refused.length) {
      console.log(
        `\n  ${c.red(g.err)} ${refused.join(", ")} ${refused.length > 1 ? "carry" : "carries"} a value that only meant something to the request that rendered it, and an exported page is one file served to everyone.`,
      );
      for (const [what, why] of refusedWhy) {
        console.log(`  ${c.dim(`${g.dot} ${what}:`)}`);
        for (const line of why) console.log(`    ${c.dim(`${g.dot} ${line}`)}`);
      }
    }
    console.log(
      `  ${c.dim(`${g.dot} a static export serves pages only: actions, sse and websocket topics need borgo start`)}`,
    );
    // an operator who set a csp has to be told it is not in these files
    console.log(
      `  ${c.dim(`${g.dot} the csp is a response header, so it is not in these files ${g.dot} set it on your static host${hadCsp ? ` (BORGO_CSP was set here and does not ship)` : ""}`)}`,
    );
    // public/assets now holds a bundle with the props endpoint compiled out;
    // `borgo start` reads .borgo/build-mode and rebuilds rather than serve it
    console.log(
      `  ${c.dim(`${g.dot} public/assets now holds the export build ${g.dot} borgo start rebuilds it for production`)}\n`,
    );
  } finally {
    apiProc?.kill();
    await apiProc?.exited;
    // a successful run renamed it away; anything else left a half-rendered tree
    rmSync(stageDir, { recursive: true, force: true });
    // beside the kill, not on the happy path: a failed export must not leave
    // the 21 MB api binary behind either
    if (apiBin) await removeScratchBin(apiBin);
  }
  return failures ? 1 : 0;
}

// two paths a disk that ignores case would write to one file, or null
export function sameButCase(paths: readonly string[]): [string, string] | null {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const key = path.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined && other !== path) return [other, path];
    seen.set(key, path);
  }
  return null;
}
