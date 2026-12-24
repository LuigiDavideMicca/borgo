// The two arrangements of stylesheets that --tailwind used to settle and
// that stop a 2.0 build (stylesheetPipeline in build.ts): style.scss beside
// a Tailwind style.css, and a style.css whose first import is not Tailwind's.
import { eolOf, lineAt, type Finding, type Step } from "../../upgrade";

// where the first import of a stylesheet may stand: past comments, @charset
// and a layer order - what importsTailwind reads past, in build.ts
export function firstImportOffset(css: string): number {
  let at = css.startsWith("\uFEFF") ? 1 : 0;
  for (;;) {
    const space = /^(?:\s+|\/\*[\s\S]*?\*\/)+/.exec(css.slice(at));
    if (space) at += space[0].length;
    const before = /^@(?:charset\s+(?:"[^"]*"|'[^']*')|layer\s+[^{;]*)\s*;/i.exec(css.slice(at));
    if (!before) return at;
    at += before[0].length;
  }
}

const TAILWIND_IMPORT = /^[ \t]*@import\s+(?:url\(\s*)?(?:"tailwindcss(?:\/[^"]*)?"|'tailwindcss(?:\/[^']*)?')[^;\n]*;[ \t]*\r?\n?/m;

function startsWithTailwind(css: string): boolean {
  return /^@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["']/i.test(css.slice(firstImportOffset(css)));
}

const step: Step = {
  id: "2.0/stylesheet",
  from: "1.0.0",
  to: "2.0.0",
  title: "Tailwind is decided by the first import of style.css",
  docs: "upgrading.md#tightened-defaults-and-conventions",
  detect(app) {
    const css = app.read("style.css");
    if (css === null) return [];
    const scss = app.exists("style.scss");
    // which stylesheet 1.x compiled was each command's own flag: the scripts
    // that build or serve the app - dev, build, start, export - and run borgo
    const runs = Object.entries((app.pkg()?.json.scripts ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && /(^|[\s;&|])(?:bunx\s+)?borgo\s+(dev|build|start|export)(?=\s|$)/.test(entry[1]),
    );
    const has = (script: string) => /(^|\s)--tailwind(?=\s|$)/.test(script);
    const without = runs.filter(([, script]) => !has(script)).map(([name]) => name);
    const flagged = runs.length > 0 && without.length === 0;
    const mixed = runs.some(([, script]) => has(script)) && without.length > 0;
    const found: Finding[] = [];
    const first = startsWithTailwind(css);
    const later = first ? null : TAILWIND_IMPORT.exec(css);
    const move = (): Finding => ({
      file: "style.css",
      line: lineAt(css, later!.index + later![0].search(/@/)),
      manual: false,
      message: 'move @import "tailwindcss"; above the other imports: the first import is what hands the stylesheet to Tailwind',
      data: { move: true },
    });
    if (scss) {
      if (mixed) {
        // some commands compiled style.css and some style.scss: which of the
        // two the app is made of is not something a command can tell
        found.push({
          file: "style.scss",
          line: 1,
          manual: true,
          message: `the scripts disagree: some pass --tailwind and ${without.map((name) => `"${name}"`).join(", ")} ${without.length === 1 ? "does" : "do"} not, so 1.x compiled style.css for the first and style.scss for the rest. 2.0 compiles one for every command: keep the one the app is made of and remove the other`,
        });
      } else if (flagged && (first || later)) {
        const lines = (app.read("style.scss") ?? "").split("\n").length;
        if (later) found.push(move());
        found.push({
          file: "style.scss",
          line: 1,
          manual: false,
          message: `set style.scss (${lines} lines) aside as style.scss.borgo-1x: every script that runs borgo passes --tailwind, so 1.x compiled style.css and never this file. Nothing is deleted - remove the file set aside when you have looked at it`,
          data: { aside: "style.scss" },
        });
      } else if (flagged) {
        found.push({
          file: "style.css",
          line: 1,
          manual: true,
          message: 'the scripts pass --tailwind, so 1.x handed style.css to Tailwind; 2.0 compiles style.scss and ignores a style.css that does not begin with @import "tailwindcss"; - put the import first in style.css and delete style.scss, or delete style.css',
        });
      } else if (first) {
        found.push({
          file: "style.css",
          line: 1,
          manual: true,
          message: 'both style.scss and a style.css that imports "tailwindcss" are here, and no script says which one 1.x compiled (without --tailwind it was style.scss). 2.0 stops the build on the pair: keep the one the app is made of and remove the other',
        });
      }
      return found;
    }
    if (first) return found;
    if (later) found.push(move());
    else {
      found.push({
        file: "style.css",
        line: 1,
        manual: true,
        message: 'style.css does not import "tailwindcss": put @import "tailwindcss"; first if this is a Tailwind app, or rename the file to style.scss if it is not',
      });
    }
    return found;
  },
  apply(app, findings) {
    for (const finding of findings) {
      const data = finding.data as { aside?: string; move?: boolean };
      // never a delete: the one file a command cannot give back
      if (data.aside && app.exists(data.aside)) app.setAside(data.aside, ".borgo-1x");
      if (data.move) {
        const css = app.read("style.css");
        const later = css === null ? null : TAILWIND_IMPORT.exec(css);
        if (css === null || !later || startsWithTailwind(css)) continue;
        const eol = eolOf(css);
        const without = css.slice(0, later.index) + css.slice(later.index + later[0].length);
        const at = firstImportOffset(without);
        app.write("style.css", `${without.slice(0, at)}${later[0].trim()}${eol}${without.slice(at)}`);
      }
    }
  },
};

export default step;
