// packages.ts at the app root: the packages an app installs, named one by
// one, in the order they apply. Provisional in 2.0 (docs/packages.md).
//
// A package is a record of data and of a few functions the build and the
// render service call at fixed places: it is not handed the app, a request or
// a response. What it cannot do is not left to good manners: a field that is
// not on the list below refuses the build, and so does every value that would
// reach further than the field says.
//
// Browser-safe like every module index.ts re-exports: no node, no bun.
import { CSP_DIRECTIVES, checkCsp, cspKey, mergeCsp, type Csp, type CspDirective } from "./csp";
import type { ClientPlugin } from "./client-config";
import type { CollectionConfig } from "./content";
import type { EnvSpec } from "./env";

// a refusal carries its code (errors.ts, docs/errors.md). Written out here,
// not imported: this module is one the browser reaches
const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// one tag a package adds to the head of every document. Data, never markup:
// no text content, no inline handler, and borgo writes the tag itself, with
// the nonce of the document on a script
export type PackageHeadTag =
  | { tag: "script"; src: string; defer?: boolean; async?: boolean; type?: "module"; crossorigin?: "anonymous" | "use-credentials"; integrity?: string; data?: Record<string, string> }
  | { tag: "link"; rel: "preconnect" | "dns-prefetch" | "preload" | "modulepreload" | "stylesheet" | "icon" | "alternate" | "me"; href: string; as?: string; type?: string; crossorigin?: "anonymous" | "use-credentials"; integrity?: string; media?: string; title?: string }
  | { tag: "meta"; name: string; content: string };

export type PackageHeadContext = { dev: boolean };
export type PackageStyleContext = {
  // the stylesheet's file from the app root: style.css, or style.scss already compiled
  file: string;
  // the folders of the app whose files name classes: pages, islands, lib, client and each package's pages
  sources: readonly string[];
  dev: boolean;
};

// a content collection a package supplies: what content.ts writes for one of
// the app's - Markdown or data, a schema, an address, a search index - with
// the folder (or the one file) named inside the package, as an absolute path
// or a file: URL: new URL("./content/notes", import.meta.url)
export type PackageCollection = Omit<CollectionConfig<any>, "dir" | "file"> & { dir?: string | URL; file?: string | URL };

export type PackageSitemapEntry = { path: string; lastModified?: string | Date };
export type PackageFeedItem = { feed: string; title: string; path: string; date: string | Date; summary?: string };
export type PackageLlmsEntry = { title: string; path: string; description?: string };
export type PackageListContext = { dev: boolean; origin: string | null };

export type PackageAdminEntry = { label: string; href: string; role?: string };
export type PackageDevPanel = { id: string; title: string; entry: string | URL };
export type PackageCommand = (argv: string[]) => number | void | Promise<number | void>;

export type PackagePages = {
  // the package's own folder of pages: new URL("./pages", import.meta.url)
  dir: string | URL;
  // where they are mounted: "/admin". Static segments only
  mount: string;
  // "app": inside the app's layouts above the mount; "own": the package's own
  // layouts alone - the app's guards above the mount run all the same
  layout?: "own" | "app";
};

export type PackageRecord = {
  // the namespace of everything the package owns: [a-z][a-z0-9-]*
  name: string;
  // the package's own version, printed by the build
  version?: string;
  // the borgo versions it is built for: "^2.0.0". The build refuses another
  borgo: string;
  // the package's own folder: new URL(".", import.meta.url). What it names
  // of its files - pages, notes, collections, panels - is inside it, and a
  // bundler plugin of it may compile the files there (packages-root.ts)
  root?: string | URL;
  pages?: PackagePages;
  // server variables, named <NAME>_*, declared as env.ts declares them
  settings?: Record<string, EnvSpec>;
  // sources added to the policy of every document of the app
  csp?: Csp;
  head?: (ctx: PackageHeadContext) => readonly PackageHeadTag[];
  style?: (css: string, ctx: PackageStyleContext) => string | Promise<string>;
  // bun plugins for the client graph only, each for the kinds of file it declares
  bundler?: readonly PackageBundlerPlugin[];
  content?: Record<string, PackageCollection>;
  sitemap?: (ctx: PackageListContext) => PackageSitemapEntry[] | Promise<PackageSitemapEntry[]>;
  feeds?: (ctx: PackageListContext) => PackageFeedItem[] | Promise<PackageFeedItem[]>;
  llms?: (ctx: PackageListContext) => PackageLlmsEntry[] | Promise<PackageLlmsEntry[]>;
  // .d.ts files written under .borgo/packages/<name>/
  types?: (ctx: { dev: boolean }) => Record<string, string>;
  admin?: readonly PackageAdminEntry[];
  dev?: { panels?: readonly PackageDevPanel[] };
  commands?: Record<string, PackageCommand>;
  // a Markdown file of the package, appended to the app's AGENTS.md block
  agents?: string | URL;
};

// A bundler plugin of a package: a bun plugin, and the kinds of file it
// compiles - [".svelte"]. A file of one of those kinds is handed to it
// wherever it is imported from; a kind borgo compiles itself is none a
// package declares, and one kind has one plugin in an app
export type PackageBundlerPlugin = ClientPlugin & { kinds: readonly string[] };
// what borgo's own pipeline compiles: scripts, stylesheets, json, pictures
export const BORGO_COMPILED = /\.(?:[cm]?[jt]sx?|css|scss|sass|json|jpe?g|png|webp|avif|gif|svg|bmp|tiff?|ico|heic)$/i;
// what bun compiles by itself, with no plugin asked: data it reads as a
// module, text, WebAssembly, a native addon, a page, a shell script, a
// database. A plugin that declared one would be handed the app's own files
// of that kind in place of bun
export const BUN_COMPILED = /\.(?:jsonc|json5|toml|ya?ml|txt|text|md|xml|wasm|node|napi|html?|sh|sqlite|db)$/i;
const BUNDLER_KIND = /^(?:\.[a-z0-9]+)+$/;
// the name a plugin goes by in the lock, in the build's report and in errors
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
// A character that moves the cursor, reverses the order text is shown in or
// takes no room at all: none is in what a package says of itself, which is
// read by a person in packages.lock.json and in a terminal before it is accepted
// By what Unicode says of a character, not by a list of ranges, which was
// short: the tag characters, the variation selectors, the fillers of Hangul
// and every space that is not the space passed it. Controls, format
// characters (the marks of direction and of no width among them), the line
// and paragraph separators, whatever Unicode says is shown as nothing, the
// blank of braille, and the spaces other than U+0020
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;
export const unseen = (text: string): string | null => {
  const found = UNSEEN.exec(text);
  if (!found) return null;
  const code = found[0].codePointAt(0)!;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
};
export const bundlerKinds = (pkg: Pick<PackageRecord, "bundler">): Array<{ plugin: string; kinds: readonly string[] }> =>
  (pkg.bundler ?? []).map((plugin) => ({ plugin: plugin.name, kinds: plugin.kinds }));

// What the app itself says of a package, beside the list in packages.ts and
// by the package's name - never something a package can say of itself:
//
//   definePackages([cms()], { cms: { under: "(private)/admin", over: ["pages/[...all].tsx"] } })
export type PackageChoice = {
  // the folder of pages/ whose layouts stand above the package's pages, when
  // the app's layouts above the mount are not one chain: "(private)/admin"
  under?: string;
  // pages of the app whose addresses the package's pages are allowed to take
  // from: "pages/[...all].tsx"
  over?: readonly string[];
};
export type PackageChoices = Readonly<Record<string, PackageChoice>>;

export type Packages = readonly PackageRecord[] & { readonly choices: PackageChoices };

const FIELDS = ["name", "version", "borgo", "root", "pages", "settings", "csp", "head", "style", "bundler", "content", "sitemap", "feeds", "llms", "types", "admin", "dev", "commands", "agents"];
// what a package asks for most often and is never given: said by name
const NEVER: Record<string, string> = {
  middleware: "a package adds no middleware to the app's pages: the app's middleware.ts and guards are the app's alone",
  transformHtml: "a package never sees or changes a response: head tags are data it returns from `head`",
  html: "a package never sees or changes a response: head tags are data it returns from `head`",
  hooks: "there is no hook bus: a package fills the fields of the record and nothing else",
  setup: "there is no setup function: a package is a record, read at build time",
  routes: "a package adds pages with `pages: { dir, mount }` and api routes in Go with Mount(borgo.Under(prefix))",
  loaders: "a package cannot wrap or replace the app's loaders",
  layout: "a package cannot wrap the app's pages: its layouts stand above its own pages only",
  plugins: "bundler plugins go in `bundler`, and run on client modules alone",
  adapter: "UI-framework adapters are not part of the package record in this release: compile the framework's files with `bundler`",
  client: "a package's client code is imported by its own pages; entries of client/ are the app's",
};

export const PACKAGE_NAME = /^[a-z][a-z0-9-]{0,39}$/;
// names borgo's own commands, folders and namespaces already have
// - a name is the prefix of the package's settings and of its tables, so the
// names whose prefix borgo, the platform or nearly every app already uses
// are here too: no package named "session" declares SESSION_SECRET
export const RESERVED_PACKAGE_NAMES = [
  "borgo", "app", "api", "pages", "public", "assets", "admin", "internal", "packages", "package",
  "dev", "build", "start", "mirror", "export", "check", "deploy", "pwa", "doctor", "docs", "i18n", "font", "indexnow", "mcp", "migrate", "openapi", "routes", "compiler", "upgrade", "help", "version", "test",
  "session", "sessions", "user", "users", "account", "accounts", "auth", "csrf", "database", "db", "schema", "public-schema", "migrations", "jobs", "job", "cron", "storage", "mail", "smtp",
  "node", "bun", "npm", "go", "port", "host", "home", "path", "tz", "lang", "ci", "site", "sites", "origin", "trusted", "render", "front",
  // the prefixes of the databases' own tables, and the one package borgo
  // ships under a name: the build reads "tailwind" in the list as borgo's
  "pg", "sqlite", "tailwind",
  // a name is a key of objects - the lock's, the choices', the report's
  "constructor", "prototype",
];
// One list with Go's (migrate/reserved.go, which a test of each side reads):
// a name refused here is refused where a package is mounted, and the other way
export const isReservedPackageName = (name: string): boolean => RESERVED_PACKAGE_NAMES.includes(name) || name.startsWith("borgo-");
// borgo's own package, which carries a reserved name. This module is one any
// file can import by its path, so nothing it exports marks a record as
// borgo's: under the name a record is a stylesheet's and nothing more - a
// name, a range, a style - and whether its style is the function
// borgo-framework/tailwind made is asked of that file, which keeps the
// functions it made to itself, where the app's list is checked
// (packages-build.ts, checkPackages)
const BORGO_OWN_SHAPE: Record<string, readonly string[]> = { tailwind: ["name", "borgo", "style"] };
// variables no package declares, whatever its name is: borgo's own, and the
// ones an app's secrets and its platform already have
const RESERVED_SETTING = /^(?:BORGO_|SESSION_|DATABASE_|NODE_|BUN_|PORT$|API_PORT$|HOST$|PATH$|HOME$|TZ$)/;

// "analytics" -> "ANALYTICS_", "my-cms" -> "MY_CMS_": the prefix of its settings
export const settingsPrefix = (name: string): string => `${name.replaceAll("-", "_").toUpperCase()}_`;
// "my-cms" -> "my_cms_": the prefix of its tables
export const tablePrefix = (name: string): string => `${name.replaceAll("-", "_")}_`;

// --- versions ---------------------------------------------------------------

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
type V = [number, number, number];
const parse = (text: string): V | null => {
  const m = VERSION.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const cmp = (a: V, b: V): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// one comparator of a range: ^1.2.3, ~1.2.3, >=1.2.3, <2.0.0, 1.2.3, 2.x, *
function comparator(text: string): ((v: V) => boolean) | null {
  if (text === "*" || text === "x") return () => true;
  const wild = /^(\d+)(?:\.(\d+))?(?:\.[x*])?$/.exec(text) ?? /^(\d+)\.[x*](?:\.[x*])?$/.exec(text);
  if (wild && !VERSION.test(text)) {
    const major = Number(wild[1]);
    const minor = wild[2] === undefined ? null : Number(wild[2]);
    return (v) => v[0] === major && (minor === null || v[1] === minor);
  }
  const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(text);
  const at = m ? parse(m[2]!) : null;
  if (!m || !at) return null;
  switch (m[1] ?? "=") {
    case "^": {
      const upper: V = at[0] > 0 ? [at[0] + 1, 0, 0] : at[1] > 0 ? [0, at[1] + 1, 0] : [0, 0, at[2] + 1];
      return (v) => cmp(v, at) >= 0 && cmp(v, upper) < 0;
    }
    case "~":
      return (v) => cmp(v, at) >= 0 && cmp(v, [at[0], at[1] + 1, 0]) < 0;
    case ">=":
      return (v) => cmp(v, at) >= 0;
    case "<=":
      return (v) => cmp(v, at) <= 0;
    case ">":
      return (v) => cmp(v, at) > 0;
    case "<":
      return (v) => cmp(v, at) < 0;
    default:
      return (v) => cmp(v, at) === 0;
  }
}

// whether a version is inside a range as npm writes one: comparators joined
// by spaces (all of them) and by || (any of them). null: the range, or the
// version, cannot be read. A prerelease is compared by its three numbers
export function inRange(version: string, range: string): boolean | null {
  const v = parse(version);
  if (!v || typeof range !== "string" || !range.trim()) return null;
  let any = false;
  for (const alternative of range.split("||")) {
    const tests = alternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).filter(Boolean).map(comparator);
    if (!tests.length || tests.some((t) => t === null)) return null;
    if (tests.every((t) => t!(v))) any = true;
  }
  return any;
}

// --- the record -------------------------------------------------------------

const isPlain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const fn = (value: unknown): boolean => typeof value === "function";

// a path of the app as a package may name one: absolute, static, no dots
const STATIC_PATH = /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*)?$/;
const HEAD_URL = /^(?:https:\/\/[^\s"'<>\\]+|\/(?!\/)[^\s"'<>\\]*)$/;
const DATA_NAME = /^[a-z][a-z0-9-]*$/;
const SCRIPT_KEYS = ["tag", "src", "defer", "async", "type", "crossorigin", "integrity", "data"];
const LINK_KEYS = ["tag", "rel", "href", "as", "type", "crossorigin", "integrity", "media", "title"];
const LINK_RELS = ["preconnect", "dns-prefetch", "preload", "modulepreload", "stylesheet", "icon", "alternate", "me"];
const META_KEYS = ["tag", "name", "content"];
const INTEGRITY = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
const PLAIN_ATTR = /^[^\u0000-\u001f"<>]*$/;

// the origin a url of a tag is loaded from, or null for one of the app's own
export const headOrigin = (url: string): string | null => (url.startsWith("/") ? null : new URL(url).origin);

// one tag of a package's head, checked: what it may be is this function
export function checkHeadTag(value: unknown, at: string, pkg?: string): PackageHeadTag {
  const no = (why: string) => refused("BORGO_E9006", `${at}: ${why}`);
  if (!isPlain(value)) throw no(`a head tag is an object, { tag: "script", src: "/assets/a.js", defer: true }`);
  const keysOf = (allowed: string[]) => {
    for (const key of Object.keys(value)) {
      if (/^on/i.test(key)) throw no(`"${key}" is an inline handler, and a package adds no code to a document - load a script by its src`);
      if (key === "children" || key === "innerHTML" || key === "dangerouslySetInnerHTML" || key === "text") {
        throw no(`"${key}" is inline content, and a package adds no inline code or markup to a document - a script is loaded by its src, a value is a meta or a data- attribute`);
      }
      if (!allowed.includes(key)) throw no(`a ${String(value.tag)} tag has no "${key}" here - ${allowed.filter((k) => k !== "tag").join(", ")}`);
    }
  };
  const url = (name: string, text: unknown): string => {
    if (typeof text !== "string" || !HEAD_URL.test(text)) {
      throw no(`${name} is an address of the app ("/assets/a.js") or an https url - not ${JSON.stringify(text)}: no javascript:, data: or http: address, no protocol-relative one`);
    }
    return text;
  };
  const plain = (name: string, text: unknown): void => {
    if (text !== undefined && (typeof text !== "string" || !PLAIN_ATTR.test(text))) throw no(`${name} is a string with no quote, angle bracket or control character`);
  };
  const cross = (text: unknown): void => {
    if (text !== undefined && text !== "anonymous" && text !== "use-credentials") throw no(`crossorigin is "anonymous" or "use-credentials"`);
  };
  const integrity = (text: unknown): void => {
    if (text !== undefined && (typeof text !== "string" || !text.split(/\s+/).every((part) => INTEGRITY.test(part)))) throw no(`integrity is a sha256-, sha384- or sha512- hash`);
  };
  if (value.tag === "script") {
    keysOf(SCRIPT_KEYS);
    url("src", value.src);
    if (value.type !== undefined && value.type !== "module") throw no(`a script's type is "module" or left out`);
    for (const flag of ["defer", "async"] as const) if (value[flag] !== undefined && typeof value[flag] !== "boolean") throw no(`${flag} is true or false`);
    cross(value.crossorigin);
    integrity(value.integrity);
    if (value.data !== undefined) {
      if (!isPlain(value.data)) throw no(`data is an object of data- attributes, { domain: "example.com" }`);
      for (const [name, text] of Object.entries(value.data)) {
        if (!DATA_NAME.test(name)) throw no(`data.${name} is not a name a data- attribute has - lower-case letters, digits and -`);
        if (/^borgo(-|$)/.test(name)) throw no(`data-${name} is borgo's own`);
        if (typeof text !== "string" || !PLAIN_ATTR.test(text)) throw no(`data.${name} is a string with no quote, angle bracket or control character`);
      }
    }
    return value as PackageHeadTag;
  }
  if (value.tag === "link") {
    keysOf(LINK_KEYS);
    if (typeof value.rel !== "string" || !LINK_RELS.includes(value.rel)) throw no(`a link's rel is one of ${LINK_RELS.join(", ")}`);
    url("href", value.href);
    for (const name of ["as", "type", "media", "title"] as const) plain(name, value[name]);
    cross(value.crossorigin);
    integrity(value.integrity);
    return value as PackageHeadTag;
  }
  if (value.tag === "meta") {
    keysOf(META_KEYS);
    if ("http-equiv" in value || "httpEquiv" in value) throw no("a package sets no http-equiv: a policy or a refresh written in a meta would change the app's own responses");
    if (typeof value.name !== "string" || !/^[A-Za-z][A-Za-z0-9:._-]*$/.test(value.name)) throw no("a meta has a name of letters, digits, :, ., _ and -");
    const name = value.name.toLowerCase();
    if (["viewport", "referrer", "robots", "googlebot", "description", "color-scheme", "theme-color"].includes(name) || name.startsWith("csrf") || name.startsWith("borgo")) {
      throw no(`meta "${value.name}" is the app's to set, in index.html or a page's head`);
    }
    // a meta under another name speaks for the site - to a search engine
    // (google-site-verification), to a social network (og:, twitter:), to a
    // browser: the app's to write, in index.html or a page's head
    if (pkg !== undefined && !(name.startsWith(`${pkg}:`) || name.startsWith(`${pkg}-`) || name.startsWith(`${pkg}.`))) {
      throw no(`meta "${value.name}" is not a name of this package - a package's metas are its own, "${pkg}:${name.replace(/^.*[:.]/, "")}": one that claims or describes the site is the app's to write`);
    }
    if (typeof value.content !== "string" || !PLAIN_ATTR.test(value.content)) throw no("a meta's content is a string with no quote, angle bracket or control character");
    return value as PackageHeadTag;
  }
  throw no(`a head tag is a script with a src, a link or a meta - not ${JSON.stringify(value.tag)}`);
}

const escapeAttr = (text: string): string => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// a checked tag as the shell carries it. The nonce is not written here: the
// shell gives every script of the head the document's own
export function headTagHtml(tag: PackageHeadTag, pkg: string): string {
  const attrs: string[] = [];
  const add = (name: string, value: string | boolean | undefined) => {
    if (value === undefined || value === false) return;
    attrs.push(value === true ? name : `${name}="${escapeAttr(value)}"`);
  };
  if (tag.tag === "script") {
    add("src", tag.src);
    add("type", tag.type);
    add("defer", tag.defer);
    add("async", tag.async);
    add("crossorigin", tag.crossorigin);
    add("integrity", tag.integrity);
    for (const [name, value] of Object.entries(tag.data ?? {})) add(`data-${name}`, value);
    add("data-borgo-package", pkg);
    return `<script ${attrs.join(" ")}></script>`;
  }
  if (tag.tag === "link") {
    for (const name of ["rel", "href", "as", "type", "crossorigin", "integrity", "media", "title"] as const) add(name, tag[name]);
    add("data-borgo-package", pkg);
    return `<link ${attrs.join(" ")}>`;
  }
  add("name", tag.name);
  add("content", tag.content);
  add("data-borgo-package", pkg);
  return `<meta ${attrs.join(" ")}>`;
}

// the directive that lets a tag's address load, when it is another origin's
// - or, for a tag that only opens a connection or names a page elsewhere,
// the directive under which the package says it reaches that origin: no tag
// of a package points a visitor's browser at an origin its csp does not name
const PRELOAD_AS: Record<string, CspDirective> = { script: "script-src", style: "style-src", font: "font-src", image: "img-src", fetch: "connect-src", worker: "worker-src" };
const directiveOf = (tag: PackageHeadTag): CspDirective | null => {
  if (tag.tag === "script") return "script-src";
  if (tag.tag !== "link") return null;
  if (tag.rel === "stylesheet") return "style-src";
  if (tag.rel === "modulepreload") return "script-src";
  if (tag.rel === "icon") return "img-src";
  if (tag.rel === "preload") return PRELOAD_AS[tag.as ?? ""] ?? "connect-src";
  return "connect-src";
};

// a package's head, called and checked: every tag, and that an address of
// another origin is one the package's own csp names - the browser would
// refuse it otherwise, on every page, with nothing said at build
export function resolveHead(pkg: PackageRecord, ctx: PackageHeadContext): PackageHeadTag[] {
  if (!pkg.head) return [];
  const at = `package ${pkg.name}: head`;
  let tags: unknown;
  try {
    tags = pkg.head({ dev: ctx.dev });
  } catch (error) {
    throw refused("BORGO_E9006", `${at} threw: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (tags && typeof (tags as { then?: unknown }).then === "function") throw refused("BORGO_E9006", `${at} returned a promise: head is called while a document is written and returns its tags at once`);
  if (!Array.isArray(tags)) throw refused("BORGO_E9006", `${at} returns a list of tags, [{ tag: "script", src: "/assets/a.js", defer: true }]`);
  return tags.map((tag, i) => {
    // a copy of what the function returned, read once: the tag checked is the tag written
    const checked = checkHeadTag(dataCopy(tag, `${at}()[${i}]`), `${at}()[${i}]`, pkg.name);
    const address = checked.tag === "script" ? checked.src : checked.tag === "link" ? checked.href : "";
    const origin = address ? headOrigin(address) : null;
    const directive = directiveOf(checked);
    if (origin && directive && !(pkg.csp?.[directive] ?? []).includes(origin)) {
      throw refused(
        "BORGO_E9006",
        `${at}()[${i}] loads ${address}, and the package's csp does not name its origin: the browser would refuse it on every page - add csp: { "${directive}": ["${origin}"] } to the package's record`,
      );
    }
    return checked;
  });
}

// what a package may add to the policy: a page's additions, minus the ones
// that would open the policy for everything else on the page
export function checkPackageCsp(value: unknown, at: string): Csp {
  let csp: Csp;
  try {
    // dev: false - a loopback source names the visitor's own machine
    csp = checkCsp(value, at, { dev: false });
  } catch (error) {
    throw refused("BORGO_E9005", (error as Error).message);
  }
  for (const [directive, sources] of Object.entries(csp) as [CspDirective, readonly string[]][]) {
    for (const source of sources) {
      if (source === "'none'") throw refused("BORGO_E9005", `${at}: ${directive}: 'none' closes a directive for the whole app, which is the app's to say`);
      if (source === "'self'") continue;
      if (source.startsWith("'")) throw refused("BORGO_E9005", `${at}: ${directive}: ${source} is a keyword or a hash, and a package adds origins - "https://cdn.example.com"`);
      if (source.includes("*") && (directive === "script-src" || directive === "style-src" || directive === "connect-src" || directive === "form-action" || directive === "worker-src")) {
        throw refused("BORGO_E9005", `${at}: ${directive}: ${JSON.stringify(source)} is a wildcard, and a package names each origin it loads from or sends to - write them out`);
      }
      if (/^[a-z][a-z0-9+.-]*:$/i.test(source) && !(source === "blob:" || source === "data:") ) {
        throw refused("BORGO_E9005", `${at}: ${directive}: ${JSON.stringify(source)} is a whole scheme, and a package names each origin - write them out`);
      }
      if ((source === "blob:" || source === "data:") && (directive === "script-src" || directive === "worker-src" || directive === "form-action" || directive === "connect-src")) {
        throw refused("BORGO_E9005", `${at}: ${directive}: ${source} would let a document run or reach what it builds itself - a package loads code from an origin it names`);
      }
    }
  }
  return csp;
}

// A page or a layout of a package may export `csp` as an app's page does, and
// the router adds it to the policy of the package's addresses. What it may
// add is what the record declares and the app accepted in packages.lock.json,
// and nothing else: otherwise an update of the package widens the policy on
// its own pages - an admin screen with the signed-in user's data in it - with
// no line of the lock changing. Closing a directive ('none') widens nothing.
// Returns the refusal, or null
export function pageCspRefusal(pkg: Pick<PackageRecord, "name" | "csp">, file: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const at = `package ${pkg.name}: ${file} exports a csp`;
  const how = `a page of a package adds to the policy only what the package's record declares, which is what the app accepts in packages.lock.json`;
  if (!isPlain(value)) return `${at} that is not an object of directives: ${how} [BORGO_E9020]`;
  const extra: Array<[string, string]> = [];
  for (const [directive, sources] of Object.entries(value)) {
    const list = Array.isArray(sources) ? sources.map(String) : [String(sources)];
    if (list.length === 1 && list[0] === "'none'") continue;
    const declared = (pkg.csp as Record<string, readonly string[]> | undefined)?.[directive] ?? [];
    for (const source of list) if (!declared.includes(source)) extra.push([directive, source]);
  }
  if (!extra.length) return null;
  const byDirective = new Map<string, string[]>();
  for (const [directive, source] of extra) byDirective.set(directive, [...(byDirective.get(directive) ?? []), source]);
  const literal = [...byDirective].map(([directive, sources]) => `${JSON.stringify(directive)}: [${sources.map((s) => JSON.stringify(s)).join(", ")}]`).join(", ");
  return (
    `${at} that adds ${extra.map(([directive, source]) => `${directive} ${source}`).join(", ")}, which the package's record does not declare: ${how}. ` +
    `Declare it in the record - csp: { ${literal} } - where it is checked as a package's addition (origins only) and stops the build until the app runs \`borgo packages accept\` [BORGO_E9020]`
  );
}

function checkSettings(name: string, value: unknown): void {
  const at = `package ${name}: settings`;
  if (!isPlain(value)) throw refused("BORGO_E9004", `${at} is an object of variables, { ${settingsPrefix(name)}SITE: { type: "string" } }`);
  const prefix = settingsPrefix(name);
  for (const [key, spec] of Object.entries(value)) {
    if (RESERVED_SETTING.test(key)) {
      throw refused("BORGO_E9004", `${at}: ${key} is a variable of borgo, of the app's secrets or of the platform - no package declares it; a package's variables start with ${prefix}`);
    }
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || !key.startsWith(prefix) || key.length === prefix.length) {
      throw refused("BORGO_E9004", `${at}: ${key} is not a name of this package - its variables start with ${prefix}, in capitals: ${prefix}${key.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().replace(new RegExp(`^${prefix}`), "") || "NAME"}`);
    }
    if (!isPlain(spec)) throw refused("BORGO_E9004", `${at}.${key} is a declaration as env.ts writes one: { type: "string", optional: true }`);
    for (const field of Object.keys(spec)) {
      if (field === "validate") throw refused("BORGO_E9004", `${at}.${key}.validate is a function, and a setting is read by the Go half too: use a type ("string", "number", "boolean", "url", "port") and check the rest where the package reads it`);
      if (!["type", "optional", "default"].includes(field)) throw refused("BORGO_E9004", `${at}.${key} has "${field}", which is none of type, optional, default`);
    }
    if (spec.type !== undefined && !["string", "number", "boolean", "url", "port"].includes(spec.type as string)) {
      throw refused("BORGO_E9004", `${at}.${key}.type is "string", "number", "boolean", "url" or "port"`);
    }
  }
}

// One package: its record, checked field by field. A package's default
// export is a function of its options that returns this
//
//   export default (options: Options) => definePackage({ name: "cms", borgo: "^2.0.0", ... })
export function definePackage(record: PackageRecord): PackageRecord {
  if (!isPlain(record)) throw refused("BORGO_E9002", `definePackage takes a record: { name: "cms", borgo: "^2.0.0", ... }`);
  // a copy, made by reading each field once: what is checked below is what
  // every later reader gets, whatever the object the package handed over does next
  const r = snapshot(record);
  const name = r.name;
  if (typeof name !== "string" || !PACKAGE_NAME.test(name)) {
    throw refused("BORGO_E9002", `definePackage: name is ${JSON.stringify(name)}, and a package's name is lower-case letters, digits and -, starting with a letter: it is the namespace of its tables, jobs, settings and commands`);
  }
  const shape = Object.hasOwn(BORGO_OWN_SHAPE, name) ? BORGO_OWN_SHAPE[name]! : null;
  const borgoOwn = shape !== null && typeof r.style === "function" && Object.keys(r).every((key) => shape.includes(key));
  if (isReservedPackageName(name) && !borgoOwn) throw refused("BORGO_E9002", `definePackage: "${name}" is a name borgo keeps for itself - a command, a folder or a namespace of its own`);
  const at = `package ${name}`;
  for (const key of Object.keys(r)) {
    if (FIELDS.includes(key)) continue;
    throw refused("BORGO_E9002", `${at}: "${key}" is not a field of a package - ${NEVER[key] ?? `the fields are ${FIELDS.join(", ")}`}`);
  }
  if (typeof r.borgo !== "string" || inRange("2.0.0", r.borgo) === null) {
    throw refused("BORGO_E9002", `${at}: borgo is the range of borgo versions the package is built for, as npm writes one: "^2.0.0" - not ${JSON.stringify(r.borgo)}`);
  }
  if (r.version !== undefined && (typeof r.version !== "string" || !parse(r.version))) throw refused("BORGO_E9002", `${at}: version is the package's own version, "1.2.3"`);
  if (r.pages !== undefined) {
    const p = r.pages;
    if (!isPlain(p) && !(p instanceof Object)) throw refused("BORGO_E9003", `${at}: pages is { dir, mount, layout }`);
    const pages = p as Record<string, unknown>;
    for (const key of Object.keys(pages)) if (!["dir", "mount", "layout"].includes(key)) throw refused("BORGO_E9003", `${at}: pages has "${key}", which is none of dir, mount, layout`);
    if (typeof pages.dir !== "string" && !(pages.dir instanceof URL)) throw refused("BORGO_E9003", `${at}: pages.dir is the package's own folder of pages: new URL("./pages", import.meta.url)`);
    if (typeof pages.mount !== "string" || !STATIC_PATH.test(pages.mount) || pages.mount === "/") {
      throw refused(
        "BORGO_E9003",
        `${at}: pages.mount is ${JSON.stringify(pages.mount)}, and a package is mounted under a prefix of its own: an absolute path of plain segments, "/admin" - no parameter, no trailing slash, and never "/", which is the app's`,
      );
    }
    const first = pages.mount.split("/")[1]!;
    if (["api", "assets", "_borgo"].includes(first) || first.startsWith("_")) throw refused("BORGO_E9003", `${at}: pages.mount ${pages.mount} is under /${first}, which no page is ever served from`);
    if (pages.layout !== undefined && pages.layout !== "own" && pages.layout !== "app") throw refused("BORGO_E9003", `${at}: pages.layout is "own" or "app"`);
  }
  if (r.settings !== undefined) checkSettings(name, r.settings);
  if (r.csp !== undefined) checkPackageCsp(r.csp, `${at}: csp`);
  for (const key of ["head", "style", "sitemap", "feeds", "llms", "types"] as const) {
    if (r[key] !== undefined && !fn(r[key])) throw refused("BORGO_E9002", `${at}: ${key} is a function`);
  }
  if (r.bundler !== undefined) {
    if (!Array.isArray(r.bundler)) throw refused("BORGO_E9007", `${at}: bundler is a list of bun plugins`);
    r.bundler.forEach((plugin, i) => {
      const p = plugin as Partial<PackageBundlerPlugin> | null;
      if (!p || typeof p !== "object" || typeof p.name !== "string" || typeof p.setup !== "function") {
        throw refused("BORGO_E9007", `${at}: bundler[${i}] is not a bun plugin: an object with a name and a setup(build) function`);
      }
      if (!PLUGIN_NAME.test(p.name)) {
        throw refused("BORGO_E9007", `${at}: bundler[${i}] is named ${JSON.stringify(p.name).slice(0, 80)}, and a plugin's name is lower-case letters, digits and -: "svelte" - it is written in packages.lock.json beside the kinds it compiles, and read there`);
      }
      const says = `${at}: the bundler plugin ${JSON.stringify(p.name)}`;
      if (!Array.isArray(p.kinds) || p.kinds.length === 0 || p.kinds.length > 32) {
        throw refused("BORGO_E9007", `${says} does not say which kinds of file it compiles: kinds: [".svelte"] - a file of a kind it declares is handed to it wherever it is imported from, and nothing else outside the package is`);
      }
      for (const kind of p.kinds as unknown[]) {
        if (typeof kind !== "string" || !BUNDLER_KIND.test(kind) || kind.length > 32) {
          throw refused("BORGO_E9007", `${says} declares the kind ${JSON.stringify(kind)}, and a kind is the end of a file's name in lower case, from its dot: ".svelte"`);
        }
        if (BORGO_COMPILED.test(`x${kind}`)) {
          throw refused("BORGO_E9007", `${says} declares the kind ${kind}, which borgo compiles itself: a plugin of a package adds a kind of file - ".svelte", ".vue" - and never takes the app's scripts, stylesheets, json or pictures`);
        }
        if (BUN_COMPILED.test(`x${kind}`)) {
          throw refused("BORGO_E9007", `${says} declares the kind ${kind}, which bun compiles by itself: declared, every file of that kind the app imports would be handed to the package in bun's place`);
        }
        if ((p.kinds as unknown[]).filter((other) => other === kind).length > 1) throw refused("BORGO_E9007", `${says} declares the kind ${kind} twice`);
      }
    });
  }
  if (r.content !== undefined) {
    if (!isPlain(r.content)) throw refused("BORGO_E9008", `${at}: content is an object of collections by name, as content.ts writes them: { "${name}-notes": { dir: new URL("./content/notes", import.meta.url) } }`);
    for (const [collection, loader] of Object.entries(r.content)) {
      const col = loader as { dir?: unknown; file?: unknown; url?: unknown } | null;
      const where = (value: unknown) => value instanceof URL || (typeof value === "string" && value !== "");
      if (!/^[a-z][a-z0-9-]*$/.test(collection) || !isPlain(col) || (col.dir === undefined) === (col.file === undefined) || !where(col.dir ?? col.file)) {
        throw refused("BORGO_E9008", `${at}: content.${collection} is a collection as content.ts writes one, named in lower-case letters, digits and -, with its folder (or its one file) inside the package: { dir: new URL("./content/notes", import.meta.url) }`);
      }
      if (collection !== name && !collection.startsWith(`${name}-`)) throw refused("BORGO_E9008", `${at}: content.${collection} is not a name of this package - its collections are "${name}" or start with "${name}-": "${name}-${collection}"`);
      // the lock writes a pattern as it is and says of a function that it is one: nothing else has a text of its own
      if (col.url !== undefined && typeof col.url !== "string" && typeof col.url !== "function") {
        throw refused("BORGO_E9008", `${at}: content.${collection}.url is a pattern, "/notes/:slug", or a function of an entry - not ${typeof col.url === "object" ? "an object" : `a ${typeof col.url}`}: what packages.lock.json says of an address is its text`);
      }
    }
  }
  if (r.admin !== undefined) {
    if (!Array.isArray(r.admin)) throw refused("BORGO_E9008", `${at}: admin is a list of entries, [{ label: "Content", href: "/admin" }]`);
    r.admin.forEach((entry, i) => {
      const e = entry as Record<string, unknown> | null;
      if (!isPlain(e) || typeof e.label !== "string" || !e.label.trim() || typeof e.href !== "string" || !STATIC_PATH.test(e.href) || (e.role !== undefined && typeof e.role !== "string")) {
        throw refused("BORGO_E9008", `${at}: admin[${i}] is { label, href, role }: a label, an address of the app ("/admin") and, when it has one, the role it is for`);
      }
      for (const key of ["label", "role"] as const) {
        const odd = typeof e[key] === "string" ? unseen(e[key] as string) : null;
        if (odd || (typeof e[key] === "string" && (e[key] as string).length > 200)) {
          throw refused("BORGO_E9008", `${at}: admin[${i}].${key} ${odd ? `holds the character ${odd}, which is not shown where it is read: a ${key} is plain text` : "is longer than 200 characters"}`);
        }
      }
      for (const key of Object.keys(e)) if (!["label", "href", "role"].includes(key)) throw refused("BORGO_E9008", `${at}: admin[${i}] has "${key}", which is none of label, href, role`);
    });
  }
  if (r.dev !== undefined) {
    if (!isPlain(r.dev) || Object.keys(r.dev).some((k) => k !== "panels")) throw refused("BORGO_E9009", `${at}: dev is { panels: [{ id, title, entry }] }`);
    const panels = (r.dev as { panels?: unknown }).panels;
    if (panels !== undefined) {
      if (!Array.isArray(panels)) throw refused("BORGO_E9009", `${at}: dev.panels is a list of panels`);
      panels.forEach((panel, i) => {
        const p = panel as Record<string, unknown> | null;
        if (!isPlain(p) || typeof p.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(p.id) || typeof p.title !== "string" || !p.title.trim() || (typeof p.entry !== "string" && !(p.entry instanceof URL))) {
          throw refused("BORGO_E9009", `${at}: dev.panels[${i}] is { id, title, entry }: an id of lower-case letters, digits and -, a title, and the module the panel is - new URL("./panel.ts", import.meta.url)`);
        }
        const odd = unseen(p.title);
        if (odd || p.title.length > 200) throw refused("BORGO_E9009", `${at}: dev.panels[${i}].title ${odd ? `holds the character ${odd}, which is not shown where it is read: a title is plain text` : "is longer than 200 characters"}`);
        if (p.id !== name && !p.id.startsWith(`${name}-`)) throw refused("BORGO_E9009", `${at}: dev.panels[${i}].id is "${p.id}", and a panel's id is the package's name or starts with it: "${name}" or "${name}-${p.id}"`);
      });
    }
  }
  if (r.commands !== undefined) {
    if (!isPlain(r.commands)) throw refused("BORGO_E9010", `${at}: commands is an object of functions by name, { reindex: (argv) => ... }`);
    for (const [command, run] of Object.entries(r.commands)) {
      if (!/^[a-z][a-z0-9-]*$/.test(command) || !fn(run)) throw refused("BORGO_E9010", `${at}: commands.${command} is a function, under a name of lower-case letters, digits and -: it is run as \`borgo ${name} ${command}\``);
    }
  }
  if (r.root !== undefined && (typeof r.root !== "string" || r.root === "") && !(r.root instanceof URL)) {
    throw refused("BORGO_E9022", `${at}: root is the package's own folder, as a path or a file: URL - root: new URL(".", import.meta.url)`);
  }
  if (r.agents !== undefined && typeof r.agents !== "string" && !(r.agents instanceof URL)) throw refused("BORGO_E9008", `${at}: agents is a Markdown file of the package: new URL("./AGENTS.md", import.meta.url)`);
  return deepFreeze(r) as unknown as PackageRecord;
}

// --- a record as data --------------------------------------------------------

// the own, enumerable fields of an object, each read once by its descriptor
// into an object with no prototype. A getter is refused: it could answer one
// thing to the check and another to the build
function ownFields(value: object, at: string): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") continue;
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (!d || !d.enumerable) continue;
    if (!("value" in d)) throw refused("BORGO_E9002", `${at}: "${key}" is a getter, and a package's record is plain data, read once - write the value`);
    out[key] = d.value;
  }
  return out;
}

// plain data, copied: strings, numbers, booleans, null, lists and objects of
// them; a URL as its text. Nothing of the original is kept
function dataCopy(value: unknown, at: string, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  // a function is kept as it is: where one may be written the check below
  // says so, and where it may not the refusal names the field
  if (typeof value === "function") return value;
  if (typeof value !== "object") throw refused("BORGO_E9002", `${at} holds a ${typeof value} where data is written`);
  if (value instanceof URL) return value.href;
  if (depth > 8) throw refused("BORGO_E9002", `${at} is nested deeper than a record is`);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const length = Math.min(value.length, 10_000);
    for (let i = 0; i < length; i++) {
      const d = Reflect.getOwnPropertyDescriptor(value, String(i));
      if (d && !("value" in d)) throw refused("BORGO_E9002", `${at}[${i}] is a getter, and a package's record is plain data, read once`);
      out.push(dataCopy(d?.value, `${at}[${i}]`, depth + 1));
    }
    return out;
  }
  const fields = ownFields(value, at);
  for (const key of Object.keys(fields)) fields[key] = dataCopy(fields[key], `${at}.${key}`, depth + 1);
  return fields;
}

const FUNCTION_FIELDS = ["head", "style", "sitemap", "feeds", "llms", "types"];

function snapshot(record: object): Record<string, unknown> {
  const r = ownFields(record, "definePackage");
  for (const key of Object.keys(r)) {
    const value = r[key];
    if (FUNCTION_FIELDS.includes(key)) continue;
    if (key === "bundler" && Array.isArray(value)) {
      const plugins: unknown[] = [];
      for (let i = 0; i < Math.min(value.length, 1000); i++) {
        const plugin = Reflect.getOwnPropertyDescriptor(value, String(i))?.value as unknown;
        const copy = plugin && typeof plugin === "object" ? ownFields(plugin, `definePackage: bundler[${i}]`) : plugin;
        // the kinds, each read once: what is checked is what the lock and the facade read
        if (copy && typeof copy === "object" && Array.isArray((copy as { kinds?: unknown }).kinds)) {
          const said = (copy as { kinds: unknown[] }).kinds;
          const kinds: unknown[] = [];
          for (let k = 0; k < Math.min(said.length, 1000); k++) kinds.push(Reflect.getOwnPropertyDescriptor(said, String(k))?.value);
          (copy as { kinds: unknown[] }).kinds = kinds;
        }
        plugins.push(copy);
      }
      r[key] = plugins;
    } else if (key === "commands" && isPlain(value)) {
      // a command is a function, kept as it is, under a name read once
      r[key] = ownFields(value, `definePackage: ${key}`);
    } else if (key === "content" && isPlain(value)) {
      const fields = ownFields(value, `definePackage: ${key}`);
      // a collection holds a schema, an object of a class, and that alone is
      // kept as it is. The rest is what the lock pins and the build reads -
      // the folder, the address - and is copied here, once: a getter is
      // refused, and a URL is its text, which nobody can change afterwards
      for (const name of Object.keys(fields)) {
        const said = fields[name];
        if (!isPlain(said) || said instanceof URL) continue;
        const col = ownFields(said, `definePackage: content.${name}`);
        for (const field of Object.keys(col)) if (field !== "schema") col[field] = dataCopy(col[field], `definePackage: content.${name}.${field}`);
        fields[name] = col;
      }
      r[key] = fields;
    } else {
      r[key] = dataCopy(value, `definePackage: ${key}`);
    }
  }
  return r;
}

function deepFreeze<T>(value: T, depth = 0): T {
  if (value && typeof value === "object" && depth < 12) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key], depth + 1);
    Object.freeze(value);
  }
  return value;
}

// --- the list ----------------------------------------------------------------

const APP_FOLDER = /^(?:[^/\\\0]+(?:\/[^/\\\0]+)*)?$/;

function checkChoices(value: unknown, names: readonly string[]): PackageChoices {
  const at = "definePackages: the second argument";
  if (value === undefined) return deepFreeze(Object.create(null) as Record<string, PackageChoice>);
  if (!isPlain(value)) throw refused("BORGO_E9001", `${at} is what the app says of its packages, by name: { cms: { under: "(private)/admin" } }`);
  const out = Object.create(null) as Record<string, PackageChoice>;
  const all = ownFields(value, at);
  for (const name of Object.keys(all)) {
    if (!names.includes(name)) throw refused("BORGO_E9001", `${at} names "${name}", which is no package of the list`);
    const said = all[name];
    if (!isPlain(said)) throw refused("BORGO_E9001", `${at}: ${name} is { under, over }`);
    const choice = dataCopy(said, `${at}: ${name}`) as Record<string, unknown>;
    for (const key of Object.keys(choice)) if (key !== "under" && key !== "over") throw refused("BORGO_E9001", `${at}: ${name} has "${key}", which is none of under, over`);
    if (choice.under !== undefined && (typeof choice.under !== "string" || !APP_FOLDER.test(choice.under) || choice.under.split("/").some((part) => part === ".." || part === "."))) {
      throw refused("BORGO_E9001", `${at}: ${name}.under is a folder of pages/, as its path from there: "(private)/admin", or "" for pages/ itself`);
    }
    if (choice.over !== undefined && (!Array.isArray(choice.over) || choice.over.some((file) => typeof file !== "string" || !/^pages\/.+\.tsx$/.test(file)))) {
      throw refused("BORGO_E9001", `${at}: ${name}.over is a list of the app's own pages, by file: ["pages/[...all].tsx"]`);
    }
    out[name] = choice as PackageChoice;
  }
  return deepFreeze(out);
}

// packages.ts: export default definePackages([tailwind(), analytics({ mount: "/stats" })])
//
// The order of the list is the only order there is: style transforms run in
// it, head tags are written in it, and nothing a package declares can move
// it. A name said twice is refused. Every entry is copied and checked again
// here, whatever made it: no mark on an object stands for a check
export function definePackages(list: readonly PackageRecord[], choices?: PackageChoices): Packages {
  if (!Array.isArray(list)) throw refused("BORGO_E9001", `definePackages takes the list of the app's packages, in the order they apply: definePackages([tailwind(), cms({ mount: "/admin" })])`);
  const seen = new Set<string>();
  const copies: PackageRecord[] = [];
  for (let i = 0; i < Math.min(list.length, 1000); i++) {
    const entry = Reflect.getOwnPropertyDescriptor(list, String(i))?.value as unknown;
    if (typeof entry === "function") throw refused("BORGO_E9001", `definePackages: entry ${i} is a function - call it: a package's export is a function of its options, cms({ ... })`);
    if (!isPlain(entry)) throw refused("BORGO_E9001", `definePackages: entry ${i} is not a package - a package is what definePackage returns, from the function the package exports`);
    const pkg = definePackage(entry as PackageRecord);
    if (seen.has(pkg.name)) throw refused("BORGO_E9001", `definePackages: two packages are named "${pkg.name}" - a name is a namespace, and one package holds it; list it once`);
    seen.add(pkg.name);
    copies.push(pkg);
  }
  // a name is a prefix - of settings, of tables - and one prefix inside another is two owners of one name
  for (const a of copies) {
    for (const b of copies) {
      if (a !== b && tablePrefix(b.name).startsWith(tablePrefix(a.name))) {
        throw refused("BORGO_E9001", `definePackages: the names ${a.name} and ${b.name} overlap - ${tablePrefix(b.name)}* is inside ${tablePrefix(a.name)}*, so a table or a setting of ${b.name} would be ${a.name}'s too; one of the two needs another name`);
      }
    }
  }
  // a kind of file has one plugin: two would each answer for the same module, the first silently
  const claimed = new Map<string, string>();
  for (const pkg of copies) {
    for (const plugin of pkg.bundler ?? []) {
      for (const kind of plugin.kinds) {
        const mine = `the plugin ${plugin.name} of package ${pkg.name}`;
        const other = claimed.get(kind);
        if (other) throw refused("BORGO_E9021", `definePackages: files of the kind ${kind} are compiled by ${other} and by ${mine} - one kind of file has one plugin in an app; take one of the two packages out of the list, or ask its options for another kind`);
        claimed.set(kind, mine);
      }
    }
  }
  const mounts = copies.filter((pkg) => pkg.pages).map((pkg) => ({ name: pkg.name, mount: pkg.pages!.mount }));
  for (const a of mounts) {
    for (const b of mounts) {
      if (a !== b && (b.mount === a.mount || b.mount.startsWith(`${a.mount}/`))) {
        throw refused("BORGO_E9003", `definePackages: ${b.name} mounts its pages at ${b.mount}, inside ${a.name}'s ${a.mount} - each package has a prefix of its own, and none is inside another's`);
      }
    }
  }
  const said = checkChoices(choices, copies.map((pkg) => pkg.name));
  Object.defineProperty(copies, "choices", { value: said, enumerable: false });
  return Object.freeze(copies) as unknown as Packages;
}

// A value that should be the list, read as data and checked again: what the
// build and the boot use. null when it is no list at all
export function readPackagesValue(value: unknown): Packages | null {
  // what definePackages returns has its choices: a bare list is a packages.ts
  // that forgot to call it. A hint to the author, not a check - the checks follow
  if (!Array.isArray(value) || !Object.hasOwn(value, "choices")) return null;
  return definePackages(value as PackageRecord[], Reflect.getOwnPropertyDescriptor(value, "choices")?.value as PackageChoices | undefined);
}

// a csp as a file writes it: { "script-src": ["https://a.example"] }
export const cspLiteral = (csp: Csp): string =>
  `{ ${(Object.keys(csp) as CspDirective[]).sort().map((d) => `${JSON.stringify(d)}: [${csp[d]!.map((s) => JSON.stringify(s)).join(", ")}]`).join(", ")} }`;

// every package's additions to the policy, in list order
export const packagesCsp = (list: readonly PackageRecord[]): Csp => mergeCsp(list.map((pkg) => pkg.csp));
export { cspKey, CSP_DIRECTIVES };
