// borgo-framework/adapters: what an island of another framework is made with.
// client.config.ts lists the adapters of the app, `adapters: [svelte()]`, and
// a file of islands/ with one of their extensions is an island like a .tsx
// one. Read by the build alone. Provisional: docs/design/adapter-islands.md
export type IslandSource = {
  // the file, absolute and with forward slashes, and its text
  path: string;
  code: string;
  // the same file is asked for twice: for the browser and for the server
  target: "client" | "server";
  dev: boolean;
  // the app's root
  root: string;
  // a package as the app has it: load("svelte/compiler")
  load: (specifier: string) => Promise<any>;
  // a line of the build's output about this file
  warn: (message: string) => void;
};

export type CompiledIsland = {
  code: string;
  loader?: "js" | "jsx" | "ts" | "tsx";
  css?: string;
  // the names at the top of the module that hold what changes, where the code
  // no longer shows it: on the server one value for every visitor, which the build says
  state?: string[];
};

export type IslandAdapter = {
  name: string;
  // the files of islands/ that are islands of this adapter, and those of the
  // app they import: ".svelte"
  extensions: readonly string[];
  // other files it compiles, which are no islands: ".svelte.ts"
  modules?: readonly string[];
  // what the app must have installed, each with the major (or major.minor)
  // it is written for: { svelte: "5" }
  needs: Readonly<Record<string, string>>;
  compile: (source: IslandSource) => CompiledIsland | Promise<CompiledIsland>;
  // Two modules, as text: borgo writes them into .borgo/, so that what they
  // import is the app's. Each has one default export
  //   client: (el, Component, props, { id, hydrate, report, warn }) => unmount
  //           or { unmount, update(props) }
  //   server: (Component, props, { id, warn }) => { html, head? }, or a promise of it
  // The props are data, and may be a stranger's: a half gives the framework
  // none of the names or shapes it reads as its own
  client: string;
  server: string;
  // files of the framework rewritten in the server's half. Each must be met by
  // the build of an app that has an island of this adapter, or the build stops
  rewrites?: ReadonlyArray<{ file: RegExp; rewrite: (code: string) => string }>;
  // the type of a component's props, as the text of a module that exports
  // `Props`, written into the folder `to`; null where the file does not say
  props?: (source: { path: string; code: string; to: string }) => string | null;
  // identifiers replaced in both halves, each by the code its value spells
  define?: Readonly<Record<string, string>>;
};

export function defineAdapter(adapter: IslandAdapter): IslandAdapter {
  return adapter;
}
