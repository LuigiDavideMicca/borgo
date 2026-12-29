// What of .borgo/rules.ts a page is sent. borgogen writes the rules of every
// route, one a line; a browser is given those a source of the app asks for.
// They are one module for the whole build: a page that imports it has the
// rules every other page names, and a server's file that names one counts too.
// It is about size: rules are no secret, and the docs say so.
import { existsSync } from "node:fs";
import { someSource } from "./app-sources";

// the lines of the routes no source names beside the word `rules` left out.
// By the text: a route built at run time is not found, and routeRules says so
export function rulesAskedFor(source: string, root: string): string {
  const said = new Set<string>();
  const routes = [...source.matchAll(/^  ("(?:[^"\\]|\\.)+"): \{.*\},$/gm)].map((m) => JSON.parse(m[1]!) as string);
  someSource(root, (text) => {
    if (/\brules\b/.test(text)) for (const route of routes) if (['"', "'", "`"].some((q) => text.includes(q + route + q))) said.add(route);
    return said.size === routes.length;
  });
  return source.replace(/^  ("(?:[^"\\]|\\.)+"): \{.*\},\r?\n/gm, (line, route: string) => (said.has(JSON.parse(route) as string) ? line : ""));
}

// for each bundle of the browser, under dev as in a build: what would be
// missing there is missing here
export const rulesTable = (root = process.cwd()): import("bun").BunPlugin[] =>
  existsSync(`${root}/.borgo/rules.ts`)
    ? [
        {
          name: "borgo-rules-table",
          setup(build) {
            build.onLoad({ filter: /[\\/]\.borgo[\\/]rules\.ts$/ }, async (args) => ({ contents: rulesAskedFor(await Bun.file(args.path).text(), root), loader: "ts" }));
          },
        },
      ]
    : [];
