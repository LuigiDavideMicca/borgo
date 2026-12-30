// What a bundle left empty. Splitting may put nothing in a file of its own (bun 1.5, two kinds of entry that share
// React), and a script of no bytes is not one a build may hold: it is served as 204, and borgo start and borgo reload
// take it for a build that was cut short
import { rmSync, statSync } from "node:fs";
import { basename } from "node:path";

type Built = { success: boolean; outputs: { path: string; kind: string }[]; metafile?: unknown };
type Meta = { outputs?: Record<string, { imports?: { path: string }[] }> };

// Right after the bundle, before anything reads its outputs or its graph: the file goes, with its map and its place in
// both. One that is an entry, or that a script of the bundle names, stays, and is a module that says nothing
export async function dropEmptyScripts<T extends Built>(built: T): Promise<T> {
  if (!built.success) return built;
  const scripts = built.outputs.filter((output) => output.path.endsWith(".js"));
  const empty = scripts.filter((output) => statSync(output.path).size === 0);
  if (!empty.length) return built;
  const texts = await Promise.all(scripts.map((output) => Bun.file(output.path).text()));
  const meta = typeof built.metafile === "object" ? (built.metafile as Meta | null)?.outputs : undefined;
  for (const { path, kind } of empty) {
    const name = basename(path);
    if (kind === "entry-point" || texts.some((text) => text.includes(name))) {
      await Bun.write(path, "export {};\n");
      continue;
    }
    for (const file of [path, `${path}.map`]) rmSync(file, { force: true });
    for (let i = built.outputs.length - 1; i >= 0; i--) if ([name, `${name}.map`].includes(basename(built.outputs[i]!.path))) built.outputs.splice(i, 1);
    for (const [at, output] of Object.entries(meta ?? {})) {
      if (basename(at) === name) delete meta![at];
      else if (output.imports) output.imports = output.imports.filter((one) => basename(one.path) !== name);
    }
  }
  return built;
}
