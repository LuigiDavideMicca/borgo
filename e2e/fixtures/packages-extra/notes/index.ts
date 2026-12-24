// A package of the fixture's own: pages in a layout of its own, a file the
// browser's bundle gets compiled by the package's plugin, a dev panel.
import { definePackage } from "borgo-framework";

export default function notes(options: { mount?: string } = {}) {
  return definePackage({
    name: "notes",
    version: "0.1.0",
    borgo: "*",
    // the package's own folder: its pages, its panel and what its plugin compiles are inside it
    root: new URL(".", import.meta.url),
    pages: { dir: new URL("./pages", import.meta.url), mount: options.mount ?? "/notes", layout: "own" },
    // client modules alone: a kind of file of the package's own - what the browser is sent of a *.motto file.
    // Never a module of the app's own kinds: those are borgo's to compile
    bundler: [
      {
        name: "notes-motto",
        kinds: [".motto"],
        setup(build) {
          build.onLoad({ filter: /\.motto$/ }, async (args) => ({
            contents: `export default ${JSON.stringify(`compiled by notes: ${(await Bun.file(args.path).text()).trim()}`)};`,
            loader: "js",
          }));
        },
      },
    ],
    dev: { panels: [{ id: "notes", title: "Notes", entry: new URL("./panel.ts", import.meta.url) }] },
  });
}
