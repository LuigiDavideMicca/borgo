// Tailwind is a package of packages.ts in 2.0: a style.css that imports
// "tailwindcss" stops the build until the app lists it (stylesheetPipeline in
// build.ts, BORGO_E9015). The file is written when the app has none; the
// postcss plugin the package compiles with is an install a person runs, and
// a packages.ts that was the app's own file is a rename a person makes.
import { eolOf, type Finding, type Step, type UpgradeApp } from "../../upgrade";

export const PACKAGES_TS = `// The packages of this app, in the order they apply. A package adds only what
// it declares here, and \`borgo build\` prints it: docs/packages.md
import { definePackages } from "borgo-framework";
import tailwind from "borgo-framework/tailwind";

export default definePackages([tailwind()]);
`;

// what the app accepts of that list, as `borgo packages accept` writes it for
// tailwind() alone: the build compares packages.lock.json with what the
// packages add, and an app upgraded by this step builds without another command
export const PACKAGES_LOCK_JSON = `{
  "version": 2,
  "packages": {
    "tailwind": {
      "adds": [
        "style"
      ]
    }
  }
}
`;

const IMPORTS_TAILWIND = /^[ \t]*@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["']/m;
const LISTS_TAILWIND = /["']borgo-framework\/tailwind["']/;

/** Whether the step writes the app's packages.ts: the file is there for the steps after it, whose findings are made before. */
export const writesPackages = (app: UpgradeApp): boolean => app.read("packages.ts") === null && IMPORTS_TAILWIND.test(app.read("style.css") ?? "");

const step: Step = {
  id: "2.0/tailwind-package",
  from: "1.0.0",
  to: "2.0.0",
  title: "Tailwind is a package listed in packages.ts",
  docs: "upgrading.md#packages",
  detect(app) {
    const css = app.read("style.css");
    const packages = app.read("packages.ts");
    // a file of this name that was the app's own: 2.0 reads it as the list
    if (packages !== null && !/\bdefinePackages\b/.test(packages)) {
      return [{ file: "packages.ts", line: 1, manual: true, message: "packages.ts at the app root is read by borgo since 2.0, as the list of the app's packages, and this one does not call definePackages: rename the file, and its imports" }];
    }
    if (css === null || !IMPORTS_TAILWIND.test(css)) return [];
    const found: Finding[] = [];
    if (packages === null) {
      found.push({ file: "packages.ts", line: 1, manual: false, message: "write packages.ts listing tailwind(): the stylesheet is compiled by the package, and no longer because of its first import alone", data: { write: true } });
    } else if (!LISTS_TAILWIND.test(packages)) {
      found.push({ file: "packages.ts", line: 1, manual: true, message: 'add Tailwind to the list: import tailwind from "borgo-framework/tailwind"; and tailwind() in definePackages([...]), where its place in the order is yours to choose' });
    }
    const pkg = app.pkg();
    if (pkg) {
      const all = { ...pkg.json.dependencies, ...pkg.json.devDependencies };
      const missing = ["@tailwindcss/postcss", "postcss"].filter((name) => !all[name]);
      if (missing.length) {
        found.push({
          file: "package.json",
          line: 1,
          manual: true,
          message: `the package compiles with @tailwindcss/postcss, and ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not a dependency here${all["@tailwindcss/cli"] ? " (@tailwindcss/cli, which 1.x could fall back to, is no longer run - remove it once the build is green)" : ""}: bun add -d ${missing.join(" ")}`,
          data: { missing },
        });
      }
    }
    return found;
  },
  apply(app, findings) {
    if (!findings.some((finding) => (finding.data as { write?: boolean } | undefined)?.write) || app.exists("packages.ts")) return;
    // the line ending of the app's own files
    const eol = eolOf(app.read("style.css") ?? "\n");
    app.write("packages.ts", PACKAGES_TS.replaceAll("\n", eol));
    if (!app.exists("packages.lock.json")) app.write("packages.lock.json", PACKAGES_LOCK_JSON.replaceAll("\n", eol));
  },
  commands: (findings) => findings.flatMap((finding) => ((finding.data as { missing?: string[] } | undefined)?.missing ? [`bun add -d ${(finding.data as { missing: string[] }).missing.join(" ")}`] : [])),
};

export default step;
