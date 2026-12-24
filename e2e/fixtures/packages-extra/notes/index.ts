// A package of the fixture's own: pages in a layout of its own, a file the
// browser's bundle gets compiled by the package's plugin, a dev panel.
import { definePackage } from "borgo-framework";

export default function notes(options: { mount?: string } = {}) {
  return definePackage({
    name: "notes",
    version: "0.1.0",
    borgo: "*",
    pages: { dir: new URL("./pages", import.meta.url), mount: options.mount ?? "/notes", layout: "own" },
    // client modules alone: what the browser is sent of a *.motto.ts file
    bundler: [
      {
        name: "notes-motto",
        setup(build) {
          build.onLoad({ filter: /\.motto\.ts$/ }, async (args) => {
            const said = /export default "([^"]*)"/.exec(await Bun.file(args.path).text())?.[1] ?? "";
            return { contents: `export default ${JSON.stringify(`compiled by notes: ${said}`)};`, loader: "js" };
          });
        },
      },
    ],
    dev: { panels: [{ id: "notes", title: "Notes", entry: new URL("./panel.ts", import.meta.url) }] },
  });
}
