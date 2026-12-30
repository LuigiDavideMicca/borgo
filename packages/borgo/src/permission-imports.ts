// The refusal of borgo-framework/permissions in what a browser is sent
// (BORGO_E4157). A page's loader, action and guard are taken out of its
// module before it is bundled, and an import only they used goes with them:
// what is left when the bundler reaches the module is an import the browser's
// code would keep. The entries of client/ refuse it by their own list
// (client-entries.ts, BROWSER_MODULES).
//
// And of borgo-framework/keep (BORGO_E4212), the same way.

import type { BunPlugin } from "bun";
import { join, relative } from "node:path";
import { sameFile } from "./client-entries";

const SERVER_ONLY = [
  {
    file: join(import.meta.dir, "permissions.ts"),
    entry: "borgo-framework/permissions",
    why: "a permission is asked on the server - in the page's guard or loader, whose answer the component is given, or in a server component [BORGO_E4157]",
  },
  {
    file: join(import.meta.dir, "keep.ts"),
    entry: "borgo-framework/keep",
    why: "a component is kept on the server - draw it in a server page (hydrate = false, BORGO_ENGINE=2), outside of its \"use client\" modules and its islands; a layout is sent with every page under it that hydrates [BORGO_E4212]",
  },
];

export function permissionImportGuard(root = process.cwd()): BunPlugin {
  // the module that asked for each, first: the bundler loads a file once
  const importers: Record<string, string> = {};
  return {
    name: "borgo-permission-imports",
    setup(build) {
      build.onResolve({ filter: /(permissions|keep)(\.ts)?$/ }, (args) => {
        if (SERVER_ONLY.some(({ entry }) => entry === args.path)) importers[args.path] ??= args.importer;
        return undefined;
      });
      // refused by the file it is, however the import spells it
      build.onLoad({ filter: /[\\/](permissions|keep)\.ts$/ }, (args) => {
        const refused = SERVER_ONLY.find(({ file }) => sameFile(args.path, file));
        if (!refused) return undefined;
        const importer = importers[refused.entry];
        const by = importer ? relative(root, importer).replaceAll("\\", "/") : "a module of this bundle";
        throw new Error(`${by} imports ${refused.entry}, and is sent to the browser: ${refused.why}`);
      });
    },
  };
}
