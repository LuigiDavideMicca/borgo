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
};

const KEYS = ["plugins", "define"];

// what borgo already defines in every client bundle: an app cannot move them
// under its own pages' feet, and the client env is env.ts's to declare
const RESERVED_DEFINE = /^(process\.env\.(NODE_ENV|BORGO_STATIC)$|__BORGO_)/;

export function checkClientConfig(value: unknown, at = "client.config.ts: client"): ClientConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${at} is an object: { plugins, define }`);
  const config = value as Record<string, unknown>;
  for (const key of Object.keys(config)) {
    if (!KEYS.includes(key)) throw new Error(`${at} has "${key}", which is neither "plugins" nor "define"`);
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
      if (RESERVED_DEFINE.test(key)) throw new Error(`${at}.define["${key}"] is borgo's to define - a value of the environment is declared in env.ts`);
    }
  }
  return config as ClientConfig;
}

// client.config.ts: export const client = defineClient({ plugins: [...] })
export function defineClient(config: ClientConfig): ClientConfig {
  return checkClientConfig(config, "defineClient");
}
