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

export type ClientConfig = {
  // run on the files of client/ and what they import, never on pages/ or islands/
  plugins?: readonly ClientPlugin[];
  // identifiers replaced in the bundles, each by the code its value spells
  // (a JSON literal): Vue's __VUE_OPTIONS_API__, for one
  define?: Readonly<Record<string, string>>;
  // packages the entries of client/ and the pages' own bundle - the islands
  // with it - load as ONE module: a store both read and write. Each is named
  // as it is imported, "@smart-state/core", and built once into a file of its
  // own that both bundles import. Absent, each bundle holds its own copy
  shared?: readonly string[];
};

const KEYS = ["plugins", "define", "shared"];

// a package as an import names it: "pkg", "@scope/pkg", either with a subpath
const SHARED_SPECIFIER = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/;
// the packages the pages' bundle is built around: one copy of each is already
// there, registered with the runtime, and it is not a file to load from outside
const SHARED_REFUSED = ["react", "react-dom", "borgo-framework", "scheduler"];

// the package of a specifier: "@scope/pkg/sub" is "@scope/pkg"
export const packageOf = (specifier: string): string => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

// why a specifier is not one `shared` takes, or null
export function sharedRefusal(specifier: unknown): string | null {
  if (typeof specifier !== "string" || !SHARED_SPECIFIER.test(specifier)) {
    return `is a package as an import names it, "@smart-state/core" - not a path, a file of the app or a pattern`;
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

export function checkClientConfig(value: unknown, at = "client.config.ts: client"): ClientConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${at} is an object: { plugins, define }`);
  const config = value as Record<string, unknown>;
  for (const key of Object.keys(config)) {
    if (!KEYS.includes(key)) throw new Error(`${at} has "${key}", which is neither "plugins" nor "define" nor "shared"`);
  }
  if (config.plugins !== undefined) {
    if (!Array.isArray(config.plugins)) throw new Error(`${at}.plugins is a list of bun plugins`);
    config.plugins.forEach((plugin, i) => {
      const p = plugin as Partial<ClientPlugin> | null;
      if (!p || typeof p !== "object" || typeof p.name !== "string" || typeof p.setup !== "function") {
        throw new Error(`${at}.plugins[${i}] is not a bun plugin: an object with a name and a setup(build) function`);
      }
    });
  }
  if (config.define !== undefined) {
    if (!config.define || typeof config.define !== "object" || Array.isArray(config.define)) {
      throw new Error(`${at}.define is an object of identifiers and the code each is replaced by`);
    }
    for (const [key, code] of Object.entries(config.define)) {
      if (typeof code !== "string") throw new Error(`${at}.define["${key}"] is the code it is replaced by, as a string: JSON.stringify(value)`);
      if (BORGO_DEFINE.test(key)) throw new Error(`${at}.define["${key}"] is borgo's to define`);
      if (ENV_DEFINE.test(key.replace(/\s+/g, ""))) {
        throw new Error(
          `${at}.define["${key}"] is a value of the environment, which a define would freeze into a public file - declare it as a client variable of env.ts (defineEnv({ client: { BORGO_PUBLIC_... } })) and import env there`,
        );
      }
    }
  }
  if (config.shared !== undefined) {
    if (!Array.isArray(config.shared)) throw new Error(`${at}.shared is a list of packages: ["@smart-state/core"]`);
    const shared = config.shared as unknown[];
    shared.forEach((specifier, i) => {
      const why = sharedRefusal(specifier);
      if (why) throw new Error(`${at}.shared[${i}] ${typeof specifier === "string" ? `"${specifier}" ` : ""}${why}`);
      if (shared.indexOf(specifier) !== i) throw new Error(`${at}.shared names "${specifier}" twice`);
    });
  }
  return config as ClientConfig;
}

// client.config.ts: export const client = defineClient({ plugins: [...] })
export function defineClient(config: ClientConfig): ClientConfig {
  return checkClientConfig(config, "defineClient");
}
