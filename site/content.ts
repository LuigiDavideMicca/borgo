import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineContent, type CollectionsOf } from "borgo-framework";
import { benchRun } from "@/lib/bench";
import { placeOf } from "@/lib/docs";

// What this site is written from, as collections the build renders, links,
// colours and checks: the framework's docs, its changelog, the two blocks of
// code the home page shows, and the benchmark runs. The folders are the repository's own, which is
// why the image is built from its root.
const REPO = "https://github.com/LuigiDavideMicca/borgo";
const root = import.meta.dir;

export const content = defineContent({
  collections: {
    docs: {
      dir: "../docs",
      url: "/docs/[slug]",
      // the README is the index, which /docs draws; a folder below holds design notes, not pages
      exclude: ["README.md", "*/**"],
      html: ["details", "summary", "br", "kbd", "sub", "sup"],
      search: true,
      // the ids GitHub gives the same headings: every link ever made to a section keeps landing
      headingIds: "github",
      sort: (a, b) => placeOf(a.slug) - placeOf(b.slug) || (a.slug < b.slug ? -1 : 1),
      // a link out of the docs: the index is /docs, and a file of the
      // repository is its page on GitHub, if it is there
      link: ({ href, path }) => {
        const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
        const file = path.replace(/^\.\.\//, "").replace(/\/$/, "");
        if (file.startsWith("../")) return undefined;
        if (file === "docs/README.md") return `/docs${hash}`;
        const onDisk = join(root, "..", file);
        if (!existsSync(onDisk)) return undefined;
        return `${REPO}/${statSync(onDisk).isDirectory() ? "tree" : "blob"}/main/${file}${hash}`;
      },
    },
    // one file, CHANGELOG.md, which release-please writes: lib/releases.ts cuts it into releases
    changelog: {
      dir: "../packages/borgo",
      exclude: ["!CHANGELOG.md"],
      // where a link to the file from the docs leads
      url: () => "/changelog",
    },
    snippets: {
      dir: "content/snippets",
    },
    // the benchmark campaigns, one entry per run-*.json, each cut down by its
    // schema (lib/bench.ts) to the figures the pages draw; newest first. The
    // folders below the results are spikes and comparisons, not campaigns
    bench: {
      dir: "../bench/results",
      kind: "data",
      exclude: ["*/**"],
      schema: benchRun,
      sort: (a, b) => (a.slug < b.slug ? 1 : -1),
    },
  },
});

declare module "borgo-framework" {
  interface ContentCollections extends CollectionsOf<typeof content> {}
}
