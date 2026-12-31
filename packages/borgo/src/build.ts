import { appPermissionMistakes, mistakeLine } from "./permission-calls";
import { permissionImportGuard } from "./permission-imports";
import { Glob } from "bun";
import { PACKAGES_LOCK, bootText, checkLock, packageSurface, resolveHeads, type PackageHeads, type PackageSurface } from "./packages-lock";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readAppModule } from "./app-module";
import { keptStyles, saveKept } from "./dev-memo";
import { FRAMES_ENTRY, VENDOR_ENTRY, entryFiles, libraryEra, libraryHomes, mixedFrames, readVendors, returningNames, sessionOfDev, vendorSource, vendorsAsked, writeVendors, type DevGraph, type DevMeta } from "./dev-graph";
import { c, g } from "./colors";
import { errorAnchor, errorCodeOf } from "./errors";
import { NO_BUILD_OUTPUTS, precompressAssets, type BuildOutputs } from "./compress";
import {
  APP_ENV_FILE,
  appEnvMetas,
  clientEnvDefine,
  clientEnvFingerprint,
  clientEnvRefusal,
  envClientShim,
  type AppEnv,
} from "./env-app";
import { stampWorkerFile, writeBuiltPublic } from "./pwa";
import { MANIFEST_PATH, planPwa, readPwa } from "./pwa-build";
import { isReused, parentGone, processStart, readParent, selfStart, type StartToken } from "./parent-watch";
import { matcherRefusal } from "./page-middleware";
import { asNeededRedirects, defineI18n, languagePrefix, type I18n } from "./i18n";
import { checkTrailingSlash, compileHosts, compileRedirects, hostMatches, type CompiledHosts, type Redirect, type TrailingSlash } from "./redirects";
import { refuseWithTenants, TENANTS_FILE, tenantsDefine } from "./tenants-server";
import { compileSites, defineSites, type Sites, type SitesConfig } from "./sites";
import { checkCsp } from "./csp";
import { CASED_FOLDERS } from "./conventions";
import { ORIGIN_ENV, originsNeeded, refuseSiteFileConflicts, runtimeOrigin } from "./metadata-routes";
import { checkSitemapShape, type Sitemap } from "./sitemap";
import { defineTheme, themeClientSettings, themePathConflict, type ThemeConfig, type ThemeSettings } from "./theme";
import { checkRobotsShape, type Robots } from "./robots";
import { checkLlmsShape, type Llms } from "./llms";
import { checkFeedsShape, type Feeds } from "./feeds";
import { contentHash, planFonts, readBuiltFonts, readFonts, writeFonts, type BuiltFonts } from "./fonts-build";
import { imageImportPlugin, planImages, readBuiltImages, writeImages, type BuiltImages } from "./images-build";
import { checkImagesConfig, resolveRuntimeImages, runtimeImagesFile, type ImagesConfig } from "./images-config";
import { buildContent, contentImages, readContentFolders } from "./content-run";
import { localizeRoutes, patternToKey, type LocalizedRoute } from "./localized";
import { field } from "./forms";
import { compareRoutes, filePathToPattern, isRouteGroup, isSlotFolder, patternRefusal, routeGroups, slotFolder, slotFolderName, unwrappedSlotName, withoutGroups } from "./router";
import { exitOnSignals, type AssetNames } from "./util";
import { writeRecord } from "./engine-record";
import { engineWords, rendererSwitches } from "./ssr-string/switches";
import { someSource } from "./app-sources";
import { learnUses, usesDefine } from "./client-uses";
import { dropEmptyScripts } from "./empty-outputs";
import { rulesTable } from "./rules-table";
import { serverRoutes } from "./ts-routes";
import { bridgeDefine, sourceBridge } from "./bridge";
import { generationsToKeep, recordedFiles, type Generations } from "./generations";
import { notInBrowser, warnNotRun, type NotRun } from "./not-in-browser";
import { boundariesJoinPages, boundarySourceMaps, forgetBoundaries, indexBoundaries, keepBoundaryMaps, planBoundaries, readBoundaryIndex, writeBoundaryIndex, type BoundaryPlan } from "./boundaries-build";
import { ISLANDS_DOOR } from "./boundaries";
import { writeModules } from "./navigation-modules";
import { createRequire } from "node:module";
import { forgetNavigation, navigationBuildId, navigationClient, navigationDefine, navigationOvers, overKey, planNavigation, writeNavigation, type NavigationPlan, type Over } from "./navigation-build";
import {
  PACKAGES_FILE,
  PACKAGES_SUMMARY,
  appLayoutChain,
  refuseMountOverlaps,
  type AppChain,
  agentsText,
  notesHash,
  bundlerPlugins,
  checkPackages,
  mountPages,
  packageEntryKey,
  packageLayoutsOf,
  packageLines,
  packagePageKey,
  packagesAgentsBlock,
  readGoPackages,
  readPackages,
  readPackagesFile,
  refuseMountCollisions,
  registerPackagePages,
  runStyle,
  stylePackages,
  styleSources,
  summarize,
  withPackagesAgents,
  writeAdmin,
  writePackageTypes,
  type MountedPackage,
} from "./packages-build";
import { readPackageContentFolders, withPackageCollections } from "./packages-content";
import { buildDevPanels } from "./packages-panels";
import { pageCspRefusal, type PackageRecord } from "./packages";
import {
  ClientBundleFailed,
  buildClientEntries,
  buildSharedModules,
  graphWithShared,
  islandPlugins,
  listClientEntries,
  readClientConfig,
  type SharedBuild,
  evaluatesCode,
  sameFile,
  moveClientMaps,
  readClientEntryIndex,
  type ClientBuild,
  type ClientEntryIndex,
} from "./client-entries";
import { adaptersSource, buildAdapterIslands, checkAdapters, forgetAdapters, listAdapterIslands, writeIslandTypes, type AdapterBuild } from "./adapter-build";
import type { ClientConfig } from "./client-config";

const outDir = "public/assets";
const genDir = ".borgo";
const buildModePath = `${genDir}/build-mode`;

// which build last wrote public/assets: an export build has the props endpoint
// compiled out, so served by `borgo start` every navigation is a full reload
export type BuildMode = "dev" | "production" | "export";

export function buildModeFor(dev: boolean, env: NodeJS.ProcessEnv = process.env): BuildMode {
  if (dev) return "dev";
  return env.BORGO_STATIC === "1" ? "export" : "production";
}

// `recorded`: a stamp is on disk but says nothing borgo writes (empty, truncated, `DEV`)
export type BuildModeRead = { mode: BuildMode | null; recorded: boolean };

export function readBuildMode(path = buildModePath): BuildModeRead {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { mode: null, recorded: false };
  }
  const mode = raw.trim();
  return mode === "dev" || mode === "production" || mode === "export"
    ? { mode, recorded: true }
    : { mode: null, recorded: true };
}

export function assetsBuildMode(path = buildModePath): BuildMode | null {
  return readBuildMode(path).mode;
}

// only a stamp that says "production" is served; doubt rebuilds. An unreadable
// stamp is what a half-copied `.borgo` looks like, and the price is one build
export function rebuildBeforeServing(read: BuildModeRead = readBuildMode()): string | null {
  if (read.mode === "production") return null;
  if (read.mode === "dev") return "public/assets holds a dev build";
  if (read.mode === "export") return "public/assets holds a static export build";
  return read.recorded
    ? `${buildModePath} does not say which build public/assets holds`
    : "nothing here records which build public/assets holds";
}

const incompletePath = `${genDir}/build-incomplete`;

export function markBuildStarted(path = incompletePath) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${new Date().toISOString()}\n`);
}

export function clearBuildMark(path = incompletePath) {
  rmSync(path, { force: true });
}

// generateManifest writes routes.gen.tsx before anything can fail, so without
// this mark a failed build erases the evidence it was needed and the next boot
// serves the previous public/assets without a word
export function buildLeftUnfinished(path = incompletePath): boolean {
  return existsSync(path);
}

// a catch-all before the last segment fails the build; two files claiming one
// address, or a bracket the router reads as plain text, are said and built
// as 1.2 built them
export function refuseUnroutable(pages: Array<{ pattern: string; file: string }>, warn = console.warn): void {
  const seen = new Map<string, string>();
  for (const { pattern, file } of pages) {
    const reason = patternRefusal(pattern);
    if (reason?.startsWith("a [...")) throw new Error(`pages/${file}: ${reason} [BORGO_E4002]`);
    if (reason) warn(`  ${c.terracotta(g.change)} pages/${file} routes ${pattern}, which ${reason}`);
    // /docs/:slug+ and /docs/:path+ are one route spelled twice
    const shape = pattern.replace(/:\w+/g, ":");
    const other = seen.get(shape);
    // through a route group it is refused: before 2.0 no two folders could
    // hold one address, so nothing built relies on which of the two wins
    if (other && (routeGroups(file).length || routeGroups(other).length)) {
      const [first, second] = [file, other].sort();
      throw new Error(
        `pages/${first} and pages/${second} are both the page of ${pattern}: a folder in parentheses is a route group and is no part of the address (2.0), so the two files claim one address - move or delete one of the two [BORGO_E4004]`,
      );
    }
    if (other) warn(`  ${c.terracotta(g.change)} pages/${file} and pages/${other} both route ${pattern} ${g.dot} only one of them is ever reached [BORGO_E4003]`);
    else seen.set(shape, file);
  }
}

// (2.0) The slots of the layouts, read from the files of pages/: a folder
// (@name)/ beside a _layout.tsx is a slot of that layout, and its files are
// slot pages, not pages. Which slot page a route shows is decided here, at
// build, by one rule: the file at the page's own place under the layout,
// route groups left out of both sides; else the slot's default.tsx; else the
// build stops. `of` is the answer for a page file - one object per layout
// of its chain, slot name -> slot file - and `check` refuses what cannot be.
//
// A file of a slot whose first name starts with (.) or (..) is an interceptor:
// shown in the slot, over the page one is on, when a client navigation from
// under the layout asks for the page it names - (.) at the layout's own level,
// (..) one segment of the address up for each. `intercepts` is the list for a
// page file: the layout's place in its chain, the slot, the interceptor's
// file and the file of the page it stands in for.
export type SlotPlan = {
  isSlotFile: (file: string) => boolean;
  of: (file: string) => Array<Record<string, string>>;
  intercepts: (file: string) => Array<{ layout: number; slot: string; file: string; target: string }>;
  check: (pageFiles: readonly string[]) => void;
};

// what belongs to a page and means nothing on a slot page
const PAGE_ONLY_EXPORTS = ["head", "action", "actions", "guard", "hydrate", "revalidate", "tags", "languages", "cacheQuery", "prerender", "prerenderPaths", "csp", "scripts", "card", "messages", "viewTransition"];

export function slotPageRefusal(file: string, exports: readonly string[]): string | null {
  const found = PAGE_ONLY_EXPORTS.find((name) => exports.includes(name));
  return found
    ? `pages/${file} exports ${found}: a slot is part of the page it is shown with, and is kept, exported and guarded with it - a slot page exports its component, and loader, ErrorBoundary and Loading if it has them [BORGO_E4005]`
    : null;
}

export function planSlots(files: readonly string[]): SlotPlan {
  const foldersOf = (file: string) => file.split("/").slice(0, -1);
  const isSlotFile = (file: string) => foldersOf(file).some(isSlotFolder);
  const layoutDirs = new Set(
    files.filter((f) => !isSlotFile(f) && (f === "_layout.tsx" || f.endsWith("/_layout.tsx"))).map((f) => f.slice(0, -"_layout.tsx".length).replace(/\/$/, "")),
  );
  // layout folder -> slot name -> the slot's files by their place in it, groups left out
  const slots = new Map<string, Map<string, Map<string, string>>>();
  // layout folder -> its interceptors
  const interceptors = new Map<string, Array<{ slot: string; file: string; target: string }>>();
  // the pages by their place, route groups left out: what an interceptor names
  const pageAt = new Map<string, string>();
  for (const file of files) {
    if (!isSlotFile(file) && !file.split("/").pop()!.startsWith("_")) pageAt.set(withoutGroups(file), file);
  }
  const problems: string[] = [];
  // @modal/ without its parentheses is a folder of an address, whatever its
  // name: /@luigi is a page. An interceptor is what no address has and only a
  // slot holds, so one inside it says a slot was meant
  for (const file of files.filter((f) => !isSlotFile(f)).sort()) {
    const parts = file.split("/");
    const at = parts.findIndex((part, i) => i < parts.length - 1 && unwrappedSlotName(part) !== null);
    if (at < 0 || !parts.slice(at + 1).some((part) => /^\(\.+\)/.test(part) && !isRouteGroup(part))) continue;
    const dir = parts.slice(0, at).join("/");
    const beside = `pages/${dir ? dir + "/" : ""}`;
    problems.push(
      `pages/${file}: (.) and (..) are read in a slot, and ${beside}${parts[at]}/ is a folder of the address /${[...routeSegments(dir), parts[at]].join("/")} - a slot's folder is in parentheses: rename it to ${beside}${slotFolder(unwrappedSlotName(parts[at]!)!)}/ [BORGO_E4006]`,
    );
  }
  for (const file of files.filter(isSlotFile).sort()) {
    const parts = file.split("/");
    const at = parts.findIndex((part, i) => i < parts.length - 1 && isSlotFolder(part));
    const dir = parts.slice(0, at).join("/");
    const folder = parts[at]!;
    const name = slotFolderName(folder);
    const inside = parts.slice(at + 1);
    const base = inside[inside.length - 1]!;
    const where = `pages/${dir ? dir + "/" : ""}${folder}/`;
    if (inside.slice(0, -1).some(isSlotFolder)) {
      problems.push(`pages/${file}: a slot holds no slot of its own - a second slot is a second folder beside the layout [BORGO_E4005]`);
      continue;
    }
    if (base === "_layout.tsx") {
      problems.push(`pages/${file}: a slot holds no layout - the frame of a slot page is a component it renders [BORGO_E4005]`);
      continue;
    }
    if (base === "_404.tsx" || base === "_500.tsx") {
      problems.push(`pages/${file}: a slot holds no error page - _404.tsx and _500.tsx are the app's, at the root of pages/ [BORGO_E4005]`);
      continue;
    }
    // any other _file is no page anywhere: a helper beside the slot pages
    if (base.startsWith("_")) continue;
    if (name === "children") {
      problems.push(`${where}: a slot is a prop of its layout, and children is the page - name the folder for what it shows [BORGO_E4005]`);
      continue;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      problems.push(`${where}: a slot is a prop of its layout, named by the folder - letters, digits and _, not starting with a digit [BORGO_E4005]`);
      continue;
    }
    if (!layoutDirs.has(dir)) {
      problems.push(
        `${where} is a slot of pages/${dir ? dir + "/" : ""}_layout.tsx, and there is no such file - a folder of pages/ named ${slotFolder("name")} is a slot of the layout beside it, and no part of an address. For a slot, add the layout. For pages at /${[...routeSegments(dir), `@${name}`].join("/")}/..., name the folder @${name}, without the parentheses [BORGO_E4005]`,
      );
      continue;
    }
    const byPlace = slots.get(dir)?.get(name) ?? new Map<string, string>();
    if (!slots.has(dir)) slots.set(dir, new Map());
    slots.get(dir)!.set(name, byPlace);
    // an interceptor: (.)x or (..)x as the first name in the slot
    const lead = inside.findIndex((part) => !isRouteGroup(part));
    const marker = /^((?:\(\.+\))+)(.*)$/.exec(inside[lead]!);
    if (inside.some((part, i) => i !== lead && /^\(\.+\)/.test(part) && !isRouteGroup(part))) {
      problems.push(`pages/${file}: (.) and (..) are the first thing in a slot - pages/${dir ? dir + "/" : ""}${folder}/(.)name [BORGO_E4006]`);
      continue;
    }
    if (marker) {
      const marks = marker[1]!.match(/\(\.+\)/g)!;
      if (marks.some((mark) => mark.length > 4)) {
        problems.push(`pages/${file}: (...) is not supported - write (..) once per segment of the address to go up [BORGO_E4006]`);
        continue;
      }
      if (marks.includes("(.)") && marks.length > 1) {
        problems.push(`pages/${file}: (.) is the layout's own level and stands alone - (..) once per segment to go up [BORGO_E4006]`);
        continue;
      }
      const ups = marks[0] === "(.)" ? 0 : marks.length;
      const base = routeSegments(dir);
      if (ups > base.length) {
        problems.push(`pages/${file}: (..) goes above pages/ - the layout is ${base.length} segment${base.length === 1 ? "" : "s"} of the address deep [BORGO_E4006]`);
        continue;
      }
      const rest = withoutGroups([marker[2]!, ...inside.slice(lead + 1)].filter(Boolean).join("/"));
      const targetPlace = [...base.slice(0, base.length - ups), rest].join("/");
      const target = pageAt.get(targetPlace);
      if (!target) {
        const address = "/" + targetPlace.replace(/\.tsx$/, "").replace(/(^|\/)index$/, "");
        problems.push(`pages/${file} intercepts ${address.length > 1 ? address.replace(/\/$/, "") : address}, and no page of the app has that address - an interceptor stands in for a page, pages/${targetPlace} [BORGO_E4006]`);
        continue;
      }
      const held = interceptors.get(dir) ?? [];
      const twin = held.find((one) => one.slot === name && one.target === target);
      if (twin) {
        problems.push(`pages/${twin.file} and pages/${file} are both shown in ${slotFolder(name)} for pages/${target} - move or delete one of the two [BORGO_E4006]`);
        continue;
      }
      held.push({ slot: name, file, target });
      interceptors.set(dir, held);
      continue;
    }
    const place = withoutGroups(inside.join("/"));
    const other = byPlace.get(place);
    if (other) {
      problems.push(`pages/${other} and pages/${file} are both the ${slotFolder(name)} of one page: a route group is no part of a place - move or delete one of the two [BORGO_E4005]`);
      continue;
    }
    byPlace.set(place, file);
  }
  const chainOf = (file: string) => {
    const folders = foldersOf(file);
    const chain: string[] = [];
    for (let i = 0; i <= folders.length; i++) {
      const dir = folders.slice(0, i).join("/");
      if (layoutDirs.has(dir)) chain.push(dir);
    }
    return chain;
  };
  const placeIn = (dir: string, file: string) => withoutGroups(dir ? file.slice(dir.length + 1) : file);
  return {
    isSlotFile,
    of: (file) =>
      chainOf(file).map((dir) => {
        const shown: Record<string, string> = {};
        for (const [name, byPlace] of [...(slots.get(dir) ?? [])].sort(([a], [b]) => a.localeCompare(b))) {
          const found = byPlace.get(placeIn(dir, file)) ?? byPlace.get("default.tsx");
          if (found) shown[name] = found;
        }
        return shown;
      }),
    intercepts: (file) => chainOf(file).flatMap((dir, layout) => (interceptors.get(dir) ?? []).map((one) => ({ layout, ...one }))),
    check: (pageFiles) => {
      if (problems.length) throw new Error(problems[0]);
      for (const file of pageFiles) {
        for (const dir of chainOf(file)) {
          for (const [name, byPlace] of slots.get(dir) ?? []) {
            if (byPlace.has(placeIn(dir, file)) || byPlace.has("default.tsx")) continue;
            const where = `pages/${dir ? dir + "/" : ""}${slotFolder(name)}/`;
            throw new Error(
              `${where} has no page for pages/${file} and no default.tsx - add one of the two: ${where}default.tsx is what the slot shows wherever it has no page of its own, and \`export default () => null\` is a slot that shows nothing. (A folder of pages/ named ${slotFolder("name")} is a slot of the layout beside it and no part of an address: for pages at an address, name the folder @${name}, without the parentheses.) [BORGO_E4005]`,
            );
          }
        }
      }
    },
  };
}

// A default.tsx is the one file a slot must have and a page seldom is: in a
// folder @name beside a layout it is most likely a slot written without its
// parentheses. It is a page - /@luigi/default may be meant - so the build says
// it and goes on. One line for each such folder
export function slotLookalikes(files: readonly string[]): string[] {
  const said: string[] = [];
  for (const file of [...files].sort()) {
    const parts = file.split("/");
    const folder = parts[parts.length - 2];
    const name = folder === undefined ? null : unwrappedSlotName(folder);
    if (name === null || parts[parts.length - 1] !== "default.tsx" || parts.slice(0, -2).some(isSlotFolder)) continue;
    const dir = parts.slice(0, -2).join("/");
    const beside = `pages/${dir ? dir + "/" : ""}`;
    if (!files.includes(`${dir ? dir + "/" : ""}_layout.tsx`)) continue;
    said.push(
      `pages/${file} is the page of ${filePathToPattern(file)}: a folder that starts with @ is a segment of the address. If a slot of ${beside}_layout.tsx is meant, name the folder ${beside}${slotFolder(name)}/`,
    );
  }
  return said;
}

// the segments a folder of pages/ adds to an address: its route groups left out
const routeSegments = (dir: string) => (dir ? dir.split("/").filter((folder) => !isRouteGroup(folder)) : []);

export type GroupAddressRef = { file: string; line: number; found: string; group: string; write: string };

// 2.0 gave pages/(name)/ a meaning: in 1.x the folder was a segment, and its
// pages were at /(name)/.... An app that still links to that address - a
// string that starts there, in its own code - would find a 404 where 1.x
// answered: found here, by file and line, with the address to write.
// `files` are the files of pages/; `sources` the app's code, by path from its root
export function groupAddressRefs(files: readonly string[], sources: ReadonlyMap<string, string>): GroupAddressRef[] {
  const groups = [...new Set(files.flatMap((file) => file.split("/").slice(0, -1).filter(isRouteGroup)))];
  if (!groups.length) return [];
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const spelled = groups.map((group) => `${literal(group)}|%28${literal(group.slice(1, -1))}%29`).join("|");
  // a string that is an address of this app: opened by a quote, a path from
  // the root, the folder as one whole segment of it
  const address = new RegExp("[\"'`]((?:/[^\"'`\\s/?#]+)*/(" + spelled + ")((?:/[^\"'`\\s?#]*)?))(?=[\"'`?#])", "gi");
  const refs: GroupAddressRef[] = [];
  for (const [file, source] of sources) {
    if (!source.includes("(") && !/%28/i.test(source)) continue;
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i]!.matchAll(address)) {
        const found = m[1]!;
        // the from of a redirect is the old address on purpose: where it is sent on from
        if (/\bfrom["']?\s*:\s*$/.test(lines[i]!.slice(0, m.index))) continue;
        const group = groups.find((one) => one === m[2] || `%28${one.slice(1, -1)}%29`.toLowerCase() === m[2]!.toLowerCase())!;
        const write =
          found
            .split("/")
            .filter((segment) => !groups.some((one) => one === segment || `%28${one.slice(1, -1)}%29`.toLowerCase() === segment.toLowerCase()))
            .join("/") || "/";
        refs.push({ file, line: i + 1, found, group, write });
      }
    }
  }
  return refs.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

// the app's own code, for groupAddressRefs: pages/ as the build already read
// it, and every other source file of the app
function groupSources(pageSources: ReadonlyMap<string, string>, root = "."): Map<string, string> {
  const sources = new Map<string, string>();
  for (const [file, text] of pageSources) sources.set(`pages/${file}`, text);
  for (const rel of walkSources(root)) {
    const path = rel.replaceAll("\\", "/");
    if (sources.has(path) || !CODE_EXT.has(extname(path).toLowerCase())) continue;
    try {
      if (statSync(join(root, rel)).size > MAX_SOURCE_BYTES) continue;
      sources.set(path, readFileSync(join(root, rel), "utf8"));
    } catch {}
  }
  return sources;
}

export function refuseGroupAddresses(files: readonly string[], pageSources: ReadonlyMap<string, string>, root = "."): void {
  if (!files.some((file) => routeGroups(file).length || file.split("/").slice(0, -1).some(isRouteGroup))) return;
  const refs = groupAddressRefs(files, groupSources(pageSources, root));
  if (!refs.length) return;
  const group = refs[0]!.group;
  throw new Error(
    [
      `pages/${group}/ is a route group since 2.0: a folder in parentheses holds pages and a layout and is no part of their addresses, so its pages moved from /${group}/... to the address without it. This app still names the old address:`,
      ...refs.map((ref) => `  ${ref.file}:${ref.line}: ${ref.found} ${g.dot} write ${ref.write}`),
      `To keep the address 1.x gave it instead, rename the folder so that its name is not in parentheses, and send /${group}/... there from redirects.ts. [BORGO_E4007]`,
    ].join("\n"),
  );
}

// paths the front server answers before the route table is consulted, the
// prefixes themselves included
const RESERVED_PREFIXES: Array<[string, string]> = [
  ["/api", "proxied to the go api"],
  ["/__borgo", "borgo's own dev and push endpoints"],
];
const RESERVED_PATHS: Array<[string, string]> = [
  ["/ws", "the websocket endpoint"],
  ["/healthz", "the health probe"],
  ["/readyz", "the readiness probe"],
];
const METRICS_PATH: [string, string] = ["/metrics", "the metrics endpoint"];

export type DeadRoute = { pattern: string; file: string; owner: string };

export function reservedRoutes(pages: Array<{ pattern: string; file: string }>): DeadRoute[] {
  // /metrics belongs to the go front whether or not its counters are on: a
  // page there is unreachable either way, and the warning must not depend on
  // an environment this build may not be the one deployed with
  const paths = [...RESERVED_PATHS, METRICS_PATH];
  const dead: DeadRoute[] = [];
  for (const { pattern, file } of pages) {
    const exact = paths.find(([path]) => path === pattern);
    const prefix = RESERVED_PREFIXES.find(([start]) => pattern === start || pattern.startsWith(start + "/"));
    const owner = exact?.[1] ?? prefix?.[1];
    if (owner) dead.push({ pattern, file, owner });
  }
  return dead;
}

// printed wherever a route table is about to be believed: `borgo start` on a
// pre-built tree never reaches generateManifest
export function warnDeadRoutes(pages: Array<{ pattern: string; file: string }>): DeadRoute[] {
  const dead = reservedRoutes(pages);
  for (const route of dead) {
    console.warn(
      `  ${c.red(g.err)} pages/${route.file} routes ${route.pattern}, which never reaches the router ` +
        `${g.dot} ${route.owner} answers it first`,
    );
  }
  return dead;
}

async function writeIfChanged(path: string, content: string) {
  const file = Bun.file(path);
  const current = (await file.exists()) ? await file.text() : "";
  if (current !== content) await Bun.write(path, content);
}

// the hydrate export is read without executing the page, so comments, string
// literals and regex literals (quotes that are not quotes) must be told apart
type Scan = { code: string; strings: Array<[number, number]> };

// a `/` starts a regex after an operator, an opener, a statement end or these keywords
const REGEX_BEFORE = /(?:^|[^\p{L}\p{N}_$])(return|typeof|instanceof|in|of|case|do|else|yield|await|void|delete|new|throw)$/u;

function regexCanStart(tail: string): boolean {
  if (!tail) return true;
  if ("(,=:[!&|?{};+-*%~^<>".includes(tail[tail.length - 1])) return true;
  return REGEX_BEFORE.test(tail);
}

export function scanCode(source: string): Scan {
  // split(""), not [...source]: code units, the indices indexOf and lastIndex speak
  const chars = source.split("");
  const strings: Array<[number, number]> = [];
  // blanked, not removed: offsets and line anchors must keep their meaning
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < chars.length; k++) if (chars[k] !== "\n") chars[k] = " ";
  };
  let tail = "";
  const push = (ch: string) => {
    tail = (tail + ch).slice(-12);
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      const nl = source.indexOf("\n", i);
      const end = nl === -1 ? source.length : nl;
      blank(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? source.length : close + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const start = i++;
      let closed = false;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === ch) {
          i++;
          closed = true;
          break;
        }
        // an unterminated ' or " is an apostrophe in jsx text (<p>don't</p>):
        // run to the next quote, it would swallow a real export
        if (source[i] === "\n" && ch !== "`") break;
        i++;
      }
      if (!closed && ch !== "`") {
        i = start + 1;
        push(ch);
        continue;
      }
      // nothing inside a ${...} can be a top-level export: the whole literal is one span
      strings.push([start, i]);
      push(ch);
      continue;
    }
    if (ch === "/" && regexCanStart(tail)) {
      i++;
      let inClass = false;
      while (i < source.length) {
        const r = source[i];
        if (r === "\\") {
          i += 2;
          continue;
        }
        if (r === "\n") break;
        i++;
        if (r === "[") inClass = true;
        else if (r === "]") inClass = false;
        else if (r === "/" && !inClass) break;
      }
      push("/");
      continue;
    }
    if (!/\s/.test(ch)) push(ch);
    i++;
  }
  return { code: chars.join(""), strings };
}

// where a statement begins: a line's start, or after the end of the one before it - an `export` is a top-level statement
const hydrateRe = /(?:^|[;}])[ \t]*export\s+const\s+hydrate\s*(?::[^=\n]+)?=\s*(false|true|["']visible["'])/gm;
// the same export in a spelling that is not read: let, a list, a value that is no literal, export { hydrate }
const hydrateUnread = /(?:^|[;}])[ \t]*export\s+(?:(?:const|let|var)\s+(?:[^;]*,\s*)?hydrate\b|\{[^}]*\bhydrate\s*[,}])/gm;

// `warn` hears of an export that is there and is not read: the page would ship its JavaScript and nobody would know why
export function parseHydrate(source: string, warn?: () => void): "false" | "true" | '"visible"' {
  const { code, strings } = scanCode(source);
  const isCode = (match: RegExpMatchArray) => !strings.some(([from, to]) => match.index! >= from && match.index! < to);
  for (const match of code.matchAll(hydrateRe)) {
    if (isCode(match)) return match[1] === "false" ? "false" : match[1] === "true" ? "true" : '"visible"';
  }
  if (warn && [...code.matchAll(hydrateUnread)].some(isCode)) warn();
  return "true";
}

// `/logo.png` for `public/Logo.png` is served on windows and macos and 404 on
// linux. Reported only when the exact spelling misses and a folded one hits:
// a reference matching nothing is a route, an api path or a runtime name
export type CaseMismatch = { ref: string; onDisk: string[]; source: string };

// the lookbehind refuses `https://cdn/x/Logo.png` and `./logo.png`
const ASSET_REF = /(?<![\p{L}\p{N}.:/_-])\/[\p{L}\p{N}._~%@+-]+(?:\/[\p{L}\p{N}._~%@+-]+)*\.[\p{L}\p{N}]{1,8}/gu;

const CODE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);
const TEXT_EXT = new Set([".html", ".css", ".scss", ".json", ".webmanifest"]);
// at any depth: a linked workspace puts a node_modules under a package
const SKIP_DIRS = new Set(["node_modules", "dist"]);
// the bundler's own output cannot diverge from itself
const SKIP_PATHS = new Set(["public/assets"]);
const MAX_SOURCE_BYTES = 512 * 1024;

// in code only string literals count: a path in a comment or a regex is not a reference
export function scanAssetRefs(source: string, code: boolean): string[] {
  const found: string[] = [];
  if (!code) {
    for (const match of source.matchAll(ASSET_REF)) found.push(match[0]);
    return found;
  }
  const scan = scanCode(source);
  for (const match of scan.code.matchAll(ASSET_REF)) {
    const at = match.index;
    if (scan.strings.some(([from, to]) => at >= from && at < to)) found.push(match[0]);
  }
  return found;
}

function* walkSources(root: string): Generator<string> {
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.name.startsWith(".") || SKIP_PATHS.has(child)) continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(child);
      } else if (entry.isFile()) yield child;
    }
  }
}

export function collectAssetRefs(root = "."): Array<{ url: string; source: string }> {
  const refs: Array<{ url: string; source: string }> = [];
  for (const rel of walkSources(root)) {
    const ext = extname(rel).toLowerCase();
    const code = CODE_EXT.has(ext);
    if (!code && !TEXT_EXT.has(ext)) continue;
    const path = join(root, rel);
    try {
      if (statSync(path).size > MAX_SOURCE_BYTES) continue;
      for (const url of scanAssetRefs(readFileSync(path, "utf8"), code)) refs.push({ url, source: rel });
    } catch {}
  }
  return refs;
}

export function publicAssetUrls(dir = "public"): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true, recursive: true });
  } catch {
    return [];
  }
  const base = dir.replaceAll("\\", "/").replace(/\/+$/, "");
  const urls: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    urls.push(join(entry.parentPath, entry.name).replaceAll("\\", "/").slice(base.length));
  }
  return urls;
}

export function caseOnlyMismatches(
  refs: Iterable<{ url: string; source: string }>,
  urls: Iterable<string>,
): CaseMismatch[] {
  const exact = new Set(urls);
  const folded = new Map<string, string[]>();
  for (const url of exact) {
    const key = url.toLowerCase();
    const hits = folded.get(key);
    if (hits) hits.push(url);
    else folded.set(key, [url]);
  }
  const found: CaseMismatch[] = [];
  const seen = new Set<string>();
  for (const { url, source } of refs) {
    if (exact.has(url)) continue;
    const hits = folded.get(url.toLowerCase());
    if (!hits) continue;
    const key = `${source}\0${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ ref: url, onDisk: [...hits].sort(), source });
  }
  return found.sort((a, b) => a.source.localeCompare(b.source) || a.ref.localeCompare(b.ref));
}

// `Style.scss` compiles on windows; on linux cssSource finds no source, the
// build drops the stylesheet, exits 0 and the site ships unstyled
export const CONVENTIONAL_PATHS = [
  "index.html", "style.scss", "style.css", ...CASED_FOLDERS,
  "env.ts", "middleware.ts", "i18n.ts", "redirects.ts", "fonts.ts", "images.ts", "sitemap.ts", "robots.ts", "feeds.ts",
  "client.config.ts", "llms.ts", "content.ts",
  "theme.ts", "pwa.ts",
];

export function miscasedConventions(
  root = ".",
  names: readonly string[] = CONVENTIONAL_PATHS,
): Array<{ expected: string; onDisk: string }> {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const exact = new Set(entries);
  const folded = new Map<string, string>();
  for (const name of entries) {
    const key = name.toLowerCase();
    if (!folded.has(key)) folded.set(key, name);
  }
  const found: Array<{ expected: string; onDisk: string }> = [];
  for (const name of names) {
    if (exact.has(name)) continue;
    const onDisk = folded.get(name.toLowerCase());
    if (onDisk) found.push({ expected: name, onDisk });
  }
  return found;
}

// a miscased import is NOT always a loud linux build failure (measured): an
// `import()` inside a loader/action/prerender is stripped with the export by
// `trimUnusedImports`, the build is green, and the loader run from source
// throws ENOENT per request; a `hydrate = false` page or `_500.tsx` is never
// bundled either. Same narrowness as the asset rule: only exact-miss, folded-hit
const IMPORT_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".scss"];

// `from` covers import and `export ... from`; bare `import` the side-effect form
const SPEC_PATTERNS = [
  /\bfrom\s*(["'])([^"'\n]+)\1/g,
  /\bimport\s*(["'])([^"'\n]+)\1/g,
  /\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g,
  /\brequire\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g,
];

// relative and root-aliased specifiers: bare ones resolve through
// node_modules, a different mechanism. `@/` is unambiguous - an npm scope is
// never empty, so no package can claim that prefix - and it resolves from
// the app root, which makes it as checkable as `../` without the climb.
// A keyword inside a string is generated code's text (borgo's own
// manifests), not this file's import
export function scanImportSpecifiers(source: string): string[] {
  const { code, strings } = scanCode(source);
  const found = new Set<string>();
  for (const pattern of SPEC_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      const at = match.index;
      if (strings.some(([from, to]) => at >= from && at < to)) continue;
      const spec = match[2];
      if (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("@/")) found.add(spec);
    }
  }
  return [...found];
}

export type DirEntries = (path: string) => string[];

// segment by segment: `./helper` must match `helper.ts`, `helper.tsx` and a
// `helper/` directory alike. Every folded hit, sorted: `Helper.ts` and
// `helper.ts` can sit side by side on a case-sensitive checkout
export function miscasedImport(
  root: string,
  fromDir: string,
  spec: string,
  dir: DirEntries,
): string[] | null {
  const hits = (names: string[]) => (names.length ? [...names].sort() : null);
  let body = spec.split(/[?#]/)[0];
  let at = fromDir;
  // `@/` walks from the app root, wherever the importing file sits: the
  // spelling check must cover the alias exactly as it covers the climb it
  // replaces, or making it the default would silently unguard every import
  if (body.startsWith("@/")) {
    at = "";
    body = body.slice(2);
  }
  const parts = body.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "" || part === ".") continue;
    if (part === "..") {
      // above the app root: nothing read, nothing known
      if (!at) return null;
      at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
      continue;
    }
    const names = dir(at ? join(root, at) : root);
    const folded = part.toLowerCase();
    if (i < parts.length - 1) {
      if (names.includes(part)) {
        at = at ? `${at}/${part}` : part;
        continue;
      }
      return hits(names.filter((name) => name.toLowerCase() === folded));
    }
    if (names.includes(part) || IMPORT_EXT.some((ext) => names.includes(part + ext))) return null;
    return hits(
      names.filter((name) => {
        const lower = name.toLowerCase();
        return lower === folded || IMPORT_EXT.some((ext) => lower === folded + ext);
      }),
    );
  }
  return null;
}

export function miscasedImports(root = "."): CaseMismatch[] {
  const cache = new Map<string, string[]>();
  const dir: DirEntries = (path) => {
    let names = cache.get(path);
    if (!names) {
      try {
        names = readdirSync(path);
      } catch {
        names = [];
      }
      cache.set(path, names);
    }
    return names;
  };
  const found: CaseMismatch[] = [];
  const seen = new Set<string>();
  for (const rel of walkSources(root)) {
    if (!CODE_EXT.has(extname(rel).toLowerCase())) continue;
    const path = join(root, rel);
    try {
      if (statSync(path).size > MAX_SOURCE_BYTES) continue;
      const fromDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      for (const spec of scanImportSpecifiers(readFileSync(path, "utf8"))) {
        const onDisk = miscasedImport(root, fromDir, spec, dir);
        if (!onDisk) continue;
        const key = `${rel}\0${spec}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ ref: spec, onDisk, source: rel });
      }
    } catch {}
  }
  return found.sort((a, b) => a.source.localeCompare(b.source) || a.ref.localeCompare(b.ref));
}

// Bun.build does not know `new URL("./x.png", import.meta.url)` in any
// configuration - measured on bun 1.3.14 in six: the string survives untouched,
// the file is neither emitted nor copied, so it is a 404 under /assets/ after a
// green build, and under ssr a file:// path. Do not read the sources for this:
// colors.ts uses the pattern correctly on the server. Only what survived into
// public/assets is checked, against what public/ holds, so `../logo.svg` is
// silent. Pages never bundled (`hydrate = false`, `_500.tsx`) are invisible
// here; `redactLocalPaths` in server.ts closes that half at render time
export type UnservedRef = { spec: string; url: string; from: string };

// minifier-tolerant, anchored on `import.meta.url`, which nothing can rename
const RUNTIME_URL_REF =
  /new\s+URL\s*\(\s*(["'])(\.{1,2}\/[^"'\n]*)\1\s*,\s*import\s*\.\s*meta\s*\.\s*url\s*\)/g;

export function runtimeUrlRefs(source: string): string[] {
  return inCode(source, RUNTIME_URL_REF).map((match) => match[2]!);
}

// what is written in a string asks for nothing: borgo's own refusals say
// `new URL("./pages", import.meta.url)` to whoever writes a package, and an
// `import * as` of borgo-framework brought them into a bundle and stopped it
function inCode(source: string, asked: RegExp): RegExpMatchArray[] {
  const found = [...source.matchAll(asked)];
  if (!found.length) return found;
  const mask = codeMask(source);
  return found.filter((match) => mask[match.index!] === source[match.index!]);
}

// `import.meta.dir + "/x.png"`: ssr renders the native on-disk path, the
// browser renders "undefined/x.png". Only when concatenated: `typeof
// import.meta.dir` is a bun-or-browser discriminator that works
const META_PATH_CONCAT =
  /(?:\+\s*import\s*\.\s*meta\s*\.\s*(?:dir|path)\b|import\s*\.\s*meta\s*\.\s*(?:dir|path)\s*\+)/g;

export function metaPathConcats(source: string): number {
  return inCode(source, META_PATH_CONCAT).length;
}

// `import.meta.url` in a chunk is that chunk's url, so relative specifiers resolve against this
const ASSET_BASE = "/assets/";

export function unservedRuntimeUrls(
  bundles: Iterable<{ name: string; source: string }>,
  served: Iterable<string>,
  base = ASSET_BASE,
): UnservedRef[] {
  const urls = new Set(served);
  const found: UnservedRef[] = [];
  const seen = new Set<string>();
  for (const { name, source } of bundles) {
    for (const spec of runtimeUrlRefs(source)) {
      let url: string;
      try {
        // the host is arbitrary: only the path is compared
        url = new URL(spec, `http://borgo${base}${name}`).pathname;
      } catch {
        continue;
      }
      if (urls.has(url)) continue;
      const key = `${name}\0${spec}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ spec, url, from: name });
    }
  }
  return found.sort((a, b) => a.from.localeCompare(b.from) || a.spec.localeCompare(b.spec));
}

// from disk, not the build result: one shape after a build and on a tree that already holds one
export function bundleSources(dir = outDir): Array<{ name: string; source: string }> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const bundles: Array<{ name: string; source: string }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    try {
      bundles.push({ name: entry.name, source: readFileSync(join(dir, entry.name), "utf8") });
    } catch {}
  }
  return bundles.sort((a, b) => a.name.localeCompare(b.name));
}

// `kind: "asset"` is exact: the stylesheet is compiled outside the bundler, so
// an asset output exists only because a source imported a file
export function bundledAssetNames(
  outputs: Iterable<{ kind: string; path: string }>,
): string[] {
  const names: string[] = [];
  for (const { kind, path } of outputs) {
    if (kind !== "asset") continue;
    const name = path.replaceAll("\\", "/").split("/").pop()!;
    if (name.endsWith(".map")) continue;
    names.push(name);
  }
  return names.sort();
}

// fatal, not a warning, because none of the three forms works anywhere: an
// emitted `./x-<hash>.png` resolves against the document, not /assets/ (404
// from every route, measured), emitted css is linked by nothing, and the ssr
// pass writes the machine's absolute path into every served document
export type ChannelFault =
  | { kind: "emitted"; name: string }
  | { kind: "url"; from: string; spec: string; url: string }
  | { kind: "dir"; from: string };

export function assetChannelFaults(
  bundles: Iterable<{ name: string; source: string }>,
  served: Iterable<string>,
  emitted: readonly string[] = [],
): ChannelFault[] {
  const faults: ChannelFault[] = [];
  for (const name of emitted) faults.push({ kind: "emitted", name });
  for (const ref of unservedRuntimeUrls(bundles, served)) {
    faults.push({ kind: "url", from: ref.from, spec: ref.spec, url: ref.url });
  }
  for (const { name, source } of bundles) {
    if (metaPathConcats(source)) faults.push({ kind: "dir", from: name });
  }
  return faults;
}

// one wording for the refusal and for the report on a tree already built
export function channelLines(faults: readonly ChannelFault[]): string[] {
  return faults.map((fault) => {
    if (fault.kind === "emitted") {
      return (
        `an import made the bundler write ${c.bold(`public/assets/${fault.name}`)}, which no document points at ` +
        `${g.dot} the url in the bundle resolves against the page, not /assets/: put the file in public/ and name it absolutely`
      );
    }
    if (fault.kind === "dir") {
      return (
        `assets/${fault.from} builds a url out of ${c.bold("import.meta.dir")}, which the browser has not got ` +
        `${g.dot} it is "undefined/..." there and the path on disk in the server-rendered html: put the file in public/ and name it absolutely`
      );
    }
    return (
      `assets/${fault.from} asks the browser for ${c.bold(fault.url)}, and public/ holds no such file ` +
      `${g.dot} new URL(${fault.spec}, import.meta.url) emits nothing: 404 everywhere, and ssr renders the path on disk`
    );
  });
}

// thrown before clearBuildMark(): the tree keeps its mark, so the next `borgo
// start` rebuilds and refuses again instead of serving the leak
export class AssetChannelRefused extends Error {
  readonly lines: string[];
  constructor(faults: readonly ChannelFault[]) {
    super(
      `${faults.length} reference${faults.length === 1 ? "" : "s"} to a file beside its own source - ` +
        "borgo serves public/, and this build would have shipped a url nobody answers " +
        "and the path of this machine inside the rendered html",
    );
    this.name = "AssetChannelRefused";
    this.lines = channelLines(faults);
  }
}

const SHOWN = 10;

// printed, never thrown: these findings work on the author's machine, unlike
// the channel faults. The last line states what was not read
export function warnAssetCase(root = ".", pub = join(root, "public")): number {
  const served = publicAssetUrls(pub);
  const mismatches = caseOnlyMismatches(collectAssetRefs(root), served);
  const conventions = miscasedConventions(root);
  const imports = miscasedImports(root);
  const total = mismatches.length + conventions.length + imports.length;
  if (!total) return 0;
  for (const { expected, onDisk } of conventions) {
    console.warn(
      `  ${c.red(g.err)} borgo opens ${c.bold(expected)} by name and this folder holds ${c.bold(onDisk)} ` +
        `${g.dot} windows and macos resolve it, linux does not`,
    );
  }
  for (const { source, ref, onDisk } of mismatches.slice(0, SHOWN)) {
    console.warn(
      `  ${c.red(g.err)} ${source} references ${c.bold(ref)}, and public/ holds ${c.bold(onDisk.join(", "))} ` +
        `${g.dot} served here, 404 on linux`,
    );
  }
  if (mismatches.length > SHOWN) {
    console.warn(`  ${c.red(g.err)} and ${mismatches.length - SHOWN} more references spelled another way`);
  }
  for (const { source, ref, onDisk } of imports.slice(0, SHOWN)) {
    console.warn(
      `  ${c.red(g.err)} ${source} imports ${c.bold(ref)}, and that folder holds ${c.bold(onDisk.join(", "))} ` +
        `${g.dot} resolved here, not found on linux`,
    );
  }
  if (imports.length > SHOWN) {
    console.warn(`  ${c.red(g.err)} and ${imports.length - SHOWN} more imports spelled another way`);
  }
  console.warn(
    `  ${c.dim(`${g.dot} read: literal absolute paths in html, ts/tsx/js, css/scss and json, and relative import specifiers in ts/tsx/js ${g.dot} not read: a relative url inside a string (<img src="./x.png">, fetch("./x.json")), a url or a specifier built at runtime, a bare package specifier, @import inside css, or a path that comes from the api ${g.dot} a file referenced beside its own source is not warned about at all: assetChannelFaults refuses the build over it`)}`,
  );
  return total;
}

// The build refuses what the boot refuses, for the entries it can read: a
// literal matcher entry that names /api or /__borgo, or is no matcher at all.
// The boot is the authority - it checks the value middleware.ts exports - and
// this exists so `borgo build` fails before a deploy instead of a container
// failing at start. An entry built at runtime is left to the boot.
export function refuseApiMatchers(source: string): void {
  const block = /export\s+const\s+matcher\b[^=]*=\s*\[([\s\S]*?)\]/.exec(source);
  if (!block) return;
  for (const literal of block[1]!.matchAll(/(["'`])((?:(?!\1).)*)\1/g)) {
    const entry = literal[2]!;
    if (entry.includes("${")) continue;
    const reason = matcherRefusal(entry);
    if (reason) throw new Error(`middleware.ts: matcher ${JSON.stringify(entry)} ${reason}`);
  }
}

// i18n.ts at the app root, read in a process of its own: a dev rebuild after
// an edit to it must not be handed the module the first build imported, and
// bun keeps a module once loaded whatever query the specifier carries
export async function readI18n(dir = process.cwd()): Promise<I18n | null> {
  const read = await readAppModule(dir, "i18n.ts", "m.i18n ?? null");
  if (!read) return null;
  const config = read.value as I18n | null;
  if (!config || typeof config !== "object" || !Array.isArray(config.languages)) {
    throw new Error('i18n.ts must export const i18n = defineI18n({ languages: [...] }) from "borgo-framework"');
  }
  // again here: defineI18n is what refuses a malformed table, and an object built by hand skipped it
  return defineI18n(config);
}

// redirects.ts at the app root, read like i18n.ts: in a process of its own,
// so a list computed from content files is computed again on every build
export async function readRedirects(dir = process.cwd()): Promise<Redirect[] | null> {
  return (await readRedirectsFile(dir))?.redirects ?? null;
}

// the whole of redirects.ts: the table, the hosts and the trailing slash,
// any of them. A file that exports none is a mistake, said as one
export async function readRedirectsFile(
  dir = process.cwd(),
): Promise<{ redirects: Redirect[] | null; hosts: CompiledHosts | null; trailingSlash: TrailingSlash | null } | null> {
  const read = await readAppModule(dir, "redirects.ts", "{ redirects: m.redirects ?? null, hosts: m.hosts ?? null, trailingSlash: m.trailingSlash ?? null }");
  if (!read) return null;
  const value = read.value as { redirects: unknown; hosts: unknown; trailingSlash: unknown };
  if (value.redirects === null && value.hosts === null && value.trailingSlash === null) {
    throw new Error('redirects.ts must export const redirects = defineRedirects([...]) from "borgo-framework" - or hosts = defineHosts({ ... }), or trailingSlash');
  }
  if (value.redirects !== null && !Array.isArray(value.redirects)) {
    throw new Error('redirects.ts must export const redirects = defineRedirects([...]) from "borgo-framework"');
  }
  return {
    redirects: value.redirects as Redirect[] | null,
    hosts: value.hosts === null ? null : compileHosts(value.hosts),
    trailingSlash: value.trailingSlash === null ? null : checkTrailingSlash(value.trailingSlash),
  };
}

// sites.ts, read like i18n.ts: the sites one process serves, checked again -
// defineSites is what refuses a malformed table, and data built by hand skipped it
export async function readSites(dir = process.cwd()): Promise<Sites | null> {
  const read = await readAppModule(dir, "sites.ts", "m.sites ? { default: m.sites.default, sites: Object.fromEntries(Object.entries(m.sites.sites).map(([id, s]) => [id, { origin: s.origin, hosts: s.hosts, ...(s.data === null ? {} : { data: s.data }), ...(s.analytics ? { analytics: s.analytics } : {}) }])) } : null");
  if (!read) return null;
  const value = read.value as SitesConfig | null;
  if (!value || typeof value !== "object" || !value.sites) {
    throw new Error('sites.ts must export const sites = defineSites({ sites: { ... } }) from "borgo-framework"');
  }
  return defineSites(value);
}

// what sites.ts leaves no room for: an origin of a file of its own - each site
// is written under the site's - and a name of hosts that moves a site's name
export function refuseSitesConflicts(
  sites: Sites,
  files: { i18n?: { origin?: string } | null; sitemap?: { origin?: string } | null; feeds?: { origin?: string } | null; llms?: { origin?: string } | null },
  hosts: CompiledHosts | null,
): void {
  for (const [file, value] of [["i18n.ts", files.i18n], ["sitemap.ts", files.sitemap], ["feeds.ts", files.feeds], ["llms.ts", files.llms]] as const) {
    if (value?.origin) throw new Error(`${file}: origin - with sites.ts every site is written under its own origin; leave origin out of ${file}`);
  }
  const owner = new Map(sites.ids.flatMap((id) => sites.sites[id]!.hosts.map((h) => [h, id] as const)));
  for (const r of hosts?.redirects ?? []) {
    const moved = [...owner.keys()].find((h) => hostMatches(r.from, h));
    if (moved) throw new Error(`redirects.ts: hosts sends ${moved} to ${r.to}, and ${moved} is a name of sites.${owner.get(moved)} - a name answers for its site or moves, not both`);
  }
  const to = hosts?.canonical?.to;
  if (to && !sites.ids.some((id) => sites.sites[id]!.origin === to)) {
    throw new Error(`redirects.ts: hosts.canonical sends a name no site answers under to ${to}, which is no site's origin - name one of ${sites.ids.map((id) => sites.sites[id]!.origin).join(", ")}, or leave to out for the default site's`);
  }
}

// images.ts, read like redirects.ts: the settings the build makes images/ with
export async function readImagesConfig(dir = process.cwd()): Promise<ImagesConfig | null> {
  const read = await readAppModule(dir, "images.ts", "m.images ?? null");
  if (!read) return null;
  if (!read.value || typeof read.value !== "object" || Array.isArray(read.value)) {
    throw new Error('images.ts must export const images = defineImages({ ... }) from "borgo-framework"');
  }
  // again here: defineImages is what refuses a malformed setting, and an object built by hand skipped it
  return checkImagesConfig(read.value, "images.ts: images");
}

// theme.ts, read like redirects.ts: its settings, as data the manifest carries
export async function readTheme(dir = process.cwd()): Promise<ThemeSettings | null> {
  const read = await readAppModule(dir, "theme.ts", "m.theme ?? null");
  if (!read) return null;
  if (!read.value || typeof read.value !== "object" || Array.isArray(read.value)) {
    throw new Error('theme.ts must export const theme = defineTheme({ default: "system" }) from "borgo-framework"');
  }
  // again here: defineTheme is what refuses a wrong default, and an object built by hand skipped it
  return defineTheme(read.value as ThemeConfig);
}

// sitemap.ts, robots.ts, feeds.ts and llms.ts, read like redirects.ts: their
// data, the functions in them dropped. The render service imports the modules
export async function readSiteFiles(dir = process.cwd()): Promise<{ sitemap: Sitemap | null; robots: Robots | null; feeds: Feeds | null; llms: Llms | null }> {
  const read = async <T>(file: string, name: string, define: string, check: (value: Record<string, unknown>) => void): Promise<T | null> => {
    const module = await readAppModule(dir, file, `m.${name} ?? null`);
    if (!module) return null;
    const value = module.value;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${file} must export const ${name} = ${define}({ ... }) from "borgo-framework"`);
    }
    check(value as Record<string, unknown>);
    return value as T;
  };
  const sitemap = ahead(read<Sitemap>("sitemap.ts", "sitemap", "defineSitemap", checkSitemapShape));
  const robots = ahead(read<Robots>("robots.ts", "robots", "defineRobots", checkRobotsShape));
  const feeds = ahead(read<Feeds>("feeds.ts", "feeds", "defineFeeds", checkFeedsShape));
  const llms = ahead(read<Llms>("llms.ts", "llms", "defineLlms", checkLlmsShape));
  return { sitemap: await sitemap, robots: await robots, feeds: await feeds, llms: await llms };
}

// anchored like hydrateRe: a top-level `export const csp`
const cspRe = /^[ \t]*export\s+const\s+csp\b/gm;

export function declaresCsp(source: string): boolean {
  const { code, strings } = scanCode(source);
  for (const match of code.matchAll(cspRe)) {
    if (!strings.some(([from, to]) => match.index >= from && match.index < to)) return true;
  }
  return false;
}

// A page's or a layout's csp, checked when the app builds: each file that
// declares one is read in a process of its own, as redirects.ts is. A file
// that does not load on its own - one that imports an image of images/,
// which only the server's loader reads - is checked when the server boots
// instead, before a port is bound, and the build says so
export async function checkPageCsp(
  files: readonly string[],
  sources: ReadonlyMap<string, string>,
  dir = process.cwd(),
  dev = false,
  // (packages) what a file of a package exports is held to the package's record
  each?: (file: string, value: unknown) => void,
): Promise<void> {
  const declaring = files.filter((f) => declaresCsp(sources.get(f) ?? ""));
  await Promise.all(
    declaring.map(async (file) => {
      let read: { value: unknown } | null;
      try {
        read = await readAppModule(dir, `pages/${file}`, "m.csp ?? null");
      } catch {
        console.warn(`  ${c.terracotta(g.change)} pages/${file} declares a csp and does not load on its own ${g.dot} it is checked when the server boots`);
        return;
      }
      if (read && read.value !== null) {
        each?.(file, read.value);
        checkCsp(read.value, `pages/${file}: csp`, { dev });
      }
    }),
  );
}

// .borgo/page-routes.d.ts: every address pattern the router answers, in the
// brackets a page file names it by, as keys of PageRoutes - what href()
// checks a route against. The patterns are the routed ones, so a page of
// pages/[lang]/ is listed once per language at its translated address, which
// is the address href() has to put together. Sorted, so a rebuild that adds
// nothing writes nothing.
//
// theme.ts's own themes and axes are in it too (AppTheme), in an app that has any.
//
// And the islands of other frameworks, each with its props (adapter-build.ts).
export function pageRoutesTypes(patterns: readonly string[], theme: ThemeSettings | null = null, islands: readonly string[] = []): string {
  const keys = [...new Set(patterns.map(patternToKey))].sort();
  return [
    "// generated by borgo - do not edit",
    "// the pages href() takes, from pages/: name this file in tsconfig.json's include",
    "export {};",
    'declare module "borgo-framework" {',
    "  interface PageRoutes {",
    ...keys.map((key) => `    ${JSON.stringify(key)}: true;`),
    "  }",
    ...themeTypes(theme),
    ...islands,
    "}",
    "",
  ].join("\n");
}

// the islands of islands/ that an adapter of client.config.ts answers for
const adapterIslandsOf = (config: ClientConfig | null) => (config?.adapters?.length ? listAdapterIslands(checkAdapters(config.adapters)) : []);

// images.ts's runtime settings, for the go front to read at boot: it serves
// /_image by them, and <Image> writes its addresses by the same widths and
// formats. borgo dev asks for them before its first build of the pages, since
// it starts the go side first
export async function writeRuntimeImages(config = readImagesConfig(), dev = false) {
  const runtime = resolveRuntimeImages(await config);
  if (runtime) await writeIfChanged(`${genDir}/images.json`, `${JSON.stringify(runtimeImagesFile(runtime, dev))}\n`);
  else rmSync(`${genDir}/images.json`, { force: true });
  return runtime;
}

// a read started before its turn: what is wrong with the file is still said
// where the file is asked for, so the first error of a build stays the same one
function ahead<T>(read: Promise<T>): Promise<T> {
  read.catch(() => {});
  return read;
}

function themeTypes(theme: ThemeSettings | null): string[] {
  const oneOf = (words: readonly string[]) => words.map((word) => JSON.stringify(word)).join(" | ");
  if (!theme?.themes && !theme?.axes) return [];
  return [
    "  interface AppTheme {",
    ...(theme.themes ? [`    themes: ${oneOf(Object.keys(theme.themes))};`] : []),
    ...(theme.axes ? [`    axes: { ${Object.entries(theme.axes).map(([axis, values]) => `${JSON.stringify(axis)}: ${oneOf(values)}`).join("; ")} };`] : []),
    "  }",
  ];
}

// page file -> the files of the layouts around it, outermost first, from the
// same chain the manifest imports them by
export function layoutFilesOf(pageFiles: readonly string[], layoutsFor: (file: string) => string[]): Record<string, string[]> {
  const chains: Record<string, string[]> = {};
  for (const file of [...pageFiles].sort()) chains[file] = layoutsFor(file).map((dir) => `${dir ? dir + "/" : ""}_layout.tsx`);
  return chains;
}

// the record of each package as the last manifest checked it, by name
let buildSurfaces: { dev: boolean; record: Record<string, string> } | null = null;

export const NO_PAGES = "no pages/ directory here - run borgo from the app root (the folder holding pages/)";

export async function generateManifest(dev = false, imagesConfig?: Promise<ImagesConfig | null>, clientConfig?: ClientConfig | null) {
  const adapterIslands = adapterIslandsOf(clientConfig === undefined ? await readClientConfig() : clientConfig);
  if (!existsSync("pages")) {
    throw new Error(NO_PAGES);
  }
  // before the first generated file: that is what a later boot mistakes for a finished build
  markBuildStarted();
  // each of these files is read by a process of its own, a tenth of a second
  // and more: together, not one after the other
  const reads = {
    i18n: ahead(readI18n()),
    redirects: ahead(readRedirectsFile()),
    site: ahead(readSiteFiles()),
    sites: ahead(readSites()),
    theme: ahead(readTheme()),
    images: imagesConfig ?? ahead(readImagesConfig()),
  };
  const files = [...new Glob("**/*.tsx").scanSync("pages")]
    .map((f) => f.replaceAll("\\", "/"))
    .sort();

  const special = (f: string) => f.split("/").pop()!.startsWith("_");

  // packages.ts: the pages each package mounts join the route table under the
  // names a file of pages/ would have from there ("../node_modules/cms/pages/a.tsx")
  const packages = await readPackages();
  if (packages) checkPackages(packages);
  const mounted = packages ? mountPages(packages) : [];
  registerPackagePages(mounted);
  buildPackages = { dir: process.cwd(), list: packages, mounted };
  const packageFiles = mounted.flatMap((m) => m.files);
  const mountedOf = (file: string) => (mounted.length ? (mounted.find((m) => file.startsWith(`${m.key}/`)) ?? null) : null);

  const sources = new Map<string, string>();
  for (const f of [...files, ...packageFiles]) sources.set(f, await Bun.file(`pages/${f}`).text());

  // a full basename: `endsWith("_layout.tsx")` made pages/post_layout.tsx a
  // phantom layout importing "../pages/post/_layout"
  // (2.0) the folders (@name)/ are the layouts' slots: their files are no pages
  const slotPlan = planSlots(files);
  const appLayoutDirs = files
    .filter((f) => !slotPlan.isSlotFile(f) && (f === "_layout.tsx" || f.endsWith("/_layout.tsx")))
    .map((f) => f.slice(0, -"_layout.tsx".length).replace(/\/$/, ""));
  // the app's first, so that a layout's number does not move when a package is listed
  const layoutDirs = [...appLayoutDirs, ...packageFiles.filter((f) => f.endsWith("/_layout.tsx")).map((f) => f.slice(0, -"/_layout.tsx".length))];
  // a package's page: the app's layouts above its mount, by address, then its
  // own. Known once the app's pages are routed (below): a translation of
  // i18n.ts moves the addresses a folder of pages/[lang]/ is above
  const chains = new Map<string, AppChain>();
  const aboveMount = (m: MountedPackage) => chains.get(m.name)?.chain ?? [];

  const layoutsFor = (file: string) => {
    const pkg = mountedOf(file);
    if (pkg) return [...aboveMount(pkg), ...packageLayoutsOf(pkg, file, layoutDirs)];
    const parts = file.split("/").slice(0, -1);
    const chain: string[] = [];
    for (let i = 0; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (layoutDirs.includes(dir)) chain.push(dir);
    }
    return chain;
  };

  const errorPages = ["_404.tsx", "_500.tsx"].filter((f) => files.includes(f));
  slotPlan.check([...files.filter((f) => !special(f) && !slotPlan.isSlotFile(f)), ...errorPages]);
  for (const f of files) {
    if (!slotPlan.isSlotFile(f) || special(f)) continue;
    const refusal = slotPageRefusal(f, exportScannerTsx.scan(sources.get(f)!).exports);
    if (refusal) throw new Error(refusal);
  }
  const pageFiles = files
    .filter((f) => !special(f) && !slotPlan.isSlotFile(f))
    .map((file) => ({ file, pattern: filePathToPattern(file) }))
    .sort((a, b) => compareRoutes(a.pattern, b.pattern));
  refuseUnroutable(pageFiles);
  for (const note of slotLookalikes(files)) console.warn(`  ${c.terracotta(g.change)} ${note}`);
  refuseGroupAddresses(files, sources);

  // i18n.ts names the languages: every page under pages/[lang]/ becomes one
  // route per language, at its translated address
  const i18n = await reads.i18n;
  const appPages: LocalizedRoute[] = i18n ? localizeRoutes(pageFiles, i18n) : pageFiles;
  // a package's pages after the app's are known, at the addresses the app's
  // really have: an address two files claim is refused, whoever they are
  const packagePages = mounted.flatMap((m) => m.pages.map((page) => ({ file: page.file, pattern: page.pattern })));
  if (packagePages.length) {
    refuseUnroutable(packagePages);
    refuseMountCollisions(appPages, mounted);
  }
  // an address of the app's a package's page would answer first, and the
  // layouts of the app that stand above each mount - or the build stops
  const takenOver = refuseMountOverlaps(appPages, mounted, packages?.choices);
  for (const m of mounted) {
    chains.set(
      m.name,
      appLayoutChain(m.name, m.mount, appLayoutDirs, {
        languages: i18n ? [...new Set(i18n.languages.map((lang) => languagePrefix(i18n, lang)))].map((prefix) => prefix.split("/").filter(Boolean)) : undefined,
        routes: appPages,
        under: packages?.choices[m.name]?.under,
      }),
    );
  }
  for (const m of mounted) {
    if (m.layout !== "app") continue;
    for (const dir of aboveMount(m)) {
      const slot = files.find((f) => (dir ? f.startsWith(`${dir}/`) : true) && isSlotFolder((dir ? f.slice(dir.length + 1) : f).split("/")[0]!));
      if (slot) {
        throw new Error(
          `package ${m.name} is mounted at ${m.mount} inside the app's layout pages/${dir ? dir + "/" : ""}_layout.tsx, which has slots (pages/${slot}): a package's pages have no page for a slot - ` +
            `mount it with pages.layout "own", where the app's guards above ${m.mount} still run [BORGO_E9013]`,
        );
      }
    }
  }
  // what each package adds, against what the app accepted of it: packages.lock.json
  const packageHeads = new Map<string, PackageHeads>();
  // each package's notes for coding agents, read once in a build: the lock's
  // hash and the block of AGENTS.md are of this one text
  const packageNotes = new Map<string, string | null>();
  if (packages) {
    const goHalf = readGoPackages() ?? [];
    const surfaces: Record<string, PackageSurface> = {};
    for (const pkg of packages) {
      // asked once per mode in a build: the lock, the manifest and
      // .borgo/packages.json are written from this one answer
      packageHeads.set(pkg.name, resolveHeads(pkg));
      packageNotes.set(pkg.name, agentsText(pkg));
      const m = mounted.find((one) => one.name === pkg.name);
      const { name: _name, module: _module, ...go } = (goHalf.find((one) => one.name === pkg.name) ?? {}) as Record<string, unknown>;
      surfaces[pkg.name] = packageSurface(pkg, {
        pages: m?.pages.map((one) => one.pattern),
        behind: m ? aboveMount(m).map((dir) => `pages/${dir ? dir + "/" : ""}_layout.tsx`) : undefined,
        notBehind: m ? chains.get(m.name)!.skipped.map((dir) => `pages/${dir ? dir + "/" : ""}_layout.tsx`) : undefined,
        over: takenOver[pkg.name],
        go: Object.keys(go).length ? go : null,
        heads: packageHeads.get(pkg.name),
        agents: notesHash(packageNotes.get(pkg.name)!),
      });
    }
    // a package mounted in main.go that packages.ts does not list has a Go half alone
    for (const one of goHalf) {
      if (Object.hasOwn(surfaces, one.name)) continue;
      const { name: _name, module: _module, ...go } = one as unknown as Record<string, unknown>;
      surfaces[one.name] = { go };
    }
    checkLock(surfaces);
    buildSurfaces = { dev, record: Object.fromEntries(packages.map((pkg) => [pkg.name, bootText(pkg, dev, packageHeads.get(pkg.name)![dev ? "dev" : "build"])])) };
  } else if (existsSync(PACKAGES_LOCK) || (readGoPackages() ?? []).length) {
    const surfaces: Record<string, PackageSurface> = {};
    for (const one of readGoPackages() ?? []) {
      const { name: _name, module: _module, ...go } = one as unknown as Record<string, unknown>;
      surfaces[one.name] = { go };
    }
    checkLock(surfaces);
  }
  const pages: LocalizedRoute[] = packagePages.length ? [...appPages, ...packagePages].sort((a, b) => compareRoutes(a.pattern, b.pattern)) : appPages;
  const moduleOf = new Map<string, string>();
  for (const p of pages) if (!moduleOf.has(p.file)) moduleOf.set(p.file, `page${moduleOf.size}`);
  const localizedFields = (p: LocalizedRoute) =>
    (p.i18n ? `, i18n: ${JSON.stringify(p.i18n)}` : "") + (p.fixed ? `, fixed: ${JSON.stringify(p.fixed)}` : "");

  warnDeadRoutes(pages);
  await checkPageCsp([...files, ...packageFiles], sources, process.cwd(), dev, (file, value) => {
    // a page or a layout of a package: its csp is no wider than the record's,
    // which is the one packages.lock.json pins. A file the build cannot load
    // on its own, or whose export this reading of its text misses, is held to
    // the same by the server before it listens (packages-runtime.ts)
    const m = mountedOf(file);
    const pkg = m && packages?.find((one) => one.name === m.name);
    const why = m && pkg ? pageCspRefusal(pkg, file.slice(m.key.length + 1), value) : null;
    if (why) throw Object.assign(new Error(why), { code: "BORGO_E9020" });
  });
  const redirectsFile = await reads.redirects;
  // i18n.ts's "as-needed" sends /<default language>/... to the address without
  // it: entries of the same table, after the app's own, and not where the app
  // wrote a redirect of that address itself
  const ownRedirects = redirectsFile?.redirects ?? null;
  const shapeOfFrom = (from: unknown) => (typeof from === "string" ? from.replace(/\[\[?(\.\.\.)?\w+\]?\]/g, ":") : "");
  const languageRedirects = (i18n ? asNeededRedirects(i18n) : []).filter(
    (ours) => !(Array.isArray(ownRedirects) ? ownRedirects : []).some((own) => shapeOfFrom((own as { from?: unknown } | null)?.from) === shapeOfFrom(ours.from)),
  );
  const redirectEntries = languageRedirects.length && (ownRedirects === null || Array.isArray(ownRedirects)) ? [...(ownRedirects ?? []), ...languageRedirects] : ownRedirects;
  const hosts = redirectsFile?.hosts ?? null;
  const trailingSlash = redirectsFile?.trailingSlash ?? null;
  const redirects = redirectEntries
    ? compileRedirects(redirectEntries, pages.map((p) => p.pattern), (path) => existsSync(`public${path}`) && statSync(`public${path}`).isFile())
    : null;

  const site = await reads.site;
  const sites = await reads.sites;
  if (sites) refuseSitesConflicts(sites, { i18n, ...site }, hosts);
  if (existsSync(TENANTS_FILE)) refuseWithTenants({ sites, i18n, ...site });
  const theme = await reads.theme;
  const imagesRuntime = await writeRuntimeImages(reads.images, dev);
  // the list of other sites goes to the pages too: an <Image> of an address off it says so where it is written
  const imagesForPages = imagesRuntime
    ? { widths: imagesRuntime.widths, formats: imagesRuntime.formats, ...(imagesRuntime.remote ? { remote: imagesRuntime.remote.patterns } : {}) }
    : null;
  await writeIfChanged(
    `${genDir}/images-runtime.gen.ts`,
    ["// generated by borgo - do not edit", `export const imagesRuntime: unknown = ${JSON.stringify(imagesForPages)};`, ""].join("\n"),
  );
  if (theme) {
    const conflict = themePathConflict(
      pages.map((p) => p.pattern),
      (redirects ?? []).map((r) => r.from),
      (path) => existsSync(`public${path}`) && statSync(`public${path}`).isFile(),
    );
    if (conflict) throw new Error(`theme.ts: ${conflict} - move it, or leave theme.ts out`);
  }
  // pwa.ts: the manifest, the head's tags and an iphone's pictures, planned
  // here where the routes it names are known and written after the bundle
  const pwaConfig = await readPwa();
  const pwa = pwaConfig ? await planPwa(pwaConfig, { routes: pages, i18n, trailingSlash, themed: Boolean(theme) }) : null;
  refuseSiteFileConflicts(
    { ...site, i18n, routes: pages, redirects },
    (path) => existsSync(`public${path}`) && statSync(`public${path}`).isFile(),
    (dir) => existsSync(`public${dir}`) && readdirSync(`public${dir}`).length > 0,
  );
  // a file whose origin is given where the app runs: built, and said once
  for (const file of sites || existsSync(TENANTS_FILE) ? [] : originsNeeded({ ...site, i18n, routes: pages, origin: runtimeOrigin() })) {
    console.warn(`  ${c.terracotta(g.change)} ${file} names no origin, nor does i18n.ts ${g.dot} the app boots only where ${ORIGIN_ENV} is set, https://example.com`);
  }

  const layoutName = (dir: string) => `layout${layoutDirs.indexOf(dir)}`;
  // (packages) a package mounted with its own layout is not framed by the
  // app's layouts above its mount, and is still behind them: each is there as
  // a gate - its guard, then its loader - that renders nothing of its own
  const gateDirs = [...new Set(mounted.filter((m) => m.layout === "own").flatMap(aboveMount))];
  const gateName = (dir: string) => `gate${layoutDirs.indexOf(dir)}`;
  const chainFor = (file: string) => {
    const pkg = mountedOf(file);
    if (!pkg || pkg.layout !== "own") return layoutsFor(file).map(layoutName).join(", ");
    const above = aboveMount(pkg);
    return layoutsFor(file).map((dir, at) => (at < above.length ? gateName(dir) : layoutName(dir))).join(", ");
  };
  const layoutImports = [
    ...(gateDirs.length ? ['import { gateLayout } from "borgo-framework/router";'] : []),
    ...layoutDirs.map((dir) => `import * as ${layoutName(dir)} from "../pages/${dir ? dir + "/" : ""}_layout";`),
    ...gateDirs.map((dir) => `const ${gateName(dir)} = gateLayout(${layoutName(dir)}, ${JSON.stringify(`${dir ? dir + "/" : ""}_layout.tsx`)});`),
  ];

  // the slot pages each route shows, one object per layout of its chain;
  // nothing for a route none of whose layouts has a slot, which is then
  // written as it always was
  const slotsOf = new Map<string, Array<Record<string, string>>>();
  const shownSlots = (file: string) => {
    // a package's page is in no slot plan: refused above where a layout around it has slots
    if (mountedOf(file)) return null;
    if (!slotsOf.has(file)) slotsOf.set(file, slotPlan.of(file));
    const shown = slotsOf.get(file)!;
    return shown.some((layer) => Object.keys(layer).length) ? shown : null;
  };
  // the interceptors of the layouts above each page: asked for by a navigation
  // from it, so the 404 page, which no navigation is from, has none
  const interceptsOf = new Map<string, ReturnType<SlotPlan["intercepts"]>>();
  const isServerPage = (file: string) => parseHydrate(sources.get(file)!) === "false";
  for (const { file } of pageFiles) {
    const found = slotPlan.intercepts(file);
    for (const one of found) {
      if (!isServerPage(one.target)) continue;
      if (!rendererSwitches().navigationBuild) {
        throw new Error(
          `pages/${one.file} intercepts pages/${one.target}, which says hydrate = false: a page that ships no JavaScript is never reached by a client navigation, so nothing is ever shown in its place - delete the interceptor, let the page hydrate, or build and start with BORGO_ENGINE=2 and BORGO_NAVIGATION=1, which go from one such page to another without loading it [BORGO_E4006]`,
        );
      }
      // from a hydrated page a server page is a page of its own: only another server page has it over itself
      if (!pageFiles.some((page) => isServerPage(page.file) && slotPlan.intercepts(page.file).some((it) => it.file === one.file))) {
        throw new Error(
          `pages/${one.file} intercepts pages/${one.target}, which says hydrate = false, and every page under its layout hydrates: such a page is shown over one that says hydrate = false too, so nothing is ever shown in its place - delete the interceptor, or let pages/${one.target} hydrate [BORGO_E4006]`,
        );
      }
    }
    if (found.length) interceptsOf.set(file, found);
  }
  const slotModules = [
    ...new Set([
      ...[...pageFiles.map((p) => p.file), ...errorPages].flatMap((file) => (shownSlots(file) ?? []).flatMap((layer) => Object.values(layer))),
      ...[...interceptsOf.values()].flatMap((found) => found.map((one) => one.file)),
    ]),
  ].sort();
  const slotName = (file: string) => `slot${slotModules.indexOf(file)}`;
  const slotImport = (file: string) => `import * as ${slotName(file)} from "../pages/${file.replace(/\.tsx$/, "")}";`;
  // (`client`: what the bundle of the hydrated pages holds. An interceptor of a server page is drawn on the server)
  const slotsField = (file: string, client = false) => {
    const shown = shownSlots(file);
    if (!shown) return "";
    const layer = (slots: Record<string, string>) => {
      const entries = Object.entries(slots).map(([name, slot]) => `${JSON.stringify(name)}: ${slotName(slot)}`);
      return entries.length ? `{ ${entries.join(", ")} }` : "{}";
    };
    return `, slots: [${shown.map(layer).join(", ")}]${interceptsField(file, client)}`;
  };
  const interceptsField = (file: string, client: boolean) => {
    const found = interceptsOf.get(file)?.filter((one) => !client || !isServerPage(one.target));
    if (!found?.length) return "";
    return `, intercepts: [${found.map((one) => `{ layout: ${one.layout}, slot: ${JSON.stringify(one.slot)}, target: ${JSON.stringify(one.target)}, module: ${slotName(one.file)} }`).join(", ")}]`;
  };

  const specialRoute = (file: string, name: string) =>
    files.includes(file)
      ? `export const ${name}: Route | null = { pattern: "*", file: ${JSON.stringify(file)}, module: ${name}Page, layouts: [${chainFor(file)}]${slotsField(file)} };`
      : `export const ${name}: Route | null = null;`;

  // middleware.ts at the root of the app: imported by this server manifest
  // only, never by a client entry, so it cannot reach a browser bundle
  const hasMiddleware = existsSync("middleware.ts");
  if (hasMiddleware) refuseApiMatchers(await Bun.file("middleware.ts").text());

  const manifest = [
    "// generated by borgo - do not edit",
    'import type { Route } from "borgo-framework/router";',
    ...layoutImports,
    ...slotModules.map(slotImport),
    ...[...moduleOf].map(([file, name]) => `import * as ${name} from "../pages/${file.replace(/\.tsx$/, "")}";`),
    ...(files.includes("_404.tsx") ? ['import * as notFoundPage from "../pages/_404";'] : []),
    ...(files.includes("_500.tsx") ? ['import * as serverErrorPage from "../pages/_500";'] : []),
    ...(hasMiddleware ? ['import * as pageMiddlewareModule from "../middleware";'] : []),
    ...(i18n ? ['import { i18n as i18nConfig } from "../i18n";'] : []),
    ...(site.sitemap ? ['import { sitemap as sitemapConfig } from "../sitemap";'] : []),
    ...(site.robots ? ['import { robots as robotsConfig } from "../robots";'] : []),
    ...(site.feeds ? ['import { feeds as feedsConfig } from "../feeds";'] : []),
    ...(site.llms ? ['import { llms as llmsConfig } from "../llms";'] : []),
    ...(sites ? ['import { sites as sitesConfig } from "../sites";'] : []),
    ...(packages ? ['import packagesConfig from "../packages";'] : []),
    "",
    "export const routes: Route[] = [",
    ...pages.map(
      (p) =>
        `  { pattern: ${JSON.stringify(p.pattern)}, file: ${JSON.stringify(p.file)}, module: ${moduleOf.get(p.file)}, layouts: [${chainFor(p.file)}]${slotsField(p.file)}${localizedFields(p)} },`,
    ),
    "];",
    specialRoute("_404.tsx", "notFound"),
    specialRoute("_500.tsx", "serverError"),
    hasMiddleware
      ? "export const pageMiddleware: unknown = pageMiddlewareModule;"
      : "export const pageMiddleware: unknown = null;",
    ...(i18n ? ["export const i18n: unknown = i18nConfig;"] : []),
    ...(redirects ? [`export const redirects: unknown = ${JSON.stringify(redirects)};`] : []),
    ...(hosts ? [`export const hosts: unknown = ${JSON.stringify(hosts)};`] : []),
    ...(trailingSlash ? [`export const trailingSlash: unknown = ${JSON.stringify(trailingSlash)};`] : []),
    ...(site.sitemap ? ["export const sitemap: unknown = sitemapConfig;"] : []),
    ...(site.robots ? ["export const robots: unknown = robotsConfig;"] : []),
    ...(site.feeds ? ["export const feeds: unknown = feedsConfig;"] : []),
    ...(site.llms ? ["export const llms: unknown = llmsConfig;"] : []),
    ...(sites ? ["export const sites: unknown = sitesConfig;"] : []),
    // packages.ts: the list the render service reads its head tags, its policy and its settings from
    ...(packages ? ["export const packages: unknown = packagesConfig;"] : []),
    // what the build checked of each record, for the boot to hold the record to
    ...(packages ? [`export const packagesChecked: Record<string, string> = ${JSON.stringify(buildSurfaces?.record ?? {})};`] : []),
    // and which package each mounted page file is of, for `borgo routes`
    ...(mounted.length ? [`export const packageFiles: Record<string, { package: string; file: string }> = ${JSON.stringify(Object.fromEntries(mounted.flatMap((m) => m.files.map((f) => [f, { package: m.name, file: f.slice(m.key.length + 1) }]))))};`] : []),
    ...(theme ? [`export const theme: unknown = ${JSON.stringify(theme)};`] : []),
    ...(pwa ? [`export const pwaHead: unknown = ${JSON.stringify(pwa.head)};`] : []),
    ...(imagesForPages ? [`export const imagesRuntime: unknown = ${JSON.stringify(imagesForPages)};`] : []),
    // each page's layout files, outermost first: what `borgo routes` prints
    `export const layoutFiles: Record<string, string[]> = ${JSON.stringify(layoutFilesOf([...moduleOf.keys(), ...["_404.tsx", "_500.tsx"].filter((f) => files.includes(f))], layoutsFor))};`,
    // and each page's slot files, per layout of its chain - in an app that has slots
    ...(slotModules.length
      ? [
          `export const slotFiles: Record<string, Array<Record<string, string>>> = ${JSON.stringify(
            Object.fromEntries([...moduleOf.keys(), ...errorPages].sort().flatMap((file) => (shownSlots(file) ? [[file, shownSlots(file)!]] : []))),
          )};`,
        ]
      : []),
    // and the interceptors a navigation from each page may be shown in
    ...(interceptsOf.size
      ? [
          `export const interceptFiles: Record<string, Array<{ layout: number; slot: string; file: string; target: string }>> = ${JSON.stringify(
            Object.fromEntries([...interceptsOf].sort(([a], [b]) => (a < b ? -1 : 1))),
          )};`,
        ]
      : []),
    "",
  ].join("\n");
  await writeIfChanged(`${genDir}/routes.gen.tsx`, manifest);
  // the hosts and the trailing slash, for the go front to read at boot: a
  // name the site moved is answered from the first request, before the
  // render service has handed anything over
  // and sites.ts's names and origins: which site a Host is for
  if (hosts || trailingSlash || sites) {
    await writeIfChanged(`${genDir}/site.json`, `${JSON.stringify({ ...(hosts ? { hosts } : {}), ...(trailingSlash ? { trailingSlash } : {}), ...(sites ? { sites: compileSites(sites) } : {}) })}\n`);
  } else {
    rmSync(`${genDir}/site.json`, { force: true });
  }

  // (dev) the frames of every page the browser renders, and the islands, by a
  // way in of their own: how an edit of one reaches a page that is open (dev-graph.ts)
  const devFrames = (rows: string[]) => [
    "// generated by borgo - do not edit",
    'import type { ClientRoute } from "borgo-framework/runtime";',
    ...(adapterIslands.length ? ['import { islands as ours } from "./islands.gen";', 'import { adapters } from "./adapters.gen";'] : ['import { islands } from "./islands.gen";']),
    ...layoutImports,
    ...slotModules.filter((file) => clientSlotFiles.has(file)).map(slotImport),
    "",
    'export const frames: Record<string, Pick<ClientRoute, "layouts" | "slots" | "intercepts">> = {',
    ...rows.map((file) => `  ${JSON.stringify(file)}: { layouts: [${chainFor(file)}]${slotsField(file, true)} },`),
    "};",
    adapterIslands.length ? "export const islands = { ...ours, ...adapters };" : "export { islands };",
    "",
  ].join("\n");

  // hydrate=false pages ship no js at all
  const hydrateOf = new Map<string, string>();
  for (const file of [...pages.map((p) => p.file), ...(files.includes("_404.tsx") ? ["_404.tsx"] : [])])
    hydrateOf.set(
      file,
      parseHydrate(sources.get(file)!, () =>
        console.warn(`  ${c.red(g.err)} pages/${file}: its hydrate export is not read, and the page hydrates - write it as a statement of its own: export const hydrate = false`),
      ),
    );

  const clientEntry = (pattern: string, file: string, fixed?: Record<string, string>) => {
    const importPath = `../pages/${file.replace(/\.tsx$/, "")}`;
    const fixes = fixed ? `, fixed: ${JSON.stringify(fixed)}` : "";
    return `{ pattern: ${JSON.stringify(pattern)}, file: ${JSON.stringify(file)}, hydrate: ${hydrateOf.get(file)}, load: () => import(${JSON.stringify(importPath)}), layouts: [${chainFor(file)}]${slotsField(file, true)}${fixes} }`;
  };

  const clientPages = pages.filter((p) => hydrateOf.get(p.file) !== "false");
  // the slot pages of the pages the browser renders: with the layouts, in the entry
  const clientSlotFiles = new Set(
    [...clientPages.map((p) => p.file), ...(files.includes("_404.tsx") && hydrateOf.get("_404.tsx") !== "false" ? ["_404.tsx"] : [])].flatMap((file) => [
      ...(shownSlots(file) ?? []).flatMap((layer) => Object.values(layer)),
      ...(interceptsOf.get(file) ?? []).filter((one) => !isServerPage(one.target)).map((one) => one.file),
    ]),
  );
  const clientManifest = [
    "// generated by borgo - do not edit",
    'import type { ClientRoute } from "borgo-framework/runtime";',
    ...layoutImports,
    ...slotModules.filter((file) => clientSlotFiles.has(file)).map(slotImport),
    "",
    "export const routes: ClientRoute[] = [",
    ...clientPages.map((p) => `  ${clientEntry(p.pattern, p.file, p.fixed)},`),
    "];",
    files.includes("_404.tsx") && hydrateOf.get("_404.tsx") !== "false"
      ? `export const notFound: ClientRoute | null = ${clientEntry("*", "_404.tsx")};`
      : "export const notFound: ClientRoute | null = null;",
    "",
  ].join("\n");
  await writeIfChanged(`${genDir}/client-routes.gen.ts`, clientManifest);
  if (dev) {
    const framed = [...new Set(clientPages.map((p) => p.file)), ...(files.includes("_404.tsx") && hydrateOf.get("_404.tsx") !== "false" ? ["_404.tsx"] : [])];
    await writeIfChanged(`${genDir}/${FRAMES_ENTRY}`, devFrames(framed));
    await writeIfChanged(`${genDir}/${VENDOR_ENTRY}`, vendorSource(readVendors(genDir)));
  }
  // the addresses href() is typed by: types alone, read by tsc and never bundled
  await writeIfChanged(`${genDir}/page-routes.d.ts`, pageRoutesTypes(pages.map((p) => p.pattern), theme, writeIslandTypes(adapterIslands, genDir, (path, text) => {
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  })));

  // registered together: the first island a page takes over brings the code of all of them
  const islandFiles = existsSync("islands")
    ? [...new Glob("*.tsx").scanSync("islands")].filter((file) => !adapterIslands.some((island) => island.file === `islands/${file}`)).sort()
    : [];
  const islandsManifest = [
    "// generated by borgo - do not edit",
    'import type { ComponentType } from "react";',
    ...islandFiles.map((f, i) => `import island${i} from "../islands/${f.replace(/\.tsx$/, "")}";`),
    "",
    "export const islands: Record<string, ComponentType<any>> = {",
    ...islandFiles.map((f, i) => `  ${JSON.stringify(f.replace(/\.tsx$/, ""))}: island${i},`),
    "};",
    "",
  ].join("\n");
  await writeIfChanged(`${genDir}/islands.gen.ts`, islandsManifest);
  // what <Island> is registered with in the browser: createElement, and in an
  // app with islands of another framework the one that knows them (adaptersSource)
  const adaptersImport = adapterIslands.length ? ['import { adapters, islandElement } from "./adapters.gen";'] : [];
  const registerLine = adapterIslands.length ? "registerIslands({ ...islands, ...adapters }, islandElement);" : "registerIslands(islands, createElement);";

  // the refresh runtime must install itself before react loads: its own module,
  // imported first. the globals are the real implementations, not stubs: bun's
  // fast-refresh transform emits bare $RefreshReg$/$RefreshSig$ calls at module
  // scope with the module path baked into the name ("pages/index.tsx:default"),
  // so one pair of globals serves every module and nothing wraps per file
  if (dev) {
    const refresh = [
      "// @ts-nocheck",
      "// generated by borgo - do not edit",
      'import RefreshRuntime from "borgo-framework/refresh-runtime";',
      "",
      "RefreshRuntime.injectIntoGlobalHook(window);",
      "globalThis.$RefreshRuntime$ = RefreshRuntime;",
      "globalThis.$RefreshReg$ = (type, id) => RefreshRuntime.register(type, id);",
      "globalThis.$RefreshSig$ = () => RefreshRuntime.createSignatureFunctionForTransform();",
      "",
    ].join("\n");
    await writeIfChanged(`${genDir}/refresh.ts`, refresh);
  }

  // the theme's cookie is read again where the browser left a page behind
  // (configureTheme), and theme.ts's migrateFrom and sync are the browser's to
  // act on, before anything hydrates. An app without theme.ts has none of it
  const themeClient = theme ? (themeClientSettings(theme) ?? {}) : null;
  const themeImport = themeClient ? ['import { configureTheme } from "borgo-framework/internal";'] : [];
  const themeLines = themeClient ? [`configureTheme(${JSON.stringify(themeClient)});`] : [];

  // (2.0) what only some apps use is asked for only by their entries, so that
  // a page of an app without it downloads none of its code: the slots and the
  // intercepted navigations (with slotsDefine, which folds them out of the
  // runtime), and the list of other sites an <Image> may name
  const slots = clientSlotFiles.size > 0;
  const remoteImages = !!imagesForPages && "remote" in imagesForPages;
  const remoteImport = remoteImages ? ['import { registerImageRemote } from "borgo-framework/internal";'] : [];
  // nothing is registered where images.ts turns no runtime images on: what
  // reads the registry finds none either way, and the import above the call
  // is then one the bundler drops with what it names
  const imageLines = [...(imagesForPages ? ["registerImageRuntime(imagesRuntime);"] : []), ...(remoteImages ? ["registerImageRemote(imagesRuntime);"] : [])];

  // react is imported from inside the app and handed to the runtime, so a
  // linked borgo checkout never brings a second copy into the bundle
  const entry = [
    "// generated by borgo - do not edit",
    ...(dev ? ['import "./refresh";'] : []),
    `import { Component, Fragment, ${slots ? "Suspense, " : ""}createContext, createElement, useContext, useSyncExternalStore } from "react";`,
    'import { flushSync, preload } from "react-dom";',
    `import { ${navigationBuild(dev) ? "createRoot, " : ""}hydrateRoot } from "react-dom/client";`,
    'import { registerCsrf, registerImageRuntime, registerIslands } from "borgo-framework/internal";',
    ...remoteImport,
    ...themeImport,
    'import { mount } from "borgo-framework/runtime";',
    'import { routes, notFound } from "./client-routes.gen";',
    'import { islands } from "./islands.gen";',
    ...adaptersImport,
    'import { imagesRuntime } from "./images-runtime.gen";',
    "",
    ...imageLines,
    registerLine,
    "registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });",
    ...themeLines,
    // (mount registers the islands again after an edit, with the createElement it was given)
    `mount({ createElement${adapterIslands.length ? ": islandElement" : ""}, hydrateRoot, Component, ${slots ? "Suspense, " : ""}routes, notFound, flushSync${navigationBuild(dev) ? ", createRoot" : ""}${trailingSlash === "always" ? ", trailingSlash: true" : ""} });`,
    "",
  ].join("\n");
  await writeIfChanged(`${genDir}/client.tsx`, entry);

  // for hydrate=false pages that use islands: hydrates the island markers only. Two files: what such a page
  // asks for, which reads its islands and waits, and what that one downloads when the first of them is to live -
  // React, the islands, and what they read of borgo.
  // `shown`: the app's server pages have "use client" boundaries too (BORGO_ENGINE=2), whose server children may
  // hold an island that is shown later - known once the pages' graphs are read, so the entry is written then
  const islandsEntry = (shown: boolean) =>
    [
      "// generated by borgo - do not edit",
      ...themeImport,
      'import { mountIslands } from "borgo-framework/runtime";',
      "",
      ...themeLines,
      `const names = ${JSON.stringify(Object.fromEntries(islandFiles.map((file) => [file.replace(/\.tsx$/, ""), 1])))};`,
      `${shown ? ISLANDS_DOOR : ""}mountIslands({ names, load: () => import("./islands-react") });`,
      "",
    ].join("\n");
  await writeIfChanged(
    `${genDir}/islands-react.tsx`,
    [
      "// generated by borgo - do not edit",
      'import { Fragment, createContext, createElement, useContext, useSyncExternalStore } from "react";',
      'import { preload } from "react-dom";',
      `import { ${navigationBuild(dev) ? "createRoot, " : ""}hydrateRoot } from "react-dom/client";`,
      'import { registerCsrf, registerImageRuntime, registerIslands } from "borgo-framework/internal";',
      ...remoteImport,
      'import { islandsReact } from "borgo-framework/runtime";',
      'import { islands } from "./islands.gen";',
      ...adaptersImport,
      'import { imagesRuntime } from "./images-runtime.gen";',
      "",
      ...imageLines,
      registerLine,
      "registerCsrf({ createElement, createContext, useContext, useSyncExternalStore, Fragment, preload });",
      `export const react = islandsReact({ createElement, hydrateRoot, ${navigationBuild(dev) ? "createRoot, " : ""}islands${islandScopeBuild() ? ", scoped: true" : ""} });`,
      "",
    ].join("\n"),
  );
  // (a build without the switch has no boundaries to wait for: its entry is what it was, written here)
  if (!islandScopeBuild()) await writeIfChanged(`${genDir}/islands-client.tsx`, islandsEntry(false));

  // BORGO_ENGINE=2: the pages that are never hydrated, each with the files it is rendered from - where the
  // build looks for "use client" modules (boundaries.ts). None without the switch
  const serverPages = islandScopeBuild()
    ? [...pages.map((p) => p.file), ...(files.includes("_404.tsx") ? ["_404.tsx"] : [])]
        .filter((file) => hydrateOf.get(file) === "false")
        .map((file) => ({
          file,
          layouts: layoutsFor(file).map((dir) => `${dir ? dir + "/" : ""}_layout.tsx`),
          roots: [file, ...layoutsFor(file).map((dir) => `${dir ? dir + "/" : ""}_layout.tsx`), ...(shownSlots(file) ?? []).flatMap((layer) => Object.values(layer))].map((f) => `pages/${f}`),
        }))
    : [];
  // BORGO_NAVIGATION=1: what is shown over a server page in the place of another one. Each is drawn by itself, so it has
  // its templates, its components and its entry as a page has (navigation-build.ts)
  const overs: Over[] = [];
  if (navigationBuild(dev))
    for (const from of pages) {
      if (hydrateOf.get(from.file) !== "false") continue;
      for (const { layout, slot, file, target } of interceptsOf.get(from.file) ?? []) {
        if (hydrateOf.get(target) !== "false") continue;
        const dir = layoutsFor(from.file)[layout]!;
        const name = `${dir ? dir + "/" : ""}_layout.tsx`;
        let over = overs.find((one) => one.file === file && one.target === target && one.layout === name);
        if (!over) overs.push((over = { file, target, layout: name, slot, ways: [] }));
        // (between two pages of one language: router.ts, interceptFor)
        const to = pages.filter((to) => to.file === target && (to.fixed?.lang ?? null) === (from.fixed?.lang ?? null)).map((to) => to.pattern);
        const way = over.ways.find((one) => one.to.join("\n") === to.join("\n"));
        if (way) way.from.push(from.pattern);
        else if (to.length) over.ways.push({ from: [from.pattern], to });
      }
    }
  // whether any page is hydrated as a whole: with the islands, what the pages' own bundle is for
  const hydratedPages = [...pages.map((p) => p.file), ...(files.includes("_404.tsx") ? ["_404.tsx"] : [])].some((file) => hydrateOf.get(file) !== "false");
  // what packages.ts adds beside the route table: each package's .d.ts files,
  // the admin entries, and the record `borgo doctor`, `borgo routes` and the
  // build's own report read
  const packageTypes = packages ? await writePackageTypes(packages, dev) : {};
  if (packages || existsSync(".borgo/admin.gen.ts")) await writeAdmin(packages ?? []);
  if (packages) await writeIfChanged(PACKAGES_SUMMARY, `${JSON.stringify(summarize(packages, mounted, packageTypes, dev, packageHeads), null, 2)}\n`);
  else rmSync(PACKAGES_SUMMARY, { force: true });
  if (packages && existsSync("AGENTS.md")) {
    const agents = withPackagesAgents(readFileSync("AGENTS.md", "utf8"), packagesAgentsBlock(packages, packageNotes));
    if (agents !== null) {
      writeFileSync("AGENTS.md", agents);
      console.log(`  ${c.terracotta(g.change)} AGENTS.md ${c.dim(`${g.dot} the packages' block was written again from ${PACKAGES_FILE}`)}`);
    }
  }

  // what is drawn on the server alone, and what the browser is sent beside it: not-in-browser.ts
  const rootsOf = (file: string) => [file, ...layoutsFor(file).map((dir) => `${dir ? dir + "/" : ""}_layout.tsx`), ...(shownSlots(file) ?? []).flatMap((layer) => Object.values(layer))].map((f) => `pages/${f}`);
  const all = [...hydrateOf];
  const still = {
    drawn: [...all.filter(([, hydrate]) => hydrate === "false").map(([file]) => ({ file, roots: rootsOf(file) })), ...(files.includes("_500.tsx") ? [{ file: "_500.tsx", roots: ["pages/_500.tsx"] }] : [])],
    sent: [...new Set([...all.filter(([, hydrate]) => hydrate !== "false").flatMap(([file]) => rootsOf(file)), ...islandFiles.map((file) => `islands/${file}`), ...adapterIslands.map((one) => one.file)])],
  };

  return { still, hasIslands: islandFiles.length > 0, hydratedPages, pwa, theme, slots, runtimeImages: !!imagesForPages, remoteImages, serverPages, overs, themeClient: themeClient ? JSON.stringify(themeClient) : null, islandsEntry, adapterIslands };
}

// packages.ts as the last generateManifest of this process read it: what the
// stylesheet and the bundles are built with. undefined before the first
let buildPackages: { dir: string; list: readonly PackageRecord[] | null; mounted: MountedPackage[] } | undefined;
async function packagesOfBuild(): Promise<{ list: readonly PackageRecord[] | null; mounted: MountedPackage[] }> {
  if (!buildPackages || buildPackages.dir !== process.cwd()) {
    const list = await readPackages();
    if (list) checkPackages(list);
    buildPackages = { dir: process.cwd(), list, mounted: list ? mountPages(list) : [] };
  }
  return buildPackages;
}

// what each package adds, as `borgo build` prints it after the routes
export function packagesReport(dir = process.cwd()): string[] {
  const file = readPackagesFile(dir);
  const go = readGoPackages(dir);
  if (!file && !go?.length) return [];
  return packageLines(file ?? { version: 1, borgo: "", packages: [] }, go, dir);
}

export type Asset = { path: string; kind: "entry-point" | "chunk" | string; size: number };
export type BuildResult = {
  assets: Asset[];
  // borgo dev's: what a page that is open is told of this build
  graph?: DevGraph;
  chunkMap: Record<string, string>;
  names: AssetNames;
  fonts: string[];
  preloaded: string[];
  // what client/'s entries were bundled into: entries, their chunks and stylesheets
  clientAssets: Asset[];
  // what a page that is never hydrated asks of a browser, which borgo dev shows on the page as well
  notRun?: NotRun[];
  // in an app with a react-compiler.json: how many functions it compiled, wrapped in memo, left
  reactCompiler?: import("./react-compiler").CompilerReport;
};

// hashed over content, not names: a dev build names its entries client.js and
// islands-client.js whatever they contain, and the precache is keyed on this
export async function precacheStamp(dir: string, files: string[]): Promise<string> {
  let payload = "";
  for (const file of files) {
    const path = `${dir}/${file.replace(/^\/assets\//, "")}`;
    const bytes = await Bun.file(path).arrayBuffer();
    payload += `${file}:${Bun.hash(bytes)}|`;
  }
  return String(Bun.hash(payload));
}

// null, and only null, means the emitted stylesheet has no source left and is an orphan
export function cssSource(dir = "."): "scss" | "css" | null {
  if (existsSync(join(dir, "style.scss"))) return "scss";
  if (existsSync(join(dir, "style.css"))) return "css";
  return null;
}

// only names the build's own inventory claims: without a record the file is
// not provably borgo's and stays (public/assets is gitignored, so it cannot be restored)
function dropStylesheet(inventory: string[] | null = readBuildInventory()): string[] {
  const owned = new Set(inventory ?? []);
  // the content-named one too, or the orphan stays under the name still being served
  const emitted = readAssetNames()["style.css"];
  const removed: string[] = [];
  const served = new Set(Object.values(generationsToKeep()).flat());
  for (const name of new Set([...(emitted ? [emitted] : []), "style.css"])) {
    if (!owned.has(name)) continue;
    // of a build that is being served: the next one names it no more, and it stays
    if (!served.has(name)) for (const suffix of ["", ".gz", ".br"]) rmSync(`${outDir}/${name}${suffix}`, { force: true });
    removed.push(name);
  }
  return removed;
}

// Whether a stylesheet hands itself to Tailwind: its first import is
// "tailwindcss", or a file of that package ("tailwindcss/theme.css"). Read
// past what may stand before an import - comments, @charset, a layer order -
// and no further: the first import decides, so that the answer is one line a
// person can see at the top of the file, and never a search through it.
export function importsTailwind(css: string): boolean {
  let rest = css.replace(/^\uFEFF/, "");
  for (;;) {
    rest = rest.replace(/^(?:\s+|\/\*[\s\S]*?\*\/)+/, "");
    const before = /^@(?:charset\s+(?:"[^"]*"|'[^']*')|layer\s+[^{;]*)\s*;/i.exec(rest);
    if (!before) break;
    rest = rest.slice(before[0].length);
  }
  const first = /^@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/i.exec(rest);
  if (!first) return false;
  const specifier = first[1] ?? first[2];
  return specifier === "tailwindcss" || specifier.startsWith("tailwindcss/");
}

// What compiles the app's stylesheet, read from the stylesheet itself (2.0).
// In 1.x Tailwind was the --tailwind flag, repeated on dev, build, start and
// export: a command without it left the last build's stylesheet in place, or
// failed on a clean clone. Now style.scss is Sass's, and a style.css whose
// first import is "tailwindcss" is Tailwind's, on every command alike. The two
// arrangements the flag used to settle, and nothing can settle now, are
// refused with what to do - a stylesheet is never compiled by a guess.
export type StylesheetPipeline = { kind: "sass" } | { kind: "tailwind" } | { kind: "css" } | { kind: "none" } | { kind: "refused"; reason: string };

// styled: the packages of packages.ts that have a `style`, by name - what the
// build passes. Left out, the question is the file's alone, as borgo upgrade
// and borgo doctor ask it before there is a packages.ts to read
export function stylesheetPipeline(dir = ".", styled?: readonly string[] | null): StylesheetPipeline {
  const scss = existsSync(join(dir, "style.scss"));
  const cssPath = join(dir, "style.css");
  if (!existsSync(cssPath)) return scss ? { kind: "sass" } : { kind: "none" };
  const tailwind = importsTailwind(readFileSync(cssPath, "utf8"));
  if (scss && tailwind) {
    return {
      kind: "refused",
      reason:
        'the app has both style.scss and a style.css that imports "tailwindcss". In 1.x the --tailwind flag chose between them; ' +
        "since 2.0 the files alone decide, and these two do not say which one is the stylesheet - delete the one the app does not use: " +
        "style.scss if this is a Tailwind app, style.css if it is a Sass one [BORGO_E1003]",
    };
  }
  if (scss) return { kind: "sass" };
  // (packages) Tailwind is the first package: the import says the stylesheet
  // is written for it, and the line of packages.ts is what runs it
  if (tailwind && styled && !styled.includes("tailwind")) {
    return {
      kind: "refused",
      reason:
        `style.css imports "tailwindcss", and since 2.0 Tailwind is a package the app lists: nothing compiles the stylesheet until ${PACKAGES_FILE} names it. ` +
        `Write ${PACKAGES_FILE} at the app root - import { definePackages } from "borgo-framework"; import tailwind from "borgo-framework/tailwind"; ` +
        `export default definePackages([tailwind()]); - or add tailwind() to the list it has. \`borgo upgrade\` writes the file [BORGO_E9015]`,
    };
  }
  if (tailwind) return { kind: "tailwind" };
  // a stylesheet for another package's transform: handed to the list as it is
  if (styled?.length) return { kind: "css" };
  return {
    kind: "refused",
    reason:
      'style.css is the app\'s stylesheet, and its first import is not `@import "tailwindcss";`. Since 2.0 that line is what says the ' +
      "stylesheet is Tailwind's, where 1.x asked for the --tailwind flag: put it first in style.css, before any other import - " +
      `or, if the app does not use Tailwind, rename the file to style.scss, where plain css is compiled as it is; a style.css for another package's transform needs that package in ${PACKAGES_FILE} [BORGO_E1004]`,
  };
}

// --tailwind is still taken, on every command, so that the scripts of an app
// written for 1.x keep running; it decides nothing. One line, once: cli.ts
// marks the environment its children inherit.
export function tailwindFlagNotice(argv: string[]): string | null {
  if (!argv.includes("--tailwind")) return null;
  return '--tailwind does nothing since 2.0: a style.css whose first import is `@import "tailwindcss";` is compiled by Tailwind on every command - remove it from the scripts of package.json [BORGO_E1005]';
}

// true only if this build compiled the stylesheet: what it did not write it must not rename or record
export async function compileCss(dev = false): Promise<boolean> {
  const { list, mounted } = await packagesOfBuild();
  const styled = stylePackages(list);
  const pipeline = stylesheetPipeline(".", styled);
  if (pipeline.kind === "refused") throw new Error(pipeline.reason);
  if (pipeline.kind === "none") {
    for (const name of dropStylesheet()) {
      console.warn(
        `  ${c.terracotta(g.change)} public/assets/${name} dropped ` +
          `${c.dim(`${g.dot} the app has no style.scss or style.css left to compile`)}`,
      );
    }
    return false;
  }
  let css: string;
  let file = "style.css";
  if (pipeline.kind === "sass") {
    // both present, and the css is not Tailwind's: scss wins, and the dev log
    // naming a style.css edit while recompiling style.scss let the user's css
    // edit vanish without a word - said here, where the choice is made
    if (existsSync("style.css")) {
      console.warn(
        `  ${c.terracotta(g.change)} both style.scss and style.css exist - style.scss is compiled, and style.css, which does not import tailwindcss, is ignored`,
      );
    }
    css = await keptStyles(process.cwd(), "style.scss", async () => {
      const sass = await import("sass-embedded");
      const compiled = await sass.compileAsync("style.scss", { style: dev ? "expanded" : "compressed" });
      const files = compiled.loadedUrls.map((url) => (url.protocol === "file:" ? fileURLToPath(url) : null));
      return { css: compiled.css, files: files.every((file) => file !== null) ? files : null };
    });
    file = "style.scss";
  } else {
    css = await Bun.file("style.css").text();
  }
  // packages.ts: every package's style, in list order - Tailwind's is one of them
  if (styled.length) css = await runStyle(list!, css, { file, dev, sources: styleSources(mounted) });
  await Bun.write(`${outDir}/style.css`, css);
  return true;
}

// fonts.ts as the last build linked it, or null
export function readBuildFonts(path = inventoryPath): BuiltFonts | null {
  try {
    return readBuiltFonts((JSON.parse(readFileSync(path, "utf8")) as { fonts?: unknown }).fonts);
  } catch {
    return null;
  }
}

// the images of images/ as the last build made them, or null
export function readBuildImages(path = inventoryPath): BuiltImages | null {
  try {
    return readBuiltImages((JSON.parse(readFileSync(path, "utf8")) as { images?: unknown }).images);
  } catch {
    return null;
  }
}

// client/'s entries as the last build bundled them: an empty index without a record
export function readBuildClientEntries(path = inventoryPath): ClientEntryIndex {
  try {
    return readClientEntryIndex((JSON.parse(readFileSync(path, "utf8")) as { clientEntries?: unknown }).clientEntries);
  } catch {
    return {};
  }
}

// the client variables the last build froze into the bundle, one fingerprint
// each: null for a build that recorded none (an older borgo), which `borgo
// start` takes as nothing to compare against
export function readBuildClientEnv(path = inventoryPath): Record<string, string> | null {
  try {
    const recorded = (JSON.parse(readFileSync(path, "utf8")) as { clientEnv?: unknown }).clientEnv;
    if (!recorded || typeof recorded !== "object" || Array.isArray(recorded)) return null;
    const record: Record<string, string> = {};
    for (const [name, print] of Object.entries(recorded as Record<string, unknown>)) {
      if (typeof print === "string") record[name] = print;
    }
    return record;
  } catch {
    return null;
  }
}

// hashed chunks are not guessed: they come from the inventory. client.js and
// islands-client.js are what a dev build, or a pre-content-naming borgo, left
const FIXED_OUTPUT = ["client.js", "islands-client.js", "precache.json"];

// the names index.html is written against: an author never types a hash, the server resolves at boot
export const LOGICAL_ASSETS = ["client.js", "islands-client.js", "style.css"] as const;

// recorded, never inferred from a shape: `analytics-9f8e7d6c.js` is an app's
// file that looks exactly like a chunk
const inventoryPath = `${genDir}/build-output.json`;

export function readBuildInventory(path = inventoryPath): string[] | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { files?: unknown };
    if (!Array.isArray(parsed.files)) return null;
    return parsed.files.every((f) => typeof f === "string") ? (parsed.files as string[]) : null;
  } catch {
    return null;
  }
}

// only the bundler knows which names it hashed: `stripe-checkout.js` matches
// any eight-letter shape. Absent or malformed record: the empty set, which
// pins nothing and spends a conditional request per asset
// the word of its own every borgo build records; "" where there is none
export function readBuildWord(path = inventoryPath): string {
  try {
    const { build } = JSON.parse(readFileSync(path, "utf8")) as { build?: unknown };
    return typeof build === "string" ? build : "";
  } catch {
    return "";
  }
}

export function readBuildOutputs(path = inventoryPath): BuildOutputs {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { dir?: unknown; hashed?: unknown };
    // without the directory the server is back to recognising an output by its path's shape
    if (typeof parsed.dir !== "string" || !parsed.dir) return NO_BUILD_OUTPUTS;
    const entries = parsed.hashed;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return NO_BUILD_OUTPUTS;
    const sizes = new Map<string, number>();
    for (const [name, size] of Object.entries(entries as Record<string, unknown>)) {
      if (!name || name.includes("/") || name.includes("\\")) continue;
      // a recorded 0 would pin any truncated file at that name; the cost is a
      // legitimately empty stylesheet revalidating forever
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) continue;
      sizes.set(name, size);
    }
    return sizes.size ? { dir: parsed.dir, sizes } : NO_BUILD_OUTPUTS;
  } catch {
    return NO_BUILD_OUTPUTS;
  }
}

// absent or foreign names fall back to the literal the document carries,
// which revalidates and works, rather than a guess that might 404
export function readAssetNames(path = inventoryPath): AssetNames {
  const names: AssetNames = {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { entries?: unknown };
    const entries = parsed.entries;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return names;
    for (const logical of LOGICAL_ASSETS) {
      const name = (entries as Record<string, unknown>)[logical];
      if (typeof name !== "string" || !name) continue;
      if (name.includes("/") || name.includes("\\")) continue;
      names[logical] = name;
    }
  } catch {}
  return names;
}

export type AssetProblem = { name: string; why: string };

// not existsSync: a directory exists, a truncated file exists, and an empty
// entry is served 204 - a success with a document that never hydrates
// (measured). Every recorded file, not the logical three: a missing chunk
// takes hydration down while client.js looks healthy. Zero bytes condemns a
// .js outright; anything else only when the record vouches for another
// length, since a scss of only variables really compiles to nothing
export function unusableBuiltAssets(
  names: AssetNames = readAssetNames(),
  inventory: string[] | null = readBuildInventory(),
  outputs: BuildOutputs = readBuildOutputs(),
  dir = outDir,
): AssetProblem[] {
  const wanted = new Set([...Object.values({ "client.js": "client.js", ...names }), ...(inventory ?? [])]);
  const problems: AssetProblem[] = [];
  for (const name of [...wanted].sort()) {
    const recorded = outputs.dir === dir ? outputs.sizes.get(name) : undefined;
    let stat;
    try {
      stat = statSync(`${dir}/${name}`);
    } catch {
      problems.push({ name, why: "is missing" });
      continue;
    }
    if (!stat.isFile()) {
      problems.push({ name, why: "is not a file" });
    } else if (stat.size === 0 && (name.endsWith(".js") || recorded)) {
      problems.push({ name, why: "is empty" });
    } else if (recorded && stat.size !== recorded) {
      problems.push({ name, why: `is ${stat.size} bytes where the build recorded ${recorded}` });
    }
  }
  return problems;
}

export function missingBuiltAssets(
  names: AssetNames = readAssetNames(),
  inventory: string[] | null = readBuildInventory(),
  outputs: BuildOutputs = readBuildOutputs(),
): string[] {
  return unusableBuiltAssets(names, inventory, outputs).map((p) => p.name);
}

// reasons and decision from one place: a boot that announces one cause and
// rebuilds for another sends the reader to the wrong file
export function buildReasons(names: AssetNames = readAssetNames()): string[] {
  const why: string[] = [];
  const bad = unusableBuiltAssets(names);
  if (bad.length) {
    // a partial deploy breaks every name at once; a line naming seventeen files is not read
    const shown = bad.slice(0, 3).map((p) => `${p.name} ${p.why}`);
    if (bad.length > shown.length) shown.push(`and ${bad.length - shown.length} more`);
    why.push(`in public/assets, ${shown.join(", ")}`);
  }
  if (!existsSync(`${genDir}/routes.gen.tsx`)) why.push("there is no route manifest here");
  if (buildLeftUnfinished()) why.push("the last build here did not finish");
  return why;
}

// doubt resolves toward rebuilding: the cost is one build
export const needsBuild = (dev: boolean, names: AssetNames = readAssetNames()): boolean =>
  dev || buildReasons(names).length > 0;

// the bundler reports artifacts, not which entrypoint produced them: the stem is all that is borgo's own
export function entryOutputNames(files: readonly string[]): AssetNames {
  const names: AssetNames = {};
  for (const file of files) {
    const match = file.match(/^(islands-client|client)(?:-[^.]+)?\.js$/);
    if (match) names[`${match[1]}.js`] = file;
  }
  return names;
}

// renamed, not copied: two files with the same bytes under different names is
// the state where the sweep deletes the one the document uses. A build that
// did not write style.css must not rename it: recording it as its own output
// is the next build's licence to delete it
export async function emittedStylesheet(
  dev: boolean,
  previous: string | undefined,
  dir = outDir,
  wrote = true,
): Promise<string | null> {
  const plain = `${dir}/style.css`;
  if (wrote && existsSync(plain)) {
    if (dev) return "style.css";
    const name = `style-${contentHash(await Bun.file(plain).arrayBuffer())}.css`;
    if (name !== "style.css") renameSync(plain, `${dir}/${name}`);
    return name;
  }
  return previous && existsSync(`${dir}/${previous}`) ? previous : null;
}

// from disk, not `BuildArtifact.size`: renameUnsafeChunks rewrites import
// strings inside a chunk after the bundler reported it
export function recordedOutputSizes(dir: string, names: readonly string[]): Record<string, number> {
  const sizes: Record<string, number> = {};
  for (const name of names) {
    try {
      // see readBuildOutputs
      const { size } = statSync(`${dir}/${name}`);
      if (size > 0) sizes[name] = size;
    } catch {}
  }
  return sizes;
}

// What a document can ask for before its entry has run. The browser finds
// the entry's script tag, fetches it, parses it, then fetches the chunks it
// imports, and only once the runtime has run does import() ask for the
// page's own chunk: three fetches one after the other before hydration. A
// <link rel="modulepreload"> for each of them lets the browser fetch them
// beside the entry. From the bundler's own chunk graph: the chunks the client
// entry imports statically, and per page the chunk its import() loads and
// what that one imports statically. Names only, of files this build wrote
// `islands`: the entry of a page of islands alone. What it imports, and what it downloads when the first of
// React's is to live - at once, on a page where one says so
export type ModulePreloads = { entry: string[]; pages: Record<string, string[]>; islands: { entry: string[]; react: string[] } };

const PRELOADABLE = /^[A-Za-z0-9._-]+\.js$/;

export function modulePreloads(metafile: unknown, renamed: (name: string) => string = (name) => name): ModulePreloads {
  const parsed = (typeof metafile === "string" ? JSON.parse(metafile) : metafile) as {
    outputs?: Record<string, { imports?: { path: string; kind: string }[]; entryPoint?: string }>;
  } | null;
  const base = (p: string) => p.replaceAll("\\", "/").split("/").pop()!;
  const source = (p: string) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const graph = new Map<string, { imports: string[]; entryPoint: string }>();
  for (const [path, output] of Object.entries(parsed?.outputs ?? {})) {
    graph.set(base(path), {
      imports: (output.imports ?? []).filter((i) => i.kind === "import-statement").map((i) => base(i.path)),
      entryPoint: source(output.entryPoint ?? ""),
    });
  }
  // a chunk and everything it imports statically, in the order met
  const reach = (from: string, into: Set<string>) => {
    if (into.has(from) || !graph.has(from)) return;
    into.add(from);
    for (const next of graph.get(from)!.imports) reach(next, into);
  };
  const named = (set: Iterable<string>) => [...set].map(renamed).filter((name) => PRELOADABLE.test(name));
  const client = [...graph].find(([, o]) => o.entryPoint === `${genDir}/client.tsx`)?.[0];
  const loaded = new Set<string>();
  if (client) reach(client, loaded);
  const entry = new Set(loaded);
  if (client) entry.delete(client);
  const pages: Record<string, string[]> = {};
  for (const [name, output] of graph) {
    // a page of the app, or one a package mounts: named as the route table names it
    const page = output.entryPoint.startsWith("pages/") ? output.entryPoint.slice("pages/".length) : packageEntryKey(output.entryPoint);
    if (page === null || name === client) continue;
    const own = new Set<string>();
    reach(name, own);
    for (const shared of loaded) own.delete(shared);
    pages[page] = named(own);
  }
  const islands = { entry: new Set<string>(), react: new Set<string>() };
  for (const [name, { entryPoint }] of graph) {
    if (entryPoint === `${genDir}/islands-client.tsx`) reach(name, islands.entry), islands.entry.delete(name);
    if (entryPoint === `${genDir}/islands-react.tsx`) reach(name, islands.react);
  }
  for (const shared of islands.entry) islands.react.delete(shared);
  return { entry: named(entry), pages, islands: { entry: named(islands.entry), react: named(islands.react) } };
}

// the build's record, read the way readAssetNames reads it: anything that
// is not a list of plain names of scripts is dropped, and no record is none
export function readModulePreloads(path = inventoryPath): ModulePreloads {
  const none: ModulePreloads = { entry: [], pages: {}, islands: { entry: [], react: [] } };
  try {
    const modules = (JSON.parse(readFileSync(path, "utf8")) as { modules?: unknown }).modules as
      | { entry?: unknown; pages?: unknown; islands?: { entry?: unknown; react?: unknown } }
      | undefined;
    if (!modules || typeof modules !== "object") return none;
    const names = (list: unknown) =>
      Array.isArray(list) ? list.filter((n): n is string => typeof n === "string" && PRELOADABLE.test(n)) : [];
    const pages: Record<string, string[]> = {};
    if (modules.pages && typeof modules.pages === "object" && !Array.isArray(modules.pages)) {
      for (const [file, list] of Object.entries(modules.pages)) pages[file] = names(list);
    }
    return { entry: names(modules.entry), pages, islands: { entry: names(modules.islands?.entry), react: names(modules.islands?.react) } };
  } catch {
    return none;
  }
}

export async function writeBuildInventory(
  files: string[],
  vouched: { dir: string; sizes: Record<string, number> } | null = null,
  path = inventoryPath,
  entries: AssetNames = {},
  fonts: BuiltFonts | null = null,
  images: BuiltImages | null = null,
  modules: ModulePreloads | null = null,
  clientEntries: ClientEntryIndex | null = null,
  clientEnv: Record<string, string> | null = null,
  bridge = "",
  kept: Generations = {},
) {
  const hashed: Record<string, number> = {};
  for (const name of Object.keys(vouched?.sizes ?? {}).sort()) hashed[name] = vouched!.sizes[name];
  // one per build: the page cache keys its persisted copies to it, and the
  // hashed names alone do not move when only a loader changed - loaders are
  // stripped from the client chunks (found by hunt 3)
  const body = { files: [...new Set(files)].sort(), dir: vouched?.dir ?? "", hashed, entries, ...(fonts ? { fonts } : {}), ...(images ? { images } : {}), ...(modules ? { modules } : {}), ...(clientEntries ? { clientEntries } : {}), ...(clientEnv ? { clientEnv } : {}), ...(bridge ? { bridge } : {}), ...(Object.keys(kept).length ? { kept } : {}), build: crypto.randomUUID() };
  await Bun.write(path, JSON.stringify(body) + "\n");
}

// Bun.build reports a hash for every artifact, dev `client.js` included: the
// name is a promise only when it actually contains it
export const nameCarriesHash = (file: string, hash: string | null): boolean =>
  hash !== null && hash !== "" && basename(file).includes(hash);

// `renamedTo`: the name a cache asks about is where renameUnsafeChunks put the file
export const hashedOutputNames = (
  outputs: readonly { path: string; hash: string | null }[],
  renamedTo: (path: string) => string = (p) => p,
): string[] =>
  outputs
    .map((o) => ({ file: basename(renamedTo(o.path).replaceAll("\\", "/")), hash: o.hash }))
    .filter((o) => nameCarriesHash(o.file, o.hash))
    .map((o) => o.file);

// `owned` a build wrote, `keep` this build just wrote. Precompressed siblings
// are always stale by the next run (dev writes none, production only rewrites
// one that came out smaller), so they go with either - but for those of
// `packed`, which precompressAssets opens and keeps only if they still match
export function isSweepable(file: string, owned: Set<string>, keep: Set<string> = new Set()): boolean {
  const sibling = file.match(/^(.*)\.(gz|br)$/);
  if (sibling) {
    const base = sibling[1];
    return base === "style.css" || owned.has(base) || keep.has(base);
  }
  return owned.has(file) && !keep.has(file);
}

// only the build's own output: the directory also holds the app's vendored
// files. With no inventory the last build's chunks are left alone - a stale
// chunk is dead weight, a deleted app file is not recoverable
export function sweepBuildOutput(
  dir: string,
  inventory: string[] | null = readBuildInventory(),
  keep: Iterable<string> = [],
  packed: ReadonlySet<string> = new Set(),
): string[] {
  if (!existsSync(dir)) return [];
  const owned = new Set([...FIXED_OUTPUT, ...(inventory ?? [])]);
  const kept = new Set(keep);
  const removed: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!isSweepable(file, owned, kept) || packed.has(file.replace(/\.(gz|br)$/, ""))) continue;
    rmSync(`${dir}/${file}`, { force: true });
    removed.push(file);
  }
  return removed;
}

// A source map is the app's source. Left beside the chunks it would be served
// to anyone who asked for chunk.js.map; kept in dist/sourcemaps it is there
// for whoever reads a stack from production - an error collector is given
// that directory - and for nobody else. Each is kept as <the chunk as
// served>.map, which is how a stack frame is looked up: "as served" is after
// renameUnsafeChunks. The maps are taken out of outputs, so nothing after
// this lists, hashes or precaches one.
//
// A build without maps empties the directory: what the build before left
// would be maps of other chunks, under names that look current.
// where `borgo dev` keeps the maps of its build, for the error overlay
export const DEV_SOURCEMAPS = ".borgo/sourcemaps";

export function keepSourceMaps<T extends { path: string; kind: string }>(outputs: T[], kept: string, wanted: boolean): string[] {
  rmSync(kept, { recursive: true, force: true });
  if (!wanted) return [];
  mkdirSync(kept, { recursive: true });
  const servedAs = (file: string) => file.replace(/\[name\]/g, "chunk").replace(/[[\]]/g, "");
  const names: string[] = [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const output = outputs[i];
    if (output.kind !== "sourcemap" && !output.path.endsWith(".map")) continue;
    const name = servedAs(basename(output.path));
    renameSync(output.path, join(kept, name));
    names.push(name);
    outputs.splice(i, 1);
  }
  return names.sort();
}

const safeChunkName = (file: string): string => file.replace(/\[name\]/g, "chunk").replace(/[[\]]/g, "").replace(/^\.+/, "");

// the bundle's files that carry a hash in their name, asked against the ones
// this session has served (returningNames)
async function namesOfThisBuild(outputs: ReadonlyArray<{ path: string; hash: string | null }>) {
  const files = new Map<string, string>();
  for (const output of outputs) {
    const file = basename(output.path);
    if (file.endsWith(".js") && nameCarriesHash(file, output.hash)) files.set(safeChunkName(file), (await Bun.file(output.path).text()).replaceAll("[name]", "chunk"));
  }
  return returningNames(genDir, sessionOfDev(), files);
}


// bun leaves the "[name]" token literal for a chunk it cannot name; brackets
// in a url path are legal, but s3, some cdns and some proxies mangle them
// `also`: names this build may not use, with the ones they take (dev-graph.ts)
export async function renameUnsafeChunks(paths: string[], also: ReadonlyMap<string, string> = new Map()): Promise<Map<string, string>> {
  const renamed = new Map<string, string>();
  for (const path of paths) {
    const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const dir = path.slice(0, slash + 1);
    const file = path.slice(slash + 1);
    // a catch-all page, [...slug].tsx, is named ...slug-<hash>.js: a hidden
    // file, which the front's static server refuses to serve
    if (!/[[\]]/.test(file) && !file.startsWith(".") && !also.has(safeChunkName(file))) continue;
    const plain = safeChunkName(file);
    const safe = also.get(plain) ?? plain;
    renameSync(path, dir + safe);
    renamed.set(path, dir + safe);
  }
  if (!renamed.size) return renamed;

  const swaps = [...renamed].map(([from, to]) => [basename(from), basename(to)] as const);
  for (const path of paths) {
    const current = renamed.get(path) ?? path;
    if (!current.endsWith(".js")) continue;
    const before = readFileSync(current, "utf8");
    let after = before;
    for (const [from, to] of swaps) after = after.replaceAll(from, to);
    if (after !== before) writeFileSync(current, after);
  }
  return renamed;
}

// BORGO_STATIC compiles the props path out: a static host answers
// ?__borgo=props with the document and a 200, so it cannot be tried and caught
export function buildDefine(dev: boolean, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production"),
    "process.env.BORGO_STATIC": JSON.stringify(env.BORGO_STATIC === "1" ? "1" : "0"),
    // the browser's half of a production build: what a prop or a config is refused for is said there by its first words -
    // whole by the server, which renders the same page, by the build, which reads the same file, and under dev - and
    // what only a server runs is not there
    "globalThis.__BORGO_BROWSER__": `${!dev}`,
  };
}

// BORGO_ENGINE=2 at the build: the islands of a page that is never hydrated as a whole are given the id scope
// the server rendered them in, by the one line of the generated islands entry that differs (generateManifest).
// No source the browser is sent changes, so a build without the variable is the bytes it always was.
// ...and the "use client" modules of such a page are boundaries, whatever renders it (boundaries-react.ts)
export const islandScopeBuild = (env: NodeJS.ProcessEnv = process.env): boolean => rendererSwitches(env).islandScopeBuild;
// BORGO_NAVIGATION=1 beside it: the templates of a navigation by data (navigation-build.ts). Not under dev, and not in
// an export, where nobody answers one
export const navigationBuild = (dev: boolean, env: NodeJS.ProcessEnv = process.env): boolean => !dev && env.BORGO_STATIC !== "1" && rendererSwitches(env).navigationBuild;

// what the last build was, for the server: it writes an island's scope only into a document whose bundle reads it
const islandScopePath = `${genDir}/island-scope`;
export function readBuildIslandScope(path = islandScopePath): boolean {
  try {
    return readFileSync(path, "utf8").trim() === "1";
  } catch {
    return false;
  }
}
// (2.0) The slots of the layouts and the navigations they intercept are the
// browser's code only in an app that has them: for an app none of whose
// hydrated pages is under a layout with a slot, the question the runtime asks
// (mount.ts, __BORGO_SLOTS__) is answered here, and the bundler drops every
// branch behind it. An app that has them is answered too, so that the question
// itself is no code in its bundle; unanswered - a bundle made by hand - it is
// asked in the browser, and is true
export const slotsDefine = (slots: boolean): Record<string, string> => ({ "globalThis.__BORGO_SLOTS__": slots ? "true" : "false" });

// (2.0) The same for what borgo-framework/mutation asks of the runtime. True
// under dev, where bytes are not counted and a file may import it at any edit
export const mutationsDefine = (mutations: boolean): Record<string, string> => ({ "globalThis.__BORGO_MUTATIONS__": mutations ? "true" : "false" });

// (2.0) ...and for what reads the address of a picture of another site, in an app whose images.ts lists none
export const imageRemoteDefine = (remote: boolean): Record<string, string> => ({ "globalThis.__BORGO_IMAGE_REMOTE__": `${remote}` });

// Whether a source of the app imports borgo-framework/mutation, as far as its
// text says, before anything is bundled. A guess, and a quick one: what the
// bundler then found is the answer (bundlesMutations), and where the two
// differ the pages are bundled again
export const importsMutations = (root = "."): boolean => someSource(root, (text) => text.includes("borgo-framework/mutation"));

// whether a bundle holds borgo-framework/mutation, by the graph it was made from
const MUTATION_MODULE = realPath(join(import.meta.dir, "mutation.ts"));
function bundlesMutations(metafile: { outputs: Record<string, { inputs: Record<string, unknown> }> } | undefined, otherwise: boolean): boolean {
  if (!metafile) return otherwise;
  const inputs = new Set(Object.values(metafile.outputs).flatMap((output) => Object.keys(output.inputs)));
  return [...inputs].some((path) => /(?:^|[\\/])mutation\.ts$/.test(path) && realPath(resolve(path)) === MUTATION_MODULE);
}
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

type BuildPosition = { file: string; line: number; column?: number; lineText?: string };
// The place in the file as it was written. A page reaches the bundler as the
// transpiler left it, imports of React's on top, and the line the bundler
// counts is one of that text: where the file says something else there, what
// the message names is looked for in it, and no line is better than a wrong one
function writtenPlace(position: BuildPosition, message: string): { line: number; column?: number } | null {
  if (position.lineText === undefined) return position;
  let lines: string[];
  try {
    lines = readFileSync(position.file, "utf8").split(/\r?\n/);
  } catch {
    return position;
  }
  if (lines[position.line - 1]?.trimEnd() === position.lineText.trimEnd()) return position;
  const named = /"([^"\n]+)"/.exec(message)?.[1];
  if (!named) return null;
  const asked = new RegExp(`\\b(?:from|import|require)\\s*\\(?\\s*(["'])${named.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\\1`);
  for (const [i, text] of lines.entries()) {
    const found = asked.exec(text);
    if (found) return { line: i + 1, column: found.index + found[0].length - named.length - 1 };
  }
  return null;
}

// bun reports file and position separately, and sometimes not at all
export function formatBuildLog(log: unknown): string {
  const message = log instanceof Error ? log.message : String(log);
  const position = (log as { position?: { file?: string; line?: number; column?: number } }).position;
  const file = position?.file?.replaceAll("\\", "/");
  if (!file) return message;
  const place = position?.line ? writtenPlace(position as BuildPosition, message) : null;
  const at = place ? `:${place.line}${place.column ? `:${place.column}` : ""}` : "";
  return `${file}${at} ${g.dot} ${message}`;
}

export class BundleFailed extends Error {
  readonly details: string[];
  constructor(logs: readonly unknown[]) {
    const details = logs.map(formatBuildLog);
    super(`the client bundle failed to build${details.length ? `:\n${details.join("\n")}` : ""}`);
    this.name = "BundleFailed";
    this.details = details;
  }
}

// off the whole argv, like --tailwind in cli.ts; the variable is for builds
// without a command line (the dev server's own rebuilds, a test)
export const debugEnabled = (
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): boolean => argv.includes("--debug") || env.BORGO_DEBUG === "1";

function causeChain(error: unknown): string[] {
  const chain: string[] = [];
  let current: unknown = (error as { cause?: unknown })?.cause;
  while (current && chain.length < 4) {
    chain.push(current instanceof Error ? current.message : String(current));
    current = (current as { cause?: unknown })?.cause;
  }
  return chain;
}

// every failure, not just BundleFailed: a sass error or an EACCES escaped as
// a raw v8 trace, the one thing that names no file of the operator's
export function reportBuildFailure(error: unknown, debug = debugEnabled()): void {
  if (error instanceof AssetChannelRefused) {
    console.error(`\n  ${c.red(g.err)} ${error.message}`);
    for (const line of error.lines) console.error(`    ${c.red(g.err)} ${line}`);
    console.error(
      `  ${c.dim(`${g.dot} this tree is left marked unfinished, so the next boot rebuilds it rather than serving it`)}\n`,
    );
    return;
  }
  if (error instanceof BundleFailed || error instanceof ClientBundleFailed) {
    const what = error instanceof BundleFailed ? "the client bundle failed to build" : error.title;
    console.error(`\n  ${c.red(g.err)} ${what}`);
    for (const detail of error.details) console.error(`    ${detail}`);
    console.error(`  ${c.dim(`${g.dot} public/assets still holds the last build that worked`)}\n`);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n  ${c.red(g.err)} ${message}`);
  // the code a script matches, and where it is explained
  const code = errorCodeOf(error);
  if (code) console.error(`    ${c.dim(`${code} ${g.dot} docs/${errorAnchor(code)}`)}`);
  for (const cause of causeChain(error)) console.error(`    ${c.dim(`caused by ${g.dot}`)} ${cause}`);
  // an fs error carries the path it failed on
  const path = (error as { path?: unknown }).path;
  if (typeof path === "string") console.error(`    ${c.dim(`at ${g.dot}`)} ${path.replaceAll("\\", "/")}`);
  const stack = error instanceof Error ? error.stack : null;
  if (debug && stack) console.error(`\n${stack}`);
  else if (stack) console.error(`  ${c.dim(`${g.dot} run it again with --debug for the stack`)}`);
  console.error("");
}

// One asset build per directory at a time, across processes.
//
// Two builds writing public/assets together rename each other's chunks: one
// moves [id]-hash.js to id-hash.js while the other, its Bun.build just done,
// opens the name it was told about - ENOENT, and borgo dev answered 500.
// That is F10, and it was recorded with the wrong mechanism ("bun reports
// [id]-hash.js and writes id-hash.js"): measured on bun 1.4.0, bun writes the
// name it reports, in a fresh build and in a rebuild over its own output.
// Two concurrent builds into one directory produced that exact error in five
// trials of six. dev's own lock refuses a second dev session, but not the
// ordinary case: `borgo build`, `borgo start`'s rebuild or `borgo export`
// run in another terminal while dev is up. All four go through here.
//
// The file is created exclusively, so it also serialises two builds inside
// one process. It is removed only by the acquisition that made it (a token,
// not just a pid), and a holder whose pid is gone is taken over at once -
// dev kills the render service mid-build on every restart, and the next one
// must not wait on a corpse. Liveness goes through parent-watch's reading,
// never a bare kill probe, and uncertainty answers "alive": the expensive
// mistake is two builds in one directory, not waiting once too long.
export const BUILD_LOCK = ".borgo/build.lock";

type LockHolder = { pid: number } | { stale: string } | "unreadable";

// reused is asked once per lock: on windows the answer is a powershell
// spawn, and a waiter polls every 50 ms (found by the verifier)
function readLockHolder(lockPath: string, startOf: (pid: number) => StartToken | null, reused: Map<string, boolean>): LockHolder {
  let text: string;
  try {
    text = readFileSync(lockPath, "utf8");
  } catch {
    return "unreadable"; // gone between the refusal and the read: try again
  }
  try {
    const held = JSON.parse(text) as { pid?: unknown; start?: unknown };
    if (typeof held.pid !== "number") return { stale: text };
    if (parentGone(held.pid, readParent(held.pid, false))) return { stale: text };
    // a build killed hard leaves its lock, and its pid goes to someone else
    if (!reused.has(text)) reused.set(text, isReused(held.pid, held.start, startOf));
    return reused.get(text) ? { stale: text } : { pid: held.pid };
  } catch {
    // torn: a writer is mid-write right now, or died mid-write long ago
    try {
      return Date.now() - statSync(lockPath).mtimeMs > 10_000 ? { stale: text } : "unreadable";
    } catch {
      return "unreadable";
    }
  }
}

// two waiters may judge one stale lock at once, and the second used to
// delete the fresh lock the first had just made: two builds in, the very
// thing the lock is for (found by hunt 3). The removal happens under a
// second lock, and only of the text that was judged
export function takeOverStale(lockPath: string, judged: string): void {
  const guard = `${lockPath}.takeover`;
  try {
    writeFileSync(guard, String(process.pid), { flag: "wx" });
  } catch {
    // another waiter is taking over, or one died doing it long ago
    try {
      if (Date.now() - statSync(guard).mtimeMs > 10_000) rmSync(guard, { force: true });
    } catch {}
    return;
  }
  try {
    if (readFileSync(lockPath, "utf8") === judged) rmSync(lockPath, { force: true });
  } catch {
    // gone already: free
  } finally {
    rmSync(guard, { force: true });
  }
}

export async function withBuildLock<T>(
  body: () => Promise<T>,
  lockPath: string = BUILD_LOCK,
  waitMs = 300_000,
  startOf: (pid: number) => StartToken | null = processStart,
): Promise<T> {
  const token = `${process.pid}-${crypto.randomUUID()}`;
  const deadline = Date.now() + waitMs;
  let announced = false;
  const reused = new Map<string, boolean>();
  mkdirSync(dirname(lockPath), { recursive: true });
  for (;;) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token, start: selfStart() }), { flag: "wx" });
      break;
    } catch (error) {
      // EPERM is windows refusing a name whose deletion is still pending:
      // held, for a moment longer
      // EPERM is also windows' plain access denied: retried only while a
      // lock is there to be pending (found by the verifier)
      const code = (error as { code?: string }).code;
      if (code !== "EEXIST" && !(code === "EPERM" && existsSync(lockPath))) throw error;
    }
    const holder = readLockHolder(lockPath, startOf, reused);
    // a stale lock nothing can delete - an open handle, a denied ACL - is
    // waited on like a live one, and bounded the same: it used to spin
    // forever (found by the verifier)
    if (typeof holder === "object" && "stale" in holder && Date.now() > deadline) {
      throw new Error(`${lockPath} is left by a build that is gone, and it cannot be removed - delete it by hand`);
    }
    if (typeof holder === "object" && "stale" in holder) {
      takeOverStale(lockPath, holder.stale);
      await Bun.sleep(5);
      continue;
    }
    if (Date.now() > deadline) {
      const who = holder === "unreadable" ? "an unreadable holder" : `pid ${holder.pid}`;
      throw new Error(
        `another asset build in this directory (${who}) has held ${lockPath} for ${Math.round(waitMs / 1000)}s - if none is running, delete the file`,
      );
    }
    if (!announced && holder !== "unreadable") {
      console.log(
        `  ${c.terracotta(g.change)} another asset build is running in this directory ${c.dim(`${g.dot} pid ${holder.pid}, waiting for it`)}`,
      );
      announced = true;
    }
    await Bun.sleep(50);
  }
  try {
    return await body();
  } finally {
    try {
      if ((JSON.parse(readFileSync(lockPath, "utf8")) as { token?: string }).token === token) {
        rmSync(lockPath, { force: true });
      }
    } catch {
      // already gone, or taken over as stale: not ours to remove
    }
  }
}

// `envRead`: env.ts as the caller read it a moment ago, for this very build
export function buildAssets(dev = false, envRead?: AppEnv): Promise<BuildResult> {
  return withBuildLock(() => buildAssetsUnlocked(dev, envRead));
}

const HASHED_NAME = /-[0-9a-z]{8}\.[0-9a-z.]+$/;
const assetFiles = (): string[] => {
  try {
    return readdirSync(outDir);
  } catch {
    return [];
  }
};

// A build that is refused halfway takes back what it had written and the last
// one that worked had not: no record names those files, so no later build
// would sweep them and every deployment would carry them
async function buildAssetsUnlocked(dev: boolean, envRead?: AppEnv): Promise<BuildResult> {
  // read before the bundle, swept after it succeeds: swept first, one parse
  // error took the last good build with it
  const previous = recordedFiles();
  const wrote: string[] = [];
  const running: Promise<unknown>[] = [];
  // stopped halfway - ctrl-c, a container taken down - no catch runs, and what
  // the bundler has written is in no list yet: a file under a name with a hash
  // that was not there before is this build's
  const there = new Set(assetFiles());
  const stopped = () => {
    const recorded = new Set(recordedFiles() ?? []);
    const ours = (name: string) => !there.has(name) && HASHED_NAME.test(name) && !recorded.has(name.replace(/\.(br|gz)$/, ""));
    // the bundler writes from threads of its own, which end with the process
    // and not before: looked at again until a look finds nothing new
    for (let look = 0; look < 10; look++) {
      const left = assetFiles().filter(ours);
      if (!left.length && look) return;
      for (const name of left) {
        try {
          rmSync(`${outDir}/${name}`, { force: true });
        } catch {
          // windows, while it is being written: the next look takes it
        }
      }
      Bun.sleepSync(50);
    }
  };
  process.on("exit", stopped);
  const signals = exitOnSignals();
  try {
    return await buildAssetsInto(dev, previous, wrote, running, envRead);
  } catch (error) {
    // what was still writing beside the step that failed writes no more
    await Promise.allSettled(running);
    // from the disk: past its last step a build has written its own record
    const recorded = new Set([...FIXED_OUTPUT, ...(recordedFiles() ?? [])]);
    for (const name of wrote) if (!recorded.has(name)) rmSync(`${outDir}/${name}`, { force: true });
    throw error;
  } finally {
    process.off("exit", stopped);
    signals();
    // the answers of the config files, for the next rebuild of borgo dev
    saveKept();
  }
}

async function buildAssetsInto(dev: boolean, previous: string[] | null, wrote: string[], running: Promise<unknown>[], envRead?: AppEnv): Promise<BuildResult> {
  const imagesRead = ahead(readImagesConfig());
  const fontsRead = ahead(readFonts());
  const contentRead = ahead(readContentFolders());
  const mistakesRead = ahead(appPermissionMistakes());
  const packageContentRead = ahead(readPackageContentFolders());
  const clientConfig = await readClientConfig();
  // React Compiler, in an app that has its file and in no other: the module is not even read (react-compiler.ts)
  const compiler = existsSync("react-compiler.json") ? await (await import("./react-compiler")).openReactCompiler({ dev, warn: (line) => console.warn(`  ${c.terracotta(g.change)} ${line}`) }) : null;
  const { still, hasIslands, hydratedPages, pwa, theme, slots, runtimeImages, remoteImages, serverPages, overs, themeClient, islandsEntry, adapterIslands } = await generateManifest(dev, imagesRead, clientConfig);
  // BORGO_ENGINE=2: the "use client" modules of the server pages, an entry per page that has one. A build
  // without the switch has no such entry and no such file: its bundles are what they were
  let boundaries: BoundaryPlan | null = null;
  const drawnAlone = [...serverPages, ...[...new Set(overs.map((one) => one.file))].map((file) => ({ file, layouts: [], roots: [`pages/${file}`] }))];
  if (islandScopeBuild()) {
    boundaries = await planBoundaries(process.cwd(), genDir, drawnAlone, { theme: themeClient, images: { runtime: runtimeImages, remote: remoteImages }, dev, islands: hasIslands || adapterIslands.length > 0, ordered: navigationBuild(dev), runtime: navigationBuild(dev) && (hydratedPages || hasIslands), places: serverPages.filter((page) => overs.some((one) => page.layouts.includes(one.layout))).map((page) => page.file) });
    for (const warning of boundaries.classified.warnings) console.warn(`  ${c.terracotta(g.change)} ${warning}`);
    // the islands' entry, now that it is known whether a page has boundaries: an island among their server children
    // may be shown after the entry ran (boundaries.ts, ISLANDS_DOOR)
    await writeIfChanged(`${genDir}/islands-client.tsx`, islandsEntry(hasIslands && boundaries.entries.size > 0));
  }
  else forgetBoundaries(genDir);
  // a hook or a handler that no browser is sent: said beside the build, never in its way
  const notRun = ahead(notInBrowser(process.cwd(), still.drawn, () => [...still.sent, ...listClientEntries().map((one) => one.file)], islandScopeBuild()));
  running.push(notRun);
  forgetNavigation(genDir);
  let navigation: NavigationPlan | null = null;
  if (navigationBuild(dev)) navigation = await planNavigation(process.cwd(), drawnAlone, boundaries!.classified.server);
  const lastNames = readAssetNames();
  // sass starts a process and loads itself: beside the fonts, the images and
  // the content, which ask nothing of it
  const css = ahead(
    (async () => {
      const wroteCss = await compileCss(dev);
      const name = await emittedStylesheet(dev, previous?.includes(lastNames["style.css"] ?? "") ? undefined : lastNames["style.css"], outDir, wroteCss);
      if (wroteCss && name) wrote.push(name);
      return name;
    })(),
  );
  running.push(css);
  // a question nobody waits for is a yes to everybody (permission-calls.ts)
  const mistakes = await mistakesRead;
  if (mistakes.length) throw new Error(`a permission is asked and its answer is not used:\n${mistakes.map((m) => `    ${mistakeLine(m)}`).join("\n")}`);
  // read and measured before the bundle, written after it: a refused font fails the build early
  const fontDeclarations = await fontsRead;
  const fontPlan = fontDeclarations ? await planFonts(fontDeclarations) : null;
  // content.ts's folders first: the images beside its Markdown are made with those of images/
  // content.ts's folders and those of the packages' collections, as one
  const contentConfig = withPackageCollections(await contentRead, await packageContentRead);
  const imagePlan = await planImages(process.cwd(), undefined, undefined, await imagesRead, contentImages(contentConfig));
  // before the bundle too: a broken link or a refused frontmatter fails the build early
  const contentFiles = contentConfig ? await buildContent(imagePlan?.extra ?? {}, outDir, undefined, undefined, contentConfig) : [];
  wrote.push(...contentFiles);
  // packages.ts: under borgo dev, the panels its packages add to the overlay
  const listed = (await packagesOfBuild()).list;
  await buildDevPanels(listed ?? [], dev);
  const stylesheet = await css;

  // the app's client env rides into the bundle as one explicit define; a
  // broken client variable fails the build here, because its value is about
  // to be frozen into every asset. server variables are the boot check's
  // fresh in dev: the memo hashes env.ts alone, and a rebuild triggered by a
  // file env.ts imports would otherwise keep serving the old schema
  const appEnv = envRead ?? (await appEnvMetas(process.cwd(), { fresh: dev }));
  const envBroken = clientEnvRefusal(appEnv.metas);
  if (envBroken) throw new Error(envBroken);
  // the client bundle replaces env.ts wholesale with a schema-less shim -
  // bundled as written, the schema literal shipped server defaults,
  // validator closures and the full server name inventory in a served asset
  // (measured). a module that mixes env schemas with other exports cannot be
  // replaced without breaking its importers, so the mix is refused by name
  if (appEnv.envExports.length > 0 && appEnv.otherExports.length > 0) {
    throw new Error(
      `env.ts is the environment contract, and client bundles replace it wholesale so the schema never ships - it can export only defineEnv schemas. move ${appEnv.otherExports.join(", ")} to another module`,
    );
  }
  const envSwap =
    appEnv.envExports.length > 0
      ? { path: join(process.cwd(), APP_ENV_FILE), contents: envClientShim(appEnv) }
      : null;
  let mutations = dev || importsMutations();
  const bridge = dev ? "" : sourceBridge();
  const define: Record<string, string> = {
    ...buildDefine(dev),
    ...slotsDefine(slots),
    ...tenantsDefine(existsSync(TENANTS_FILE)),
    ...mutationsDefine(mutations),
    ...usesDefine(dev),
    ...imageRemoteDefine(dev || remoteImages),
    ...navigationDefine(navigationBuild(dev), overs.length > 0),
    ...bridgeDefine(bridge),
    ...clientEnvDefine(appEnv.metas),
    // theme.ts for the browser (settingsOf), in the pages' bundle and in client/'s
    ...(theme ? { "globalThis.__BORGO_THEME__": JSON.stringify({ default: theme.default, themes: theme.themes, axes: theme.axes }) } : {}),
  };
  // borgo build --sourcemap, or BORGO_SOURCEMAP=1: never in dev, where the
  // code is not minified and bun maps it by itself
  const sourceMaps = !dev && (process.argv.includes("--sourcemap") || process.env.BORGO_SOURCEMAP === "1");
  // client/ and client.config.ts, read before the pages are bundled: a
  // package the config shares is built first, into a file of its own, and
  // the pages' bundle and the entries' both import it from there - one
  // module in the browser. Only where there are entries to share it with
  const clientEntries = listClientEntries();
  const kept = new Set([...FIXED_OUTPUT, ...(previous ?? [])]);
  // a file this build wrote and the last one that worked did not: taken back when the build is refused
  const takeBack = (paths: Iterable<string>) => {
    for (const path of paths) if (!kept.has(basename(path))) rmSync(path, { force: true });
  };
  const shared: SharedBuild | null =
    (clientEntries.length || adapterIslands.length) && clientConfig?.shared?.length
      ? await buildSharedModules(
          clientConfig.shared,
          { dev, outDir, define: { ...(clientConfig.define ?? {}), ...define }, sourceMaps, plugins: (clientConfig.plugins ?? []) as import("bun").BunPlugin[], envSwap, previous },
          formatBuildLog,
        )
      : null;
  if (shared) wrote.push(...shared.outputs.map((o) => basename(o.path)));
  // the islands of other frameworks, before the pages' bundle: what it holds
  // of them is the name of their loader (adapter-build.ts)
  let adapterBuild: AdapterBuild | null = null;
  if (adapterIslands.length) {
    adapterBuild = await buildAdapterIslands(
      adapterIslands,
      clientConfig!.adapters!,
      { genDir, dev, outDir, define, configDefine: clientConfig!.define, envSwap, sourceMaps, rename: renameUnsafeChunks, previous, shared },
      formatBuildLog,
    );
    wrote.push(...adapterBuild.outputs.map((o) => basename(o.path)));
    await writeIfChanged(`${genDir}/adapters.gen.ts`, adaptersSource(adapterIslands.map((island) => island.name), adapterBuild.loader));
  } else forgetAdapters(genDir);
  // client.config.ts's `islands: true`: its plugins compile what the islands
  // import too, narrowed so that none of them is ever shown a page
  const forIslands = clientConfig?.islands ? islandPlugins((clientConfig.plugins ?? []) as import("bun").BunPlugin[]) : [];
  // BORGO_ENGINE=2, an app with "use client" boundaries: their entries are built WITH the pages' bundle, so that
  // there is one React in /assets/ - a page with an island and a boundary loads it once, and so does a visitor who
  // goes from a hydrated page to a server page. The bundler then keeps what the two kinds of page share (React)
  // in a file apart from what only the hydrated pages use, and a hydrated page asks for one file more than it
  // does in a build without boundaries, of the same bytes in all. Only in an app that has a hydrated page or an
  // island beside its server pages: one of server pages alone has no second React to save, and would be given
  // the pages' loader for nothing. Not under dev (fast refresh is the pages' own), and not where
  // client.config.ts gives the pages' bundle plugins or shared files of its own: there the entries stay a bundle
  // apart, as below. A build with no boundary has no such entry, and is what it was
  const joined = boundariesJoinPages({ dev, entries: boundaries?.entries.size ?? 0, islands: hasIslands, hydratedPages, shared: !!shared, islandPlugins: forIslands.length > 0 });
  // packages.ts's bundler plugins: loaders for client modules, held away from
  // every page - the app's and the packages' - by the same narrowing
  const packagePlugins = bundlerPlugins((await packagesOfBuild()).list ?? []);
  const forPackages = islandPlugins(packagePlugins);
  // for the entries of client/ too: unwrapped, a package's plugin was shown
  // what those import of borgo itself
  const entriesConfig = packagePlugins.length ? { ...(clientConfig ?? {}), plugins: [...(clientConfig?.plugins ?? []), ...forPackages] } : clientConfig;
  // what a page is told of while it is bundled, said once if it is bundled twice
  const saidOfPages = new Set<string>();
  const serverWords = dev ? null : new ServerWords(genDir);
  const bundlePages = async () => dropEmptyScripts(await Bun.build({
    entrypoints: [
      `${genDir}/client.tsx`,
      ...(hasIslands ? [`${genDir}/islands-client.tsx`] : []),
      // (dev: by a name that stays, as the entry's. It holds a module of borgo's, and a library's file that is another one
      // after an edit of an island is a page load: dev-graph.ts, libraryEra)
      ...(hasIslands && dev ? [`${genDir}/islands-react.tsx`] : []),
      ...(joined ? boundaries!.entries.values() : []),
      // its own entry, loaded by the shell as a module script BEFORE the
      // client: shared chunks holding refresh-transformed modules evaluate
      // before the client entry's own body, so a prelude inside that body is
      // too late - measured as "$RefreshSig$ is not defined" thrown by the
      // islands chunk. module scripts run in document order, which is the one
      // ordering the chunk graph cannot reshuffle
      ...(dev ? [`${genDir}/refresh.ts`, `${genDir}/${FRAMES_ENTRY}`, `${genDir}/${VENDOR_ENTRY}`] : []),
    ],
    outdir: outDir,
    splitting: true,
    // said, not left to NODE_ENV: bun 1.5 builds for production unless told,
    // and refuses reactFastRefresh in a build that is not development's
    development: dev,
    minify: !dev,
    // the chunk graph, for the modulepreload links of a document - and, under
    // borgo dev, for what an edit is told to replace (dev-graph.ts)
    metafile: true,
    // dev keeps the entry name fixed: the shell is resolved once at boot
    naming: { entry: dev ? "[name].[ext]" : "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]" },
    define,
    plugins: [permissionImportGuard(), ...serverRoutes(), ...rulesTable(), ...(shared ? [shared.plugin] : []), ...forIslands, ...forPackages, appTranspile(define, dev, envSwap, saidOfPages, serverWords, compiler), imageImportPlugin(imagePlan?.images ?? null)],
    // bun's own fast-refresh transform, in place of the babel plugin this
    // codebase carried for it. A test pins what it emits
    reactFastRefresh: dev,
    // production source maps, on request: written, and then taken out of
    // what is served (below). "external" writes the map and no comment
    // pointing at it, so nothing in a served file names one
    // dev: a map for each file too, and for the same reason no comment
    // naming it - the served JavaScript is byte for byte what it was. The
    // error overlay reads it to say which line of the app's own source a
    // failure in the browser came from (dev-errors.ts); it is moved out of
    // what is served below, as production's are
    ...(sourceMaps || dev ? { sourcemap: "external" as const } : {}),
    // bun's own throw is an AggregateError whose message is a bare trace
    throw: false,
  }));
  let result = await bundlePages();
  // the graph has the last word on what the runtime is asked to hold for
  // borgo-framework/mutation - a file the look at the sources left out, a
  // package's own page, or a name in a comment - and on what a page may keep
  // from the browser. One bundle more where either was not as it was taken to be
  while (serverWords) {
    let more: boolean;
    if (result.success) {
      const has = bundlesMutations(result.metafile, mutations);
      const uses = learnUses(define, result.metafile);
      more = serverWords.learn(result.metafile as Graph | undefined) || has !== mutations || uses;
      Object.assign(define, mutationsDefine((mutations = has)));
    } else more = serverWords.failed(result.logs);
    if (!more) break;
    takeBack(result.outputs.map((o) => o.path));
    result = await bundlePages();
  }
  if (dev) {
    const withVendors = async (vendors: ReturnType<typeof readVendors>) => {
      await writeIfChanged(`${genDir}/${VENDOR_ENTRY}`, vendorSource(vendors));
      takeBack(result.outputs.map((o) => o.path));
      result = await bundlePages();
    };
    // a file that holds a module of the app and a library's: once more, with
    // the library given files of its own
    const asked = result.success ? vendorsAsked(result.metafile as DevMeta, genDir) : null;
    const before = readVendors(genDir);
    const list = asked ?? before;
    if (asked) await withVendors(asked);
    // a listed package that no longer goes in a bundle - what it imports was
    // removed with the app's use of it, or its whole is not for a browser: no
    // fault of the app's, which is built without. Where it
    // fails all the same, the fault is the app's and the list is as good as it was
    if (!result.success && list.length) {
      await withVendors([]);
      if (result.success) writeVendors(genDir, [], list);
      else await writeIfChanged(`${genDir}/${VENDOR_ENTRY}`, vendorSource(before));
    } else if (asked) writeVendors(genDir, asked);
  }
  for (const [page, by] of serverWords?.told() ?? []) {
    console.warn(`  ${c.terracotta(g.change)} ${appRelative(page, appRoots()) ?? page}: its tags are in the browser's bundle, since ${by} imports them ${g.dot} take them from a file of their own, or the names are anybody's to read`);
  }
  if (!result.success) {
    // a bundle refused for what is in it (ts-routes.ts) is on the disk already
    takeBack([...result.outputs, ...(shared?.outputs ?? [])].map((o) => o.path));
    throw new BundleFailed(result.logs);
  }
  // a page or an island took a part of a shared package the config does not name
  if (shared?.unnamed.length) {
    takeBack([...result.outputs.map((o) => o.path), ...shared.outputs.map((o) => o.path)]);
    throw new ClientBundleFailed(shared.unnamed);
  }
  // client/'s entries, a bundle of their own: the plugins of client.config.ts
  // (a jsx transform that is not react's, a compiler) must never reach a page.
  // A failure takes back what the pages' bundle just wrote under new names -
  // its maps too, still beside it - so public/assets and dist/sourcemaps are
  // left as the last build that worked left them
  let clientBuild: ClientBuild | null;
  try {
    clientBuild = await buildClientEntries(
      { dev, outDir, define, envSwap, sourceMaps, rename: renameUnsafeChunks, previous, entries: clientEntries, config: entriesConfig, shared },
      formatBuildLog,
    );
  } catch (error) {
    takeBack([...result.outputs.map((o) => o.path), ...(shared?.outputs ?? []).map((o) => o.path)]);
    throw error;
  }
  // the shared files are the entries' from here: moved with their maps,
  // recorded, pinned, precached and swept as the entries' own files are
  if (shared) (clientBuild ?? adapterBuild)!.outputs.push(...shared.outputs);
  if (shared?.twice.length) {
    console.warn(
      `  ${c.terracotta(g.change)} ${shared.twice.join(", ")} ${shared.twice.length === 1 ? "is" : "are"} in a shared file and in another bundle too: two copies in the browser ${g.dot} ` +
        `harmless for code without state, and for a module that holds some, name it in shared of client.config.ts as well`,
    );
  }
  // only once both bundles are built: a build without maps leaves none from
  // the build before, which would be maps of other chunks under names that
  // look current
  if (!dev) keepSourceMaps(result.outputs, join(process.cwd(), "dist", "sourcemaps"), sourceMaps);
  // dev's go to .borgo/, never left in public/assets: a production build
  // made later sweeps only what it wrote, and `borgo start` would serve the
  // app's source to whoever asked for chunk.js.map
  else keepSourceMaps(result.outputs, join(process.cwd(), DEV_SOURCEMAPS), true);
  if (clientBuild && sourceMaps) moveClientMaps(clientBuild.outputs, join(process.cwd(), "dist", "sourcemaps"));
  if (adapterBuild && sourceMaps) moveClientMaps(adapterBuild.outputs, join(process.cwd(), "dist", "sourcemaps"));
  if (clientBuild) await warnEvaluatingEntries(clientBuild);
  // dev only, where the fast-refresh transform ran: see fixRefreshRedeclare
  if (dev) {
    for (const output of result.outputs) {
      if (!output.path.endsWith(".js")) continue;
      const js = await Bun.file(output.path).text();
      const { code, removed } = fixRefreshRedeclare(js);
      if (removed > 0) await Bun.write(output.path, code);
    }
  }
  const returning = dev ? await namesOfThisBuild(result.outputs) : null;
  const renamed = await renameUnsafeChunks(result.outputs.map((o) => o.path), returning?.renames);
  if (returning) {
    for (const [from, to] of returning.renames) {
      const map = join(process.cwd(), DEV_SOURCEMAPS, `${from}.map`);
      if (existsSync(map)) renameSync(map, join(process.cwd(), DEV_SOURCEMAPS, `${to}.map`));
    }
  }
  const outPath = (p: string) => renamed.get(p) ?? p;
  const assets = result.outputs.map((o) => ({ path: outPath(o.path), kind: o.kind, size: o.size }));

  const named = (p: string) => p.replaceAll("\\", "/").split("/").pop()!;
  // BORGO_ENGINE=2: the entries of the server pages' "use client" boundaries. Built above with the pages' bundle
  // (joined), or here as a bundle of their own, with a React of its own
  let boundaryOutputs: ClientBuild["outputs"] = [];
  if (joined) {
    try {
      writeBoundaryIndex(genDir, indexBoundaries(boundaries!, result.metafile, (name) => named(outPath(result.outputs.find((o) => named(o.path) === name)?.path ?? name))));
    } catch (error) {
      takeBack([...result.outputs.map((o) => outPath(o.path)), ...(clientBuild?.outputs ?? []).map((o) => o.path)]);
      throw error;
    }
  } else if (boundaries?.entries.size) {
    const bundleBoundaries = async () => dropEmptyScripts(await Bun.build({
      entrypoints: [...boundaries.entries.values()],
      outdir: outDir,
      splitting: true,
      // (dev: React's development build, as the pages' own bundle has there; named by content all the same - the
      // render process reads the names from the index when it starts, which it does after every build)
      development: dev,
      minify: !dev,
      metafile: true,
      naming: { entry: "[name]-[hash].[ext]", chunk: "b-[hash].[ext]" },
      define,
      // packages.ts's bundler plugins, as the pages' bundle has them above: a "use client" module that imports what
      // a package's plugin loads builds the same whether its entry is joined to the pages' bundle or apart, as here
      // (client.config.ts's own plugins are the islands' and stay with them: where they exist the entries are apart)
      plugins: [permissionImportGuard(), ...serverRoutes(), ...rulesTable(), ...forPackages, appTranspile(define, dev, envSwap, undefined, null, compiler), imageImportPlugin(imagePlan?.images ?? null)],
      ...boundarySourceMaps(dev, sourceMaps),
      throw: false,
    }));
    let bundle = await bundleBoundaries();
    if (bundle.success && learnUses(define, bundle.metafile)) {
      takeBack(bundle.outputs.map((o) => o.path));
      bundle = await bundleBoundaries();
    }
    const undo = () => takeBack([...result.outputs.map((o) => outPath(o.path)), ...bundle.outputs.map((o) => o.path), ...(clientBuild?.outputs ?? []).map((o) => o.path)]);
    if (!bundle.success) {
      undo();
      throw new BundleFailed(bundle.logs);
    }
    // its names need no making safe: an entry is b-<letters, digits, dashes>, a chunk b-<hash>. A map is never
    // left where it is served: beside the pages' maps, when maps were asked for and under borgo dev
    boundaryOutputs = keepBoundaryMaps(bundle.outputs, join(process.cwd(), dev ? DEV_SOURCEMAPS : join("dist", "sourcemaps"))).map((o) => ({ path: o.path, kind: o.kind, hash: o.hash, size: o.size }));
    try {
      writeBoundaryIndex(genDir, indexBoundaries(boundaries, bundle.metafile));
    } catch (error) {
      undo();
      throw error;
    }
  }
  // both kinds of bundle are made: what became of every function that was asked for
  const compilerSaid = compiler ? await import("./react-compiler") : null;
  for (const line of compilerSaid?.compilerWarnings(compiler!) ?? []) console.warn(`  ${c.terracotta(g.change)} ${line}`);
  // (what reads an answer is for whoever navigates, so neither a page nor the worker's precache asks for it)
  const overReader = navigation && overs.length ? await navigationOvers(genDir, outDir, overs) : null;
  const reader = navigation ? await navigationClient(outDir, Object.values(clientBuild?.index ?? {}).some((entry) => entry.stays), overReader && named(overReader.path), !!adapterBuild) : null;
  const clientOutputs = [...(clientBuild?.outputs ?? []), ...(adapterBuild?.outputs ?? []), ...boundaryOutputs, ...[reader, overReader].flatMap((one) => (one ? [{ path: one.path, kind: one.kind, hash: one.hash, size: one.size }] : []))];
  const emitted = [...assets, ...clientOutputs].map((a) => named(a.path));
  // the chunk graph names what the bundler wrote, renameUnsafeChunks moved some
  const renamedNames = new Map(result.outputs.map((o) => [named(o.path), named(outPath(o.path))]));
  const fontFiles = fontPlan ? await writeFonts(fontPlan, outDir) : [];
  const imageFiles = imagePlan ? writeImages(imagePlan, outDir) : [];
  for (const { name, bytes } of pwa?.files ?? []) imageFiles.push(name), await Bun.write(`${outDir}/${name}`, bytes);
  writeBuiltPublic(MANIFEST_PATH, pwa?.manifest ?? null);
  // the stylesheet, the fonts and the images are not the bundler's: swept, recorded and vouched for alongside its output
  // (the templates of a navigation are in no list a browser is given - the worker's precache above all: their names are
  // what keeps a guarded page's words from who has not been drawn it)
  const written = [...emitted, ...(stylesheet ? [stylesheet] : []), ...fontFiles, ...imageFiles, ...contentFiles];
  wrote.push(...written);
  // the client entries' names were final when they were reported (renamed in buildClientEntries)
  const hashed = [...hashedOutputNames(result.outputs, outPath), ...hashedOutputNames(clientOutputs), ...fontFiles, ...imageFiles, ...contentFiles];
  if (stylesheet && stylesheet !== "style.css") hashed.push(stylesheet);
  // entry-point artifacts only: splitting also emits a shared chunk named
  // client-<hash>.js, and a document sent to that one hydrates nothing
  const names = entryOutputNames(
    assets.filter((a) => a.kind === "entry-point").map((a) => named(a.path)),
  );
  if (stylesheet) names["style.css"] = stylesheet;
  // named after their content and written by the last build too: compressed already
  const before = new Set(previous ?? []);
  const packed = new Set(dev ? [] : hashed.filter((name) => before.has(name)));
  // the stale siblings of what was just written, no more: the chunks of the
  // last build go once this one is on record (below), or a build stopped or
  // refused while it compresses would leave neither of the two
  sweepBuildOutput(outDir, null, written, packed);

  if (!dev) {
    const files = [...result.outputs.map((o) => outPath(o.path)), ...clientOutputs.map((o) => o.path).filter((path) => path !== reader?.path && path !== overReader?.path)]
      .filter((path) => path.endsWith(".js"))
      .map((path) => "/assets/" + named(path));
    // the emitted name: cache.addAll rejects as a whole on one missing url, and
    // a worker that never installs never replaces the one holding the previous deploy
    if (stylesheet) files.push(`/assets/${stylesheet}`);
    for (const name of fontFiles) files.push(`/assets/${name}`);
    for (const { path } of adapterBuild?.outputs ?? []) if (path.endsWith(".css")) files.push(`/assets/${named(path)}`);
    files.sort();
    const stamp = await precacheStamp(outDir, files);
    await Bun.write(`${outDir}/precache.json`, JSON.stringify({ stamp, assets: files }));
    // into the worker's body too: a byte-identical sw.js is never reinstalled,
    // so install and activate would never run again after the first deploy
    stampWorkerFile(stamp);
  } else {
    stampWorkerFile(null);
  }

  const staying = new Set([...FIXED_OUTPUT, ...written]);
  // the build that is being served and the one before it (generations.ts)
  const generations = dev ? {} : generationsToKeep((line) => console.error(`  ${c.yellow("!")} ${line}`));
  if (!dev) await precompressAssets(outDir, packed, new Set(previous?.filter((name) => !staying.has(name))));

  adapterBuild?.commit();
  // after precompression: .br and .gz go out under the same url and the same
  // directive, so they are vouched for the same way; unwritten siblings are not
  // stat'able and stay unpinnable. A failure before this write leaves the old
  // inventory, which names files that are gone: pins nothing, sweeps nothing
  const vouchable = hashed.flatMap((name) => [name, `${name}.gz`, `${name}.br`]);
  await writeBuildInventory(
    written,
    { dir: outDir, sizes: recordedOutputSizes(outDir, vouchable) },
    inventoryPath,
    names,
    fontPlan?.built ?? null,
    imagePlan?.images ?? null,
    // with the shared files in the graph: a page whose chunk imports one preloads it
    dev ? null : modulePreloads(shared ? { outputs: graphWithShared(result.metafile, shared) } : result.metafile, (name) => renamedNames.get(name) ?? name),
    clientBuild?.index ?? null,
    clientEnvFingerprint(appEnv.metas),
    bridge,
    generations,
  );
  for (const name of Object.values(generations).flat()) staying.add(name);
  sweepBuildOutput(outDir, previous, staying, staying);
  if (navigation) {
    const index = readBoundaryIndex(genDir);
    const components = Object.values(index).flatMap((page) => [page.entry, ...page.preload]);
    writeModules(genDir, process.cwd(), createRequire(join(process.cwd(), "package.json"))("react"), navigation.compiled);
    writeNavigation(genDir, {
      build: navigationBuildId(Object.keys(navigation.templates), [...components, named(reader!.path), ...(adapterBuild ? [adapterBuild.loader] : []), ...Object.values(clientBuild?.index ?? {}).flatMap((entry) => (entry.stays ? [entry.js, ...entry.css] : []))]),
      client: named(reader!.path),
      ...(overs.length ? { overs: Object.fromEntries(overs.map((one) => [overKey(one.layout, one.slot, one.target), one.file])) } : {}),
      ...(hydratedPages && names["client.js"] ? { pages: names["client.js"] } : {}),
      ...(hasIslands && names["islands-client.js"] ? { islands: names["islands-client.js"] } : {}),
      ...(index[""] ? { runtime: index[""].entry } : {}),
      routes: navigation.routes,
      templates: navigation.templates,
    });
  }
  await Bun.write(buildModePath, buildModeFor(dev));
  await Bun.write(islandScopePath, islandScopeBuild() ? "1\n" : "0\n");
  // what borgo start follows; a build of borgo dev is no start's
  writeRecord(dev ? null : engineWords());

  // before the mark comes off, so a refused build is rebuilt by the next boot, not served
  const faults = assetChannelFaults(bundleSources(outDir), publicAssetUrls("public"), bundledAssetNames(assets));
  if (faults.length) throw new AssetChannelRefused(faults);

  clearBuildMark();

  // after the build has committed and inside a catch: reading the source tree
  // must not fail a build that produced its output. Dev too: that is the
  // machine the spelling looks right on
  try {
    warnAssetCase(".", "public");
  } catch {}

  // the injected marker tells the fast-refresh channel which chunk belongs to which page
  const chunkMap: Record<string, string> = {};
  let graph: DevGraph | undefined;
  if (dev) {
    returning!.save();
    for (const output of result.outputs) {
      const path = outPath(output.path);
      if (!path.endsWith(".js")) continue;
      const text = await Bun.file(path).text();
      for (const m of text.matchAll(/borgo-page:([^"\\]+)/g)) {
        chunkMap[m[1]] = "/assets/" + path.replaceAll("\\", "/").split("/").pop();
      }
    }
    graph = devGraph(chunkMap, {
      framed: !mixedFrames(result.metafile as DevMeta).length,
      entry: [libraryEra(genDir, sessionOfDev(), libraryHomes(result.metafile as DevMeta, (file) => renamedNames.get(file) ?? file)), JSON.stringify(define), ...ROUTE_SHAPING.map((path) => (existsSync(path) ? readFileSync(path, "utf8") : "")), ...entryFiles(result.metafile as DevMeta).flatMap((path) => [path, readFileSync(path, "utf8")])],
      css: stylesheet,
    });
  }
  const stillAsked = await notRun;
  warnNotRun(stillAsked, islandScopeBuild());
  return {
    assets,
    chunkMap,
    ...(stillAsked.length ? { notRun: stillAsked } : {}),
    ...(graph ? { graph } : {}),
    names,
    fonts: fontFiles,
    preloaded: fontPlan?.built.preload.map((p) => p.file) ?? [],
    clientAssets: clientOutputs.map((o) => ({ path: o.path, kind: o.kind, size: o.size })),
    ...(compilerSaid ? { reactCompiler: compilerSaid.compilerReport(compiler!) } : {}),
  };
}

// what the build reads into the table of the routes, in no bundle by itself
const ROUTE_SHAPING = ["i18n.ts", "sites.ts", "redirects.ts", "theme.ts", "client.config.ts", "packages.ts"];
const CHUNKS_OF_DEV = `${genDir}/dev-chunks.json`;
const hashOf = (...parts: string[]) => new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

function devGraph(chunks: Record<string, string>, of: { framed: boolean; entry: string[]; css: string | null }): DevGraph {
  let before: { id: string; chunks: Record<string, string> } = { id: "", chunks: {} };
  try {
    const read = JSON.parse(readFileSync(CHUNKS_OF_DEV, "utf8")) as Partial<typeof before>;
    if (typeof read.id === "string" && read.chunks && typeof read.chunks === "object") before = { id: read.id, chunks: read.chunks };
  } catch {}
  const id = crypto.randomUUID().slice(0, 13);
  writeFileSync(CHUNKS_OF_DEV, JSON.stringify({ id, chunks }));
  const read = (name: string) => {
    try {
      return readFileSync(`${outDir}/${name}`, "utf8");
    } catch {
      return "";
    }
  };
  return {
    id,
    since: before.id,
    frames: of.framed ? `/assets/${basename(FRAMES_ENTRY, ".ts")}.js?h=${hashOf(read(`${basename(FRAMES_ENTRY, ".ts")}.js`))}` : "",
    moved: Object.keys(chunks).filter((page) => chunks[page] !== before.chunks[page]),
    entry: hashOf(...of.entry),
    css: of.css ? hashOf(read(of.css)) : "",
  };
}

// said, not refused: a policy of the app's own (BORGO_CSP) may allow
// 'unsafe-eval', and a library may carry a path that never runs. The
// default policy refuses both in the browser, which is the one place it
// would otherwise be found
async function warnEvaluatingEntries(build: ClientBuild): Promise<void> {
  const found: string[] = [];
  for (const output of build.outputs) {
    if (!output.path.endsWith(".js")) continue;
    if (evaluatesCode(codeMask(await Bun.file(output.path).text()))) found.push(basename(output.path));
  }
  if (!found.length) return;
  console.warn(
    `  ${c.terracotta(g.change)} ${found.map((f) => `public/assets/${f}`).join(", ")} ${found.length === 1 ? "calls" : "call"} eval or new Function, ` +
      `which the default Content-Security-Policy refuses ${g.dot} Vue's template compiler is the usual cause: write render functions, or compile the templates at build with a plugin`,
  );
}

// the two passes below ask textual questions of emitted code, and a string
// must not answer them: a template literal carrying `const M = memo(Base);`
// as TEXT produced reg(M) for a name that never existed - ReferenceError,
// page dead in dev - and fixRefreshRedeclare deleted lines out of user
// strings and rewrote $RefreshSig$N inside them (all measured, adversarial
// round). the mask is the same code with every literal's CONTENT blanked to
// spaces - string bodies, template chunks, comments, regex bodies - same
// length, newlines kept, so an index found on the mask addresses the
// original and ^/$ still see the same lines. interpolation bodies inside
// templates stay code and are scanned recursively. regex literals are
// recognised with the preceding-token heuristic (a `/` after a value is
// division) plus a paren stack: after `)` the grammar allows a regex only
// when that paren closed an if/while/for/catch head, so the stack records
// which opens those were. before the stack, `if (s.check(line)) /[\`*_]/`
// took the division path, the backtick in the regex body opened a phantom
// template, and the mask went blind for the rest of the chunk - both repair
// passes with it (measured: a shipped chunk the browser refused to parse)
// a } is asked of the brace it closes: after an object's a / divides, after a
// block's a regex begins
const REGEX_PRECEDERS = new Set([..."(,=:[!&|?{;+-*%<>^~"]);
const OBJECT_AFTER = new Set([..."(,=[!&|?+-*/%<^~"]);
const REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "void", "delete",
  "case", "do", "else", "yield", "await", "throw",
]);
const CONTROL_HEADS = new Set(["if", "while", "for", "catch"]);
const WORD_CHAR = /[A-Za-z0-9_$]/;

export function codeMask(js: string): string {
  const out = js.split("");
  let lastSig = "";
  let lastWord = "";
  // parens opened after if/while/for/catch push true; a `/` right after a
  // `)` is a regex exactly when the paren it closed was one of those heads
  const parens: boolean[] = [];
  let lastParenControl = false;
  // braces, true for those of an object; a value after a : is one inside of an
  // object, and a block after a case's
  const braces: boolean[] = [];
  let lastBraceObject = false;
  // the last sign closed a ++ or --: a / after it divides - a regex literal
  // cannot be incremented - and reading it as one blinded the mask for the
  // rest of the module (found by hunt 3)
  let afterIncDec = false;
  const blank = (from: number, to: number) => {
    for (let k = from; k < Math.min(to, js.length); k++) if (out[k] !== "\n") out[k] = " ";
  };
  const spread = (at: number) => {
    while (at > 0 && /\s/.test(js[at - 1]!)) at--;
    return js.slice(at - 3, at) === "...";
  };
  const regexCanFollow = () =>
    lastSig === "" ||
    REGEX_PRECEDERS.has(lastSig) ||
    REGEX_KEYWORDS.has(lastWord) ||
    (lastSig === ")" && lastParenControl) ||
    (lastSig === "}" && !lastBraceObject);

  // one position in code context: a literal is consumed and blanked whole,
  // anything else advances; returns the next index
  const step = (i: number): number => {
    const c = js[i];
    // only the regex test below reads it, against the sign just before
    const incDec = afterIncDec;
    if (c === "/" && js[i + 1] === "/") {
      let j = js.indexOf("\n", i + 2);
      if (j === -1) j = js.length;
      blank(i, j);
      return j;
    }
    if (c === "/" && js[i + 1] === "*") {
      let j = js.indexOf("*/", i + 2);
      j = j === -1 ? js.length : j + 2;
      blank(i, j);
      return j;
    }
    // a comment is not a sign: a++ /* x */ / 2 still divides (found by the
    // verifier of this fix)
    if (c.trim() !== "") afterIncDec = false;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < js.length && js[j] !== c && js[j] !== "\n") j += js[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      lastSig = c;
      lastWord = "";
      return Math.min(j + 1, js.length);
    }
    if (c === "`") {
      const j = template(i);
      lastSig = "`";
      lastWord = "";
      return j;
    }
    if (c === "/" && !incDec && regexCanFollow()) {
      let j = i + 1;
      let inClass = false;
      while (j < js.length && js[j] !== "\n" && (inClass || js[j] !== "/")) {
        if (js[j] === "\\") j++;
        else if (js[j] === "[") inClass = true;
        else if (js[j] === "]") inClass = false;
        j++;
      }
      blank(i + 1, j);
      lastSig = "/";
      lastWord = "";
      return Math.min(j + 1, js.length);
    }
    if (WORD_CHAR.test(c)) {
      let j = i + 1;
      while (j < js.length && WORD_CHAR.test(js[j])) j++;
      // x.return, x.of: the name of a member, which a / divides - and not
      // ...await, which spreads
      lastWord = lastSig === "." && !spread(i) ? "" : js.slice(i, j);
      lastSig = js[j - 1];
      return j;
    }
    if (!/\s/.test(c)) {
      // a run of one sign: ++ and -- pair up, so an odd run ends in a binary
      // + or -, after which a regex may follow (a+++/re/ is a++ + /re/)
      let run = 1;
      while ((c === "+" || c === "-") && js[i - run] === c) run++;
      afterIncDec = (c === "+" || c === "-") && run % 2 === 0;
      if (c === "(") parens.push(CONTROL_HEADS.has(lastWord));
      else if (c === ")") lastParenControl = parens.pop() ?? false;
      else if (c === "{") braces.push(OBJECT_AFTER.has(lastSig) || (lastWord !== "do" && lastWord !== "else" && REGEX_KEYWORDS.has(lastWord)) || (lastSig === ":" && (braces.at(-1) ?? false)));
      else if (c === "}") lastBraceObject = braces.pop() ?? false;
      lastSig = c;
      lastWord = "";
    }
    return i + 1;
  };

  // a template's chunks are blanked; each ${...} body is code again
  function template(start: number): number {
    let i = start + 1;
    while (i < js.length) {
      const c = js[i];
      if (c === "\\") {
        blank(i, i + 2);
        i += 2;
        continue;
      }
      if (c === "`") return i + 1;
      if (c === "$" && js[i + 1] === "{") {
        i += 2;
        let depth = 0;
        // the body opens at a brace step never sees: the sign before it was
        // the last one of the previous body, and ${a}x${/re/} or
        // ${a++}x${/re/} read the regex as a division (found by the verifier
        // of this fix)
        lastSig = "{";
        lastWord = "";
        afterIncDec = false;
        while (i < js.length) {
          if (js[i] === "}" && depth === 0) {
            i++;
            break;
          }
          if (js[i] === "{") depth++;
          else if (js[i] === "}") depth--;
          i = step(i);
        }
        continue;
      }
      blank(i, i + 1);
      i++;
    }
    return i;
  }

  let i = 0;
  while (i < js.length) i = step(i);
  return out.join("");
}

// which local names are react's memo and forwardRef in THIS module: a
// memoize library's memo() used to produce a registration too (found
// adversarially - a non-component handed to the refresh runtime), and an
// aliased `import { memo as m } from "react"` produced none. the wrapper is
// react's exactly when the module's own imports say so; asked of the mask,
// like every other textual question here
export function reactHocNames(js: string, mask: string): { wrappers: string[]; namespaces: string[] } {
  const wrappers: string[] = [];
  const namespaces: string[] = [];
  // positions from the mask (an import quoted inside a template must not
  // count), the specifier from the original (the mask blanks string content,
  // "react" included - measured the hard way)
  for (const m of mask.matchAll(
    /import\s+(?:([\w$]+)\s*,\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s*["'][^"'\n]*["']/g,
  )) {
    const original = js.slice(m.index, m.index + m[0].length);
    if (!/from\s*["']react["']$/.test(original)) continue;
    // a default or namespace import reaches them as members: React.memo
    if (m[1]) namespaces.push(m[1]);
    if (m[3]) namespaces.push(m[3]);
    if (m[2]) {
      for (const part of m[2].split(",")) {
        const [orig, local] = part.split(/\s+as\s+/).map((s) => s.trim());
        if (orig === "memo" || orig === "forwardRef") wrappers.push(local ?? orig);
      }
    }
  }
  return { wrappers, namespaces };
}

const hocCallPattern = ({ wrappers, namespaces }: ReturnType<typeof reactHocNames>): string | null => {
  const forms: string[] = [];
  if (wrappers.length) forms.push(`(?:${wrappers.join("|")})`);
  if (namespaces.length) forms.push(`(?:${namespaces.join("|")})\\s*\\.\\s*(?:memo|forwardRef)`);
  return forms.length ? `(?:${forms.join("|")})` : null;
};

// the one wrapper shape neither bun's pass nor hocRegistrations could reach:
// `export default memo(...)` binds no name, so nothing registered it and the
// component was a fresh identity on every rebuild - its subtree remounted
// and lost state on each edit (measured, adversarial round; the e2e corpus
// had no memo default). the statement HEAD is renamed to a binding - the
// expression body stays in place whatever its extent - the default is
// re-exported at the end, and the binding registered through the same
// indirection hocRegistrations uses. found on the mask, so a page QUOTING
// this shape in a string is left alone; the $ prefix keeps the name out of
// hocRegistrations' [A-Z] pattern, so it is never registered twice
export function nameDefaultHoc(js: string, moduleId: string): string {
  const mask = codeMask(js);
  const call = hocCallPattern(reactHocNames(js, mask));
  if (!call) return js;
  const m = mask.match(new RegExp(`^export\\s+default\\s+(${call})\\s*\\(`, "m"));
  if (!m || m.index === undefined) return js;
  // replace exactly the `export default ` prefix, keeping the wrapper call
  const wrapperAt = m.index + m[0].indexOf(m[1]);
  const out =
    js.slice(0, m.index) +
    "const $borgoDefaultHoc = " +
    js.slice(wrapperAt) +
    `\nexport default $borgoDefaultHoc;\n{ const reg = globalThis["$Refresh" + "Reg$"]; if (reg) { reg($borgoDefaultHoc, ${JSON.stringify(`${moduleId}:default`)}); } }\n`;
  return out;
}

// bun's fast-refresh transform registers plain function components and skips
// the results of memo() and forwardRef() - measured against the babel plugin
// on a hostile corpus, the one divergence in 31 files. unregistered, those
// exports are a new identity on every rebuild and their subtrees remount on
// each edit instead of preserving state. the flattened js in the dev onLoad
// is borgo's own, so the missing registrations are appended there - through
// an indirection, deliberately: bun skips its whole pass over a module whose
// source already spells $RefreshReg$, so the literal must not appear (also
// measured - the appended calls silenced Base and Wrap). the shapes are the
// transpiler's output, top-level `const X = memo(...)` with or without
// export, React.-prefixed or bare; registering the same type twice is
// harmless, the runtime keys by (type, id)
export function hocRegistrations(js: string, moduleId: string): string {
  const found: string[] = [];
  // asked of the mask: a template literal carrying this exact line as text
  // registered a name that never existed, and the ReferenceError took the
  // whole chunk down in dev. identifiers outside literals read the same on
  // both, so the captured name is the original's. and only the names this
  // module imported FROM react count: a memoize library's memo() is not a
  // component, and an aliased react memo is
  const mask = codeMask(js);
  const call = hocCallPattern(reactHocNames(js, mask));
  if (!call) return "";
  // top-level means brace depth zero, counted on the mask where literal
  // braces are already blank - `\s*` alone accepted indented declarations,
  // and a `const Row = memo(...)` inside a function got a module-scope
  // reg(Row) for a binding the bundler was free to rename: ReferenceError,
  // chunk dead in dev (measured). the appended reg() block sits at module
  // scope, so only names bound at module scope may reach it
  const depth = new Int32Array(mask.length);
  let d = 0;
  for (let k = 0; k < mask.length; k++) {
    depth[k] = d;
    if (mask[k] === "{") d++;
    else if (mask[k] === "}") d--;
  }
  for (const m of mask.matchAll(
    new RegExp(
      `(?:^|\\n)\\s*(?:export\\s+)?(?:const|let|var)\\s+([A-Z][\\w$]*)\\s*=\\s*${call}\\s*\\(`,
      "g",
    ),
  )) {
    if (depth[m.index] > 0) continue;
    found.push(m[1]);
  }
  if (!found.length) return "";
  const calls = found.map((name) => `reg(${name}, ${JSON.stringify(`${moduleId}:${name}`)});`);
  return `\n{ const reg = globalThis["$Refresh" + "Reg$"]; if (reg) { ${calls.join(" ")} } }\n`;
}

// bun 1.4.0's fast-refresh emit follows every hook-wrapped component with a
// rebinding line, `var X = X;` - legal after `function X() {}`, a SyntaxError
// after the `const X = _s(function X() {...})` the same transform wrote two
// lines up. every page with a hook shipped a chunk the browser refuses to
// parse, measured as "Identifier 'RootLayout' has already been declared" and
// a page that never hydrates. the invariant that makes this pass safe: the
// pair is illegal js, so a file carrying it could not have executed at all -
// removing the line cannot change the behaviour of any code that had one.
// the day bun stops emitting the pair, the test pinning this goes green with
// zero lines removed and the pass is deletable
// every question and every edit goes through the mask: the pass used to
// delete `var X = X;` lines out of user template literals and rewrite
// $RefreshSig$N inside string content (measured), and a string that merely
// LOOKED like a declaration suppressed the rewrite the chunk needed. matches
// are found on the mask and applied to the original at the same indices,
// back to front so the indices hold
export function fixRefreshRedeclare(js: string): { code: string; removed: number } {
  // the mask holds nothing the text does not, and it is most of the time a
  // dev rebuild takes past the bundle: react-dom's file alone is a megabyte
  // read one character at a time. A chunk with neither shape in its text has
  // neither in its mask
  if (!/^var ([A-Za-z_$][\w$]*) = \1;/m.test(js) && !/\$Refresh(?:Sig|Reg)\$\d/.test(js)) return { code: js, removed: 0 };
  let removed = 0;
  let code = js;
  let mask = codeMask(js);
  const cuts: Array<{ start: number; end: number }> = [];
  for (const m of mask.matchAll(/^var ([A-Za-z_$][\w$]*) = \1;\r?\n/gm)) {
    if (!new RegExp(`^const ${m[1]} = _s\\d*\\(`, "m").test(mask)) continue;
    cuts.push({ start: m.index, end: m.index + m[0].length });
  }
  for (const cut of cuts.reverse()) {
    code = code.slice(0, cut.start) + code.slice(cut.end);
    removed++;
  }
  // the second defect of the same family: merging two transformed modules
  // into one chunk, the bundler renames the second module's reference to the
  // GLOBAL $RefreshSig$/$RefreshReg$ as if it were a chunk-local binding -
  // "$RefreshSig$2 is not defined", thrown the moment the chunk evaluates.
  // rewritten back only when the chunk declares no binding by that name, so
  // the reference was an undefined global about to throw: the rewrite cannot
  // change the behaviour of any code that worked
  if (cuts.length) mask = codeMask(code);
  const swaps: Array<{ start: number; end: number; to: string }> = [];
  for (const m of mask.matchAll(/\$Refresh(Sig|Reg)\$(\d+)\b/g)) {
    const declared = new RegExp(
      `(?:\\b(?:var|let|const|function)\\s+|,\\s*)\\$Refresh${m[1]}\\$${m[2]}\\b\\s*[=(]`,
    ).test(mask);
    if (declared) continue;
    swaps.push({ start: m.index, end: m.index + m[0].length, to: `$Refresh${m[1]}$` });
  }
  for (const swap of swaps.reverse()) {
    code = code.slice(0, swap.start) + swap.to + code.slice(swap.end);
    removed++;
  }
  return { code, removed };
}

// Where a file is inside the app, with forward slashes, or null when it is
// not. Asked of the path the bundler hands a loader, which is the real one:
// compared as text against process.cwd() it missed whenever the two spelled
// the same directory differently - a drive letter in the other case, a cwd
// reached through a link - and a page that misses is a page whose loader is
// not stripped: its server code ships in the client chunk, with nothing
// said. relative() knows what a path means on this platform; each root is
// the app directory under one of its names.
export function appRelative(file: string, roots: string[]): string | null {
  for (const root of roots) {
    const rel = relative(root, file);
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return rel.replaceAll("\\", "/");
  }
  return null;
}

// the app directory as the process names it and as the filesystem does
function appRoots(): string[] {
  const named = process.cwd();
  try {
    const real = realpathSync.native(named);
    return real === named ? [named] : [named, real];
  } catch {
    return [named];
  }
}

// what a file of pages/ keeps for the server: taken out of the browser's
// bundle with whatever only it imports. guard since 2.0
export const SERVER_EXPORTS = ["loader", "action", "actions", "guard", "prerender", "prerenderPaths", "card", "csp"];
// ...and what it says to the front's cache and to the render service, which
// read it from the page on the server: names of data, of queries and of
// languages are nobody's business in public/assets. Kept where the page
// renders one of them, which is then a value of its own
export const SERVER_WORDS = ["tags", "revalidate", "languages", "cacheQuery", "messages"];
const PURE = "/* @__PURE__ */ ";
const FIELD_KINDS = Object.keys(field).join("|");
const exportScanner = new Bun.Transpiler({ loader: "js" });
// a file of pages/ as it is written, for the names it exports
const exportScannerTsx = new Bun.Transpiler({ loader: "tsx" });

// The page without the words it says to the server. One the page itself reads
// stays as it was written: taken out, the name would be of nothing. Whether
// it is read is asked of the transpiler, which replaces a name only where it
// is bound to nothing - a prop called tags is another tags. left: what is
// written in a form that cannot be taken out, `export const { tags } = make()`
// or as a list changed after it was made, which reads it too.
// words: those that may go
export function withoutServerWords(js: string, words: readonly string[] = SERVER_WORDS): { js: string; left: string[] } {
  const said = (code: string) => exportScanner.scan(code).exports.filter((name) => words.includes(name));
  const without = (names: string[]) =>
    names.length ? new Bun.Transpiler({ loader: "js", exports: { eliminate: names }, trimUnusedImports: true, treeShaking: true }).transformSync(js) : js;
  const names = said(js);
  if (!names.length) return { js, left: [] };
  const free = (name: string) => `globalThis.__borgo_unbound_${name}`;
  const probe = new Bun.Transpiler({ loader: "js", define: Object.fromEntries(names.map((name) => [name, free(name)])) }).transformSync(without(names));
  const taken = names.filter((name) => !probe.includes(free(name)));
  const out = without(taken);
  const mask = codeMask(out);
  const changed = (name: string) => new RegExp(`(?<![\\w$.])${name}(?:\\.(?:push|unshift|splice|length ?=)|(?:\\[[^\\]]*\\])? ?=(?![=>]))`).test(mask.replace(new RegExp(`\\b(?:const|let|var) ${name}\\b`, "g"), ""));
  return { js: out, left: said(out).filter((name) => taken.includes(name) || changed(name)) };
}

// Which names of a module another one takes, from its text as the transpiler
// writes it: null for all of them, or where that cannot be told. statements:
// how many times it asks for it, by the graph - an import() is one, and is no
// statement found here
export function namesTaken(js: string, from: string, statements: number): Set<string> | null {
  const names = new Set<string>();
  let found = 0;
  for (const [, clause, at] of js.matchAll(/^(?:import|export)\b([^;"'`]*?)\s*(?:\bfrom\s*)?("(?:[^"\\\n]|\\.)*")/gm)) {
    if (at !== JSON.stringify(from)) continue;
    found++;
    if (clause!.includes("*")) return null;
    for (const one of (clause!.match(/\{([^}]*)\}/)?.[1] ?? "").split(",")) names.add(one.trim().split(/\s+as\s+/)[0]!);
  }
  return found < statements ? null : names;
}

type Graph = { inputs: Record<string, { imports: { path: string; kind: string; original?: string; entryPoint?: string }[] }>; outputs: Record<string, { inputs: Record<string, unknown> }> };

// (2.0) Which of SERVER_WORDS leave a page. One is taken out where the runtime
// alone asks for the page; a page is a module like another, though, and what a
// component, another page or a file beside it takes from it stays as it was:
// `languages` for a switcher. Only the bundler knows who asks, so the pages are
// bundled as if nobody did, and once more where its graph says otherwise.
// A file of pages/ that is no page keeps everything
class ServerWords {
  private readonly pages = new Set<string>();
  // each page as it is before they are taken out
  private readonly source = new Map<string, string>();
  // by page: the words others take, and who takes its tags
  private keep = new Map<string, Set<string>>();
  private readonly tagged = new Map<string, string>();
  // after a bundle that failed for a name that was not there: nothing goes, to have the graph
  private nothing = false;
  // it failed so once already: what this class says of the graph is not what the bundler does with it, and all is kept
  private wrong = false;

  constructor(genDir: string) {
    const manifest = resolve(genDir, "client-routes.gen.ts");
    for (const { path } of new Bun.Transpiler({ loader: "ts" }).scanImports(readFileSync(manifest, "utf8"))) {
      try {
        this.pages.add(realPath(Bun.resolveSync(path, dirname(manifest))));
      } catch {
        // the bundler says it better
      }
    }
  }

  of(path: string, js: string): { js: string; left: string[] } {
    const page = realPath(path);
    if (!this.pages.has(page)) return { js, left: [] };
    this.source.set(page, js);
    return this.nothing ? { js, left: [] } : this.without(page, js);
  }
  private without(page: string, js: string) {
    return withoutServerWords(js, SERVER_WORDS.filter((word) => !this.keep.get(page)?.has(word)));
  }

  // whether the bundle that failed is to be made again, whole
  failed(logs: readonly unknown[]): boolean {
    if (this.nothing || !this.source.size || !logs.some((log) => String((log as Error)?.message).startsWith("No matching export"))) return false;
    this.wrong = this.keep.size > 0;
    return (this.nothing = true);
  }

  // whether the bundle is to be made again, for what its graph says
  learn(graph: Graph | undefined): boolean {
    if (!graph || this.wrong) return false;
    const had = this.nothing;
    this.nothing = false;
    // who asks for a page with such a word, and the runtime's list of pages is not one
    const asks: Array<{ page: string; by: string; from: string; statements: number }> = [];
    const manifest = "client-routes.gen.ts";
    const worded = new Set([...this.source].filter(([, js]) => withoutServerWords(js).js !== js).map(([page]) => page));
    if (!worded.size) return had;
    const real = new Map<string, string>();
    const file = (path: string) => real.get(path) ?? (real.set(path, realPath(resolve(path))), real.get(path)!);
    for (const [by, { imports }] of Object.entries(graph.inputs)) {
      if (basename(by) === manifest) continue;
      const statements = new Map<string, number>();
      for (const one of imports) statements.set(one.original ?? "", (statements.get(one.original ?? "") ?? 0) + 1);
      for (const one of imports) {
        const page = file(one.entryPoint ?? one.path);
        if (worded.has(page)) asks.push({ page, by, from: one.original ?? "", statements: statements.get(one.original ?? "")! });
      }
    }
    const text = (by: string): string => {
      const page = this.source.get(file(by));
      if (page !== undefined) return this.without(file(by), page).js;
      const loader = /\.([cm]?[jt]sx?)$/.exec(by)?.[1]?.replace(/^[cm]/, "");
      return new Bun.Transpiler({ loader: (loader ?? "tsx") as "tsx", trimUnusedImports: true }).transformSync(readFileSync(resolve(by), "utf8"));
    };
    let grew = had;
    // a page that keeps a word it is lent by another has that one keep it too
    for (let again = true; again; ) {
      again = false;
      for (const { page, by, from, statements } of asks) {
        let names: Set<string> | null = null;
        try {
          names = namesTaken(text(by), from, statements);
        } catch {
          // a file only a plugin can read
        }
        // an import that went with a word: the page asks for nothing any more
        if (names === null && this.source.has(file(by)) && !text(by).includes(JSON.stringify(from))) continue;
        const kept = this.keep.get(page) ?? new Set<string>();
        for (const word of withoutServerWordsOf(this.source.get(page)!)) {
          if (kept.has(word) || (names && !names.has(word))) continue;
          kept.add(word);
          if (word === "tags") this.tagged.set(page, by);
          again = grew = true;
        }
        this.keep.set(page, kept);
      }
    }
    return grew;
  }

  // the pages whose tags the browser is sent since another file takes them
  told(): Array<[page: string, by: string]> {
    return [...this.tagged];
  }
}
const withoutServerWordsOf = (js: string) => exportScanner.scan(js).exports.filter((name) => SERVER_WORDS.includes(name));

// the words a page has by `export * from`, which no reading of the page shows
function wordsByStar(js: string, path: string, seen = new Set<string>()): string[] {
  return [...js.matchAll(/^export \* from "((?:[^"\\\n]|\\.)*)"/gm)].flatMap(([, from]) => {
    try {
      const file = Bun.resolveSync(from!, dirname(path));
      if (seen.has(file)) return [];
      seen.add(file);
      const next = exportScannerTsx.transformSync(readFileSync(file, "utf8"));
      return [...withoutServerWordsOf(next), ...wordsByStar(next, file, seen)];
    } catch {
      return [];
    }
  });
}

// What the transpiler could not take out of a page. refused: a server export
// still there, which `export const { loader } = make()` leaves whole. left: a
// top-level `const x = call()` that nothing reads once the loader is gone. The
// call may do something, so it is rightly kept, and with it what it imports
export function serverLeftovers(source: string, js: string): { refused: string[]; left: string[] } {
  const refused = exportScanner.scan(js).exports.filter((name) => SERVER_EXPORTS.includes(name));
  const left: string[] = [];
  const mask = codeMask(js);
  let before: string | null = null;
  const uses = (text: string, name: string) => text.match(new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}(?![\\w$])`, "g"))?.length ?? 0;
  for (const m of mask.matchAll(/^(?:const|let|var) ([A-Za-z_$][\w$]*) = [^\n]*\(/gm)) {
    // the mask blanks comments: asked of the code, a call pureForms marked is not left
    if (js.startsWith(PURE, m.index + m[0].indexOf(" = ") + 3)) continue;
    if (uses(mask, m[1]!) !== 1) continue;
    before ??= codeMask(source);
    // read somewhere in the source: by what was taken out
    if (uses(before, m[1]!) > 1) left.push(m[1]!);
  }
  return { refused, left };
}

// A form's schema at the top of a page is usually read by its action alone, and
// making one does nothing else: marked so, the bundler drops it with the parser
// it imports. Only inside `const x = defineForm(...)` at the top level, where
// `field` cannot be a variable of the page's own
export function pureForms(js: string): string {
  const names = new Map<string, string>();
  for (const [, list] of js.matchAll(/^import \{([^}]*)\} from "borgo-framework";/gm)) {
    for (const item of list!.split(",")) {
      const [name, local = name] = item.trim().split(/\s+as\s+/);
      if (name) names.set(name, local!);
    }
  }
  const form = names.get("defineForm");
  if (!form) return js;
  const quoted = (name: string) => name.replaceAll("$", "\\$");
  const mask = codeMask(js);
  const at: number[] = [];
  for (const m of mask.matchAll(new RegExp(`^(?:const|let|var) [\\w$]+ = (?=${quoted(form)}\\()`, "gm"))) {
    const start = m.index + m[0].length;
    let end = start + form.length;
    for (let depth = 0; end < mask.length; end++) {
      if (mask[end] === "(") depth++;
      else if (mask[end] === ")" && --depth === 0) break;
    }
    at.push(start);
    const field = names.get("field");
    if (!field) continue;
    for (const f of mask.slice(start, end).matchAll(new RegExp(`(?<![\\w$.])${quoted(field)}\\.(?:${FIELD_KINDS})\\(`, "g"))) at.push(start + f.index);
  }
  for (const i of at.reverse()) js = js.slice(0, i) + PURE + js.slice(i);
  return js;
}

function appTranspile(
  define: Record<string, string>,
  dev: boolean,
  envSwap: { path: string; contents: string } | null = null,
  said: Set<string> = new Set(),
  // the pages' own bundle, in production: what else a page says stays on the server
  serverWords: ServerWords | null = null,
  // of an app with a react-compiler.json
  compiler: import("./react-compiler").ReactCompiler | null = null,
): import("bun").BunPlugin {
  const roots = appRoots();
  const warn = (line: string) => {
    if (!said.has(line)) console.warn(line);
    said.add(line);
  };
  const pageTranspiler = new Bun.Transpiler({
    loader: "tsx",
    exports: { eliminate: SERVER_EXPORTS },
    trimUnusedImports: true,
    treeShaking: true,
    autoImportJSX: true,
    define,
  });
  const plainTranspiler = new Bun.Transpiler({ loader: "tsx", autoImportJSX: true, define });
  const tsTranspiler = new Bun.Transpiler({ loader: "ts", define });
  return {
    name: "borgo-app-transpile",
    setup(build) {
      // the fast-refresh transform injects a bare `import "react-refresh/runtime"`
      // into every module it touches, resolved from the app's files - where
      // react-refresh is borgo's dependency, not the app's, and the store
      // layout decides whether that name is reachable. pinned to the copy
      // borgo itself resolves, the same reason refresh-runtime.ts exists
      if (dev) {
        build.onResolve({ filter: /^react-refresh\/runtime$/ }, () => ({
          path: Bun.resolveSync("react-refresh/runtime", import.meta.dir),
        }));
      }
      // .ts too: a custom hook without a signature force-remounts every component using it
      build.onLoad({ filter: /\.tsx?$/ }, async (args) => {
        // the app's env.ts never reaches a client bundle as written: the
        // schema-less shim goes in its place, before any transpile touches it
        if (envSwap && /[\\/]env\.ts$/.test(args.path) && sameFile(args.path, envSwap.path)) {
          return { contents: envSwap.contents, loader: "ts" };
        }
        // a page a package mounts is a page wherever it is on the disk: its
        // loader, action and guard leave the browser's bundle as the app's do
        const mountedKey = packagePageKey(args.path);
        const rel = mountedKey !== null ? `pages/${mountedKey}` : appRelative(args.path, roots);
        if (rel?.startsWith(".borgo/")) return undefined;
        // a package's component, which the app names by its path: compiled, and nothing else of borgo's done to it
        const outside = async () => {
          const code = compiler?.names(args.path) ? await compiler.run(args.path, await Bun.file(args.path).text(), args.path) : null;
          return code === null ? undefined : { contents: code, loader: args.path.endsWith("x") ? ("jsx" as const) : ("js" as const) };
        };
        if (rel === null) return outside();
        const isPage = rel.startsWith("pages/");
        // a directory of that name inside the app, and not the words anywhere
        // in the path: pages/docs/node_modules.tsx is a page like the others
        if (!isPage && rel.split("/").includes("node_modules")) return outside();
        if (!isPage && !dev && !compiler) return undefined;
        const written = await Bun.file(args.path).text();
        // on the source, before anything is lowered. A module nothing was asked of goes on as it always did
        const compiled = compiler ? await compiler.run(args.path, written, rel) : null;
        if (!isPage && !dev) return compiled === null ? undefined : { contents: compiled, loader: rel.endsWith("x") ? "jsx" : "js" };
        const source = compiled ?? written;
        const transpiler = isPage ? pageTranspiler : rel.endsWith(".tsx") ? plainTranspiler : tsTranspiler;
        let js = transpiler.transformSync(source);
        if (isPage) {
          js = pureForms(js);
          const { refused, left } = serverLeftovers(source, js);
          if (refused.length) {
            throw new Error(
              `${rel} exports ${refused.join(", ")} in a form the build cannot take out of the browser's bundle - write each as its own export: export const ${refused[0]} = ..., or export async function ${refused[0]}()`,
            );
          }
          if (serverWords) {
            const own = serverWords.of(args.path, js);
            const words = [...new Set([...own.left, ...(own.js.includes("export * from") ? wordsByStar(own.js, args.path) : [])])];
            js = own.js;
            if (words.length) {
              warn(`  ${c.terracotta(g.change)} ${rel}: ${words.join(", ")} ${words.length === 1 ? "is" : "are"} exported in a form the build cannot take out of the browser's bundle ${g.dot} write each as its own export, whole, and change nothing in it after: export const ${words[0]} = ...`);
            }
          }
          if (left.length && !dev) {
            warn(
              `  ${c.terracotta(g.change)} ${rel}: ${left.join(", ")} ${left.length === 1 ? "is" : "are"} used by the server's half alone, and ${left.length === 1 ? "its value is" : "their values are"} made by a call at the top of the file ${g.dot} ` +
                `the call and what it imports go to the browser: make it inside the loader, or in a function it calls`,
            );
          }
        }
        if (dev) {
          js = nameDefaultHoc(js, rel);
          js += hocRegistrations(js, rel);
          if (isPage) js += `\nglobalThis[${JSON.stringify("borgo-page:" + rel.slice("pages/".length))}] = 1;\n`;
        }
        // dev hands the flattened js back under the jsx loader: bun's
        // fast-refresh transform runs on jsx modules and skips plain js, and
        // it is that pass - not this plugin - that emits the registrations
        return { contents: js, loader: dev ? "jsx" : "js" };
      });
    },
  };
}
