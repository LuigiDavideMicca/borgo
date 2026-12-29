// client.config.ts at the app root: how the build bundles the entries of
// client/ - the scripts that are not React, for a page that asks for them.
// Browser-safe like every module index.ts re-exports: no node, no bun.

// A Bun bundler plugin, as the svelte, solid and vue plugins publish them.
// Typed by its shape rather than by bun's own declaration, which the public
// types cannot name: `setup` is handed bun's PluginBuilder
export type ClientPlugin = {
  name: string;
  setup: (build: any) => unknown;
};

type IslandAdapter = import("./adapters").IslandAdapter;

export type ClientConfig = {
  // run on the files of client/ and what they import, never on pages/ or islands/
  plugins?: readonly ClientPlugin[];
  // identifiers replaced in the bundles, each by the code its value spells
  // (a JSON literal): Vue's __VUE_OPTIONS_API__, for one
  define?: Readonly<Record<string, string>>;
  // packages the entries of client/ and the pages' own bundle - the islands
  // with it - load as ONE module: a store both read and write. Each is named
  // as it is imported, "@smart-state/core", and built once into a file of its
  // own that both bundles import. Absent, each bundle holds its own copy.
  // A module of the app is named by its file from the app root, with ./ :
  // "./widgets/store.ts"
  shared?: readonly string[];
  // true: the plugins also compile what the islands and the components of
  // the pages import - a .svelte or .vue file loaded by an island - though
  // never a file of pages/ itself. Absent, they run on client/ alone
  islands?: boolean;
  // (2.0) the frameworks other than React that islands/ is written in too:
  // [svelte()], from borgo-framework/adapters/svelte. Provisional
  adapters?: readonly IslandAdapter[];
};

const KEYS = ["plugins", "define", "shared", "islands", "adapters"];

// a module of the app, as `shared` names one: its file from the app root
const SHARED_FILE = /^\.\/(?:[A-Za-z0-9_@~][A-Za-z0-9._@~-]*\/)*[A-Za-z0-9_@~][A-Za-z0-9._@~-]*\.(?:ts|tsx|js|jsx|mjs)$/;
// where a module the server alone runs, or one borgo bundles its own way, lives
const SHARED_FILE_REFUSED = /^\.\/(?:pages|api|islands|client|node_modules|public|\.borgo)\/|^\.\/(?:middleware|env|content|sites|theme|i18n|redirects|sitemap|robots|feeds|llms|fonts|images|client\.config)\.tsx?$/;
export const isSharedFile = (specifier: string): boolean => specifier.startsWith("./");

// a package as an import names it: "pkg", "@scope/pkg", either with a subpath
const SHARED_SPECIFIER = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/;
// the packages the pages' bundle is built around: one copy of each is already
// there, registered with the runtime, and it is not a file to load from outside
const SHARED_REFUSED = ["react", "react-dom", "borgo-framework", "scheduler"];

// the package of a specifier: "@scope/pkg/sub" is "@scope/pkg"
export const packageOf = (specifier: string): string => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

// why a specifier is not one `shared` takes, or null
export function sharedRefusal(specifier: unknown): string | null {
  if (typeof specifier === "string" && isSharedFile(specifier)) {
    if (!SHARED_FILE.test(specifier)) return `is a module of the app as its file from the app root, "./widgets/store.ts" - with its extension, no .. and no pattern`;
    if (SHARED_FILE_REFUSED.test(specifier)) return `is a file borgo reads or bundles its own way - a page, an island, an entry of client/, a file of the api or of the app's root conventions - and not a module to share: move what both sides need into a module of its own, "./lib/store.ts"`;
    return null;
  }
  if (typeof specifier !== "string" || !SHARED_SPECIFIER.test(specifier)) {
    return `is a package as an import names it, "@smart-state/core", or a module of the app as its file from the root, "./widgets/store.ts" - not a pattern, an alias or an address`;
  }
  if (SHARED_REFUSED.includes(packageOf(specifier))) {
    return `is ${packageOf(specifier)}, which the pages' bundle holds one copy of and registers with borgo's runtime - it is not shared with client/`;
  }
  return null;
}

// what borgo already defines in every client bundle, and any value of the
// environment: a define is frozen into a served file, and a secret written
// here would reach every visitor past env.ts, which ships only the client
// variables it declares
const BORGO_DEFINE = /^__BORGO_/;
const ENV_DEFINE = /^(process\.env|Bun\.env|import\.meta\.env)(\.|\[|$)/;

// a refusal of client.config.ts carries its code (errors.ts, docs/errors.md).
// Written out here, not imported: this module is one the browser reaches
const refused = (message: string): Error => Object.assign(new Error(message), { code: "BORGO_E4001" });

// the define of client.config.ts, and of an adapter it lists
export function checkDefine(define: unknown, at: string): void {
  if (define === undefined) return;
  if (!define || typeof define !== "object" || Array.isArray(define)) {
    throw refused(`${at}.define is an object of identifiers and the code each is replaced by`);
  }
  for (const [key, code] of Object.entries(define)) {
    if (typeof code !== "string") throw refused(`${at}.define["${key}"] is the code it is replaced by, as a string: JSON.stringify(value)`);
    if (BORGO_DEFINE.test(key)) throw refused(`${at}.define["${key}"] is borgo's to define`);
    if (ENV_DEFINE.test(key.replace(/\s+/g, ""))) {
      throw refused(
        `${at}.define["${key}"] is a value of the environment, which a define would freeze into a public file - declare it as a client variable of env.ts (defineEnv({ client: { BORGO_PUBLIC_... } })) and import env there`,
      );
    }
  }
}

export function checkClientConfig(value: unknown, at = "client.config.ts: client"): ClientConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw refused(`${at} is an object: { plugins, define }`);
  const config = value as Record<string, unknown>;
  for (const key of Object.keys(config)) {
    if (!KEYS.includes(key)) throw refused(`${at} has "${key}", which is neither "plugins" nor "define" nor "shared" nor "islands" nor "adapters"`);
  }
  if (config.plugins !== undefined) {
    if (!Array.isArray(config.plugins)) throw refused(`${at}.plugins is a list of bun plugins`);
    config.plugins.forEach((plugin, i) => {
      const p = plugin as Partial<ClientPlugin> | null;
      if (!p || typeof p !== "object" || typeof p.name !== "string" || typeof p.setup !== "function") {
        throw refused(`${at}.plugins[${i}] is not a bun plugin: an object with a name and a setup(build) function`);
      }
    });
  }
  checkDefine(config.define, at);
  if (config.islands !== undefined && typeof config.islands !== "boolean") throw refused(`${at}.islands is true or false`);
  if (config.adapters !== undefined && !Array.isArray(config.adapters)) throw refused(`${at}.adapters is a list of adapters: [svelte()]`);
  if (config.shared !== undefined) {
    if (!Array.isArray(config.shared)) throw refused(`${at}.shared is a list of packages: ["@smart-state/core"]`);
    const shared = config.shared as unknown[];
    shared.forEach((specifier, i) => {
      const why = sharedRefusal(specifier);
      if (why) throw refused(`${at}.shared[${i}] ${typeof specifier === "string" ? `"${specifier}" ` : ""}${why}`);
      if (shared.indexOf(specifier) !== i) throw refused(`${at}.shared names "${specifier}" twice`);
    });
  }
  return config as ClientConfig;
}

// client.config.ts: export const client = defineClient({ plugins: [...] })
export function defineClient(config: ClientConfig): ClientConfig {
  return checkClientConfig(config, "defineClient");
}
