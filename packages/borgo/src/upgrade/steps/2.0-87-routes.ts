// The routes of 2.0: a folder of pages/ in parentheses is a route group, one
// whose name starts with @ is a slot of the layout beside it, and `guard` is
// an export borgo reads. Each gave a meaning to a name a 1.x app could have
// used for something else, and which meaning is wanted is the app's to say:
// nothing here is rewritten. Every place is named, by file and line; the
// three questions no file can answer stay pending until --confirm.
import { lineAt, type Finding, type Step, type UpgradeApp } from "../../upgrade";
import { filePathToPattern, isRouteGroup, isSlotFolder, routeGroups } from "../../router";
import { patternToKey } from "../../localized";

const CODE = /\.(ts|tsx|js|jsx|mjs)$/;

// the files of pages/, as the build names them: from pages/, forward slashes
const pagesOf = (app: UpgradeApp): string[] =>
  app
    .files((name) => name.startsWith("pages/") && name.endsWith(".tsx"))
    .map((name) => name.slice("pages/".length))
    .sort();

// comments blanked, every offset and line kept
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\/|(^|[^:"'`\\])\/\/[^\n]*/g, (found, before: string | undefined) => (before ?? "") + found.slice((before ?? "").length).replace(/[^\n]/g, " "));

const groups: Step = {
  id: "2.0/route-groups",
  from: "1.0.0",
  to: "2.0.0",
  title: "A folder of pages/ in parentheses is a route group, and no part of an address",
  docs: "upgrading.md#routes",
  async detect(app) {
    const pages = pagesOf(app).filter((file) => !file.split("/").some(isSlotFolder));
    const routed = pages.filter((file) => !file.split("/").pop()!.startsWith("_"));
    const folders = [...new Set(routed.flatMap((file) => file.split("/").slice(0, -1).map((part, i, parts) => (isRouteGroup(part) ? parts.slice(0, i + 1).join("/") : "")).filter(Boolean)))].sort();
    if (!folders.length) return [];
    const found: Finding[] = [];
    const key = (file: string) => patternToKey(filePathToPattern(file));
    for (const folder of folders) {
      const example = routed.find((file) => file.startsWith(`${folder}/`))!;
      const old = "/" + example.replace(/\.tsx$/, "").replace(/(^|\/)index$/, "");
      found.push({
        file: `pages/${example}`,
        line: 1,
        manual: true,
        confirm: true,
        message: `pages/${folder}/ is a route group since 2.0: its pages answer without the folder in their address - this one at ${key(example)}, where 1.x had ${old}. If a group is what is wanted, nothing moves here. To keep the 1.x address, rename the folder so that its name is not in parentheses and send the old address there from redirects.ts. Then: borgo upgrade --confirm 2.0/route-groups`,
      });
    }
    // two files that a group makes one address: the build stops on these (BORGO_E4004)
    const byAddress = new Map<string, string>();
    for (const file of routed) {
      const address = key(file);
      const other = byAddress.get(address);
      if (other && (routeGroups(file).length || routeGroups(other).length)) {
        found.push({ file: `pages/${file}`, line: 1, manual: true, message: `this file and pages/${other} are both the page of ${address} now that a folder in parentheses is no part of the address: move or delete one of the two, or the build stops [BORGO_E4004]` });
      } else byAddress.set(address, file);
    }
    // the places of the app's own code that still name the 1.x address: what
    // the build stops on (BORGO_E4007), found the way the build finds them
    const { groupAddressRefs } = await import("../../build");
    const sources = new Map<string, string>();
    for (const file of app.files((name) => CODE.test(name) && !name.endsWith(".d.ts"))) {
      const text = app.read(file);
      if (text !== null) sources.set(file, text);
    }
    for (const ref of groupAddressRefs(pages, sources)) {
      found.push({ file: ref.file, line: ref.line, manual: true, message: `${ref.found} is the address pages/${ref.group}/ had in 1.x: as a route group its pages are at ${ref.write} - write that, or rename the folder to keep the old address [BORGO_E4007]` });
    }
    return found;
  },
};

const slots: Step = {
  id: "2.0/slots",
  from: "1.0.0",
  to: "2.0.0",
  title: "A folder of pages/ whose name starts with @ is a slot of the layout beside it",
  docs: "upgrading.md#routes",
  detect(app) {
    const pages = pagesOf(app);
    const folders = new Map<string, string>();
    for (const file of pages) {
      const parts = file.split("/");
      const at = parts.findIndex((part, i) => i < parts.length - 1 && isSlotFolder(part));
      if (at >= 0) {
        const folder = parts.slice(0, at + 1).join("/");
        if (!folders.has(folder)) folders.set(folder, file);
      }
    }
    const found: Finding[] = [];
    for (const [folder, example] of [...folders].sort(([a], [b]) => a.localeCompare(b))) {
      const dir = folder.split("/").slice(0, -1).join("/");
      const layout = `${dir ? dir + "/" : ""}_layout.tsx`;
      const name = folder.split("/").pop()!;
      const old = "/" + folder.split("/").filter((part) => !isRouteGroup(part)).join("/");
      if (!pages.includes(layout)) {
        found.push({
          file: `pages/${example}`,
          line: 1,
          manual: true,
          message: `pages/${folder}/ is a slot of pages/${layout} since 2.0, and there is no such layout: the build stops [BORGO_E4005]. For pages at ${old}/... as 1.x routed them, rename the folder so that its name does not start with @ (an address that must stay ${old} is a page with a param, as pages/[handle].tsx); for a slot, add the layout`,
        });
      } else {
        found.push({
          file: `pages/${example}`,
          line: 1,
          manual: true,
          confirm: true,
          message: `pages/${folder}/ is a slot since 2.0: the prop ${JSON.stringify(name.slice(1))} of pages/${layout}, and no part of an address - nothing answers at ${old}/... any more. If a slot is what is wanted, nothing moves here; for the 1.x addresses, rename the folder. Then: borgo upgrade --confirm 2.0/slots`,
        });
      }
    }
    return found;
  },
};

const GUARD_EXPORT = /\bexport\s+(?:const|let|var|function|async\s+function)\s+guard\b|\bexport\s*\{[^}]*\bguard\b[^}]*\}/;
// `import { guard } from "../pages/x"`, with or without `as`
const GUARD_IMPORT = /\bimport\s*(?:type\s*)?\{[^}]*\bguard\b[^}]*\}\s*from\s*["'][^"']*pages\/[^"']*["']/g;

const guard: Step = {
  id: "2.0/guard-export",
  from: "1.0.0",
  to: "2.0.0",
  title: "`guard` is an export borgo reads: run before a route's loaders and actions",
  docs: "upgrading.md#routes",
  detect(app) {
    const found: Finding[] = [];
    for (const file of pagesOf(app)) {
      const text = withoutComments(app.read(`pages/${file}`) ?? "");
      const at = GUARD_EXPORT.exec(text);
      if (!at) continue;
      const layout = file.split("/").pop() === "_layout.tsx";
      found.push({
        file: `pages/${file}`,
        line: lineAt(text, at.index),
        manual: true,
        confirm: true,
        message: `this file exports guard. Since 2.0 borgo calls it before the loaders and actions of ${layout ? "every page under this layout" : "the page"}, with the request, and takes it out of the browser's bundle: is it a guard? If it was a name of the app's own, rename the export and its uses. Then: borgo upgrade --confirm 2.0/guard-export`,
      });
    }
    if (!found.length) return found;
    for (const file of app.files((name) => CODE.test(name) && !name.endsWith(".d.ts"))) {
      const text = withoutComments(app.read(file) ?? "");
      for (const imported of text.matchAll(GUARD_IMPORT)) {
        found.push({ file, line: lineAt(text, imported.index!), manual: true, message: "this imports guard from a file of pages/, where 2.0 reads that export as the route's guard: if the export is renamed, this import is too; if it is a guard, import it from a module that is no page" });
      }
    }
    return found;
  },
};

export default [groups, slots, guard];
