// The server modules of an app as the render process loads them where it answers navigations
// (docs/design/navigation-format.md, 2.5): compiled by the static-segment transform, which says of each piece of JSX the
// template it is. `borgo build` leaves what it made in .borgo/navigation-modules.json, so that a boot parses nothing.
//
// A module that is not loaded this way is drawn all the same: its elements travel in the answer, and the answer is
// longer. So nothing here can make a page fail, and a file that changed since the build, or that the transform does not
// take, is loaded as written.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Template } from "./navigation-build";
import { registerTemplates } from "./navigation-writer";
import { makeTransform, segmentCacheKey } from "./ssr-string/index";
import { rendererSwitches } from "./ssr-string/switches";

const MODULES = "navigation-modules.json";
export type Compiled = { code: string; changed: boolean; nav?: { templates: ReadonlyMap<string, Template> } | null };
type Kept = [hash: string, code: string, templates: [string, Template][]];
type ModulesFile = { key: string; files: Record<string, Kept> };

const slashes = (path: string) => path.replaceAll("\\", "/");
const hashOf = (source: string) => Bun.hash(source).toString(36);
// the module what the transform wrote imports: this package's, where it stands
export const segmentRuntime = (): string => slashes(join(import.meta.dir, "ssr-string", "static-runtime.js"));

export const forgetModules = (genDir: string) => rmSync(join(genDir, MODULES), { force: true });
export function writeModules(genDir: string, root: string, React: { version: string }, compiled: ReadonlyMap<string, { source: string } & Compiled>): void {
  const files: ModulesFile["files"] = {};
  for (const [path, { source, code, changed, nav }] of [...compiled].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (changed && nav) files[slashes(path).slice(slashes(root).replace(/\/$/, "").length + 1)] = [hashOf(source), code, [...nav.templates]];
  }
  writeFileSync(join(genDir, MODULES), JSON.stringify({ key: segmentCacheKey(React, segmentRuntime()), files }));
}

// Before any page is imported: a module is loaded once. Another install path, react or parser than the build's, and the
// files it names are compiled here instead, while they load
export function installNavigationModules(appRequire: (id: string) => any, root = process.cwd(), env: Record<string, string | undefined> = process.env): void {
  if (!rendererSwitches(env).navigation) return;
  const React = appRequire("react") as { version: string };
  let kept: ModulesFile;
  try {
    kept = JSON.parse(readFileSync(join(root, ".borgo", MODULES), "utf8")) as ModulesFile;
    if (!kept.files || typeof kept.files !== "object") return;
  } catch {
    return;
  }
  const asBuilt = kept.key === segmentCacheKey(React, segmentRuntime());
  let transform: ReturnType<typeof makeTransform> | null = null;
  const name = (path: string) => (process.platform === "win32" ? slashes(path).toLowerCase() : path);
  const files = new Map(Object.entries(kept.files).map(([file, one]) => [name(join(root, file)), one]));
  Bun.plugin({
    name: "borgo-navigation-modules",
    setup(build) {
      build.onLoad({ filter: /\.(tsx|jsx)$/ }, (async ({ path }: { path: string }) => {
        const one = files.get(name(path));
        if (!one) return undefined;
        const source = await Bun.file(path).text();
        const loader = path.endsWith(".tsx") ? "tsx" : "jsx";
        if (asBuilt) {
          if (one[0] !== hashOf(source)) return undefined;
          registerTemplates(new Map(one[2]));
          return { contents: one[1], loader };
        }
        try {
          const compile = await (transform ??= makeTransform(React, appRequire("react-dom")));
          if (typeof compile === "string") return undefined;
          const made = compile(source, path, segmentRuntime(), null, null, { nav: true }) as Compiled;
          if (!made.changed || !made.nav) return undefined;
          registerTemplates(made.nav.templates);
          return { contents: made.code, loader };
        } catch {
          return undefined;
        }
      }) as never);
    },
  });
}
