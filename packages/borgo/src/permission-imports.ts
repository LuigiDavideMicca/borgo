// The refusal of borgo-framework/permissions in what a browser is sent
// (BORGO_E4157). A page's loader, action and guard are taken out of its
// module before it is bundled, and an import only they used goes with them:
// what is left when the bundler reaches the module is an import the browser's
// code would keep. The entries of client/ refuse it by their own list
// (client-entries.ts, BROWSER_MODULES).

import type { BunPlugin } from "bun";
import { join, relative } from "node:path";
import { sameFile } from "./client-entries";

const SERVER_ONLY = join(import.meta.dir, "permissions.ts");

export function permissionImportGuard(root = process.cwd()): BunPlugin {
  // the module that asked for it, first: the bundler loads a file once
  let importer = "";
  return {
    name: "borgo-permission-imports",
    setup(build) {
      build.onResolve({ filter: /permissions(\.ts)?$/ }, (args) => {
        if (!importer && args.path === "borgo-framework/permissions") importer = args.importer;
        return undefined;
      });
      // refused by the file it is, however the import spells it
      build.onLoad({ filter: /[\\/]permissions\.ts$/ }, (args) => {
        if (!sameFile(args.path, SERVER_ONLY)) return undefined;
        const by = importer ? relative(root, importer).replaceAll("\\", "/") : "a module of this bundle";
        throw new Error(
          `${by} imports borgo-framework/permissions, and is sent to the browser: a permission is asked on the server - in the page's guard or loader, whose answer the component is given, or in a server component [BORGO_E4157]`,
        );
      });
    },
  };
}
