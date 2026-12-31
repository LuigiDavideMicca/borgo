// Tailwind, as a package of packages.ts: the first one, and borgo's own.
//
//   import { definePackages } from "borgo-framework";
//   import tailwind from "borgo-framework/tailwind";
//   export default definePackages([tailwind()]);
//
// Its whole surface is `style`: the app's style.css in, the compiled
// stylesheet out. The PostCSS plugin and Tailwind itself are the app's
// dependencies, loaded from the app, so the app's version runs. Server only:
// packages.ts is read by the build and by the render service, never bundled.
import { isAbsolute, relative } from "node:path";
import { definePackage, type PackageRecord } from "./packages";

// the postcss plugin, not @tailwindcss/cli (which drags @parcel/watcher and its
// blocked postinstall): in-process, a rebuild goes from ~300ms to ~15ms
type Processor = { process: (css: string, opts: { from: string; to?: string }) => Promise<{ css: string }> };

export const TAILWIND_INSTALL = "bun add -d tailwindcss @tailwindcss/postcss postcss";

function resolveFromApp(specifier: string, root: string): string | null {
  try {
    return Bun.resolveSync(specifier, root);
  } catch {
    return null;
  }
}

// the folders Tailwind does not find on its own: the pages of packages, which
// are outside the app or under node_modules. Named with @source, after the
// imports - css takes an @import only before any other rule
export function withSources(css: string, sources: readonly string[], root: string): string {
  const outside = sources.filter((dir) => {
    const rel = relative(root, dir);
    return rel.startsWith("..") || isAbsolute(rel) || rel.split(/[\\/]/).includes("node_modules");
  });
  if (!outside.length) return css;
  const lines = outside.map((dir) => `@source ${JSON.stringify(dir.replaceAll("\\", "/"))};`).join("\n");
  // after the last leading @import / @charset / @layer statement
  const head = /^(?:\s*(?:\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/\s*)*@(?:charset|import|layer)\b[^;{]*;)+/.exec(css);
  return head ? `${head[0]}\n${lines}\n${css.slice(head[0].length)}` : `${lines}\n${css}`;
}

export type TailwindOptions = {
  // false: the stylesheet is not minified in a production build. true when absent
  optimize?: boolean;
};

// the style functions this file made, and nothing else: "tailwind" is a name
// borgo keeps, and a record under it is borgo's when its style is one of
// these. Kept here, where no other module can add to it - importing this
// file by its path gives tailwind() and this question, not the set
const made = new WeakSet<object>();
export const isBorgoTailwind = (record: Pick<PackageRecord, "style">): boolean => typeof record.style === "function" && made.has(record.style);

export default function tailwind(options: TailwindOptions = {}): PackageRecord {
  // the processor is where the speedup lives; `optimize` is fixed at
  // construction, so a mode flip rebuilds it
  let held: { dev: boolean; processor: Processor } | null = null;
  const record = definePackage({
    name: "tailwind",
    // borgo's own, shipped with it: whatever borgo this file is part of
    borgo: "*",
    // no root: it names no file of its own, and a root is pinned in the lock as
    // a path from the app - which for borgo is wherever borgo is installed,
    // while create-borgo and `borgo upgrade` write this package's lock as a
    // fixed text before anything is installed
    async style(css, { file, dev, sources }) {
      const root = process.cwd();
      const pluginPath = resolveFromApp("@tailwindcss/postcss", root);
      const postcssPath = resolveFromApp("postcss", root);
      if (!pluginPath || !postcssPath) {
        throw new Error(`Tailwind is not installed in the app: ${TAILWIND_INSTALL}`);
      }
      if (held?.dev !== dev) {
        const plugin = (await import(pluginPath)).default as (opts: { optimize: boolean }) => unknown;
        const postcss = (await import(postcssPath)).default as (plugins: unknown[]) => Processor;
        held = { dev, processor: postcss([plugin({ optimize: !dev && options.optimize !== false })]) };
      }
      return (await held.processor.process(withSources(css, sources, root), { from: file })).css;
    },
  });
  made.add(record.style!);
  return record;
}
