import { BUNDLE_MS_HEADER, DEV_TIMED_ENV } from "./dev-timings";
import { jarsAfter } from "./cookie-jar";
import { errorStatus, errorText, isUndecided } from "./undecided";
import { LINK_API_ORIGIN, claimSocket, frontServesTLS, installLink, keepSocket, keyFingerprint, ownerOnly, renderBanner, secureCookieAttrs } from "./link";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { answerCard, cardRoutes } from "./card-routes";
import { RENDERER_MISSING, rendererPaths } from "./card-render";
import { goGuard } from "./export";
import { createTranslator } from "./messages";
import { pathToFileURL } from "node:url";
import { API_RETRIES } from "./api";
import { reactContexts } from "./react-contexts";
import { RequestStore, drawnByReact, lost } from "./request-store";
import { permissionsOf } from "./given-permissions";
import { isLeftOut, openApi, pageApis } from "./api-context";
import { withPermissions } from "./permission-context";
import { PAGE_HEADER, PRIVATE_RENDER_HEADER, permissionScope, permissionSlot, sealPrivate, type PermissionScope } from "./permission-scope";
import {
  buildAssets,
  buildReasons,
  compileCss,
  needsBuild,
  readAssetNames,
  readBuildClientEntries,
  readBuildClientEnv,
  readBuildIslandScope,
  readBuildFonts,
  readBuildImages,
  readBuildOutputs,
  readBuildWord,
  readModulePreloads,
  reportBuildFailure,
} from "./build";
import { checkRouteScripts, clientEntryTags, entriesStay, routeScripts } from "./client-entries";
import { checkViewTransitions } from "./view-transition";
import { vitalsScript } from "./vitals";
import { banner, c, fmtMs, g, statusColor } from "./colors";
import {
  buildAssetIndex,
  findAsset,
  inHiddenDirectory,
  jsonResponse,
  serveAsset,
  serveIndexed,
  type AssetInfo,
} from "./compress";
import { islandServerElement } from "./island-server";
import { registerCsrf, registerImageRemote, registerImageRuntime, registerIslands, reportServerError } from "./internal";
import { builtBridge } from "./bridge";
import { appEnvMetas, clientEnvDriftWarning, envRefusal } from "./env-app";
import type { I18n, I18nPayload } from "./i18n";
import type { CompiledHosts, CompiledRedirect, TrailingSlash } from "./redirects";
import { routeCsp } from "./csp";
import type { LiveAsk } from "./live-server";
import { checkPackagePageCsp, packagesRuntime } from "./packages-runtime";
import { feedLinks, ORIGIN_ENV, policyRoutes, runtimeOrigin, siteFileRoutes, siteOrigin, weakOrigin } from "./metadata-routes";
import type { Sitemap } from "./sitemap";
import type { Robots } from "./robots";
import type { Llms } from "./llms";
import type { Feeds } from "./feeds";
import { fontHeadHtml, withFontHead } from "./fonts-build";
import { setAssetOrigin } from "./asset-origin";
import { registerImageImports } from "./images-build";
import { installContent } from "./content-runtime";
import { proofAnswer } from "./reload-proof";
import { detectedAddress, detectLanguage, i18nRuntime, pageLanguage, pagePayload, serverTranslator } from "./i18n-server";
import { placeFact } from "./tenants";
import { refuseWithTenants, TENANT_HEADER, TENANT_TEMPLATE_ORIGIN, TENANTS_FILE, tenantMemory, tenantName, tenantStyle } from "./tenants-server";
import { analyticsTag, compileSites, SITE_HEADER, SITE_TAG_PREFIX, sitePayload, type Site, type SiteEntry, type Sites } from "./sites";
import { NOT_FOUND_SHARED_PATH, RENDER_ERRORED_HEADER, borrowsTag, isrPolicyTable, notFoundPolicy, themedPolicies } from "./isr";
import { THEME_PATH, holdSettings, lookFromCookie, themeFromCookie, themeRules, themeScript, type ThemeSettings } from "./theme";
import { pageRenderer } from "./ssr-string/index";
import { engineWords, rendererSwitches } from "./ssr-string/switches";
import { PageHolder, boundariesByReactNotice, boundaryLayers, isPageHolder, onceLoaded, referenceTable, undrawnNotice, WAIT, type BoundaryRecord, type BoundaryRef } from "./boundaries";
import { reactBoundaries, type ReactBoundaries } from "./boundaries-react";
import { readBoundaryIndex } from "./boundaries-build";
import { answerThemePost } from "./theme-server";
import { overlayHtml } from "./overlay";
import { devAudience, devCaller, devToken } from "./dev-errors";
import type { HandedPage } from "./drawing-handover";
import type { PageDrawings, SecondDrawings, SecondPage } from "./second-drawing";
import type { DevGraph } from "./dev-graph";
import { goDuration, Visit, Visits } from "./visits";
import { answerForDoor, decidePage, leftOpen, resolvePageMiddleware } from "./page-middleware";
import { NOT_FOUND_HEADER, canonicalPath, compileRoutes, interceptFor, interceptedRoute, makeRouteBoundary, slotFailureOf, routeGuards, safeDecode, slotProps, trimTrailingSlashes, splitLayoutData, type Head, type Route, type RouteParamValues } from "./router";
import {
  answerNotFound,
  csrfRejects,
  forwardedClient,
  requestApiClient,
  decodeChanged,
  headResponse,
  NONCE_SLOT,
  prepareShell,
  escapeHtml,
  renderLive,
  renderPage as renderDocument,
  createSecurity,
  resolveSwitches,
  apiHopHeaders,
  internalKeyRejects,
  INTERNAL_KEY_HEADER,
  SHARED_RENDER_HEADER,
  LIVE_HEADER,
  LIVE_ADDED_HEADER,
  UNKEPT_HEADER,
  STRICT_RENDER_HEADER,
  BOOT_HEADER,
  ROUTES_PATH,
  pageAddress,
  pageAround,
  pageParts,
  readBodyWithin,
  withCookies,
  sessionFrom,
  localsFrom,
  countryFrom,
  runAction,
  isHangUp,
  envInt,
  CLIENT_HEADER,
  CLIENT_SHARE_HEADER,
  runPropsRequest,
  routeLoaders,
  type ActionOptions,
  type PropsOptions,
  type RenderPageOptions,
  type RenderStream,
  type Switches,
} from "./util";

// react's cjs entry chooses its build by NODE_ENV at the moment of require,
// and `borgo start` in a plain shell leaves NODE_ENV unset - which loaded the
// DEVELOPMENT react-dom into a production server. the default is NOT applied
// here: assigning process.env from module code is too late for the jsx
// transform bun may already have chosen for a page, and the mismatch is a
// render crash (`dispatcher.getOwner is not a function`: a jsxDEV-compiled
// layout meeting the production react-dom - measured, not theorised). only
// the LAUNCH environment is early enough, so `borgo start` re-execs with
// NODE_ENV=production when unset, in cli.ts, the same way it already does
// for BUN_CONFIG_MAX_HTTP_REQUESTS. an embedder calling serve() directly
// with a bare environment gets development react everywhere: slower, never
// incoherent.
//
// react from the app, not from this package: with a linked borgo checkout
// the two would be different copies and hooks would break
const appRequire = createRequire(join(process.cwd(), "package.json"));
const React = appRequire("react") as typeof import("react");
// (what borgo keeps for a request is found again in a page react-dom draws: react-contexts.ts)
const contexts = reactContexts(React, appRequire("react-dom/server") as typeof import("react-dom/server"));
const renderToReadableStream = contexts.render as unknown as typeof import("react-dom/server").renderToReadableStream;
const { preload } = appRequire("react-dom") as typeof import("react-dom");
// what a page is rendered with: react-dom/server, or borgo's own renderer in
// front of it where the switches ask for it (ssr-string/switches.ts). The
// route's file is the key under which a page that renderer cannot take is
// remembered, and rendered by react-dom/server from then on
const renderPageStream = pageRenderer(React, appRequire("react-dom"), renderToReadableStream as never) as (
  element: React.ReactNode,
  init: Parameters<typeof renderToReadableStream>[1],
  routeFile?: string,
) => ReturnType<typeof renderToReadableStream>;
// ...and what a page that hydrates is rendered with. The renderer is opt-in: BORGO_SSR=borgo gives it every page,
// and BORGO_ENGINE=2 alone only the pages that export `hydrate = false`, which are its to render as server pages.
// With neither, both names are react-dom/server itself
const renderHydratedStream = rendererSwitches().hydrated ? renderPageStream : (renderToReadableStream as unknown as typeof renderPageStream);

// one more drawing of a page by Intarsio, whole, for borgo dev to hold against react-dom's (second-drawing.ts)
async function drawnWhole(renderer: unknown, element: unknown, init: unknown): Promise<string> {
  const engine = (renderer as { engine: () => { renderToHtml: (element: unknown, init: unknown) => string | Promise<{ shell: string; rest: AsyncIterable<string> }> } | null }).engine();
  const drawn = engine!.renderToHtml(element, { ...(init as object), onError: () => {}, onRefused: () => {} });
  if (typeof drawn === "string") return drawn;
  const { shell, rest } = await drawn;
  let html = shell;
  for await (const part of rest) html += part;
  return html;
}

// set by serve() when BORGO_ENGINE=2 and the build agree: what the renderer is handed with a page that exports
// `hydrate = false` (ssr-string/engine.js, layers)
let islandLayers: { ref: (type: unknown) => string | undefined; plain: true } | undefined;

// Around an island's component, inside its marker element. It draws nothing: it is where the renderer starts the
// island's own id scope. `prefix` is the marker's data-borgo-iid, which the browser hands to hydrateRoot as
// identifierPrefix, so useId in an island is the same on both sides and no two islands share an id
function IslandScope({ children }: { prefix: string; children?: unknown }) {
  return children as never;
}

const RouteBoundary = makeRouteBoundary(React.Component as never, React.createElement);

// the path of the address a navigation says it comes from: a path of this app, or none
// In the one spelling its document has, whose others are sent to it: a rule may
// compare the address as it is written
function leftPath(from: string, slash?: string): string {
  if (!from.startsWith("/") || from.startsWith("//")) return "";
  try {
    const path = canonicalPath(new URL(from, "http://from.invalid").pathname);
    return (slash === "always" ? `${trimTrailingSlashes(path)}/` : trimTrailingSlashes(path)) || "/";
  } catch {
    return "";
  }
}

// `held`: a server page with client components - where it stands between its layouts is written for the browser
// (boundaries.ts, PageHolder). `placed`: a slot another page may be shown in, over this one (navigation-server.ts)
function composeElement(route: Route, props: Record<string, unknown>, held = false, placed?: (route: Route, layout: number, shown: Record<string, unknown>) => void) {
  if (typeof route.module.default !== "function") {
    throw new Error(`pages/${route.file} must default-export a react component`);
  }
  const { page, layouts, slots, bare } = splitLayoutData(props);
  // the boundary the browser renders the page in, here too: one tree shape
  // on both sides. On the server it catches nothing - a page that throws
  // here is _500.tsx's
  const drawn = React.createElement(route.module.default, page);
  let element = React.createElement(RouteBoundary, { fallback: route.module.ErrorBoundary, resetOn: 0 }, held ? React.createElement(PageHolder, null, drawn) : drawn);
  for (let i = bare ? -1 : route.layouts.length - 1; i >= 0; i--) {
    const layout = route.layouts[i];
    if (typeof layout.default !== "function") {
      throw new Error("every _layout.tsx must default-export a component taking { children }");
    }
    // (2.0) the layout's slots, each an element under its name, beside its own data
    const shown = slotProps({ createElement: React.createElement, Boundary: RouteBoundary, Suspense: React.Suspense }, route, i, slots, 0);
    placed?.(route, i, shown);
    element = React.createElement(layout.default, route.slots?.[i] ? { ...(layouts[i] ?? {}), ...shown } : (layouts[i] ?? null), element);
  }
  return element;
}

// the path of this machine must not leave it inside a document: a page is
// rendered from source, so `import.meta.url` is a `file://` url and
// `import.meta.dir` an absolute directory, and react's own preload link, an
// attribute, rendered text, `_500.tsx` and a `hydrate = false` page all carry
// it past what `borgo build` refuses. REDACT, NOT REFUSE: the shell's opening
// bytes are already on the wire when a leaking chunk exists, so a 500 is not
// available, and rewriting a byte sequence that IS the root cannot break a
// healthy page. only the unambiguous spellings: the `file://` url, and on
// windows the drive-lettered root with either separator. on linux the root
// (`/app`) is textually a root-relative url, so it is left alone and named as
// a limit; `import.meta.dir` concatenation is refused at build time instead.
// json doubles every backslash, so `C:\\srv\\app` on the wire is the same
// disclosure the native needle cannot see: the escaped form is a needle of its own
const REDACTED = "[redacted]";

// pathToFileURL reads the platform this process is running on unless told:
// asked bare, on linux a windows root comes back resolved against the cwd,
// `file:///home/you/app/C:%5Csrv%5Capp`, which matches nothing. The `windows`
// option answers for the platform the caller is reasoning about - honoured
// since bun 1.4; 1.3 ignored it, and this function used
// to build the other platform's shape by hand
function platformFileUrl(root: string, platform: string): string {
  return pathToFileURL(root, { windows: platform === "win32" }).href;
}

export function localPathNeedles(root: string, platform: string = process.platform): string[] {
  if (!root) return [];
  const needles: string[] = [];
  // a drive-lettered root is not a url in either separator spelling; a posix one is
  if (platform === "win32") {
    needles.push(root, root.replaceAll("\\", "/"));
    const json = JSON.stringify(root).slice(1, -1);
    if (json !== root) needles.push(json);
  }
  // the file:// url only when one of those is not already inside it:
  // `file:///C:/x/y` carries `C:/x/y`, and scanning twice is a third of the
  // per-response cost. a root that percent-encodes (a space) is its own needle
  const fileUrl = platformFileUrl(root, platform);
  if (!needles.some((n) => fileUrl.includes(n))) needles.push(fileUrl);
  return [...new Set(needles)].filter((n) => n.length > 0);
}

// streaming: a needle can straddle two chunks, so the end of a chunk that
// could be the start of one is held back until the next arrives - and nothing
// else is. React sends a suspense boundary with the inline script that reveals
// it at the end of one chunk: forty bytes held back whatever they were left
// that boundary hidden until the next one resolved. The healthy path copies
// nothing: a chunk is yielded as react produced it
export async function* redactLocalPaths(
  source: AsyncIterable<Uint8Array>,
  needles: readonly string[],
  onFound?: () => void,
): AsyncIterable<Uint8Array> {
  if (!needles.length) {
    yield* source;
    return;
  }
  const patterns = needles.map((n) => Buffer.from(n, "utf8"));
  // where the end of a chunk begins to read like a needle, or its length. A
  // whole needle at the very end counts: the byte after it says whether it is
  // the root or a name that begins like it. only the positions where the
  // needle's first byte occurs are tried: walking every suffix length with
  // `Buffer.compare` cost 137 us per 4 kB chunk, twenty times the scan it was
  // protecting
  const holdFrom = (buf: Buffer): number => {
    let from = buf.length;
    for (const pattern of patterns) {
      const start = Math.max(0, buf.length - pattern.length);
      for (let at = buf.indexOf(pattern[0], start); at !== -1 && at < from; at = buf.indexOf(pattern[0], at + 1)) {
        if (buf.subarray(at).equals(pattern.subarray(0, buf.length - at))) from = at;
      }
    }
    return from;
  };

  const scrub = (buf: Buffer, atEnd: boolean) => scrubRoots(buf, patterns, atEnd);

  let carry: Buffer | null = null;
  for await (const chunk of source) {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let work = bytes;
    if (carry) {
      work = Buffer.concat([carry, bytes]);
      carry = null;
    }
    const cleaned = scrub(work, false);
    if (cleaned) {
      onFound?.();
      work = cleaned;
    }
    const from = holdFrom(work);
    // copied, not viewed: a view would hold the whole rendered chunk alive for forty bytes
    if (from < work.length) carry = Buffer.from(work.subarray(from));
    if (from > 0) yield from < work.length ? work.subarray(0, from) : work;
  }
  if (carry?.length) {
    // the end of the document is a name boundary like any separator
    const cleaned = scrub(carry, true);
    if (cleaned) onFound?.();
    yield cleaned ?? carry;
  }
}

// react's stream as renderPage takes it: redacted as it streams, and, for a
// render with nothing pending, gathered whole. A whole body that carries no
// needle - every healthy page - is the stream's bytes as they are, found by
// one search per needle; one that does goes through the same redaction as
// the stream, piece by piece, since what it replaces depends on where the
// pieces fall (a root followed by another root is a name boundary once the
// second has been redacted)
export function pageStream(
  react: ReadableStream<Uint8Array> & { allReady?: Promise<unknown> },
  needles: readonly string[],
  onFound?: () => void,
): RenderStream {
  const source = react as unknown as AsyncIterable<Uint8Array>;
  const whole = async (): Promise<Uint8Array> => {
    const parts: Uint8Array[] = [];
    for await (const chunk of source) parts.push(chunk);
    const body = Buffer.concat(parts);
    if (!needles.some((needle) => body.includes(needle))) return body;
    const redacted: Uint8Array[] = [];
    const pieces = (async function* () {
      yield* parts;
    })();
    for await (const piece of redactLocalPaths(pieces, needles, onFound)) redacted.push(piece);
    return Buffer.concat(redacted);
  };
  return Object.assign(redactLocalPaths(source, needles, onFound), { allReady: react.allReady, whole });
}

// the same needles and the same name boundary as the stream, so a document
// and the json beside it cannot disagree about what the root is. the healthy
// path allocates nothing: a string search per needle
export function redactLocalPathText(
  text: string,
  needles: readonly string[],
  onFound?: () => void,
): string {
  if (!text || !needles.some((n) => text.includes(n))) return text;
  const cleaned = scrubRoots(
    Buffer.from(text, "utf8"),
    needles.map((n) => Buffer.from(n, "utf8")),
    true,
  );
  if (!cleaned) return text;
  onFound?.();
  return cleaned.toString("utf8");
}

// the props and the action envelope leave as json, so the same needles run
// over the serialised text; a clean value is handed back as the same object.
// jsonResponse pays the serialisation again: accepted over teaching compress.ts
// a second entry point
export function redactJsonValue(value: unknown, needles: readonly string[], onFound?: () => void): unknown {
  if (!needles.length) return value;
  let found = false;
  const cleaned = redactLocalPathText(JSON.stringify(value), needles, () => (found = true));
  if (!found) return value;
  onFound?.();
  return JSON.parse(cleaned);
}

const REPLACEMENT = Buffer.from(REDACTED, "utf8");

function scrubRoots(buf: Buffer, patterns: readonly Buffer[], atEnd: boolean): Buffer | null {
  let out: Buffer | null = null;
  for (const pattern of patterns) {
    const subject = out ?? buf;
    if (subject.indexOf(pattern) === -1) continue;
    const replaced = replaceRoots(subject, pattern, REPLACEMENT, atEnd);
    if (replaced) out = replaced;
  }
  return out;
}

// a byte that can continue a file name separates the root from a directory
// that merely begins like it: with the root `C:\srv\borgo\app`, a page showing
// `C:\srv\borgo\application` came out as `[redacted]lication`
const nameByte = (b: number): boolean =>
  (b >= 0x30 && b <= 0x39) || // 0-9
  (b >= 0x41 && b <= 0x5a) || // A-Z
  (b >= 0x61 && b <= 0x7a) || // a-z
  b === 0x2e || // .
  b === 0x5f || // _
  b === 0x2d || // -
  b === 0x25 || // % - a percent-encoded byte continues the name in a file url
  b >= 0x80; // anything non-ascii is a name character somewhere

// Buffer has no split; reached only by a chunk that really carries the root
function replaceRoots(
  buf: Buffer,
  pattern: Buffer,
  glue: Buffer,
  atEnd: boolean,
): Buffer | null {
  const pieces: Buffer[] = [];
  let from = 0;
  let hit = false;
  for (;;) {
    const at = buf.indexOf(pattern, from);
    if (at === -1) break;
    const after = at + pattern.length;
    const bounded = after === buf.length ? atEnd : !nameByte(buf[after]);
    if (!bounded) {
      // copied through untouched, and the search resumes past this one
      pieces.push(buf.subarray(from, after));
      from = after;
      continue;
    }
    hit = true;
    pieces.push(buf.subarray(from, at), glue);
    from = after;
  }
  if (!hit) return null;
  pieces.push(buf.subarray(from));
  return Buffer.concat(pieces);
}

// A promise rejected with nobody waiting - void mail.send(...) in a handler, a
// loader or an action - ends a bun process, and borgo start with it: one
// request's mail took the site down. Once the app serves, it is one more error
// of the server's: said, reported, and gone on from. Before that it is a boot
// that failed, and ends it as it did; so does an uncaught exception, always.
//
// Work that onServerError starts and leaves is told apart from the app's by
// nothing (a fetch of bun's forgets the AsyncLocalStorage it was made in), and
// one that fails would be reported, and fail again. So 20 at once are told, and
// then one in ten seconds, with how many were not: what is not told starts no
// more work, so a quick loop ends there and a slow one is a trickle.
const REJECTIONS = 20;
const REJECTION_EVERY = 10_000;
export function outliveRejections(): void {
  let left = REJECTIONS;
  let filled = performance.now();
  let untold = 0;
  process.on("unhandledRejection", (error) => {
    const more = Math.floor((performance.now() - filled) / REJECTION_EVERY);
    left = Math.min(REJECTIONS, left + more);
    filled += more * REJECTION_EVERY;
    if (!left) {
      if (!untold++) console.error(`more than ${REJECTIONS} promises were rejected with nobody waiting: one in ${REJECTION_EVERY / 1000} seconds is told from here, to the log and to onServerError`);
      return;
    }
    left--;
    if (untold) console.error(`${untold} promises rejected with nobody waiting were not told`);
    untold = 0;
    try {
      console.error("a promise was rejected with nobody waiting for it:", error);
    } catch {
      console.error("a promise was rejected with nobody waiting for it");
    }
    reportServerError(error);
  });
}

// `switches` is resolved by the caller when one can do it earlier (serve-entry,
// above the try whose catch would otherwise serve a refused value from a bound
// port); the default still runs before anything here binds (resolveSwitches in util.ts)
export async function serve({
  dev = false,
  switches = resolveSwitches(process.env, dev),
  boot,
  quiet = false,
  builds = true,
  draws,
}: {
  dev?: boolean;
  switches?: Switches;
  // the stamp of the boot this process is part of, when it is one of several
  // render services: the front reads a new one as a restart
  boot?: number;
  // no route table and no addresses
  quiet?: boolean;
  // false: a build that cannot be served is refused, and not made again here
  builds?: boolean;
  // borgo dev's second drawing: the app is loaded from the build that is there, nothing listens, and pages are drawn
  // for whoever hands them over (drawing-process.ts)
  draws?: { second: SecondDrawings; begin: (render: (page: HandedPage) => Promise<void>) => void };
} = {}): Promise<import("bun").Server<unknown>> {
  // this process renders behind the go front, which answers the public port
  // and /api: started alone it bound every interface, announced an api
  // "proxied at /api" that nothing proxies any more, and answered /api with
  // a 404 (found by hunt 3)
  if (!switches.render) {
    throw new Error("borgo: the render service runs behind the go front - start the app with `borgo start` or `borgo dev`");
  }
  const started = performance.now();
  // what the build of the pages took, when this boot made one: borgo dev
  // asks, to say it beside the steps of its own (dev-timings.ts)
  let bundleMs: number | null = null;
  // the app's declared environment is checked before anything binds: a
  // missing or malformed variable refuses the boot naming every failure at
  // once, instead of surfacing at whichever request reads it first
  const envRead = await appEnvMetas(process.cwd(), { here: !dev || draws !== undefined });
  const bootEnv = envRead.metas;
  const refusal = envRefusal(bootEnv);
  if (refusal) throw new Error(`borgo: ${refusal}`);
  let chunkMap: Record<string, string> = {};
  let graph: DevGraph | undefined;
  // borgo dev: what a page asks of a browser that is sent no script of it (not-in-browser.ts)
  let notRun: import("./not-in-browser").NotRun[] = [];
  // every name the last build recorded: a production build names its outputs
  // after their content, and a tree missing any of them is rebuilt rather
  // than served as a document naming a file that is not there
  let assetNames = readAssetNames();
  if (!draws && needsBuild(dev, assetNames)) {
    if (!builds) throw new Error(`the build here is not whole: ${buildReasons(assetNames).join("; ")}`);
    // dev rebuilds on every boot, where a line per boot is noise
    const announce = !dev;
    if (announce) {
      const why = buildReasons(assetNames);
      console.log(`  ${c.terracotta(g.change)} ${why.join("; ")} ${c.dim("- building before serving")}`);
    }
    const buildStarted = performance.now();
    // serve() is exported: an app importing it never passes through the cli's
    // framing, and reported a raw trace with borgo's own comments quoted in it
    try {
      ({ chunkMap, graph, names: assetNames, notRun = [] } = await buildAssets(dev, dev ? envRead : undefined));
    } catch (error) {
      reportBuildFailure(error);
      throw error;
    }
    bundleMs = performance.now() - buildStarted;
    if (announce) {
      console.log(`  ${c.sage(g.ok)} built in ${c.bold(fmtMs(performance.now() - buildStarted))}`);
    }
  }

  // stated on every answer, and on every call to the api
  const bootStamp = boot ?? Date.now();
  globalThis.__BORGO_BOOT__ = String(bootStamp);
  // stated in the route table, and on the calls of the loaders (api.ts)
  const bridge = (globalThis.__BORGO_BRIDGE__ = builtBridge());

  // a client variable the bundle froze at one value and this process renders
  // at another hydrates as React's #418 and nothing else: named here, once.
  // Production only - dev rebuilt with this very environment a moment ago
  if (!dev) {
    const drift = clientEnvDriftWarning(readBuildClientEnv(), bootEnv);
    if (drift) console.warn(`  ${c.terracotta(g.change)} ${drift}`);
  }

  registerImageImports(readBuildImages);
  // content.ts's entries, read from what the build wrote when a loader first asks
  installContent(process.cwd(), !dev);
  const manifest = pathToFileURL(join(process.cwd(), ".borgo/routes.gen.tsx")).href;
  const { routes, notFound, serverError, pageMiddleware, i18n, redirects, hosts, trailingSlash, sitemap: appSitemap, robots, feeds: appFeeds, llms: appLlms, theme: themeSettings, pwaHead, imagesRuntime, sites, packages: packagesList, packagesChecked, packageFiles, layoutFiles, slotFiles } = (await import(manifest)) as {
    routes: Route[];
    notFound: Route | null;
    serverError: Route | null;
    // middleware.ts, or null; a manifest written before 0.30 has no such export
    pageMiddleware?: unknown;
    // i18n.ts's i18n, in an app that has one
    i18n?: I18n;
    // redirects.ts, checked at build: the go front answers it
    redirects?: CompiledRedirect[];
    // and its hosts and trailing slash, which the go front answers too
    hosts?: CompiledHosts;
    trailingSlash?: TrailingSlash;
    // sitemap.ts, robots.ts, feeds.ts and llms.ts, answered here and cached by the front
    sitemap?: Sitemap;
    robots?: Robots;
    feeds?: Feeds;
    llms?: Llms;
    // theme.ts, checked at build: its settings, as data
    theme?: ThemeSettings;
    // pwa.ts's tags for every document, written by the build
    pwaHead?: string;
    // images.ts's runtime widths and formats, for an <Image> of a picture known at run time
    imagesRuntime?: unknown;
    // sites.ts: the sites this process serves, each under its own origin
    sites?: Sites;
    // packages.ts: the app's packages, in list order
    packages?: unknown;
    // what the build checked of each record, as text: the boot is held to it.
    // Read from the module - `manifest` is its address, a string, and a
    // field read off that is undefined whatever the build wrote
    packagesChecked?: Record<string, string>;
    // a page a package mounts: its package and its own file
    packageFiles?: Record<string, { package: string; file: string }>;
    // each page's layout files, outermost first
    layoutFiles?: Record<string, string[]>;
    slotFiles?: Record<string, Array<Record<string, string>>>;
  };
  // packages.ts, read once: the tags its packages add to the head, their
  // additions to the policy, their settings - a missing one refuses the boot
  // as a variable of env.ts does - and what they add to the site's files
  // (a file of sitemap.ts, feeds.ts or llms.ts the app has not written is made
  // of the packages' entries where an origin is known to write them under)
  const packaged = packagesRuntime(packagesList, { dev, origin: sites ? null : runtimeOrigin(), canCreate: Boolean(sites || runtimeOrigin() || i18n?.origin), checked: packagesChecked });
  const settingsRefusal = envRefusal(packaged.envMetas);
  if (settingsRefusal) throw new Error(`borgo: ${settingsRefusal}`);
  if (Object.keys(packaged.csp).length) {
    switches = { ...switches, security: createSecurity(dev, { headers: process.env.BORGO_SECURITY_HEADERS, csp: process.env.BORGO_CSP, assetOrigin: switches.assetOrigin, additions: packaged.csp }) };
  }
  const sitemap = packaged.sitemap(appSitemap);
  const feeds = packaged.feeds(appFeeds);
  const llms = packaged.llms(appLlms);
  for (const note of packaged.notes) console.error(`  ${c.yellow("!")} ${note}`);
  registerImageRuntime(imagesRuntime ?? null);
  registerImageRemote(imagesRuntime ?? null);
  // BORGO_ORIGIN: the origin of last resort for the sitemap, the feeds, the
  // cards, the alternates and llms.txt, for an app whose address is known only
  // where it runs. From the environment alone, never from a request's Host.
  // With sites.ts each site's origin is the one, and this is not read
  // an app with tenants (docs/design/tenancy.md): each has its origin, and
  // which one a request is for is on the request. borgogen wrote the file
  const tenanted = existsSync(TENANTS_FILE);
  globalThis.__BORGO_TENANTS__ = tenanted;
  if (tenanted) refuseWithTenants({ sites, i18n, sitemap, feeds, llms });
  if (tenanted && process.env[ORIGIN_ENV]) console.error(`  ${c.yellow("!")} ${ORIGIN_ENV} is set, and every tenant has its origin ${g.dot} it is not read`);
  const origin = sites ? null : tenanted ? TENANT_TEMPLATE_ORIGIN : runtimeOrigin();
  if (sites) {
    const declaredHere = [["i18n.ts", i18n?.origin], ["sitemap.ts", sitemap?.origin], ["feeds.ts", feeds?.origin], ["llms.ts", llms?.origin]].filter((pair) => !!pair[1]);
    if (declaredHere.length) throw new Error(`borgo: ${declaredHere.map(([file]) => file).join(", ")} declares an origin, and with sites.ts every site is written under its own - leave origin out`);
    if (process.env[ORIGIN_ENV]) console.error(`  ${c.yellow("!")} ${ORIGIN_ENV} is set, and sites.ts gives every site its origin ${g.dot} it is not read`);
  }
  // the site a request is for: what the go front stated, believed in render
  // mode only; elsewhere BORGO_SITE, then the default. Never the Host itself
  const pinned = sites ? (process.env.BORGO_SITE ?? "") : "";
  if (sites && pinned && !sites.get(pinned)) throw new Error(`borgo: BORGO_SITE=${pinned} is not a site of sites.ts - ${sites.ids.join(", ")}`);
  const siteEntryFrom = (req: Request): SiteEntry | null => {
    if (!sites) return null;
    const stated = render ? req.headers.get(SITE_HEADER) : null;
    return (stated ? sites.get(stated) : null) ?? sites.get(pinned) ?? sites.get(sites.default);
  };
  const siteFor = (req: Request): Site | null => {
    if (tenanted) return tenantOf(req).tenant as Site;
    const entry = siteEntryFrom(req);
    return entry ? sitePayload(entry) : null;
  };
  // a declared origin is the app's word and wins: said, so a host who set
  // BORGO_ORIGIN is not left wondering why it changed nothing
  const declared = [["i18n.ts", i18n?.origin], ["sitemap.ts", sitemap?.origin], ["feeds.ts", feeds?.origin], ["llms.ts", llms?.origin]].filter(
    (pair): pair is [string, string] => !!pair[1] && trimTrailingSlashes(pair[1]) !== origin,
  );
  if (origin && declared.length) {
    console.error(`  ${c.yellow("!")} ${ORIGIN_ENV} is ${origin}, and ${declared.map(([file, o]) => `${file} declares ${o}`).join(", ")} ${g.dot} a declared origin wins where it is given`);
  }
  // the links a production server writes for strangers - the sitemap, the
  // feeds, the cards, the alternates - must lead somewhere a stranger can go
  if (!dev && !tenanted) {
    const named = new Map<string, string>();
    if (origin) named.set(origin, ORIGIN_ENV);
    for (const [file, o] of [["i18n.ts", i18n?.origin], ["sitemap.ts", sitemap?.origin], ["feeds.ts", feeds?.origin], ["llms.ts", llms?.origin]] as const) {
      const bare = o === undefined ? undefined : trimTrailingSlashes(o);
      if (bare && !named.has(bare)) named.set(bare, file);
    }
    for (const [o, where] of named) {
      const why = weakOrigin(o);
      if (why) console.error(`  ${c.yellow("!")} ${where}'s origin ${o} ${why} ${g.dot} the sitemap, the feeds and the cards are written under it`);
    }
  }
  // one set of files per site, each written under that site's origin: one
  // set, under the one origin, without sites.ts
  const siteEntries: Array<SiteEntry | null> = sites ? sites.ids.map((id) => sites.sites[id]!) : [null];
  const originOf = (entry: SiteEntry | null) => entry?.origin ?? origin;
  const siteFilesBy = new Map(siteEntries.map((entry) => [entry?.id ?? "", siteFileRoutes({ routes, i18n, sitemap, robots, feeds, llms, redirects, origin: originOf(entry), trailingSlash, site: entry ? sitePayload(entry) : null, template: tenanted })]));
  const feedHeadBy = new Map(siteEntries.map((entry) => [entry?.id ?? "", feedLinks({ routes, i18n, feeds, origin: originOf(entry), site: entry ? sitePayload(entry) : null, template: tenanted })]));
  const siteKey = (req: Request) => {
    const stated = req.headers.get(TENANT_HEADER);
    if (stated && render && !tenanted) throw new Error("the api has tenants and this build was made without: the function that says whose a host is carries //borgo:tenant, and borgo build runs after it does");
    return siteEntryFrom(req)?.id ?? "";
  };
  if (!dev) {
    for (const entry of siteEntries) {
      const why = entry ? weakOrigin(entry.origin) : null;
      if (why) console.error(`  ${c.yellow("!")} sites.ts: ${entry!.id}'s origin ${entry!.origin} ${why} ${g.dot} the sitemap, the feeds and the cards of the site are written under it`);
    }
  }
  const siteFiles = siteFilesBy.get(siteEntries[0]?.id ?? "")!;
  // messages/<lang>.json, read once: a dev edit to one restarts this process
  const languages = i18n ? i18nRuntime(i18n, { dev, feeds: feedHeadBy.get(siteEntries[0]?.id ?? "")!.byLanguage, origin: originOf(siteEntries[0]!), trailingSlash }) : null;
  // the same messages, with each site's origin and feeds
  const languagesBy = new Map(
    siteEntries.map((entry) => [entry?.id ?? "", languages ? { ...languages, feeds: feedHeadBy.get(entry?.id ?? "")!.byLanguage, ...(originOf(entry) ? { origin: originOf(entry)! } : {}) } : null]),
  );
  // what the page being rendered is told of its language, and the browser with it
  const i18nFor = (req: Request, route: Route, params: RouteParamValues, held?: string | null) => {
    const own = tenanted ? tenantOf(req).languages : (languagesBy.get(siteKey(req)) ?? languages);
    return own && languages ? pagePayload(own, pageLanguage(languages, req, route, render), route, params, held) : null;
  };
  const translatorFor = languages ? (lang: string) => serverTranslator(languages, lang) : undefined;
  // the theme the visitor's cookie asks for, in an app with theme.ts. A shared
  // render arrives with no cookie but the one the go front wrote for the copy
  // it is making, so it reads the copy's theme the same way
  holdSettings(themeSettings ?? null);
  const headScript = themeScript(themeSettings);
  const themeFor = themeSettings ? (req: Request) => themeFromCookie(req.headers.get("cookie"), themeSettings.default) : undefined;
  // checked once, here: a middleware.ts that would guard nothing refuses the boot
  const pageMw = resolvePageMiddleware(pageMiddleware ?? null);
  const goCovers = goGuard(existsSync(".borgo/middleware.json") ? readFileSync(".borgo/middleware.json", "utf8") : null);
  const isPublicFile = (path: string) => existsSync(`public${path}`) && statSync(`public${path}`).isFile();
  const cardsOf = (at: string | null, quiet: boolean) => cardRoutes({
    routes,
    i18n,
    sitemap,
    redirects,
    origin: at,
    perSite: Boolean(sites) || tenanted,
    routeGuard: (pattern) =>
      pageMw?.guardsRoute(pattern)
        ? "middleware.ts guards it"
        : goCovers?.(`/${crypto.randomUUID()}`)
          ? "api/middleware.go has no Matcher that borgo can read, so it may guard every page"
          : null,
    pathGuard: (path) => goCovers?.(path) ?? false,
    isPublicFile,
    publicDirHolds: (dir) => existsSync(`public${dir}`) && readdirSync(`public${dir}`).length > 0,
    // said once, not once per site
    warn: (line) => (quiet ? undefined : console.error(`  ${c.yellow("!")} ${line}`)),
  });
  const cardsBy = new Map(siteEntries.map((entry, n) => [entry?.id ?? "", cardsOf(originOf(entry), n > 0)]));
  const cards = cardsBy.get(siteEntries[0]?.id ?? "")!;
  const cardsFor = (req: Request) => tenanted ? tenantOf(req).cards : cardsBy.get(siteKey(req)) ?? cards;
  if (cards.any && !rendererPaths(process.cwd())) throw new Error(`borgo: ${RENDERER_MISSING}`);
  // each page's additions to the policy, with its layouts': a mistake
  // refuses the boot naming the file, before a port is bound
  // (packages) and a page of a package adds only what its record declares
  checkPackagePageCsp(routes, { packageFiles, layoutFiles }, packaged.declared);
  for (const route of [...routes, notFound, serverError]) if (route) routeCsp(route, { dev, policy: switches.security?.policyFor?.("probe") });
  // what a head is told as its origin in an app without sites.ts: i18n.ts's,
  // else BORGO_ORIGIN's - the chain the alternates are written under
  const headOrigin = sites || tenanted ? null : siteOrigin(undefined, i18n, origin);
  const cardContext = (language: { lang: string; alternates?: Record<string, string> } | null, site: Site | null = null) => ({
    ...(language ? { lang: language.lang, ...(language.alternates ? { alternates: language.alternates } : {}) } : {}),
    t: language && translatorFor ? translatorFor(language.lang) : createTranslator(language?.lang ?? "en", {}),
    ...placeFact(site),
    ...((site?.origin ?? headOrigin) ? { origin: (site?.origin ?? headOrigin)! } : {}),
  });
  const islandsManifest = pathToFileURL(join(process.cwd(), ".borgo/islands.gen.ts")).href;
  const { islands } = (await import(islandsManifest)) as {
    islands: Record<string, import("react").ComponentType<any>>;
  };
  // BORGO_ENGINE=2, and a build made with it (its islands read the scope the server writes): a page that is never
  // hydrated as a whole is rendered as server components, each <Island> a root with an id scope of its own
  if (rendererSwitches().islandScope && typeof (renderPageStream as { scoping?: unknown }).scoping === "function") {
    if (readBuildIslandScope()) {
      islandLayers = { ref: (type) => (type === IslandScope ? "island" : undefined), plain: true };
    } else {
      console.error("borgo: BORGO_ENGINE=2 needs a build made with it (its islands would hydrate under other ids); pages render as without it");
    }
  }
  // ...and the "use client" modules its server components import are boundaries: what the build recorded of them
  // (boundaries.ts). A page's table - which values are its client components - is made the first time the page is
  // rendered, from the modules the page itself imported.
  // By the build and by nothing else: a build made with BORGO_ENGINE=2 wrote the entries of these pages, and the
  // pages have their boundaries whatever renders them - borgo's renderer, or react-dom/server under borgo dev,
  // with BORGO_SSR=react, and for a page that renderer hands back (boundaries-react.ts). A build made without the
  // variable left no index, and nothing below is reached
  const boundaryPages = new Map<string, { entry: string; file: string; preload: string[]; wait?: string; values: () => Promise<unknown[]>; table: () => Promise<WeakMap<object, BoundaryRef>> }>();
  {
    const index = readBoundaryIndex(".borgo");
    if (Object.keys(index).length) {
      const { boundaries } = (await import(pathToFileURL(join(process.cwd(), ".borgo/boundaries.gen.ts")).href)) as { boundaries: Record<string, () => Promise<unknown[]>> };
      for (const [file, one] of Object.entries(index)) {
        const load = boundaries[file];
        if (!load) continue;
        boundaryPages.set(file, {
          entry: `${switches.assetOrigin}/assets/${one.entry}`,
          file: one.entry,
          values: load,
          preload: one.preload.map((name) => `${switches.assetOrigin}/assets/${name}`),
          ...(one.waits && index[WAIT] ? { wait: `${switches.assetOrigin}/assets/${index[WAIT].entry}` } : {}),
          table: onceLoaded(() => load().then(referenceTable)),
        });
      }
    }
  }
  // A client component that did not draw server children it was given: they were sent all the same. Counted for
  // BORGO_SSR_STATS, and under borgo dev said once per component and page - the developer who wrote a gate as a
  // client component reads it at the first request
  const saidUndrawn = new Set<string>();
  const undrawnOn = (file: string) => (component: string) => {
    (renderPageStream as { note?: (key: string, what: string) => void }).note?.(file, "undrawn");
    const key = `${file}\n${component}`;
    if (!dev || saidUndrawn.has(key) || saidUndrawn.size >= 2048) return;
    saidUndrawn.add(key);
    console.error(undrawnNotice(component, file));
  };
  // A page with boundaries that react-dom/server rendered where borgo's renderer was asked for: the same page,
  // whose boundaries the browser renders anew instead of hydrating. Said once per page and reason - not while
  // the renderer loads, which is the first pages of every process - and not under a borgo dev where it is the rule
  const saidHandedBack = new Set<string>();
  const handedBack = (file: string, why: string) => {
    const key = `${file}\n${why}`;
    if ((dev && !islandLayers) || why === "loading" || saidHandedBack.has(key) || saidHandedBack.size >= 2048) return;
    saidHandedBack.add(key);
    console.error(boundariesByReactNotice(file, why));
  };
  // the islands of other frameworks, in a build that has any (adapter-server.ts)
  const adapters = existsSync(join(".borgo", "adapter-islands.json")) ? await (await import("./adapter-server")).loadAdapters(join(process.cwd(), ".borgo")) : null;
  const islandElement = islandServerElement(React, islandLayers ? () => (renderPageStream as unknown as { scoping: () => boolean }).scoping() : () => false, IslandScope);
  let adapterIslands: RenderPageOptions["adapterIslands"];
  let answerIslands: (() => import("./adapter-server").AnswerIslands) | undefined;
  if (rendererSwitches().navigation && Object.keys(islands).length) {
    const { AnswerIslands } = await import("./adapter-server");
    answerIslands = () => new AnswerIslands(adapters?.index ?? null);
  }
  if (adapters) {
    const { adapterServerElement, AnswerIslands, DocumentIslands } = await import("./adapter-server");
    const base = `${switches.assetOrigin}/assets/`;
    adapterIslands = (page) => new DocumentIslands(adapters.index, base, page);
    answerIslands = () => new AnswerIslands(adapters.index);
    registerIslands(
      { ...islands, ...Object.fromEntries(Object.keys(adapters.renders).map((name) => [name, () => null])) },
      adapterServerElement(React, adapters, {
        base,
        failed: (name, error) => {
          console.error(`borgo: the island ${name} failed on the server, and is left to the browser [BORGO_E4162]`, error);
          reportServerError(error, {});
        },
      }, islandElement),
    );
  } else registerIslands(islands, islandElement);
  openApi(React, () => (renderPageStream as unknown as { inClient?: () => boolean }).inClient?.() === true);
  registerCsrf({
    createElement: React.createElement,
    createContext: React.createContext,
    useContext: React.useContext,
    useSyncExternalStore: React.useSyncExternalStore,
    Fragment: React.Fragment,
    preload,
  });
  // resolved once: a build landing under a running server sweeps the files
  // this document names, so a rebuild needs a restart
  const source = await Bun.file("index.html").text();
  const fontHead = fontHeadHtml(readBuildFonts());
  // one shell per site: its feeds and its analytics script in the head, which
  // the shell's own scripts' nonce reaches like every other
  // under borgo dev, beside the mark: which build the page is of, so that it
  // knows what the next one changed. The document around the page is part of it
  if (graph) {
    const around = [source, fontHead, pwaHead ?? "", packaged.headHtml, ...siteEntries.map((entry) => feedHeadBy.get(entry?.id ?? "")!.shell + analyticsTag(entry?.analytics, escapeHtml))];
    graph = { ...graph, entry: new Bun.CryptoHasher("sha256").update(JSON.stringify([graph.entry, ...around])).digest("hex").slice(0, 16) };
  }
  const buildMark = graph ? `;window.__BORGO_BUILD__=${JSON.stringify({ ...graph, moved: [] }).replaceAll("<", "\\u003c")}` : "";
  const shellOf = (entry: SiteEntry | null, devMark = "1", devHead = "") => shellWith(feedHeadBy.get(entry?.id ?? "")!.shell + analyticsTag(entry?.analytics, escapeHtml), "", devMark, devHead);
  // last: what has to come after the stylesheets the shell links
  const shellWith = (head: string, last: string, devMark: string, devHead = "") => {
    const withHead = withFontHead(source, devHead + fontHead + (pwaHead ?? "") + head + packaged.headHtml);
    const withFonts = last ? withHead?.replace("</head>", () => `${last}</head>`) ?? null : withHead;
    return { withFonts, shell: prepareShell(withFonts ?? source, dev, assetNames, switches.assetOrigin, devMark + buildMark, dev ? undefined : readModulePreloads().islands) };
  };
  const first = shellOf(siteEntries[0] ?? null);
  if (first.withFonts === null) {
    console.error(`  ${c.yellow("!")} index.html has no </head>, so the fonts of fonts.ts, the tags of pwa.ts, the feeds of feeds.ts and the analytics of sites.ts are linked from no page ${c.dim(`${g.dot} add <head>...</head> to it`)}`);
  }
  const shell = first.shell;
  const shellsBy = new Map(siteEntries.map((entry, n) => [entry?.id ?? "", n === 0 ? shell : shellOf(entry).shell]));
  // in dev the developer's page carries the session's token, which its dev
  // client hands back with an error it reports (dev-errors.ts): written in
  // the document, where only a page of this origin reads it, and answered by
  // no endpoint. The developer is the caller the go front vouches for;
  // anybody else the dev server answers gets the page without it
  // the bar of the dev tools comes with it, unless a package's panel brought it
  const devBar = dev ? (await import("./dev-panels")).DEV_BAR_TAG : "";
  const devHead = packaged.headHtml.includes(devBar) ? "" : devBar;
  const devShellsBy = dev
    ? new Map(siteEntries.map((entry) => [entry?.id ?? "", shellOf(entry, JSON.stringify(devToken), devHead).shell]))
    : null;
  // The same for a tenant, made the first time one of its requests arrives and
  // kept for the 512 asked for last: tenants are data, and there is no list
  // to make them from at boot
  const tenantWorld = tenantMemory(({ tenant, theme }) => {
    const files = { routes, i18n, sitemap, robots, feeds, llms, redirects, origin: tenant.origin, trailingSlash, site: tenant as Site };
    const head = feedLinks(files);
    const style = tenantStyle(theme, NONCE_SLOT);
    return {
      files: siteFileRoutes(files),
      cards: cardsOf(tenant.origin, true),
      languages: languages ? { ...languages, feeds: head.byLanguage, origin: tenant.origin } : null,
      shell: shellWith(head.shell, style, "1").shell,
      devShell: dev ? shellWith(head.shell, style, JSON.stringify(devToken), devHead).shell : null,
    };
  });
  // a request nobody stated a tenant for is an error here, and never a tenant
  const tenantOf = (req: Request) => {
    const stated = render ? req.headers.get(TENANT_HEADER) : null;
    if (!stated) throw new Error("a request with no tenant reached the render service, in an app that has them: only the go front may ask it");
    return tenantWorld(stated);
  };
  // <Image> on this side writes the same urls the shell does
  setAssetOrigin(switches.assetOrigin);
  // client/'s entries as this build wrote them, and every name a page or a
  // layout asks for among them: a name nothing answers refuses the boot
  const clientEntries = readBuildClientEntries();
  checkRouteScripts([...routes, ...(notFound ? [notFound] : []), ...(serverError ? [serverError] : [])], clientEntries);
  // a viewTransition that is not true or false refuses the boot, naming the file
  checkViewTransitions([...routes, ...(notFound ? [notFound] : [])]);

  // render mode: the public port is the go front's, this process binds
  // loopback and the api is the front's own loopback listener - written as
  // 127.0.0.1, not localhost, because a resolver that prefers ::1 would be
  // refused by a listener bound to the v4 address
  const render = switches.render;
  const port = render ? switches.renderPort : Number(process.env.PORT || 3000);
  // BORGO_HOST, as the go front reads it: the interface the public port is on
  const hostname = render ? "127.0.0.1" : process.env.BORGO_HOST || undefined;
  // BORGO_LINK_DIR: this process listens on a socket in the directory and
  // reaches the api on the other one, by a name fetch sends down it (link.ts)
  const link = render ? switches.link : null;
  if (link) {
    installLink(link);
    // the generated go.ts reads the key where the supervisor of both halves leaves it
    process.env.BORGO_INTERNAL_KEY = switches.internalKey;
    await claimSocket(link.render);
  }
  const api = link
    ? LINK_API_ORIGIN
    : process.env.API_URL || `http://${render ? "127.0.0.1" : "localhost"}:${process.env.API_PORT || 3501}`;
  const apiUrl = `${api}/api`;
  // what every call to the api carries besides the browser's cookies
  const apiDefaults: Record<string, string> = render ? apiHopHeaders(switches.internalKey, bootStamp) : {};

  // dev restarts the api on every .go edit, so a refused connection is routine
  // there; in production it means the api is down, and holding every request
  // piles connections up. This client's own 15 meant a loader spent four
  // seconds on a call that should have failed at once, on every request
  const apiRetries = dev ? 15 : API_RETRIES;
  // form actions buffer. BORGO_MAX_BODY (bytes) raises it,
  // 0 removes it. NOT handed to bun: `maxRequestBodySize: 0` means "no body at
  // all", and a declared body over the socket buffer had its connection dropped
  // with no response, where a 413 borgo writes itself was received in every
  // framing up to 100 MiB (bodyTooLarge in util.ts)
  const maxBody = switches.maxBody;

  // borgo-framework/permissions: which request a question belongs to. Made
  // with the first request that comes after the app imported it, so an app
  // that does not is followed by nothing (permission-scope.ts). A front whose
  // api decides says so on every page, since the app may import it late
  const permission = permissionSlot();
  // borgo dev, where Intarsio draws: react-dom draws each page once more when it has been sent, in a process of its
  // own (second-drawing.ts). The command alone brings it: `dev` is its word, and no NODE_ENV is asked
  const watches: PageDrawings | null = dev && !draws && rendererSwitches().compared ? (await import("./second-drawing")).devDrawings(bootStamp, !switches.reloading) : null;
  const second: SecondDrawings | null = draws?.second ?? watches;
  let askers: RequestStore<PermissionScope> | null = null;
  const asker = () => askers?.here();
  // the scope of each request that has one, for what is handed over with it
  const scopes = new WeakMap<Request, PermissionScope>();
  const scopeOf = (req: Request): PermissionScope =>
    (second?.asks ?? ((scope) => scope))(permissionScope({
      req,
      api,
      headers: { ...apiDefaults, ...forwardedClient(req, render) },
      retries: apiRetries,
      kept: (Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1") || req.headers.get(STRICT_RENDER_HEADER) === "1",
      jars: (set) => jarsAfter(req.headers.get("cookie"), set, pageAddress(req, Boolean(render))),
      warn: (line) => console.error(`  ${c.red(g.err)} ${line}`),
      ...(dev ? { failed: (error: Error) => reportServerError(error, { request: req }) } : {}),
    }));
  // a page whose loader was answered by an api route that asked, in an app
  // that asks in go alone and is followed by nothing here
  const heardAsked = new WeakSet<Request>();
  // the request a card's loader runs on, made for it with nothing of who asked, and the one of the card it is drawn for
  const drawnFor = new WeakMap<Request, Request>();
  // the copy for everybody that is being drawn, in an app that has such pages
  let copies: RequestStore<Request> | null = null;
  const heldSaid = new Set<string>();
  // The client of another page's request, kept in a module, is asked while such
  // a copy is drawn: what it answers is that visitor's, so nobody keeps the copy
  const askedBy = (own: Request, call: string) => {
    const copy = copies?.here();
    if (!copy || copy === (drawnFor.get(own) ?? own)) return;
    heardAsked.add(copy);
    const at = new URL(copy.url).pathname;
    if (heldSaid.has(at) || heldSaid.size > 2_048) return;
    heldSaid.add(at);
    console.error(`borgo: ${at} asked ${call} with the client of another page, which answers as that one's visitor, so its copy is not kept: call useApi() in the component that asks, or take api from the context of the loader [BORGO_E4217]`);
  };
  const asOneRequest = (answersAny: (req: Request) => Promise<Response>) => (req: Request): Promise<Response> => {
    // (React is followed from the first copy on: one resumed by another visitor's request would else be drawn as that one)
    const shared = render && req.headers.get(SHARED_RENDER_HEADER) === "1";
    if (!copies && shared) contexts.follow();
    const answers = shared ? (req: Request) => (copies ??= new RequestStore<Request>()).run(req, answersAny, req) : answersAny;
    if (!askers && (permission.used || (render && req.headers.has(PAGE_HEADER)))) {
      askers = new RequestStore<PermissionScope>();
      contexts.follow(true);
      permission.current = () => keeping?.permissions() ?? asker();
      permission.lost = lost;
    }
    if (!askers) return answers(req);
    const scope = scopeOf(req);
    scopes.set(req, scope);
    return askers.run(scope, answers, req).then((res) => {
      // (a React nobody can be told apart on, found out late: here() says nothing, and no cache may take that for "nobody asked")
      if (drawnByReact.broken) {
        scope.heard();
        scope.seal(res);
      }
      return res;
    });
  };

  // can, canEach and denied as they are handed over. An app that declares no
  // permission and imports none has no scope: one is made by the first
  // question, and Go says that nobody decides
  const permissionsFor = (req: Request) => {
    // (the request's own or none: who runs here may be another visitor, whose yes would be the answer)
    let scope = scopes.get(req);
    return permissionsOf((asked) => {
      const running = asker();
      const route = routing?.here();
      const run = keeping?.questioned(asked);
      // asked by another request than the one it is about: that one's answer may be made of it
      if (running && running !== scope) running.heard();
      if (route && route !== req) heardAsked.add(route);
      const its = (scope ??= (heardAsked.add(drawnFor.get(req) ?? req), scopeOf(req)));
      return run ? { ...its, ask: (action, resources) => run(() => its.ask(action, resources)) } : its;
    });
  };
  // the request of a route of api/*.ts, which no page's store holds
  let routing: RequestStore<Request> | null = null;

  // the routes of api/*.ts, in an app that has them: one address, which only
  // the front knows the key of, ahead of everything a page has (route-serve.ts)
  const tsRoutes = join(process.cwd(), ".borgo/ts-routes.gen.ts");
  let withRoutes = (page: (req: Request) => Promise<Response>) => page;
  if (render && existsSync(tsRoutes)) {
    const { ROUTE_PATH, routeServer } = await import("./route-serve");
    const { routes: declared } = (await import(pathToFileURL(tsRoutes).href)) as { routes: [string, unknown, import("./rules").Rules?][] };
    const serve = routeServer(declared, { dev, permissionsFor, ...(tenanted ? { tenantOf: (req: Request) => tenantOf(req).tenant as import("./tenants").Tenant } : {}) });
    withRoutes = (page) => (req) => {
      const url = new URL(req.url);
      if (url.pathname !== ROUTE_PATH) return page(req);
      if (internalKeyRejects(req, switches.internalKey)) return Promise.resolve(new Response("forbidden", { status: 403 }));
      routing ??= new RequestStore<Request>();
      return routing.run(req, serve, req, url).then((res) => {
        // for an answer Go has not heard the question of: another request's, or one of borgo export
        if (heardAsked.has(req)) res.headers.set(PRIVATE_RENDER_HEADER, "1");
        return res;
      });
    };
  }

  // the browser's cookies go to go, so handlers see the session during ssr
  // and actions; set-cookie headers coming back are forwarded to the browser
  const clientFor = (req: Request, onSetCookie?: (cookies: string[]) => void, told?: (call: string, res: Response) => void) => {
    // the request's own: the client may be made by its first question, which another visitor's page may run
    const scope = scopes.get(req);
    // the copy everybody is served, in an app with live components: go says what its handlers read
    const watched = keeping?.watches && Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1";
    const heard = scope
      ? (cookies: string[]) => {
          scope.changed(cookies);
          onSetCookie?.(cookies);
        }
      : onSetCookie;
    const answered = (method: string, res: Response) => {
      if (watched || told) {
        const call = `${method} ${new URL(res.url || api).pathname}`;
        if (watched) keeping!.heard(req, call, res);
        told?.(call, res);
      }
      if (res.headers.has(PRIVATE_RENDER_HEADER)) {
        scope?.heard();
        heardAsked.add(drawnFor.get(req) ?? req);
        if (req.headers.get(STRICT_RENDER_HEADER) === "1") console.error(`  ${c.red(g.err)} ${new URL(req.url).pathname}: ${method} ${new URL(res.url || api).pathname}, which it calls, asks for a permission`);
      }
    };
    const client = requestApiClient(api, { ...apiDefaults, ...forwardedClient(req, render), ...(watched ? keeping!.asFill : {}) }, req.headers.get("cookie"), heard, apiRetries, answered, {
      // (read where an answer set a cookie, which few do)
      get page() {
        return pageAddress(req, Boolean(render));
      },
      // counted as it leaves and again when it is over: one that was given up
      // on may have been carried out
      sent: (method, url) => (askedBy(req, `${method} ${url.pathname}`), !scope || method === "GET" || method === "HEAD" ? undefined : scope.sending()),
    });
    const visit = visitOf.get(req);
    if (!visit) return client;
    return ((route: string, options?: object) => {
      visit.begun();
      return (client as (route: string, options?: object) => Promise<unknown>)(route, options).finally(() => visit.ended());
    }) as typeof client;
  };
  // ...and the one a page's components ask with, which is its loader's (useApi, api-context.ts)
  const apis = pageApis(clientFor, second?.thrownAway === true, (line) => console.error(line));
  const { apiFor } = apis;
  // What a client that hangs up leaves running has a bound (visits.ts), where a
  // front counts the requests and names the client. Not the copy everybody is
  // served, which the front counts to its end
  const most = render ? (envInt("BORGO_MAX_RENDERS", process.env.BORGO_MAX_RENDERS, "64") ?? 64) : 0;
  const visits = most ? new Visits(most, goDuration(process.env.BORGO_RENDER_TIMEOUT) ?? undefined) : null;
  const visitOf = new WeakMap<Request, Visit>();
  const clientOf = (req: Request) => (visits && req.headers.get(SHARED_RENDER_HEADER) !== "1" && req.headers.get(CLIENT_HEADER)) || null;

  // the app's own Response: its body may be a stream that asks as it runs
  const appResponse = () => asker()?.late();
  const ofTheApp = <T,>(answer: T): T => {
    if (answer instanceof Response) appResponse();
    return answer;
  };
  // the shared renders whose loaders read the session, and the pages it was said of
  const sessionInCopy = new WeakSet<Request>();
  const sessionSaid = new Set<string>();
  const partOf = (own: Request, req: Request) => {
    const visit = visitOf.get(req);
    if (visit) visitOf.set(own, visit);
    const scope = scopes.get(req);
    if (scope) scopes.set(own, scope);
  };
  const loaders = routeLoaders({
    apiUrl,
    serverError,
    apiFor,
    sessionFor: (req) => sessionFrom(req, render),
    localsFor: (req) => localsFrom(req, render),
    languageFor: languages ? (req, route) => pageLanguage(languages, req, route, render) : undefined,
    translatorFor,
    countryFor: (req) => countryFrom(req, render),
    themeFor,
    siteFor,
    sharedRender: (req) => Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1",
    verdictFirst: (req, route) => verdictFirst(req, route),
    sharedRead: (req) => (keeping?.watches ? (what) => keeping.read(req, what) : null),
    sharedSession: (req) => void sessionInCopy.add(req),
    told: (req) => navigation?.told(req) ?? req,
    partOf,
    permissionsFor,
    warn: (line) => console.error(`  ${c.red(g.err)} ${line}`),
  });

  const runLoader: typeof loaders.runLoader = async (req, route, params, onSetCookie) => ofTheApp(await loaders.runLoader(req, route, params, apis.loads(req, onSetCookie)));
  const runGuards: typeof loaders.runGuards = async (...asked) => ofTheApp(await loaders.runGuards(...asked));

  // defaults and env switches are documented on createSecurity; resolveSwitches
  // owns WHEN they are read, before this function could bind anything
  const security = switches.security;
  const secure = (res: Response) => (security ? security.apply(res) : res);
  // borgo dev's error page is a document with a style and a script of its
  // own. Under borgo's dev policy they are allowed as they are; under a
  // policy of the app's own that asks for a nonce (BORGO_CSP with {nonce})
  // they carry one, and the answer names it - kept by the request, since the
  // page is made where the error is caught and the header is set where the
  // answer leaves
  const overlayNonces = new WeakMap<Request, string>();
  //
  // The whole of it - the lines of the source, the causes, the text for an
  // agent, the session's token - is for the developer: a caller the go front
  // says is this machine, asking by a loopback name. Anybody else the dev
  // server answers (a phone on the network when BORGO_HOST is wide, a name
  // pointed at this machine) is told that the page failed, and its message
  const devOverlay = (error: unknown, request?: Request): string => {
    const nonce = request && security?.needsNonce ? crypto.randomUUID().replaceAll("-", "") : "";
    if (nonce) overlayNonces.set(request!, nonce);
    return overlayHtml(error, request, undefined, nonce, request !== undefined && devAudience(request, render));
  };

  // csrf: one double-submit token, a cookie on rendered pages, echoed in a
  // hidden field by a page form action and in X-CSRF-Token by a proxied /api/*
  // call; a cross-site post can read neither. on by default, under borgo dev
  // too since 2.0; BORGO_CSRF decides either way
  const csrfEnforced = switches.csrfEnforced;
  // from the resolved set, not read at its one use below the listen: refusing
  // a value it cannot read has to happen before a port is bound
  const reloading = switches.reloading;
  // Secure is added when the front says it serves TLS itself (below, at the key check)
  let csrfCookieAttrs = switches.csrfCookieAttrs;

  // resolved once: a per-request process.cwd() is a syscall on every html
  // response, and the root cannot change under a running server
  const pathNeedles = localPathNeedles(process.cwd());
  // production only: a dev build rebuilds chunks behind the document, and
  // records no graph. One list per page, joined once
  const preloadRecord = dev ? null : readModulePreloads();
  const preloadsByFile = new Map<string, readonly string[]>();
  const modulePreloads = (route: Route): readonly string[] => {
    if (!preloadRecord) return [];
    let hrefs = preloadsByFile.get(route.file);
    if (!hrefs) {
      // hydrate = "visible" fetches its chunk when the page scrolls in, and
      // a preload would fetch it at once: the entry's only
      const own = route.module.hydrate === "visible" ? [] : (preloadRecord.pages[route.file] ?? []);
      hrefs = [...new Set([...preloadRecord.entry, ...own])].map((name) => `${switches.assetOrigin}/assets/${name}`);
      preloadsByFile.set(route.file, hrefs);
    }
    return hrefs;
  };
  // said once per page: a leak is a defect the operator fixes, and a line per visitor buries it
  const namedLeak = new Set<string>();
  const noteLeak = (where: string, how: string) => {
    if (namedLeak.has(where)) return;
    namedLeak.add(where);
    console.error(
      `  ${c.red(g.err)} ${where} ${how} the path of this machine ` +
        `${c.dim(`${g.dot} redacted before it was sent ${g.dot} borgo serves public/: put the file there and name it absolutely`)}`,
    );
  };
  const rendered = (file: string) => () => noteLeak(`pages/${file}`, "rendered into its document");

  const tenantSecure = (req: Request) => !dev && !process.env.SESSION_SECURE && tenantOf(req).tenant.origin.startsWith("https://");
  const shellOfRequest = (req: Request, site: string) => (devShellsBy && devCaller(req, render) ? devShellsBy.get(site) : undefined) ?? shellsBy.get(site) ?? shell;
  const renderOptions: RenderPageOptions = {
    dev,
    page: apis,
    shell,
    modulePreloads,
    security,
    csrfCookieAttrs,
    runLoader,
    compose: composeElement,
    i18n: i18nFor,
    ...(tenanted
      ? {
          site: siteFor,
          tenantStamp: (req: Request) => tenantOf(req).stamp,
          tenantSecure,
          shellFor: (req: Request) => {
            const one = tenantOf(req);
            return (one.devShell && devCaller(req, render) ? one.devShell : null) ?? one.shell;
          },
        }
      : sites ? { site: siteFor, shellFor: (req: Request) => shellOfRequest(req, siteKey(req)) } : { origin: headOrigin, ...(devShellsBy ? { shellFor: (req: Request) => shellOfRequest(req, "") } : {}) }),
    // the build's files under /assets/, on this origin or on
    // BORGO_ASSET_ORIGIN's (switches.assetOrigin is "" unset and in dev), as
    // the shell's own entries are; a chunk an entry imports is named from
    // /assets/ and resolves against the entry's own origin
    entryTags: (route, nonceAttr, preloaded) =>
      clientEntryTags(routeScripts(route), clientEntries, nonceAttr, `${switches.assetOrigin}/assets/`, preloaded),
    ...(adapterIslands ? { adapterIslands } : {}),
    ...(themeFor ? { theme: themeFor } : {}),
    ...(themeSettings?.axes ? { axes: (req: Request) => lookFromCookie(req.headers.get("cookie")).axes } : {}),
    ...(headScript ? { themeScript: headScript } : {}),
    // BORGO_VITALS: one script text for the life of the process
    ...(switches.vitals ? { vitals: vitalsScript(switches.vitals.sample) } : {}),
    ...(cards.any
      ? {
          cardHead: (req: Request, route: Route, head: Head, props: Record<string, unknown>, language: I18nPayload | null, params: RouteParamValues) =>
            cardsFor(req).head(route, new URL(req.url).pathname, head, props, cardContext(language, siteFor(req)), params),
        }
      : {}),
    // replaced per render below, the only place the page being rendered is known
    renderToStream: (element, init) =>
      renderHydratedStream(element, init) as unknown as Promise<AsyncIterable<Uint8Array>>,
  };
  // borgo-framework/keep, in an app that imports it: every page is loaded by
  // now, and what the app keeps is declared (keep-server.ts)
  const keepSlot = (globalThis as Record<symbol, unknown>)[Symbol.for("borgo.keep")] as import("./keep").KeepSlot | undefined;
  // which build this process drew a kept page with, and draws its parts with
  const builtAs = keepSlot ? readBuildWord() : "";
  if (keepSlot || permission.used) {
    contexts.follow(true);
    const why = await contexts.ready();
    if (why) throw new Error(`borgo: ${why}`);
  }
  // (or cache() has asked for it)
  if (drawnByReact.home) {
    const { copiesSaid, reactCopies } = await import("./react-copies");
    const copies = reactCopies(process.cwd());
    if (copies.length) console.error(`borgo: ${copiesSaid(copies)}. Install one react for all (borgo doctor) [BORGO_E4213]`);
  }
  const keeping: import("./keep-server").KeepServer | null = keepSlot
    ? (await import("./keep-server")).keepServer(keepSlot, {
        asked: rendererSwitches().islandScopeBuild,
        React,
        renderToReadableStream,
        dev,
        renderer: renderPageStream as never,
        layers: () => islandLayers,
        tenantOf: tenanted ? tenantOf : null,
        siteId: sites ? (req) => (render && !pinned ? sites.get(req.headers.get(SITE_HEADER) ?? "")?.id : siteEntryFrom(req)?.id) : null,
        siteFor,
        languages,
        look: themeFor ? (req) => ({ theme: themeFor(req), axes: lookFromCookie(req.headers.get("cookie")).axes }) : null,
        render,
        api,
        apiDefaults,
        retries: apiRetries,
        apiFor,
        pageApi: apis.of,
        again: () => second?.thrownAway === true,
        permissionsFor,
        origin: headOrigin,
        report: (error, req) => reportServerError(error, { request: req }),
        build: builtAs,
      })
    : null;
  // borgo dev's page inspector (dev-inspect.ts): what a build would keep of a
  // page is asked of the table the front reads, one page at a time
  type Inspectable = import("./dev-inspect").InspectedRoute & { source: Route };
  if (dev) contexts.follow();
  const inspector = dev
    ? (await import("./dev-inspect")).createInspector({
        api,
        policyFor: (inspected, why) => {
          const { source } = inspected as Inspectable;
          const [entry] = source === notFound ? (kept404 ? [kept404] : []) : policyOf([source], why);
          return entry && entry.seconds !== null ? { ...entry, seconds: entry.seconds } : null;
        },
      })
    : null;
  const inspected = (route: Route): Inspectable => ({
    pattern: route.pattern,
    file: route.file,
    layouts: layoutFiles?.[route.file] ?? [],
    module: route.module,
    ...(boundaryPages.has(route.file) ? { boundaries: true } : {}),
    source: route,
  });
  const renderPage = (
    req: Request,
    route: Route,
    params: RouteParamValues,
    status: number,
    extraProps?: Record<string, unknown>,
    extraCookies: string[] = [],
    shared = false,
    // set when react's streaming onError fires: the caller that stores
    // shared copies must know the 200 it drained completed as a fallback
    failed?: { errored: boolean },
  ) => {
    inspector?.rendering(inspected(route));
    // the boundaries of this document, in the order the renderer met them, after the token its markers carry:
    // the n-th is <!--~b<n>.<token>-->, from 1
    // only such a page has a component that can ask: the import is refused in
    // what hydrates (BORGO_E4157)
    const scope = scopes.get(req);
    if (route.module.hydrate === false) scope?.late();
    const bounded = route.module.hydrate === false ? boundaryPages.get(route.file) : undefined;
    let owner = keeping?.page(route);
    const records: (string | BoundaryRecord | 0)[] = [];
    const said: string[] = [];
    return renderDocument(
      req,
      route,
      params,
      status,
      {
        ...renderOptions,
        ...(second ? { runLoader: second.loads(runLoader) } : {}),
        sharedRender: shared,
        // (a page with a script of its own in client/ is loaded whole, and so is every page after it)
        ...(navigation && entriesStay(routeScripts(route), clientEntries) ? { nav: () => navigation.forTab(req, route), ...(navigation.runtime ? { navEntry: `${switches.assetOrigin}/assets/${navigation.runtime}` } : {}) } : {}),
        // (a number alone is the place of a Suspense or a StrictMode of the server's: a page that drew no client
        // component is sent no script and no entry)
        // (nor is one whose only record is the one that says where the page stands)
        ...(bounded ? { compose: (r: Route, p: Record<string, unknown>) => composeElement(r, p, r.module.hydrate === false, r.module.hydrate === false ? navigation?.placed : undefined), boundaries: () => (records.some((record) => Array.isArray(record) && !isPageHolder(record)) ? { records, entry: bounded.entry, preload: bounded.preload, wait: bounded.wait, said, kept: shared || req.headers.get(STRICT_RENDER_HEADER) === "1" } : null) } : {}),
        onError: (error: unknown) => {
          if (isHangUp(req, error)) return;
          scope?.broke(error);
          // that one is in the log already, with its reason
          const leftOut = isLeftOut(error, req);
          if (!isUndecided(error) && !leftOut) (renderOptions.onError ?? console.error)(error);
          if (!failed) return;
          failed.errored = true;
          if (!leftOut) reportServerError(error, { request: req });
        },
        ...(shared && keeping?.watches && route.module.hydrate === false ? { ending: keeping.ending } : {}),
        renderToStream: async (element, init) => {
          // (never of an action's answer, nor of a copy somebody keeps)
          const compares = req.method === "GET" && !shared ? second : null;
          // (a development server's, that compares: it looks the page up in the whole table)
          const drawnTwice = (): Omit<SecondPage, "hydrated" | "ours" | "react"> => ({ file: `pages/${route.file}`, at: route === notFound ? "404" : route === serverError ? "500" : routes.indexOf(route), params, status, ...(extraProps ? { extra: extraProps } : {}), req, scope: () => scopes.get(req) });
          // a page that is never hydrated, with BORGO_ENGINE=2: server components, its islands roots of their own
          // (noClient: nothing in the browser could render a part the renderer refuses after the shell)
          if (route.module.hydrate === false) {
            element = apis.around(withPermissions(element, permissionsFor(req)), req);
            let layers: Record<string, unknown> | undefined = islandLayers;
            let handBack: ((why: string) => ReactBoundaries) | undefined;
            let unsaid: ((into: BoundaryRecord[]) => ReturnType<typeof boundaryLayers>) | undefined;
            const given = init;
            if (bounded) {
              // (a development server says, as the page is written, what a parser will move: in the terminal,
              // and in the document's last script for the browser's half to show - nesting.ts)
              said.length = 0;
              const nest = dev
                ? (message: string) => {
                    // (a line of the terminal, and one message: what a tag's name holds is the page's data until
                    // the renderer has refused it - no control character, and no more than a line's length)
                    message = message.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?").slice(0, 400);
                    said.push(`pages/${route.file}: ${message}`);
                    console.error(`  ${c.red(g.err)} pages/${route.file}: ${message}`);
                  }
                : undefined;
              // a client component of this page's table, met in the server layer: recorded with what crosses, and
              // rendered with what the browser will read back. Anything else is a server component
              const table = await bounded.table();
              owner = keeping?.page(route, table);
              // (each call starts the records over: what a render that was given up had recorded is not sent)
              // (elements: a server child crosses as an element the client component can read - count, map, clone,
              // its type, key and props - and not as one opaque slot; the page's entry is built to make them)
              const made = () => boundaryLayers(table, records, { undrawn: undrawnOn(route.file), page: { fallback: route.module.ErrorBoundary }, nest }, { React, why: dev });
              // (of a drawing that is thrown away: what it records is sent to nobody, and what it would say was said)
              unsaid = (into) => boundaryLayers(table, into, { page: { fallback: route.module.ErrorBoundary } }, { React, why: dev });
              // ...and when the page is react-dom/server's - the renderer is loading, off, or does not take the
              // page - the same records and the same markers, from the tree itself
              const apart = async (part: unknown, identifierPrefix: string) => {
                // (progressiveChunkSize: never in two parts, however long - nothing in a template runs what puts
                // the second in its place)
                const stream = await renderToReadableStream(part as React.ReactNode, { ...init, noClient: true, progressiveChunkSize: Infinity, identifierPrefix, bootstrapScripts: undefined, bootstrapModules: undefined, bootstrapScriptContent: undefined } as typeof init);
                await stream.allReady;
                return new Response(stream).text();
              };
              // (<Island> as the app's own modules have it: the same module, which is how its registry is one)
              const { Island } = await import("./index");
              handBack = (why) => {
                handedBack(route.file, why);
                return reactBoundaries(React, element, made(), records, apart, (type) => type === Island);
              };
              if (!layers) {
                // no renderer of borgo's for server pages in this process (borgo dev, BORGO_SSR=react, a start
                // without BORGO_ENGINE=2 of a build made with it)
                const page = handBack("BORGO_SSR=react");
                return pageStream(page.body(await renderToReadableStream(page.element as React.ReactNode, { ...init, noClient: true, identifierPrefix: "b" } as typeof init)), pathNeedles, rendered(route.file));
              }
              // the first pages of a process are react-dom/server's while the renderer loads; a page with
              // boundaries waits for it instead, once: it would be the same page, but with boundaries the browser
              // renders anew, and a copy of it may be kept for long (page cache, export)
              await (renderPageStream as unknown as { state: () => Promise<unknown> }).state();
              layers = { ...layers, ...made() };
            }
            // (the copy that is cut into pieces is read whole before any of it is sent: what waits in it may be waited for)
            init = { ...init, noClient: true, ...(shared && keeping?.watches ? { complete: true } : {}), ...(owner ? { owner } : {}), ...(layers ? { layers } : {}), ...(handBack ? { handBack } : {}) } as typeof init;
            const draw = () => renderPageStream(element, init, route.file);
            if (!compares) return pageStream((await draw()) as never, pathNeedles, rendered(route.file));
            const { Island } = await import("./index");
            return pageStream((await compares.page(
              {
                ...drawnTwice(),
                hydrated: false,
                ours: () => drawnWhole(renderPageStream, element, { ...init, ...(layers ? { layers: { ...layers, ...unsaid?.([]) } } : {}) }),
                react: async (signal) => {
                  const into: BoundaryRecord[] = [];
                  const again = { ...given, noClient: true, signal, onError: () => {}, progressiveChunkSize: Infinity };
                  const whole = async (part: unknown, identifierPrefix?: string) => {
                    const stream = await renderToReadableStream(part as React.ReactNode, { ...again, ...(identifierPrefix === undefined ? {} : { identifierPrefix }) } as typeof init);
                    return await stream.allReady, stream;
                  };
                  if (!unsaid) return new Response(await whole(element)).text();
                  const page = reactBoundaries(React, element, unsaid(into), into, async (part, prefix) => new Response(await whole(part, prefix)).text(), (type) => type === Island);
                  return new Response(page.body((await whole(page.element, "b")) as never) as never).text();
                },
              },
              draw as never,
            )) as never, pathNeedles, rendered(route.file));
          }
          const draw = () => renderHydratedStream(element, init, route.file);
          if (!compares) return pageStream(await draw(), pathNeedles, rendered(route.file));
          return pageStream((await compares.page(
            {
              ...drawnTwice(),
              hydrated: true,
              ours: () => drawnWhole(renderPageStream, element, init),
              react: async (signal) => {
                const stream = await renderToReadableStream(element, { ...init, signal, onError: () => {}, progressiveChunkSize: Infinity } as typeof init);
                return await stream.allReady, new Response(stream).text();
              },
            },
            draw as never,
          )) as never, pathNeedles, rendered(route.file));
        },
        redactText: (text) => redactLocalPathText(text, pathNeedles, rendered(route.file)),
      },
      extraProps,
      extraCookies,
    );
  };

  // BORGO_NAVIGATION=1, and a build made with it: the third door of a server page, beside its document and its props
  const navigation = rendererSwitches().navigation && "loaded" in renderPageStream
    ? (await import("./navigation-server")).openNavigation(".borgo", "public/assets", {
        React,
        engine: (renderPageStream as unknown as { loaded: () => Promise<unknown> }).loaded,
        runLoader,
        permitted: (req, element) => apis.around(withPermissions(element, permissionsFor(req)), req),
        page: apis,
        ...(keeping ? { keeping } : {}),
        ...(answerIslands ? { adapterIslands: answerIslands } : {}),
        parts: (req, route, props, params, status, held) => pageParts(req, route, params, status, props, renderOptions, held),
        around: (req, route, params) => pageAround(req, route, params, renderOptions).around,
        verdictFirst: (req, route) => verdictFirst(req, route),
        layoutsOf: (route) => layoutFiles?.[route.file] ?? [],
        slotsOf: (route) => slotFiles?.[route.file] ?? [],
        components: boundaryPages,
        Boundary: RouteBoundary,
        Place: (await import("./navigation-place")).Place,
        entries: clientEntries,
        redact: (route) => (text) => redactLocalPathText(text, pathNeedles, () => noteLeak(`pages/${route.file}`, "rendered into its answer to a navigation")),
        onError: (req, error) => {
          if (isHangUp(req, error)) return;
          scopes.get(req)?.broke(error);
          if (!isUndecided(error)) (renderOptions.onError ?? console.error)(error);
        },
        ...(tenanted ? { stampFor: (req: Request) => tenantOf(req).stamp } : {}),
        slotFailure: slotFailureOf,
      })
    : null;
  if (rendererSwitches().navigation && !navigation) console.error("borgo: BORGO_NAVIGATION=1 needs a build made with it; going from one server page to another loads a document, as without it");

  if (draws) {
    await (renderPageStream as unknown as { state: () => Promise<unknown> }).state();
    draws.begin(async ({ at, file, params, status, extra, request }) => {
      const route = at === "404" ? notFound : at === "500" ? serverError : routes[at];
      if (!route || `pages/${route.file}` !== file) throw new Error("the app was built again");
      const res = await (keeping?.around ?? ((page) => page))(asOneRequest((req) => renderPage(req, route, params as RouteParamValues, status, extra)))(new Request(request.url, request));
      await res.body?.cancel();
    });
    return undefined as never;
  }

  // production only, like the asset index: dev rebuilds under stable names
  // and a cached page would fight the reload the dev channel just asked for.
  // pages opt in with `export const revalidate`; everything else cannot tell
  // this exists. the build id keying the persisted copies is the hashed
  // output inventory: a new build writes new names, and every copy the old
  // one rendered is swept at boot rather than served against a new tree
  // the page policies the front reads once per boot of this process: which
  // pages it may share, for how long, under which tags. An invalid opt-in is
  // named here, once, in the process that imports the page module
  // under localePrefix "never" a page is in the language of its request: one
  // copy for everybody would be one language for everybody
  // which page an address is: the table read once, not walked per request
  const matchPage = compileRoutes(routes);
  const perRequest = i18n?.localePrefix === "never" ? new Set<unknown>(routes) : null;
  // with theme.ts every page is kept in one copy per theme, and per language
  // when it has several: the front is told which entries are pages, and the
  // default a copy without a cookie is in
  const policyOf = (of: Parameters<typeof isrPolicyTable>[0], warn: (line: string) => void) =>
    isrPolicyTable(
      of,
      warn,
      (pattern) => pageMw?.guardsRoute(pattern) ?? false,
      (route) =>
        perRequest?.has(route) && !(Array.isArray(route.module.languages) && route.module.languages.length)
          ? `i18n.ts chooses the language per request (localePrefix: "never") and the page keeps one copy for every language - export const languages = i18n.languages, to keep one per language`
          : null,
    );
  const policyTable = themedPolicies(
    policyOf(policyRoutes(routes, [...siteFiles.policies, ...cards.policies]), (line) => console.error(`  ${c.red(g.err)} ${line}`)),
    new Set(routes.map((r) => r.pattern)),
    themeSettings?.default ?? null,
  );
  // pages/_404.tsx that exports revalidate: its answer is kept by the front,
  // one copy per site, language and theme, for every address no route answers
  const kept404 = notFoundPolicy(notFound?.module as never, themeSettings?.default ?? null, (line) => console.error(`  ${c.red(g.err)} ${line}`), Boolean(pageMw), notFound ? routeGuards(notFound).length > 0 : false);
  if (kept404) policyTable.push(kept404);
  // Pages whose guards are asked for each visitor, ahead of the copy that is
  // kept: that copy is drawn without them, for whoever they let in
  const keptBehind = new Set(policyTable.filter((entry) => entry.guarded).map((entry) => entry.pattern));
  const verdictFirst = (req: Request, route: Route): boolean =>
    keptBehind.size > 0 && Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1" && keptBehind.has(route.pattern) && [null, navigation ? "nav" : null].includes(new URL(req.url).searchParams.get("__borgo"));
  // (middleware.ts would decide of nobody: it is asked with the parts, for who asks)
  const copyBehind = (req: Request, url: URL): boolean => {
    const page = keptBehind.size > 0 ? matchPage(url.pathname) : null;
    return page !== null && verdictFirst(req, page.route);
  };
  // site:<id> is every shared answer's tag in an app with sites.ts: a page's
  // own of that shape would be dropped with a site it is not of. A page that
  // is not cached has no copy to drop, and may have a tags of its own
  const borrowed = sites ? borrowsTag(policyTable, SITE_TAG_PREFIX) : undefined;
  if (borrowed) throw new Error(`borgo: ${borrowed.pattern} declares a tag that starts with ${SITE_TAG_PREFIX} - those are borgo's, one per site of sites.ts; name it another way`);
  // what the front decides a request's language with, under "never"
  const languageRules =
    i18n?.localePrefix === "never" ? { languages: i18n.languages, defaultLanguage: i18n.defaultLanguage, cookie: i18n.cookie } : undefined;

  // hashed build outputs cache forever, compressible types are served from the
  // .gz/.br siblings `borgo build` emitted; dev has no siblings and serves
  // identity. which names the build hashed is read once and handed to both
  // serving paths, so one url cannot be pinned by one and revalidated by the
  // other; read in dev too, where an unseen chunk name simply revalidates
  const buildOutputs = readBuildOutputs();
  // not behind the go front, which is the only place this process runs:
  // public/ is the front's alone and it builds an index of its own
  // (static.go), so the walk of public/ here - a stat and a content type per
  // file, at every boot - filled a map whose one reader is the branch of
  // handle that render mode never enters
  const assetIndex: Map<string, AssetInfo> =
    dev || render ? new Map() : buildAssetIndex("public", undefined, buildOutputs);

  const sendJson = (req: Request, value: unknown, init?: ResponseInit) => {
    const clean = redactJsonValue(value, pathNeedles, () =>
      noteLeak(new URL(req.url).pathname, "answered with json carrying"),
    );
    return dev ? Response.json(clean, init) : jsonResponse(req, clean, init);
  };

  const actionOptions: ActionOptions = {
    dev,
    apiUrl,
    serverError,
    csrfRejects: (req) => csrfRejects(req, { enforced: csrfEnforced, hostOnly: tenanted && (csrfCookieAttrs.includes("Secure") || tenantSecure(req)) }),
    maxBody,
    apiFor,
    partOf,
    permissionsFor,
    sessionFor: (req) => sessionFrom(req, render),
    localsFor: (req) => localsFrom(req, render),
    languageFor: languages ? (req, route) => pageLanguage(languages, req, route, render) : undefined,
    translatorFor,
    countryFor: (req) => countryFrom(req, render),
    siteFor,
    runLoader,
    runGuards,
    renderPage,
    sendJson,
    renderOverlay: devOverlay,
    onAppResponse: appResponse,
    build: dev ? undefined : assetNames["client.js"],
  };
  // with tenants the build a tab compares its own with says the tenant too: a
  // tab of a domain that is another customer's now, or of a tenant whose
  // configuration changed, loads its next page whole
  if (tenanted) actionOptions.buildFor = (req) => `${assetNames["client.js"] ?? "client.js"}#${tenantOf(req).stamp}`;
  const propsOptions: PropsOptions = { runLoader, sendJson, build: actionOptions.build, ...(actionOptions.buildFor ? { buildFor: actionOptions.buildFor } : {}), i18n: i18nFor };

  // the api is the go front's, in its own process: what reaches this one is
  // a page, a page's props, an action, an asset it still owns, or the dev
  // channel. /api arriving here at all would be the front forwarding what it
  // answers itself
  // what middleware.ts added with next({ headers }), applied in fetch to
  // whatever the page's door answered
  const middlewareHeaders = new WeakMap<Request, Record<string, string>>();

  async function handle(req: Request, url: URL): Promise<Response> {
    // the door of a navigation by data, where the request is for it (navigation-server.ts)
    const nav = navigation?.asked(url) ? navigation : null;
    const unasked = nav?.refused(req);
    if (unasked) return unasked;
    // decoded form, so files with spaces or unicode resolve and traversal is
    // checked on what will be opened; on windows also ntfs alternate streams
    // (file.css::$DATA) and reserved characters, which alias a file under names
    // the path checks never saw. get/head only: a public/ file must not shadow a post
    // behind the go front, public/ is the front's alone: it judged the path
    // already - hidden files, windows aliases, symlinks out of public/ - and
    // a file it refused, served from here, was served anyway (/ENV~1.LOC was
    // public/.env.local, found by hunt 3)
    let probeLate: string | null = null;
    if (!render && (req.method === "GET" || req.method === "HEAD")) {
      const assetPath = safeDecode(url.pathname);
      if (
        assetPath !== "/" &&
        !assetPath.includes("..") &&
        !assetPath.includes("\\") &&
        !assetPath.includes("\0") &&
        !inHiddenDirectory(assetPath) &&
        (process.platform !== "win32" || !/[:*?"<>|]/.test(assetPath))
      ) {
        const indexed = findAsset(assetIndex, assetPath);
        if (indexed) return serveIndexed(req, indexed);
        // a path with an extension is a file's name and keeps the probe here,
        // so /tasks/readme.txt beats the dynamic route it sits under - but an
        // extension-less path is almost always a page, and the disk stat it
        // paid on EVERY page request was 4.6% of the ssr profile. those probe
        // only after the router comes up empty, which also means a route now
        // beats an extension-less file of the same name (decided 9/9: the
        // shadowing was an operator mistake wearing a feature's clothes)
        if (/\.[^/]+$/.test(assetPath)) {
          const path = "public" + assetPath;
          const asset = Bun.file(path);
          if (await asset.exists()) {
            return serveAsset(req, path, asset, { dev, outputs: buildOutputs });
          }
        } else {
          probeLate = assetPath;
        }
      }
    }

    // middleware.ts, in front of all three doors a page has - the action
    // below, the props a client navigation fetches, the document - and of the
    // shared render the go front's cache asks for. A guard on two doors of
    // three is not a guard
    // theme.ts's form post, for a page without javascript: ahead of
    // middleware.ts and the pages, since it is neither, and it only sets a cookie.
    // Every method: the door answers 405 to what is no post, as docs/theme.md
    // says - asked for a POST alone, a GET went on to the router, and a [slug]
    // page drew itself for the slug "_theme"
    if (themeSettings && url.pathname === THEME_PATH) {
      return answerThemePost(req, csrfCookieAttrs);
    }

    let pathname = url.pathname;
    if (pageMw && !copyBehind(req, url)) {
      const told = nav?.told(req) ?? req;
      const decision = await decidePage(pageMw, told, told === req ? url : new URL(told.url), {
        session: sessionFrom(req, render),
        locals: localsFrom(req, render),
        country: countryFrom(req, render),
        site: siteFor(req),
      });
      if (decision.kind === "respond" && nav) return nav.respond(req, ofTheApp(decision.response));
      if (decision.kind === "respond") return answerForDoor(req, url, ofTheApp(decision.response), sendJson);
      pathname = decision.pathname;
      // another page than the one that is kept under this address: drawn whole
      if (pathname !== url.pathname && partsAsked.has(req)) return notThisPage();
      if (Object.keys(decision.headers).length > 0) middlewareHeaders.set(req, decision.headers);
    }

    // the copy of the 404 page the front keeps, asked for under the name the
    // two processes use for it: rendered for nobody, at no address of a
    // visitor's. Past the internal key, which only the front holds; anybody
    // else asking for the name was answered 404 at the front's door
    if (render && notFound && url.pathname === NOT_FOUND_SHARED_PATH && req.headers.get(SHARED_RENDER_HEADER) === "1") {
      return keptRender(req, notFound, {}, 404, true);
    }

    // behind middleware.ts like a page, ahead of the router: a [slug] page
    // or a catch-all steps aside for them, as it would for a file
    const siteFile = (tenanted ? tenantOf(req).files : (siteFilesBy.get(siteKey(req)) ?? siteFiles)).match(pathname);
    if (siteFile) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return new Response("method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      return siteFile({ api: requestApiClient(api, { ...apiDefaults, ...(tenanted ? { [TENANT_HEADER]: tenantName(req.headers.get(TENANT_HEADER)!) } : {}) }, null, undefined, apiRetries), apiUrl });
    }
    if (cards.any) {
      const siteId = siteEntryFrom(req)?.id;
      const card = await answerCard(req, new URL(pathname + url.search, url), cardsFor(req), {
        runLoader: (asked, route, params) => (drawnFor.set(asked, req), runLoader(asked, route, params, () => {})),
        contextFor: (asked, route, params) => cardContext(i18nFor(asked, route, params), siteFor(asked)),
        ...(tenanted ? { headers: { [TENANT_HEADER]: req.headers.get(TENANT_HEADER)! } } : siteId ? { headers: { [SITE_HEADER]: siteId } } : {}),
        root: process.cwd(),
        publicDir: "public",
        warn: (line) => console.error(`  ${c.red(g.err)} ${line}`),
      });
      // (drawn for one visitor, since the front keeps none: no cache on the way may either)
      if (card && render && req.headers.get(SHARED_RENDER_HEADER) !== "1") card.headers.set("Cache-Control", "private, no-store");
      if (card) return card;
    }

    if (req.method === "POST") {
      const target = matchPage(pathname);
      const answered = await runAction(req, target, actionOptions);
      if (answered) return answered;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      // a post only gets this far when the page has no action
      return new Response("method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const matched = matchPage(pathname);
    const wantsProps = url.searchParams.get("__borgo") === "props";

    // i18n.ts's detect: an address with no language in it, which no page of
    // its own answers - or only a catch-all outside pages/[lang]/ - is sent to
    // the same page in the visitor's language. Temporary, and private: the
    // answer depends on who asked, and sets nothing on the visitor
    if (i18n?.detect && (!matched || (!matched.route.i18n && /\/:\w+[+*]$/.test(matched.route.pattern)))) {
      const lang = detectLanguage(i18n, req, countryFrom(req, render));
      const target = detectedAddress(i18n, routes, pathname, lang, trailingSlash);
      if (target) {
        const search = new URLSearchParams(url.search);
        search.delete("__borgo");
        search.delete("__borgo_i18n");
        if (nav) search.delete("__borgo_build"), search.delete("__borgo_from");
        const location = target + (search.size ? `?${search}` : "");
        const varies = { "Cache-Control": "private, no-store", Vary: "Cookie, Accept-Language" };
        if (wantsProps) return sendJson(req, { redirect: location }, { headers: varies });
        if (nav) return nav.go(req, location);
        return new Response(null, { status: 307, headers: { Location: location, ...varies } });
      }
    }

    if (!matched) {
      // the router came up empty: NOW the extension-less disk probe runs, so
      // a plain file in public/ that collides with no route is still served
      if (probeLate) {
        const path = "public" + probeLate;
        const asset = Bun.file(path);
        if (await asset.exists()) {
          return serveAsset(req, path, asset, { dev, outputs: buildOutputs });
        }
      }
      if (wantsProps) return sendJson(req, { notFound: true }, { status: 404 });
      const parts = partsAsked.get(req);
      if (parts) return notFound ? answerParts(req, notFound, {}, parts) : notThisPage();
      if (nav) return navigationNotFound(nav, req, url, []);
      if (notFound && req.headers.get(STRICT_RENDER_HEADER) === "1") return keptRender(req, notFound, {}, 404, false);
      if (notFound) return renderPage(req, notFound, {}, 404);
      return new Response("not found", { status: 404 });
    }

    // (2.0) What a navigation is shown in, over the page it comes from. For both of its doors, by one rule
    const interceptor = async () => {
      // a navigation from a page that has an interceptor for this one:
      // asked of this table, from the address the browser says it is leaving
      const from = url.searchParams.get("__borgo_from");
      const leftAt = from ? leftPath(from, trailingSlash) : "";
      const left = leftAt ? matchPage(leftAt) : null;
      let hit = left ? interceptFor(left.route, matched.route) : null;
      // the interceptor is code of the page being left: behind what
      // middleware.ts and api/middleware.go put in front of that address, which
      // this request - for another address - has not been through
      if (
        hit &&
        !(await leftOpen(leftAt, {
          mw: pageMw,
          goCovers,
          request: req,
          url,
          facts: { session: sessionFrom(req, render), locals: localsFrom(req, render), country: countryFrom(req, render), site: siteFor(req) },
        }))
      ) {
        hit = null;
      }
      if (!hit) return null;
      const route = interceptedRoute(matched.route, hit, { route: left!.route, params: left!.params, at: leftAt });
      return { hit, route, origin: left!.route, lets: (set: string[]) => loaders.leftLets(req, route, (more) => set.push(...more)) };
    };
    const parts = partsAsked.get(req);
    if (parts) return answerParts(req, matched.route, matched.params, parts);
    if (nav) {
      scopes.get(req)?.late();
      const over = await interceptor();
      return over ? nav.over(req, url, over.route, matched.params, over, matched.route) : nav.page(req, url, matched.route, matched.params, 200);
    }
    if (wantsProps) {
      inspector?.rendering(inspected(matched.route));
      const over = await interceptor();
      const set: string[] = [];
      const shown = over && (await over.lets(set)) ? over : null;
      return withCookies(await runPropsRequest(req, shown?.route ?? matched.route, matched.params, propsOptions, shown ? { layout: shown.hit.layout, slot: shown.hit.slot } : undefined), set, true);
    }

    // the go front's cache asking for the copy it may share: the request
    // arrived anonymised, the render mints no csrf token, and the stream is
    // drained here so a suspense boundary that errored - which react
    // completes as a 200 serving its fallback - is marked before the front
    // asks its storability questions
    // (2.0) and a slot whose loader failed is a 200 as well, with the slot's
    // error state in it: marked the same way. borgo export asks the same of
    // its own renders, which are nobody's shared copy
    const shared = Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1";
    const keeps = shared || req.headers.get(STRICT_RENDER_HEADER) === "1";
    if (keeps) return keptRender(req, matched.route, matched.params, 200, shared);

    return renderPage(req, matched.route, matched.params, 200);
  }

  // the app's 404 page as an answer, with what the door that said so had set. One whose own loader says it finds nothing
  // has nothing left to say it with, as in answerNotFound
  async function navigationNotFound(nav: NonNullable<typeof navigation>, req: Request, url: URL, cookies: string[]): Promise<Response> {
    if (!notFound) return withCookies(nav.load(req, "error", 404), cookies);
    scopes.get(req)?.late();
    const page = await nav.page(req, url, notFound, {}, 404, cookies);
    return page.headers.has(NOT_FOUND_HEADER) ? withCookies(nav.load(req, "error", 404), cookies) : page;
  }

  // a document for somebody who keeps it: drained, and marked when it
  // completed as a failure. For the front's shared copy that is a suspense
  // boundary that threw, or a slot that could not be loaded. For borgo
  // export it is the slot alone: a boundary that throws on the server is how
  // a component is drawn in the browser only, and such a page was always
  // exported with its fallback
  async function keptRender(req: Request, route: Route, params: RouteParamValues, status: number, shared: boolean): Promise<Response> {
    const failed = shared ? { errored: false } : undefined;
    const res = await renderPage(req, route, params, status, undefined, [], shared, failed);
    // the bytes as they are: an export's request may have asked for them compressed
    const body = await res.arrayBuffer();
    const headers = new Headers(res.headers);
    const slot = slotFailureOf(req);
    if (failed?.errored) headers.set(RENDER_ERRORED_HEADER, "a suspense boundary threw during the shared render");
    else if (slot) headers.set(RENDER_ERRORED_HEADER, slot);
    const framed = shared && keeping?.watches ? keeping.frame(new TextDecoder().decode(body), verdictFirst(req, route)) : null;
    keeping?.seal(headers);
    // nothing leaks, and the page is not what its author sees when signed in. One that ends in a redirect,
    // or is not kept for another reason, is said by who does not keep it
    if (shared && !framed && res.status === 200 && sessionInCopy.has(req) && !headers.has(UNKEPT_HEADER) && !headers.has(PRIVATE_RENDER_HEADER) && !sessionSaid.has(route.file)) {
      sessionSaid.add(route.file);
      console.error(`  ${c.red(g.err)} pages/${route.file} read the session while rendering the copy the cache shares with every visitor, or copied the whole context of its loader, session and all: nobody is signed in there, so whoever is may see the page of who is not. Read it in a live component (borgo-framework/keep), or in the browser, or drop revalidate from the page [BORGO_E4216]`);
    }
    if (!framed) return new Response(body, { status: res.status, headers });
    const head = new TextEncoder().encode(framed.head);
    headers.set(LIVE_HEADER, String(head.length));
    headers.delete("Content-Length");
    return new Response(Buffer.concat([head, new TextEncoder().encode(framed.html)]), { status: res.status, headers });
  }

  // the parts of a kept page, asked for by the front for the visitor of a request
  const LIVE_ASK_LIMIT = 16 << 20;
  const partsAsked = new WeakMap<Request, LiveAsk & { build: string }>();
  // (outside of everything that knows a request: what is asked for is the page at this address, as its visitor asks for it)
  const withParts = (page: (req: Request) => Promise<Response>) => async (req: Request) => {
    if (!render || !req.headers.has(LIVE_HEADER) || internalKeyRejects(req, switches.internalKey)) return page(req);
    const headers = new Headers(req.headers);
    for (const name of [LIVE_HEADER, SHARED_RENDER_HEADER, "content-length", "content-type"]) headers.delete(name);
    // (what the front was given with the copy, which has a size it is not kept over)
    const said = req.body && (await readBodyWithin(req.body, LIVE_ASK_LIMIT));
    const ask = said ? keeping!.asked(new TextDecoder().decode(said)) : null;
    if (!ask || ask.build !== builtAs) return notThisBuild();
    const own = new Request(req.url, { headers, signal: req.signal });
    partsAsked.set(own, ask);
    return page(own);
  };
  // two answers, and the front does two things: this visitor's page is another, and the copy stays
  // for the rest; or the copy is of no use to anybody here, and goes
  const notTheParts = (why: "no" | "old") => new Response(null, { status: 409, headers: { [LIVE_HEADER]: why, "Cache-Control": "private, no-store" } });
  const notThisPage = () => notTheParts("no");
  const notThisBuild = () => notTheParts("old");
  async function answerParts(req: Request, route: Route, params: RouteParamValues, ask: LiveAsk & { build: string }): Promise<Response> {
    if (!keeping) return notThisBuild();
    // the page's guards, and its layouts', as they run in front of it: what
    // they answer is the answer, and the front has sent nothing yet
    const cookies: string[] = [];
    const refused = await loaders.askGuards(req, route, params, (more) => cookies.push(...more));
    if (refused) return withCookies(ask.page.lines && navigation ? navigation.respond(req, refused) : refused, cookies);
    // (what is asked of the visitor from here on is asked after the headers, by parts that have a fallback)
    scopes.get(req)?.late(true);
    const table = await boundaryPages.get(route.file)?.table();
    keeping.page(route, table);
    // (with what usePermissions() reads, as around a page)
    let left = ask.parts.length;
    const part: typeof keeping.part = (one, n, around, nonce, lines) => keeping!.part(one, n, (element) => withPermissions(around(element), permissionsFor(req)), nonce, lines).finally(() => --left || apis.over(req));
    if (ask.page.lines) return navigation ? withCookies(navigation.parts(req, route, params, ask, part), cookies) : notThisBuild();
    const nav = navigation && entriesStay(routeScripts(route), clientEntries) ? { nav: () => navigation.forTab(req, route), ...(navigation.runtime ? { navEntry: `${switches.assetOrigin}/assets/${navigation.runtime}` } : {}) } : {};
    const options = { ...renderOptions, ...nav, redactText: (text: string) => redactLocalPathText(text, pathNeedles, rendered(route.file)) };
    return withCookies(renderLive(req, route, params, options, ask, part), cookies);
  }

  // the go front asks this to report the render service as reachable; it
  // stays out of the request log, as it always did
  const bootTime = Date.now();
  // (and which boot answers, for a front that no page tells: renderClient.look)
  const healthz = () =>
    Response.json(
      { status: "ok", uptime: (Date.now() - bootTime) / 1000 },
      { headers: { ...(render ? { [BOOT_HEADER]: String(bootStamp) } : {}), ...(dev && bundleMs !== null ? { [BUNDLE_MS_HEADER]: String(Math.round(bundleMs)) } : {}) } },
    );

  function logRequest(req: Request, path: string, status: number, ms: number) {
    if (path.startsWith("/assets/") || path === "/favicon.ico") return;
    const method = c.dim(req.method.padEnd(4));
    console.log(`  ${method} ${path.padEnd(24)} ${statusColor(status)(String(status))} ${c.dim(fmtMs(ms))}`);
  }

  // the dev channel is the go front's (dev_channel.go): a fresh boot after a
  // code change tells it the changed files and the new page -> chunk map,
  // and it greets every browser with them, the ones reconnecting included
  const changed = decodeChanged(process.env.BORGO_CHANGED);

  // a dev restart can try to bind before the os releases the previous port
  const bindRetry = async <T>(start: () => T): Promise<T> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        return start();
      } catch (error) {
        if (!dev || (error as { code?: string }).code !== "EADDRINUSE" || Date.now() > deadline) {
          throw error;
        }
        await Bun.sleep(150);
      }
    }
  };

  // the socket is its owner's alone from the moment it exists
  const bound = <T,>(start: () => T): T => (link ? ownerOnly(link.render, start) : start());
  if (link && !quiet) {
    console.log(`  the render service listens on ${link.render} (BORGO_LINK_DIR); the key of the link has the fingerprint ${keyFingerprint(switches.internalKey)} - the front prints the same one`);
  }
  const server: import("bun").Server<unknown> = await bindRetry(() => bound(() => Bun.serve({
    ...(link ? { unix: link.render } : { port, ...(hostname ? { hostname } : {}) }),
    // bun's ceiling is out of the way and borgo counts instead: every body
    // read in this process goes through a counter (`runAction`), and
    // body-limit.test.ts fails the build if another appears without one.
    // raising this is safe only while that holds
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    // no deadline: the only client of this process is the go front on
    // loopback, which has its own - a header deadline on the render and the
    // public server's read and write timeouts on the browser. The knob this
    // replaces covered the response write too, so a render that streamed
    // longer than it had to be re-armed by hand (createKeepWarm, deleted)
    idleTimeout: 0,
    // bun's fallback error page embeds a base64 payload that decodes to the
    // absolute path of the file, and `development` is on by default since
    // `borgo start` in a plain shell leaves NODE_ENV unset. this is the net
    // under everything the handler never sees, a body failing mid-stream above all
    development: false,
    error(error) {
      console.error(error);
      reportServerError(error);
      return secure(
        new Response("internal server error", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
      );
    },
    fetch: withRoutes((keeping?.watches ? withParts : (page: (req: Request) => Promise<Response>) => page)((keeping?.around ?? ((page) => page))(asOneRequest(async (req) => {
      const t0 = performance.now();
      const url = new URL(req.url);
      // render mode: before the path is even looked at. a request without
      // this boot's key did not come through the front, and a loopback
      // listener is reachable by every process on the box
      if (render && internalKeyRejects(req, switches.internalKey)) {
        return proofAnswer(req, url.pathname, switches.internalKey, bootStamp, server.port) ?? new Response("forbidden", { status: 403 });
      }
      // a question for live parts (withParts has taken those it answers): this build has none, and it is no post to a page
      if (render && req.method === "POST" && req.headers.has(LIVE_HEADER)) return notThisBuild();
      // read, and nobody's to see: a loader that hands the headers of its
      // request on would hand on the key of both halves
      if (render) req.headers.delete(INTERNAL_KEY_HEADER);
      // the front serves TLS itself and this process could not read that off
      // its own environment (another container): the cookie minted here is
      // Secure from this request on. Past the key, so it is the front's word
      if (render && !csrfCookieAttrs.includes("Secure") && frontServesTLS(req)) {
        csrfCookieAttrs = renderOptions.csrfCookieAttrs = secureCookieAttrs(csrfCookieAttrs);
      }
      // one spelling per path, before anything routes or caches on it: a
      // percent-alias of an unreserved character (/ne%77s for /news) was a
      // distinct isr cache key, and a flood of spellings stored a render
      // pair each. 308 keeps the method and body across the redirect
      const canonical = canonicalPath(url.pathname);
      if (canonical !== url.pathname) {
        return new Response(null, { status: 308, headers: { location: canonical + url.search } });
      }
      // heads render for real, only the body is dropped and cancelled, or the
      // ssr/gzip pipeline keeps rendering into a stream nobody reads
      const dropBody = (res: Response) => headResponse(req.method, res);

      // the orchestrator's one poke here: compile the css in place. Telling
      // the browsers is the go front's, through its dev channel, poked next
      if (dev && url.pathname.startsWith("/__borgo/dev")) {
        if (req.method === "POST" && url.pathname === "/__borgo/dev/css") {
          try {
            await compileCss(true);
          } catch (error) {
            console.error(error instanceof Error ? error.message : error);
            return secure(new Response(null, { status: 500 }));
          }
          return secure(new Response(null, { status: 204 }));
        }
        // the errors of this session, a browser's report of one, and "open
        // in editor": dev-errors.ts, which only this branch ever imports
        // the bar of the dev tools and the panels of packages in it (dev-panels.ts)
        const seen = inspector?.answer(req, url, { behindFront: render });
        if (seen) return secure(seen);
        const { devPanels } = await import("./dev-panels");
        const comparing = watches && (await import("./second-drawing"));
        const found = comparing && (await comparing.compareAnswer(req, url, watches!, { behindFront: render }));
        if (found) return secure(found);
        const unsent = notRun.length ? await import("./not-in-browser") : null;
        const asked = unsent && (await unsent.unsentAnswer(req, url, notRun, rendererSwitches().islandScopeBuild, { fileAt: (address) => inspector?.fileAt(address) ?? null, behindFront: render }));
        if (asked) return secure(asked);
        const more = `${comparing ? comparing.COMPARE_CLIENT : ""}${unsent ? (await import("./second-drawing")).panelClient(unsent.UNSENT_PATH) : ""}`;
        const panel = devPanels(req, url, { behindFront: render, ...(more ? { more } : {}) });
        if (panel) return secure(panel);
        const { devTools } = await import("./dev-errors");
        const { overlayPanel } = await import("./overlay");
        const tool = await devTools(req, url, { panel: overlayPanel, behindFront: render });
        if (tool) return secure(tool);
        return secure(new Response("not found", { status: 404 }));
      }
      // what the go front's page cache needs to know once per boot of this
      // process: which pages may be shared, for how long, under which tags
      if (render && url.pathname === ROUTES_PATH) {
        return Response.json({
          boot: bootStamp,
          ...(bridge ? { bridge } : {}),
          // components are kept: the front numbers its purges (purgelog.go)
          ...(keeping ? { keep: true } : {}),
          routes: policyTable,
          redirects: redirects ?? [],
          ...(languageRules ? { i18n: languageRules } : {}),
          // the words a theme's cookie, or borgo.SetTheme, may say
          ...(themeSettings ? { theme: themeRules(themeSettings) } : {}),
          ...(hosts ? { hosts } : {}),
          ...(trailingSlash ? { trailingSlash } : {}),
          // that this process answers a navigation, whose cache keys and refusals are the front's too (navigation.go)
          ...(navigation ? { navigation: true } : {}),
          // sites.ts's names and origins, for a front that read no site file
          ...(sites ? { sites: compileSites(sites) } : {}),
        });
      }
      if (url.pathname === "/healthz") return secure(dropBody(healthz()));
      const client = clientOf(req);
      let visit = client === null ? null : visits!.enter(client, () => req.signal.aborted, () => req.headers.get(CLIENT_SHARE_HEADER));
      if (visit instanceof Promise) {
        visit = await visit;
        // as the front says it, where it has no place (rendersBusy, limits.go)
        if (!visit) return secure(new Response("the server is rendering as many pages as it can; retry in a moment\n", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "Retry-After": "1" } }));
        if (req.signal.aborted) {
          visit.ended();
          return new Response(null, { status: 499 });
        }
      }
      if (visit) visitOf.set(req, visit);
      let response: Response;
      // what an action wrote before the page it ends in could not be drawn
      let written: string[] = [];
      const nav = navigation?.asked(url) ? navigation : null;
      try {
        response = inspector ? await inspector.watch(url, () => handle(req, url)) : await handle(req, url);
        // a component's question that nobody answered, under a Suspense whose
        // fallback the renderer put in its place: nothing has left yet
        const broken = scopes.get(req)?.broken();
        if (broken && response.status < 500) {
          written = response.headers.getSetCookie();
          void response.body?.cancel().catch(() => {});
          throw broken;
        }
        // notFound() is a 404 with the mark: an answer of another status
        // passed on from somewhere else, which happens to carry the header,
        // is not one
        if (response.headers.has(NOT_FOUND_HEADER) && response.status === 404) {
          // the copy the go front may share is asked for as one: its 404 is
          // rendered like it, for no visitor in particular
          const shared = Boolean(render) && req.headers.get(SHARED_RENDER_HEADER) === "1";
          response = nav ? await navigationNotFound(nav, req, url, response.headers.getSetCookie()) : await answerNotFound(req, url, response, {
            page: notFound ? (cookies) => renderPage(req, notFound, {}, 404, undefined, cookies, shared) : null,
            sendJson,
          });
        }
        const added = middlewareHeaders.get(req);
        if (added) {
          response = new Response(response.body, response);
          for (const [name, value] of Object.entries(added)) if (!nav || nav.mayAdd(name)) response.headers.set(name, value);
          // the front puts them on the page it keeps, and has to know which they are
          if (partsAsked.has(req) && response.headers.has(LIVE_HEADER)) response.headers.set(LIVE_ADDED_HEADER, Object.keys(added).join(","));
        }
      } catch (error) {
        // the client is already gone: building the 500 document (loader, api
        // round trip, render) is work for nobody, and a client that declares a
        // long body and hangs up would buy one per packet. 499 is nginx's
        // "client closed request": nothing ships, the counter stays honest
        if (req.signal.aborted) {
          response = new Response(null, { status: 499 });
        } else {
          if (!isUndecided(error) && !isLeftOut(error, req)) {
            console.error(error);
            reportServerError(error, { request: req });
          }
          if (nav) {
            response = nav.failed(req, error);
          } else if (dev) {
            response = new Response(devOverlay(error, req), {
              status: errorStatus(error),
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          } else if (serverError) {
            try {
              response = await renderPage(req, serverError, {}, errorStatus(error));
            } catch {
              response = new Response(errorText(error), { status: errorStatus(error) });
            }
          } else {
            response = new Response(errorText(error), { status: errorStatus(error) });
          }
          for (const line of written) response.headers.append("Set-Cookie", line);
        }
      } finally {
        visit?.answered();
      }
      // the mark is this process's own word to itself: whatever still carries
      // it here - the error page's loader saying notFound(), an answer passed
      // on from elsewhere - goes out without it
      if (response.headers.has(NOT_FOUND_HEADER)) {
        response = new Response(response.body, response);
        response.headers.delete(NOT_FOUND_HEADER);
      }
      // authorship, not path: a path test for /api would also exempt every answer
      // borgo wrote on it (the 403 above, the 502, the 504), which went out bare.
      // asked before dropBody, which builds a new response for a HEAD
      response = dropBody(response);
      if (req.method === "HEAD") apis.over(req);
      if (dev) logRequest(req, url.pathname, response.status, performance.now() - t0);
      // the front reloads the policy table when this changes
      if (render) response.headers.set(BOOT_HEADER, String(bootStamp));
      const overlayNonce = dev ? overlayNonces.get(req) : undefined;
      if (overlayNonce && security && (response.status === 500 || response.status === 503) && !response.headers.has("Content-Security-Policy")) {
        response.headers.set("Content-Security-Policy", security.cspFor(overlayNonce));
      }
      // last: nothing after this says a cache may keep it
      scopes.get(req)?.seal(response);
      if (heardAsked.has(req)) sealPrivate(response);
      return secure(response);
    })))),
  })));
  // the name must go on leading here: a render service whose socket somebody
  // else bound over is reachable by nobody, and ends instead of looking healthy
  if (link) {
    keepSocket(link.render, (why) => {
      console.error(why);
      process.exit(1);
    });
  }

  // bound, so what the browsers fetch on hearing this is answered: the go
  // front's dev channel greets them with the changed files and the chunk
  // map, this boot's and every later browser's (dev_channel.go). The whole
  // set: a browser told about one file of a two-file save may be told about
  // the one it is not showing, and applies nothing
  if (dev && render && changed.length) {
    fetch(`${api}/__borgo/dev/js`, {
      method: "POST",
      headers: { ...apiDefaults, "Content-Type": "application/json" },
      redirect: "manual",
      body: JSON.stringify({ files: changed, chunks: chunkMap, stamp: bootStamp, ...(graph ? { graph } : {}) }),
      signal: AbortSignal.timeout(2_000),
    }).catch((error) => console.error(`  the go front was not told about this build: ${error instanceof Error ? error.message : error}`));
  }

  if (quiet) return server;
  const ready = performance.now() - started;
  // under borgo dev the session says both lines itself, with the go build
  // and the restarts this process cannot see
  const timedBySession = dev && render && process.env[DEV_TIMED_ENV] === "1";
  if (reloading) {
    if (!timedBySession) console.log(`  ${c.sage(g.ok)} rebuilt in ${fmtMs(ready)}`);
    return server;
  }

  // (packages) a page a package mounts is named by its package and its own file
  const mountedBy = packageFiles ?? {};
  const table: Array<[string, string]> = routes.map((r) => [r.pattern, mountedBy[r.file] ? `${mountedBy[r.file]!.package}: ${mountedBy[r.file]!.file}` : `pages/${r.file}`]);
  if (notFound) table.push(["404", `pages/${notFound.file}`]);
  if (serverError) table.push(["500", `pages/${serverError.file}`]);
  const width = Math.max(...table.map(([pattern]) => pattern.length));

  console.log(`\n  ${banner(dev ? "dev" : "start")}\n`);
  for (const [pattern, file] of table) {
    const colored = pattern.replace(/:\w+[+*]?/g, (m) => c.terracotta(m));
    console.log(`  ${colored}${" ".repeat(width - pattern.length)}  ${c.dim(file)}`);
  }
  // what borgo start does with these pages and borgo dev does not: said once in a session, not at each edit
  if (dev && islandLayers) {
    const aside = [
      ...(keepSlot ? ["keep(): borgo dev keeps nothing, and draws on every request what borgo start would keep"] : []),
      ...(engineWords().BORGO_NAVIGATION === "1" ? ["navigation by data: borgo dev has none, and going from one page to the next loads a document"] : []),
    ];
    if (aside.length) console.log(`\n${aside.map((line) => `  ${c.dim(`${g.dot} ${line}`)}`).join("\n")}`);
  }
  if (timedBySession) console.log("");
  else console.log(`\n  ${c.sage(g.ok)} ready in ${c.bold(fmtMs(ready))}`);
  if (render) {
    // the public address is the go front's to print; this one is the cable
    for (const line of renderBanner(link, port, api)) console.log(`  ${c.terracotta(g.arrow)} ${line.what}  ${c.blue(line.where)} ${c.dim(line.note)}`);
    console.log("");
    return server;
  }
  console.log(`  ${c.terracotta(g.arrow)} app  ${c.blue(`http://localhost:${port}`)}`);
  console.log(`  ${c.terracotta(g.arrow)} api  ${c.blue(api)} ${c.dim("go, proxied at /api")}\n`);
  return server;
}
