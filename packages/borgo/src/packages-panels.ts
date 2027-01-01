// The dev panels of packages (packages.ts): under borgo dev alone. What the
// build writes is here; who is served it is in dev-panels.ts, which only the
// dev branch of the server imports.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serverRoutes } from "./ts-routes";
import type { PackageRecord } from "./packages";
import { packageDir } from "./packages-build";
import { inRoot, packageRoot } from "./packages-root";

const refused = (code: string, message: string): Error => Object.assign(new Error(`${message} [${code}]`), { code });

// each panel's module, and the list of them: beside the app's other generated
// files and never under public/, so no static handler has them to give
export const DEV_PANELS_DIR = ".borgo/dev-panels";
export const DEV_PANELS_INDEX = "index.json";
export const DEV_PANEL_ID = /^[a-z][a-z0-9-]{0,63}$/;
export type DevPanel = { id: string; title: string; package: string };

// what an earlier dev build of 2.0's branch left among the public assets
const OLD_PUBLIC_FILE = /^borgo-panel(s|-[a-z0-9-]+)\.js$/;

// Under borgo dev alone: each panel's module bundled for the browser into
// .borgo/dev-panels/<id>.js, and the list of them. A panel is
// `export default (root: HTMLElement, panel: { id, title }) => void`, drawn
// inside a shadow root of its own when its tab is first opened. A production
// build removes what a dev build left
export async function buildDevPanels(list: readonly PackageRecord[], dev: boolean, appDir = process.cwd()): Promise<DevPanel[]> {
  const dir = join(appDir, DEV_PANELS_DIR);
  rmSync(dir, { recursive: true, force: true });
  const assets = join(appDir, "public", "assets");
  if (existsSync(assets)) for (const file of readdirSync(assets)) if (OLD_PUBLIC_FILE.test(file)) rmSync(join(assets, file), { force: true });
  const panels = dev ? list.flatMap((pkg) => (pkg.dev?.panels ?? []).map((panel) => ({ ...panel, package: pkg.name, of: pkg }))) : [];
  if (!panels.length) return [];
  const built: Array<{ panel: DevPanel; text: string }> = [];
  for (const panel of panels) {
    if (!DEV_PANEL_ID.test(panel.id)) throw refused("BORGO_E9009", `package ${panel.package}: dev.panels: the id ${JSON.stringify(panel.id)} is not lower-case letters, digits and hyphens`);
    const entry = packageDir(panel.entry);
    if (!existsSync(entry)) throw refused("BORGO_E9009", `package ${panel.package}: dev.panels ${panel.id}: the entry ${entry} is not there`);
    // a file of the package, links followed, as its pages, its collections
    // and its notes are: never a module of the app, bundled for the browser
    const file = realpathSync.native(entry);
    if (packageRoot(panel.of, appDir) === null) {
      throw refused("BORGO_E9022", `package ${panel.package}: dev.panels ${panel.id}: the entry is ${entry}, and the package does not say which folder is its own: root: new URL(".", import.meta.url)`);
    }
    if (!inRoot(panel.of, file, appDir)) {
      throw refused("BORGO_E9009", `package ${panel.package}: dev.panels ${panel.id}: the entry ${entry}${file === entry ? "" : `, a link to ${file},`} is outside the package's own folder ${packageRoot(panel.of, appDir)}: a panel is a file of the package, in its root or below it`);
    }
    const result = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify: false, plugins: serverRoutes(appDir), throw: false });
    if (!result.success || !result.outputs[0]) throw refused("BORGO_E9009", `package ${panel.package}: the dev panel ${panel.id} did not build: ${result.logs.map(String).join("\n")}`);
    built.push({ panel: { id: panel.id, title: String(panel.title), package: panel.package }, text: await result.outputs[0].text() });
  }
  mkdirSync(dir, { recursive: true });
  for (const one of built) writeFileSync(join(dir, `${one.panel.id}.js`), one.text);
  writeFileSync(join(dir, DEV_PANELS_INDEX), `${JSON.stringify(built.map((one) => one.panel), null, 2)}\n`);
  return built.map((one) => one.panel);
}
