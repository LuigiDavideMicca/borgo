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
    const scripts = Object.values((app.pkg()?.json.scripts ?? {}) as Record<string, unknown>);
    const flagged = scripts.some((script) => typeof script === "string" && /(^|\s)--tailwind(?=\s|$)/.test(script));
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
      if (flagged && (first || later)) {
        const lines = (app.read("style.scss") ?? "").split("\n").length;
        if (later) found.push(move());
        found.push({
          file: "style.scss",
          line: 1,
          manual: false,
          message: `delete style.scss (${lines} lines): the scripts pass --tailwind, so 1.x compiled style.css and never this file`,
          data: { remove: "style.scss" },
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
          message: 'both style.scss and a style.css that imports "tailwindcss" are here and no script passed --tailwind, so 1.x compiled style.scss: delete the one the app does not use',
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
      const data = finding.data as { remove?: string; move?: boolean };
      if (data.remove) app.remove(data.remove);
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
